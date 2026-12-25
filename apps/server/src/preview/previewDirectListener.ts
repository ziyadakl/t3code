// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- A byte-for-byte HTTP and upgrade pass-through needs Node's own sockets.
// One listener per previewed loopback port. The page sees its own origin at the root, so absolute
// paths, client routers and HMR sockets work unchanged, and it never runs script in T3's origin.
import * as NodeCrypto from "node:crypto";
import type * as NodeDns from "node:dns";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeStream from "node:stream";
import * as NodeZlib from "node:zlib";

import { PREVIEW_DIRECT_ENTER_PATH, PREVIEW_DIRECT_PING_PATH } from "@t3tools/contracts/preview";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import { LOOPBACK_URL_HOSTNAMES } from "@t3tools/shared/preview";

import { previewDirectBootstrapScript } from "./previewDirectBootstrapScript.ts";

const RESERVED_PREFIX = "/__t3/";
const BOOTSTRAP_PATH = "/__t3/bootstrap.js";
const PREVIEW_COOKIE_PREFIX = "t3_preview_";
/** T3's own credentials: environment sessions (one per instance), dev sessions, preview cookies. */
const T3_COOKIE_PREFIXES = ["t3_session", "t3_dev_session_", PREVIEW_COOKIE_PREFIX];
/** How far into an HTML response the listener looks for `<head>` before injecting anyway. */
const HEAD_SEARCH_LIMIT_BYTES = 64 * 1024;

export interface PreviewListenerSession {
  readonly sessionId: string;
  readonly proofKeyThumbprint?: string;
}

export interface PreviewListenerOptions {
  readonly bindHost: string | undefined;
  readonly targetPort: number;
  /** Published over https (Tailscale), so cookies must be Secure and work cross-site. */
  readonly secure: () => boolean;
  /** Exact cookie names that are T3 credentials, beyond the `t3_session*` family. */
  readonly reservedCookieNames: ReadonlyArray<string>;
  /** Spends an enter ticket; resolves to the cookie token, or undefined when refused. */
  readonly enter: (ticket: string) => Promise<
    | {
        readonly token: string;
        readonly maxAgeSeconds: number;
      }
    | undefined
  >;
  /** Re-checked on every request, so a revoked session stops at its next request. */
  readonly verify: (token: string) => Promise<PreviewListenerSession | undefined>;
  /** Calls `onInvalid` once the session is revoked or expires; returns a cancel. */
  readonly watchInvalidation: (
    session: PreviewListenerSession,
    onInvalid: () => void,
  ) => () => void;
  readonly idleTimeoutMs: number;
  readonly onIdle: () => void;
}

export interface PreviewListener {
  readonly port: number;
  readonly close: () => Promise<void>;
}

// Dials the previewed port on loopback only, IPv4 first then IPv6, as the preview tunnel does.
const loopbackLookup = ((
  _hostname: string,
  options: NodeDns.LookupOptions,
  callback: (...args: Array<unknown>) => void,
) => {
  if (options.all) {
    callback(null, [
      { address: "127.0.0.1", family: 4 },
      { address: "::1", family: 6 },
    ]);
  } else {
    callback(null, "127.0.0.1", 4);
  }
}) as unknown as NodeNet.LookupFunction;

const dialOptions = (port: number) => ({
  host: "localhost",
  port,
  lookup: loopbackLookup,
  autoSelectFamily: true,
});

const parseCookies = (header: string | undefined) =>
  (header ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      const at = part.indexOf("=");
      return at < 0
        ? { name: part, value: "", raw: part }
        : { name: part.slice(0, at).trim(), value: part.slice(at + 1).trim(), raw: part };
    });

const setCookieName = (header: string) => header.split(";")[0]!.split("=")[0]!.trim();

const isOriginString = (value: string) => {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.origin === value;
  } catch {
    return false;
  }
};

const isPathOnly = (path: string) =>
  path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/\\");

/** A same-origin path to redirect to after entering; anything else falls back to `/`. */
const safeReturnPath = (value: string | null) => {
  if (!value || !isPathOnly(value)) return "/";
  const url = new URL(value, "http://preview.invalid");
  // Parsing resolves dot segments, so `/.//host` only becomes the protocol-relative `//host` here.
  if (
    url.origin !== "http://preview.invalid" ||
    !isPathOnly(url.pathname) ||
    url.pathname.startsWith(RESERVED_PREFIX)
  ) {
    return "/";
  }
  return url.pathname + url.search + url.hash;
};

const scriptDirectiveOrder = ["script-src-elem", "script-src", "default-src"];

/**
 * Removes `frame-ancestors` and lets the injected bootstrap script run: unchanged when the policy
 * already allows same-origin scripts, a nonce otherwise, or `'self'` where a nonce would switch off
 * the page's own `'unsafe-inline'`.
 */
const rewriteContentSecurityPolicy = (header: string, nonce: string) => {
  let usesNonce = false;
  const policies = header
    .split(",")
    .map((policy) => {
      const directives = policy
        .split(";")
        .map((directive) => directive.trim().split(/\s+/u))
        .filter((tokens) => tokens[0] !== "" && tokens[0]!.toLowerCase() !== "frame-ancestors");
      const script = scriptDirectiveOrder
        .map((name) => directives.find((tokens) => tokens[0]!.toLowerCase() === name))
        .find((tokens) => tokens !== undefined);
      if (script) {
        const sources = script.slice(1).map((source) => source.toLowerCase());
        const strictDynamic = sources.includes("'strict-dynamic'");
        const allowsSelf = sources.includes("'self'") || sources.includes("*");
        if (strictDynamic || !allowsSelf) {
          const keepsInline =
            sources.includes("'unsafe-inline'") &&
            !sources.some((source) => source.startsWith("'nonce-") || source.startsWith("'sha"));
          const kept = script.filter((source) => source.toLowerCase() !== "'none'");
          script.splice(0, script.length, ...kept);
          if (keepsInline && !strictDynamic) {
            script.push("'self'");
          } else {
            script.push(`'nonce-${nonce}'`);
            usesNonce = true;
          }
        }
      }
      return directives.map((tokens) => tokens.join(" ")).join("; ");
    })
    .filter((policy) => policy.length > 0);
  return { policies, usesNonce };
};

/** The byte offset after `<head …>`, or where the head would start; undefined while still unsure. */
const injectionOffset = (text: string, final: boolean) => {
  const head = /<head\b[^>]*>/iu.exec(text);
  if (head) return head.index + head[0].length;
  if (!final && !/<(body|script)\b/iu.test(text)) return undefined;
  const html = /<html\b[^>]*>/iu.exec(text);
  if (html) return html.index + html[0].length;
  const doctype = /<!doctype\b[^>]*>/iu.exec(text);
  return doctype ? doctype.index + doctype[0].length : 0;
};

/** Inserts `tag` early in an HTML stream; every other byte passes through untouched. */
const injectIntoHead = (tag: string) => {
  const pending: Array<Buffer> = [];
  let size = 0;
  let injected = false;
  const emit = (stream: NodeStream.Transform, final: boolean) => {
    const buffer = Buffer.concat(pending);
    const offset = injectionOffset(
      buffer.toString("latin1"),
      final || size > HEAD_SEARCH_LIMIT_BYTES,
    );
    if (offset === undefined) return;
    injected = true;
    pending.length = 0;
    stream.push(
      Buffer.concat([buffer.subarray(0, offset), Buffer.from(tag), buffer.subarray(offset)]),
    );
  };
  return new NodeStream.Transform({
    transform(chunk: Buffer, _encoding, callback) {
      if (injected) return callback(null, chunk);
      pending.push(chunk);
      size += chunk.length;
      emit(this, false);
      callback();
    },
    flush(callback) {
      if (!injected) emit(this, true);
      callback();
    },
  });
};

const decoderFor = (encoding: string | undefined) => {
  switch (encoding?.trim().toLowerCase()) {
    case undefined:
    case "":
    case "identity":
      return { decoder: undefined };
    case "gzip":
    case "x-gzip":
      return { decoder: NodeZlib.createGunzip() };
    case "br":
      return { decoder: NodeZlib.createBrotliDecompress() };
    case "deflate":
      return { decoder: NodeZlib.createInflate() };
    default:
      return undefined;
  }
};

/** A page load, not a fetch: only these get the bootstrap script, so HTML fragments stay intact. */
const isDocumentRequest = (request: NodeHttp.IncomingMessage) => {
  const destination = request.headers["sec-fetch-dest"];
  return destination === undefined || destination === "document" || destination === "iframe";
};

export const startPreviewListener = (options: PreviewListenerOptions): Promise<PreviewListener> => {
  const appOrigin = `http://localhost:${options.targetPort}`;
  const reserved = new Set(options.reservedCookieNames);
  const isT3Cookie = (name: string) =>
    reserved.has(name) || T3_COOKIE_PREFIXES.some((prefix) => name.startsWith(prefix));
  const agent = new NodeHttp.Agent({ keepAlive: true });
  const upgraded = new Set<NodeNet.Socket>();
  const watchers = new Map<
    string,
    { readonly close: Set<() => void>; readonly cancel: () => void }
  >();
  let inFlight = 0;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let port = 0;

  const sessionCookie = () => `${PREVIEW_COOKIE_PREFIX}${port}`;
  const parentCookie = () => `${PREVIEW_COOKIE_PREFIX}${port}_parent`;

  const armIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (closed) return;
    idleTimer = setTimeout(() => {
      if (inFlight > 0 || upgraded.size > 0) return armIdle();
      options.onIdle();
    }, options.idleTimeoutMs);
    idleTimer.unref();
  };

  /** Ends `close` when the session is invalidated; one watcher per session, not per request. */
  const track = (session: PreviewListenerSession, close: () => void) => {
    let entry = watchers.get(session.sessionId);
    if (!entry) {
      const closers = new Set<() => void>();
      const cancel = options.watchInvalidation(session, () => {
        watchers.delete(session.sessionId);
        for (const closer of closers) closer();
      });
      entry = { close: closers, cancel };
      watchers.set(session.sessionId, entry);
    }
    const current = entry;
    current.close.add(close);
    return () => {
      current.close.delete(close);
      if (current.close.size === 0 && watchers.get(session.sessionId) === current) {
        watchers.delete(session.sessionId);
        current.cancel();
      }
    };
  };

  // Tailscale Serve dials from loopback; anyone else could claim https in the header.
  const isSecure = (request: NodeHttp.IncomingMessage) =>
    options.secure() ||
    (isLocalLoopbackHost((request.socket.remoteAddress ?? "").replace(/^::ffff:/u, "")) &&
      String(request.headers["x-forwarded-proto"] ?? "")
        .split(",")[0]
        ?.trim() === "https");

  const cookieAttributes = (request: NodeHttp.IncomingMessage, maxAgeSeconds: number) =>
    isSecure(request)
      ? `Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=None; Partitioned`
      : `Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; SameSite=Lax`;

  const authorize = async (request: NodeHttp.IncomingMessage) => {
    const token = parseCookies(request.headers.cookie).find(
      (cookie) => cookie.name === sessionCookie(),
    )?.value;
    return token ? options.verify(decodeURIComponent(token)) : undefined;
  };

  const parentOrigin = (request: NodeHttp.IncomingMessage) => {
    const value = parseCookies(request.headers.cookie).find(
      (cookie) => cookie.name === parentCookie(),
    )?.value;
    const origin = value ? decodeURIComponent(value) : undefined;
    return origin && isOriginString(origin) ? origin : undefined;
  };

  /** Request headers for the app: its own Host and Origin, and none of T3's cookies. */
  const upstreamHeaders = (request: NodeHttp.IncomingMessage) => {
    const listenerHost = request.headers.host;
    const headers: Array<[string, string]> = [];
    for (let index = 0; index < request.rawHeaders.length; index += 2) {
      const name = request.rawHeaders[index]!;
      let value = request.rawHeaders[index + 1]!;
      switch (name.toLowerCase()) {
        case "host":
          value = `localhost:${options.targetPort}`;
          break;
        case "cookie": {
          value = parseCookies(value)
            .filter((cookie) => !isT3Cookie(cookie.name))
            .map((cookie) => cookie.raw)
            .join("; ");
          if (value.length === 0) continue;
          break;
        }
        case "origin":
        case "referer": {
          try {
            const url = new URL(value);
            if (url.host === listenerHost) {
              value =
                name.toLowerCase() === "origin" ? appOrigin : appOrigin + url.pathname + url.search;
            }
          } catch {
            // An unparseable value passes through as the browser sent it.
          }
          break;
        }
      }
      headers.push([name, value]);
    }
    return headers;
  };

  const handleEnter = async (
    request: NodeHttp.IncomingMessage,
    response: NodeHttp.ServerResponse,
    url: URL,
  ) => {
    const ticket = url.searchParams.get("ticket");
    const parent = url.searchParams.get("parent");
    response.setHeader("cache-control", "no-store");
    response.setHeader("referrer-policy", "no-referrer");
    if (!ticket || !parent || !isOriginString(parent)) {
      response.writeHead(400, { "content-type": "text/plain" }).end("Bad Request");
      return;
    }
    const entered = await options.enter(ticket);
    if (!entered) {
      response.writeHead(403, { "content-type": "text/plain" }).end("This preview link expired.");
      return;
    }
    const attributes = cookieAttributes(request, entered.maxAgeSeconds);
    response.writeHead(302, {
      location: safeReturnPath(url.searchParams.get("to")),
      "set-cookie": [
        `${sessionCookie()}=${encodeURIComponent(entered.token)}; ${attributes}`,
        `${parentCookie()}=${encodeURIComponent(parent)}; ${attributes}`,
      ],
    });
    response.end();
  };

  const handleReserved = async (
    request: NodeHttp.IncomingMessage,
    response: NodeHttp.ServerResponse,
    url: URL,
  ) => {
    switch (url.pathname) {
      case PREVIEW_DIRECT_PING_PATH:
        response
          .writeHead(204, { "access-control-allow-origin": "*", "cache-control": "no-store" })
          .end();
        return;
      case PREVIEW_DIRECT_ENTER_PATH:
        return handleEnter(request, response, url);
      case BOOTSTRAP_PATH: {
        const parent = parentOrigin(request);
        if (!(await authorize(request)) || !parent) {
          response.writeHead(401, { "content-type": "text/plain" }).end("Unauthorized");
          return;
        }
        response
          .writeHead(200, {
            "content-type": "text/javascript; charset=utf-8",
            "cache-control": "no-store",
          })
          .end(previewDirectBootstrapScript({ parentOrigin: parent, appOrigin }));
        return;
      }
      default:
        response.writeHead(404, { "content-type": "text/plain" }).end("Not Found");
    }
  };

  /** Response headers for the frame: framable by the T3 page only, and none of T3's cookie names. */
  const responseHeaders = (
    upstream: NodeHttp.IncomingMessage,
    parent: string | undefined,
    nonce: string,
  ) => {
    const headers: Record<string, number | string | Array<string>> = {};
    let usesNonce = false;
    for (const [name, value] of Object.entries(upstream.headers)) {
      if (value === undefined) continue;
      switch (name) {
        case "x-frame-options":
          continue;
        case "content-security-policy":
        case "content-security-policy-report-only": {
          const rewritten = rewriteContentSecurityPolicy(
            Array.isArray(value) ? value.join(",") : value,
            nonce,
          );
          usesNonce ||= rewritten.usesNonce;
          if (rewritten.policies.length > 0) headers[name] = rewritten.policies;
          continue;
        }
        case "set-cookie": {
          const kept = (Array.isArray(value) ? value : [value]).filter(
            (cookie) => !isT3Cookie(setCookieName(cookie)),
          );
          if (kept.length > 0) headers[name] = kept;
          continue;
        }
        case "location": {
          const location = Array.isArray(value) ? value[0]! : value;
          try {
            const url = new URL(location);
            const loopback = LOOPBACK_URL_HOSTNAMES.has(url.hostname);
            headers[name] =
              loopback && url.port === String(options.targetPort) && url.protocol === "http:"
                ? url.pathname + url.search + url.hash
                : location;
          } catch {
            headers[name] = location;
          }
          continue;
        }
      }
      headers[name] = value;
    }
    if (parent) {
      // Its own policy, so it only ever narrows what the app's policies allow.
      const own = `frame-ancestors ${parent}`;
      const existing = headers["content-security-policy"];
      headers["content-security-policy"] = [
        ...(Array.isArray(existing) ? existing : existing === undefined ? [] : [String(existing)]),
        own,
      ];
    }
    return { headers, usesNonce };
  };

  const forward = (
    request: NodeHttp.IncomingMessage,
    response: NodeHttp.ServerResponse,
    session: PreviewListenerSession,
  ) => {
    const headers = upstreamHeaders(request);
    const document = isDocumentRequest(request);
    if (document && request.headers.accept?.includes("text/html")) {
      // Ask for an uncompressed document so the bootstrap tag can go in without re-encoding.
      for (const header of headers) {
        if (header[0].toLowerCase() === "accept-encoding") header[1] = "identity";
      }
    }
    const parent = parentOrigin(request);
    const upstreamRequest = NodeHttp.request({
      ...dialOptions(options.targetPort),
      agent,
      method: request.method,
      path: request.url,
      headers: headers.flat(),
      setHost: false,
    });
    const untrack = track(session, () => {
      upstreamRequest.destroy();
      response.destroy();
    });
    response.once("close", () => {
      untrack();
      // Only an abandoned exchange; a finished one's socket goes back to the keep-alive pool.
      if (!response.writableFinished) upstreamRequest.destroy();
    });
    upstreamRequest.on("error", () => {
      if (response.headersSent) return void response.destroy();
      // Not 502: Cloudflare and other proxies replace a 502 with their own page.
      response
        .writeHead(404, { "content-type": "text/plain" })
        .end(`Nothing answered on port ${options.targetPort}.`);
    });
    upstreamRequest.on("response", (upstream) => {
      const nonce = NodeCrypto.randomBytes(16).toString("base64");
      const { headers: outgoing, usesNonce } = responseHeaders(upstream, parent, nonce);
      const html =
        document &&
        request.method !== "HEAD" &&
        upstream.statusCode !== 204 &&
        upstream.statusCode !== 304 &&
        /^\s*text\/html\b/iu.test(String(upstream.headers["content-type"] ?? ""));
      const decoding = html ? decoderFor(upstream.headers["content-encoding"]) : undefined;
      for (const [name, value] of Object.entries(outgoing)) response.setHeader(name, value);
      if (!decoding) {
        response.writeHead(upstream.statusCode ?? 502, upstream.statusMessage);
        NodeStream.pipeline(upstream, response, () => undefined);
        return;
      }
      response.removeHeader("content-length");
      if (decoding.decoder) response.removeHeader("content-encoding");
      response.writeHead(upstream.statusCode ?? 502, upstream.statusMessage);
      const tag = `<script src="${BOOTSTRAP_PATH}"${usesNonce ? ` nonce="${nonce}"` : ""}></script>`;
      const stages: Array<NodeJS.ReadWriteStream> = decoding.decoder ? [decoding.decoder] : [];
      NodeStream.pipeline([upstream, ...stages, injectIntoHead(tag), response], () => undefined);
    });
    NodeStream.pipeline(request, upstreamRequest, () => undefined);
  };

  const handleRequest = (request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) => {
    inFlight++;
    armIdle();
    response.once("close", () => {
      inFlight--;
      armIdle();
    });
    const url = new URL(request.url ?? "/", "http://preview.invalid");
    const work = url.pathname.startsWith(RESERVED_PREFIX)
      ? handleReserved(request, response, url)
      : authorize(request).then((session) => {
          if (!session) {
            response
              .writeHead(401, { "content-type": "text/plain", "cache-control": "no-store" })
              .end("Open this preview from T3 Code.");
            return;
          }
          forward(request, response, session);
        });
    work.catch(() => {
      if (!response.headersSent) response.writeHead(500).end();
      else response.destroy();
    });
  };

  const refuseUpgrade = (socket: NodeNet.Socket, status: string) =>
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);

  const handleUpgrade = async (
    request: NodeHttp.IncomingMessage,
    client: NodeNet.Socket,
    head: Buffer,
  ) => {
    client.on("error", () => client.destroy());
    armIdle();
    const url = new URL(request.url ?? "/", "http://preview.invalid");
    if (url.pathname.startsWith(RESERVED_PREFIX)) return refuseUpgrade(client, "404 Not Found");
    const session = await authorize(request).catch(() => undefined);
    if (!session) return refuseUpgrade(client, "401 Unauthorized");
    if (closed || client.destroyed) return void client.destroy();
    upgraded.add(client);
    const upstream = NodeNet.connect(dialOptions(options.targetPort));
    const untrack = track(session, () => {
      client.destroy();
      upstream.destroy();
    });
    // Until the app answers the handshake (or the client leaves), a failed dial still owes a reply.
    let owesRefusal = true;
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      untrack();
      upgraded.delete(client);
      if (owesRefusal) refuseUpgrade(client, "404 Not Found");
      else client.destroy();
      upstream.destroy();
      armIdle();
    };
    client.once("close", () => {
      owesRefusal = false;
      end();
    });
    upstream.once("close", end);
    upstream.once("error", () => undefined);
    upstream.once("connect", () => {
      owesRefusal = false;
      const lines = upstreamHeaders(request).map(([name, value]) => `${name}: ${value}`);
      upstream.write(
        `${request.method} ${request.url} HTTP/${request.httpVersion}\r\n${lines.join("\r\n")}\r\n\r\n`,
      );
      if (head.length > 0) upstream.write(head);
      client.pipe(upstream);
      upstream.pipe(client);
    });
  };

  const server = NodeHttp.createServer(handleRequest);
  server.on("upgrade", (request, socket, head) => {
    void handleUpgrade(request, socket as NodeNet.Socket, head);
  });
  server.on("clientError", (_error, socket) => socket.destroy());

  const close = () =>
    new Promise<void>((resolve) => {
      if (closed) return resolve();
      closed = true;
      if (idleTimer) clearTimeout(idleTimer);
      for (const socket of upgraded) socket.destroy();
      upgraded.clear();
      for (const entry of watchers.values()) entry.cancel();
      watchers.clear();
      agent.destroy();
      server.close(() => resolve());
      server.closeAllConnections();
    });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, options.bindHost, () => {
      server.off("error", reject);
      port = (server.address() as NodeNet.AddressInfo).port;
      armIdle();
      resolve({ port, close });
    });
  });
};
