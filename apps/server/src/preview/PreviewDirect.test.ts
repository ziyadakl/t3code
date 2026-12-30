// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect, effecttsgo/global-fetch -- A plain HTTP server stands in for the dev server, and fetch for the browser.
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import type * as NodeNet from "node:net";
import type * as NodeStream from "node:stream";
import * as NodeZlib from "node:zlib";

import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { chromium } from "playwright-core";
import {
  AuthOrchestrationReadScope,
  AuthTerminalOperateScope,
  type AuthWebSocketTicketUse,
} from "@t3tools/contracts/auth";
import { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PREVIEW_DIRECT_ENTER_PATH } from "@t3tools/contracts/preview";
import type { TailscaleServeRootHolder } from "@t3tools/tailscale";
import * as FileSystem from "effect/FileSystem";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PreviewDirect from "./PreviewDirect.ts";
import { startPreviewListener } from "./previewDirectListener.ts";
import { captureElement } from "./ServerBrowserPage.ts";
import {
  buildReactPageFixture,
  reactPageHtml,
  removeReactPageFixture,
  TILE_DIV_COLUMN,
  TILE_DIV_LINE,
} from "../testUtils/reactPageFixture.ts";

const PAGE_ORIGIN = "http://localhost:3773";

/** A dev server on loopback; closed with the test's scope. */
const upstream = (
  handler: NodeHttp.RequestListener,
  onUpgrade?: (request: NodeHttp.IncomingMessage, socket: NodeStream.Duplex, head: Buffer) => void,
) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<NodeHttp.Server>((resolve) => {
          const server = NodeHttp.createServer(handler);
          if (onUpgrade) server.on("upgrade", onUpgrade);
          server.listen(0, "127.0.0.1", () => resolve(server));
        }),
    ),
    (server) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      ),
  ).pipe(Effect.map((server) => ({ port: (server.address() as NodeNet.AddressInfo).port })));

/** The real session store over in-memory SQLite, so tickets are signed and revocation is real. */
const sessionStoreLayer = SessionStore.layer.pipe(
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(
    Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("preview-direct-test")),
    }),
  ),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-preview-direct-test-" })),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

/** A fresh, empty file for the routes a service publishes; removed with the test's scope. */
const routesFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return `${yield* fs.makeTempDirectoryScoped()}/preview-direct-routes.json`;
}).pipe(Effect.provide(NodeServices.layer));

const readRoutes = (path: string) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fs) => fs.readFileString(path)),
    Effect.map((text) => JSON.parse(text) as unknown),
    Effect.provide(NodeServices.layer),
  );

const startService = Effect.fn(function* (options?: Partial<PreviewDirect.PreviewDirectOptions>) {
  const sessionContext = yield* Layer.build(sessionStoreLayer);
  const sessions = yield* SessionStore.SessionStore.pipe(Effect.provide(sessionContext));
  const operator = {
    sessionId: (yield* sessions.issue({
      scopes: [AuthOrchestrationReadScope, AuthTerminalOperateScope],
    })).sessionId,
  };
  const reader = {
    sessionId: (yield* sessions.issue({ scopes: [AuthOrchestrationReadScope] })).sessionId,
  };
  const context = yield* Layer.build(
    PreviewDirect.layerWith({
      bindHost: "127.0.0.1",
      serverPort: 1,
      remoteClientsAllowed: true,
      publishedRoutesPath: yield* routesFile,
      tailscale: fakeTailscale(null).tailscale,
      ...options,
    }).pipe(
      Layer.provide(Layer.succeedContext(sessionContext)),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(NodeServices.layer),
    ),
  );
  const service = yield* PreviewDirect.PreviewDirect.pipe(Effect.provide(context));
  return { service, sessions, operator, reader };
});

/** Opens a listener for `port`, enters it, and returns a fetch that carries the preview cookie. */
const enter = Effect.fn(function* (
  service: PreviewDirect.PreviewDirect["Service"],
  operator: { readonly sessionId: AuthSessionId },
  port: number,
  to = "/",
  baseUrl = PAGE_ORIGIN,
  headers: Record<string, string> = {},
) {
  const opened = yield* service.open({ port, baseUrl, session: operator });
  if (opened._tag !== "available") return yield* Effect.die(`unavailable: ${opened.reason}`);
  const url = new URL(PREVIEW_DIRECT_ENTER_PATH, opened.origin);
  url.searchParams.set("ticket", Redacted.value(opened.ticket));
  url.searchParams.set("to", to);
  url.searchParams.set("parent", PAGE_ORIGIN);
  const response = yield* Effect.promise(() => fetch(url, { redirect: "manual", headers }));
  const cookie = response.headers
    .getSetCookie()
    .map((header) => header.split(";")[0])
    .join("; ");
  return {
    opened,
    response,
    cookie,
    get: (path: string, init: RequestInit = {}) =>
      Effect.promise(() =>
        fetch(new URL(path, opened.origin), {
          ...init,
          redirect: "manual",
          headers: { cookie, ...(init.headers as Record<string, string>) },
        }),
      ),
  };
});

it.effect("serves a page that forbids framing so a browser can frame it", () =>
  Effect.gen(function* () {
    const app = yield* upstream((_request, response) => {
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.setHeader("x-frame-options", "SAMEORIGIN");
      response.setHeader(
        "content-security-policy",
        "default-src 'self'; frame-ancestors 'self'; img-src *",
      );
      response.setHeader(
        "content-security-policy-report-only",
        "frame-ancestors 'self'; img-src 'self'; report-uri /csp",
      );
      response.end("<!doctype html><html><head><title>Dash</title></head><body>hi</body></html>");
    });
    const { service, operator } = yield* startService();
    const entered = yield* enter(service, operator, app.port, "/dashboard");
    expect(entered.response.status).toBe(302);
    expect(entered.response.headers.get("location")).toBe("/dashboard");

    const page = yield* entered.get("/dashboard");
    expect(page.status).toBe(200);
    expect(page.headers.get("x-frame-options")).toBeNull();
    const policies = page.headers.get("content-security-policy") ?? "";
    expect(policies).toContain("default-src 'self'; img-src *");
    expect(policies).not.toContain("frame-ancestors 'self'");
    expect(page.headers.get("content-security-policy-report-only")).toBe(
      "img-src 'self'; report-uri /csp",
    );
    expect(yield* Effect.promise(() => page.text())).toBe(
      '<!doctype html><html><head><script src="/__t3/bootstrap.js"></script><title>Dash</title></head><body>hi</body></html>',
    );
    // An HTML fragment the app fetches for itself stays as the app sent it.
    const fragment = yield* entered.get("/dashboard", { headers: { "sec-fetch-dest": "empty" } });
    expect(yield* Effect.promise(() => fragment.text())).toBe(
      "<!doctype html><html><head><title>Dash</title></head><body>hi</body></html>",
    );
  }),
);

it.effect("passes a WebSocket upgrade through to the app, as HMR needs", () =>
  Effect.gen(function* () {
    const sockets = new NodeWS.WebSocketServer({ noServer: true });
    const app = yield* upstream(
      (_request, response) => response.end(),
      (request, socket, head) =>
        sockets.handleUpgrade(request, socket, head, (client) =>
          client.on("message", (data) => client.send(`echo:${String(data)}`)),
        ),
    );
    const { service, operator } = yield* startService();
    const entered = yield* enter(service, operator, app.port);
    const client = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new NodeWS.WebSocket(`ws://${new URL(entered.opened.origin).host}/_next/webpack-hmr`, {
            headers: { cookie: entered.cookie },
          }),
      ),
      (socket) => Effect.sync(() => socket.terminate()),
    );
    const reply = yield* Effect.promise(
      () =>
        new Promise<string>((resolve, reject) => {
          client.once("open", () => client.send("ping"));
          client.once("message", (data) => resolve(String(data)));
          client.once("error", reject);
        }),
    );
    expect(reply).toBe("echo:ping");
  }),
);

it.effect("keeps T3's cookies from the app and drops app cookies that reuse their names", () =>
  Effect.gen(function* () {
    let received: string | undefined;
    const app = yield* upstream((request, response) => {
      received = request.headers.cookie;
      response.setHeader("set-cookie", ["t3_session=forged; Path=/", "app=2; Path=/"]);
      response.end("ok");
    });
    const { service, operator } = yield* startService();
    const entered = yield* enter(service, operator, app.port);
    const response = yield* entered.get("/data", {
      headers: {
        cookie: `${entered.cookie}; t3_session=env; t3_session_legacy=old; t3_session_ab12=other; t3_dev_session_ff=dev; app=1`,
      },
    });
    expect(response.status).toBe(200);
    expect(received).toBe("app=1");
    expect(response.headers.getSetCookie()).toEqual(["app=2; Path=/"]);
  }),
);

it.effect("refuses to front this server's own port or another preview listener", () =>
  Effect.gen(function* () {
    const app = yield* upstream((_request, response) => response.end());
    const { service, operator } = yield* startService({ serverPort: 4999 });
    const opened = yield* service.open({ port: app.port, baseUrl: PAGE_ORIGIN, session: operator });
    const listenerPort = opened._tag === "available" ? opened.listenerPort : 0;
    for (const port of [4999, listenerPort]) {
      const refused = yield* service
        .open({ port, baseUrl: PAGE_ORIGIN, session: operator })
        .pipe(Effect.flip);
      expect(refused).toMatchObject({ _tag: "PreviewDirectError", reason: "port-refused", port });
    }
  }),
);

it.effect.each([
  { case: "a missing ticket", ticket: undefined, status: 400 },
  { case: "a forged ticket", ticket: "forged", status: 403 },
  { case: "a media ticket", ticket: { session: "operator", audience: "media" }, status: 403 },
  { case: "an RPC ticket", ticket: { session: "operator", audience: "rpc" }, status: 403 },
  { case: "a ticket without an audience", ticket: { session: "operator" }, status: 403 },
  {
    case: "a session without terminal:operate",
    ticket: { session: "reader", audience: "preview" },
    status: 403,
  },
] satisfies ReadonlyArray<{
  case: string;
  ticket:
    | undefined
    | "forged"
    | { session: "operator" | "reader"; audience?: AuthWebSocketTicketUse };
  status: number;
}>)("refuses to enter with $case", ({ ticket, status }) =>
  Effect.gen(function* () {
    let forwarded = 0;
    const app = yield* upstream((_request, response) => {
      forwarded++;
      response.end();
    });
    const started = yield* startService();
    const { service, operator } = started;
    const opened = yield* service.open({ port: app.port, baseUrl: PAGE_ORIGIN, session: operator });
    if (opened._tag !== "available") return yield* Effect.die("unavailable");
    const url = new URL(PREVIEW_DIRECT_ENTER_PATH, opened.origin);
    if (ticket === "forged") url.searchParams.set("ticket", "preview.stranger");
    else if (ticket) {
      const issued = yield* started.sessions.issueWebSocketToken(
        started[ticket.session].sessionId,
        ticket.audience ? { audience: ticket.audience } : undefined,
      );
      url.searchParams.set("ticket", issued.token);
    }
    url.searchParams.set("parent", PAGE_ORIGIN);
    const response = yield* Effect.promise(() => fetch(url, { redirect: "manual" }));
    expect(response.status).toBe(status);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(forwarded).toBe(0);
  }),
);

it.effect("asks for the cookie on every request, so a revoked session stops at once", () =>
  Effect.gen(function* () {
    let forwarded = 0;
    const app = yield* upstream((_request, response) => {
      forwarded++;
      response.end("ok");
    });
    const { service, sessions, operator } = yield* startService();
    const entered = yield* enter(service, operator, app.port);
    expect((yield* entered.get("/a")).status).toBe(200);
    expect((yield* entered.get("/a", { headers: { cookie: "" } })).status).toBe(401);
    yield* sessions.revoke(operator.sessionId);
    expect((yield* entered.get("/a")).status).toBe(401);
    expect(forwarded).toBe(1);
  }),
);

it.effect("spends an enter ticket once and never takes a ticket for a cookie or back", () =>
  Effect.gen(function* () {
    let forwarded = 0;
    const app = yield* upstream((_request, response) => {
      forwarded++;
      response.end("ok");
    });
    const { service, operator } = yield* startService();
    const entered = yield* enter(service, operator, app.port);
    const ticket = Redacted.value(entered.opened.ticket);
    const cookieName = `t3_preview_${entered.opened.listenerPort}`;
    const cookieToken = decodeURIComponent(
      entered.cookie
        .split("; ")
        .find((part) => part.startsWith(`${cookieName}=`))!
        .split("=")[1]!,
    );
    const enterWith = (value: string) => {
      const url = new URL(PREVIEW_DIRECT_ENTER_PATH, entered.opened.origin);
      url.searchParams.set("ticket", value);
      url.searchParams.set("parent", PAGE_ORIGIN);
      return Effect.promise(() => fetch(url, { redirect: "manual" }));
    };
    expect((yield* enterWith(ticket)).status).toBe(403);
    expect((yield* enterWith(cookieToken)).status).toBe(403);
    const withTicket = yield* entered.get("/a", {
      headers: { cookie: `${cookieName}=${encodeURIComponent(ticket)}` },
    });
    expect(withTicket.status).toBe(401);
    expect(forwarded).toBe(0);
  }),
);

it.effect("never forwards its own /__t3/ paths and redirects only within the listener", () =>
  Effect.gen(function* () {
    let forwarded = 0;
    const app = yield* upstream((_request, response) => {
      forwarded++;
      response.end();
    });
    const { service, operator } = yield* startService();
    // Each of these becomes `//evil.example` once URL parsing normalises the path.
    for (const to of ["/.//evil.example", "/a/..//evil.example", "/%2e//evil.example"]) {
      const escaped = yield* enter(service, operator, app.port, to);
      expect(escaped.response.headers.get("location")).toBe("/");
    }
    const entered = yield* enter(service, operator, app.port, "//evil.example/x");
    expect(entered.response.headers.get("location")).toBe("/");
    expect((yield* entered.get("/__t3/anything")).status).toBe(404);
    const ping = yield* entered.get("/__t3/ping", { headers: { cookie: "" } });
    expect(ping.status).toBe(204);
    expect(ping.headers.get("access-control-allow-origin")).toBe("*");
    expect(forwarded).toBe(0);
  }),
);

/**
 * A fake `tailscale serve`: records each route it adds and removes. A port nobody set in
 * `holders` is free, or held by another route when `held`; `unreadable` ports have no status.
 */
const fakeTailscale = (
  magicDnsName: string | null,
  fails = false,
  options: { readonly held?: boolean; readonly unreadable?: ReadonlyArray<number> } = {},
) => {
  const calls: Array<string> = [];
  const holders = new Map<number, ReadonlyArray<TailscaleServeRootHolder>>();
  return {
    calls,
    holders,
    tailscale: {
      magicDnsName: Effect.succeed(magicDnsName),
      rootHolders: (port: number, target: { readonly host: string; readonly port: number }) =>
        Effect.sync(() =>
          options.unreadable?.includes(port)
            ? undefined
            : (holders.get(port) ?? (options.held ? [{ ours: false as const }] : [])).map(
                (holder) =>
                  holder.ours && target.port !== port ? { ours: false as const } : holder,
              ),
        ),
      serve: (port: number, host: string) =>
        fails
          ? Effect.succeed(false)
          : Effect.sync(() => {
              holders.set(port, [{ ours: true, host }]);
              return calls.push(`serve ${port} -> ${host}:${port}`) > 0;
            }),
      unserve: (port: number) =>
        Effect.sync(() => {
          holders.delete(port);
          calls.push(`off ${port}`);
        }),
    } satisfies PreviewDirect.PreviewDirectTailscale,
  };
};

it("stays open while the fast view pings it, and goes idle once the pings stop", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const onIdle = vi.fn();
  const listener = await startPreviewListener({
    bindHost: "127.0.0.1",
    targetPort: 1,
    secure: () => false,
    reservedCookieNames: [],
    enter: async () => undefined,
    verify: async () => undefined,
    watchInvalidation: () => () => {},
    idleTimeoutMs: 10 * 60_000,
    onIdle,
  });
  try {
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    const ping = await fetch(`http://127.0.0.1:${listener.port}/__t3/ping`);
    expect(ping.status).toBe(204);
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(onIdle).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onIdle).toHaveBeenCalledOnce();
  } finally {
    await listener.close();
    vi.useRealTimers();
  }
});

it.effect("publishes on this machine's Tailscale name and removes only that route on close", () =>
  Effect.gen(function* () {
    const app = yield* upstream((_request, response) => response.end());
    const fake = fakeTailscale("box.tail1.ts.net");
    const publishedRoutesPath = yield* routesFile;
    const { service, operator } = yield* startService({
      tailscale: fake.tailscale,
      publishedRoutesPath,
    });
    const opened = yield* service.open({
      port: app.port,
      baseUrl: "https://box.tail1.ts.net:8443/",
      session: operator,
    });
    if (opened._tag !== "available") return yield* Effect.die("unavailable");
    expect(opened.origin).toBe(`https://box.tail1.ts.net:${opened.listenerPort}`);
    expect(yield* readRoutes(publishedRoutesPath)).toEqual([opened.listenerPort]);
    yield* service.open({
      port: app.port,
      baseUrl: "https://box.tail1.ts.net:8443/",
      session: operator,
    });
    yield* service.close({ port: app.port });
    expect(fake.calls).toEqual([
      `serve ${opened.listenerPort} -> 127.0.0.1:${opened.listenerPort}`,
      `off ${opened.listenerPort}`,
    ]);
    expect(yield* readRoutes(publishedRoutesPath)).toEqual([]);

    // A route someone else put on the port since then stays where it is.
    const reopened = yield* service.open({
      port: app.port,
      baseUrl: "https://box.tail1.ts.net:8443/",
      session: operator,
    });
    if (reopened._tag !== "available") return yield* Effect.die("unavailable");
    fake.holders.set(reopened.listenerPort, [{ ours: false }]);
    yield* service.close({ port: app.port });
    expect(fake.calls).not.toContain(`off ${reopened.listenerPort}`);
    expect(yield* readRoutes(publishedRoutesPath)).toEqual([]);
  }),
);

it.effect.each([
  {
    case: "an https URL that is not this machine, such as T3 Connect",
    baseUrl: "https://abc.connect.t3.codes/",
    magicDnsName: "box.tail1.ts.net",
    fails: false,
    reason: "https-not-published",
  },
  {
    case: "an https URL while this machine's Tailscale name is unknown",
    baseUrl: "https://abc.connect.t3.codes/",
    magicDnsName: null,
    fails: false,
    reason: "https-not-published",
  },
  {
    case: "a Tailscale that will not publish",
    baseUrl: "https://box.tail1.ts.net/",
    magicDnsName: "box.tail1.ts.net",
    fails: true,
    reason: "publish-failed",
  },
  {
    case: "a Tailscale port another route already holds",
    baseUrl: "https://box.tail1.ts.net/",
    magicDnsName: "box.tail1.ts.net",
    fails: false,
    held: true,
    reason: "publish-failed",
  },
])("falls back to the video view for $case", ({ baseUrl, magicDnsName, fails, held, reason }) =>
  Effect.gen(function* () {
    const app = yield* upstream((_request, response) => response.end());
    const fake = fakeTailscale(magicDnsName, fails, { held: held ?? false });
    const { service, operator } = yield* startService({ tailscale: fake.tailscale });
    const opened = yield* service.open({ port: app.port, baseUrl, session: operator });
    expect(opened).toEqual({ _tag: "unavailable", reason });
    expect(fake.calls).toEqual([]);
  }),
);

it.effect("closes its listeners and their Tailscale routes when the server stops", () =>
  Effect.gen(function* () {
    const app = yield* upstream((_request, response) => response.end());
    const fake = fakeTailscale("box.tail1.ts.net");
    const listenerPort = yield* Effect.scoped(
      Effect.gen(function* () {
        const { service, operator } = yield* startService({ tailscale: fake.tailscale });
        const opened = yield* service.open({
          port: app.port,
          baseUrl: "https://box.tail1.ts.net/",
          session: operator,
        });
        return opened._tag === "available" ? opened.listenerPort : 0;
      }),
    );
    expect(fake.calls).toEqual([
      `serve ${listenerPort} -> 127.0.0.1:${listenerPort}`,
      `off ${listenerPort}`,
    ]);
  }),
);

it.effect("on start removes only the routes it left behind that still reach their listener", () =>
  Effect.gen(function* () {
    const publishedRoutesPath = yield* routesFile;
    yield* FileSystem.FileSystem.pipe(
      Effect.flatMap((fs) =>
        fs.writeFileString(publishedRoutesPath, JSON.stringify([41001, 41002, 41003, 41004])),
      ),
      Effect.provide(NodeServices.layer),
    );
    const fake = fakeTailscale("box.tail1.ts.net", false, { unreadable: [41004] });
    fake.holders.set(41001, [{ ours: true, host: "127.0.0.1" }]);
    fake.holders.set(41002, [{ ours: false, loopback: { host: "127.0.0.1", port: 5173 } }]);
    yield* startService({ tailscale: fake.tailscale, publishedRoutesPath });
    expect(fake.calls).toEqual(["off 41001"]);
    // A port whose status could not be read is checked again on the next start.
    expect(yield* readRoutes(publishedRoutesPath)).toEqual([41004]);
  }),
);

it.effect("serves the same host over plain http, as for localhost and LAN addresses", () =>
  Effect.gen(function* () {
    const app = yield* upstream((_request, response) => response.end());
    const { service, operator } = yield* startService();
    const opened = yield* service.open({
      port: app.port,
      baseUrl: "http://127.0.0.1:3773/",
      session: operator,
    });
    expect(opened).toMatchObject({ _tag: "available" });
    if (opened._tag === "available") {
      expect(opened.origin).toBe(`http://127.0.0.1:${opened.listenerPort}`);
    }
  }),
);

it.effect("believes X-Forwarded-Proto only from loopback, where Tailscale Serve proxies from", () =>
  Effect.gen(function* () {
    const addresses = Object.values(NodeOS.networkInterfaces())
      .flat()
      .filter((address) => address !== undefined && address.family === "IPv4" && !address.internal)
      .map((address) => address!.address);
    const lanAddress =
      addresses.find((address) => /^(10|172|192\.168|100)\./u.test(address)) ?? addresses[0];
    if (lanAddress === undefined) return yield* Effect.die("this machine has no LAN address");
    const app = yield* upstream((_request, response) => response.end());
    const cookieFrom = Effect.fn(function* (host: string) {
      const { service, operator } = yield* startService({ bindHost: host });
      const entered = yield* enter(service, operator, app.port, "/", `http://${host}:3773`, {
        "x-forwarded-proto": "https",
      });
      return entered.response.headers.getSetCookie()[0] ?? "";
    });
    expect(yield* cookieFrom("127.0.0.1")).toContain("; Secure;");
    expect(yield* cookieFrom(lanAddress)).not.toContain("Secure");
  }),
);

it.effect("injects into compressed HTML and lets the script past a nonce-only policy", () =>
  Effect.gen(function* () {
    const html = "<html><head><title>Z</title></head><body>zipped</body></html>";
    const app = yield* upstream((_request, response) => {
      response.setHeader("content-type", "text/html");
      response.setHeader("content-encoding", "gzip");
      response.setHeader(
        "content-security-policy",
        "script-src 'nonce-app'; frame-ancestors 'none'",
      );
      response.end(NodeZlib.gzipSync(html));
    });
    const { service, operator } = yield* startService();
    const entered = yield* enter(service, operator, app.port);
    const page = yield* entered.get("/");
    const body = yield* Effect.promise(() => page.text());
    const nonce = /nonce="([^"]+)"/u.exec(body)?.[1];
    expect(body).toBe(
      `<html><head><script src="/__t3/bootstrap.js" nonce="${nonce}"></script><title>Z</title></head><body>zipped</body></html>`,
    );
    expect(page.headers.get("content-security-policy")).toBe(
      `script-src 'nonce-app' 'nonce-${nonce}', frame-ancestors ${PAGE_ORIGIN}`,
    );
  }),
);

it.effect("serves a bootstrap script that reports only to the framing T3 page", () =>
  Effect.gen(function* () {
    const app = yield* upstream((_request, response) => response.end());
    const { service, operator } = yield* startService();
    const entered = yield* enter(service, operator, app.port);
    const script = yield* entered.get("/__t3/bootstrap.js");
    const source = yield* Effect.promise(() => script.text());
    expect(script.status).toBe(200);
    expect(source).toContain(`const PARENT_ORIGIN = "${PAGE_ORIGIN}";`);
    expect(source).toContain(`const APP_ORIGIN = "http://localhost:${app.port}";`);
    expect(source).not.toMatch(/postMessage\([^)]*"\*"/u);
  }),
);

it.live(
  "renders the proxied page in a real browser's iframe, connects its HMR socket, and reports its location",
  () =>
    Effect.gen(function* () {
      const sockets = new NodeWS.WebSocketServer({ noServer: true });
      const app = yield* upstream(
        (request, response) => {
          response.setHeader("content-type", "text/html");
          response.setHeader("x-frame-options", "DENY");
          response.end(
            `<!doctype html><html><head><title>Page ${request.url}</title></head><body><h1>Rendered ${request.url}</h1><p id="hmr"></p><script>
              const hmr = new WebSocket(location.origin.replace("http", "ws") + "/hmr");
              hmr.onopen = () => hmr.send("ping");
              hmr.onmessage = (event) => { document.getElementById("hmr").textContent = event.data; };
            </script></body></html>`,
          );
        },
        (request, socket, head) =>
          sockets.handleUpgrade(request, socket, head, (client) =>
            client.on("message", (data) => client.send(`echo:${String(data)}`)),
          ),
      );
      const { service, operator } = yield* startService();
      // The T3 page: same machine, another port, so it is another origin of the same site.
      let frameSrc = "";
      const t3Page = yield* upstream((_request, response) => {
        response.setHeader("content-type", "text/html");
        response.end(`<!doctype html><iframe src="${frameSrc}"></iframe><script>
          window.received = [];
          addEventListener("message", (event) => window.received.push(event.data));
        </script>`);
      });
      const pageOrigin = `http://localhost:${t3Page.port}`;
      const opened = yield* service.open({
        port: app.port,
        baseUrl: pageOrigin,
        session: operator,
      });
      if (opened._tag !== "available") return yield* Effect.die("unavailable");
      const enterUrl = new URL(PREVIEW_DIRECT_ENTER_PATH, opened.origin);
      enterUrl.searchParams.set("ticket", Redacted.value(opened.ticket));
      enterUrl.searchParams.set("to", "/dashboard?tab=1");
      enterUrl.searchParams.set("parent", pageOrigin);
      frameSrc = enterUrl.href;

      const browser = yield* Effect.acquireRelease(
        Effect.promise(() => chromium.launch({ headless: true })),
        (browser) => Effect.promise(() => browser.close()),
      );
      const page = yield* Effect.promise(() => browser.newPage());
      yield* Effect.promise(() => page.goto(`${pageOrigin}/`));
      const heading = page.frameLocator("iframe").locator("h1");
      expect(yield* Effect.promise(() => heading.textContent())).toBe("Rendered /dashboard?tab=1");
      const hmrReply = page.frameLocator("iframe").locator("#hmr", { hasText: "echo:" });
      expect(yield* Effect.promise(() => hmrReply.textContent())).toBe("echo:ping");
      const appUrl = `http://localhost:${app.port}`;
      const reportOf = (path: string) =>
        Effect.promise(() =>
          page.waitForFunction(
            `window.received.find((message) => message.url === ${JSON.stringify(appUrl + path)})`,
          ),
        ).pipe(Effect.flatMap((handle) => Effect.promise(() => handle.jsonValue())));
      expect(yield* reportOf("/dashboard?tab=1")).toEqual({
        type: "t3-preview:location",
        url: `${appUrl}/dashboard?tab=1`,
        title: "Page /dashboard?tab=1",
        canGoBack: expect.any(Boolean),
        canGoForward: expect.any(Boolean),
      });
      yield* Effect.promise(() =>
        page.evaluate(
          `document.querySelector("iframe").contentWindow.postMessage(${JSON.stringify({
            type: "t3-preview:navigate",
            url: `${appUrl}/other`,
          })}, "*")`,
        ),
      );
      expect(yield* reportOf("/other")).toMatchObject({ title: "Page /other" });
    }),
);

it.live("keeps the app's absolute URLs to its own origin inside the listener", () =>
  Effect.gen(function* () {
    let appUrl = "";
    // Like NextAuth: ask the API at the app's absolute URL, then send the page there.
    const app = yield* upstream((request, response) => {
      if (request.url === "/api/me") return void response.end("signed-in");
      response.setHeader("content-type", "text/html");
      response.setHeader("x-frame-options", "DENY");
      response.end(
        `<!doctype html><html><head><title>Page ${request.url}</title></head><body><h1>Rendered ${request.url}</h1>${
          request.url === "/login"
            ? `<script>
              fetch(${JSON.stringify(`${appUrl}/api/me`)})
                .then((response) => response.text(), () => "fetch-failed")
                .then((me) => { location.href = ${JSON.stringify(`${appUrl}/after-login?me=`)} + me; });
            </script>`
            : ""
        }</body></html>`,
      );
    });
    appUrl = `http://localhost:${app.port}`;
    const { service, operator } = yield* startService();
    let frameSrc = "";
    const t3Page = yield* upstream((_request, response) => {
      response.setHeader("content-type", "text/html");
      response.end(`<!doctype html><iframe src="${frameSrc}"></iframe><script>
          window.received = [];
          addEventListener("message", (event) => window.received.push(event.data));
        </script>`);
    });
    const pageOrigin = `http://localhost:${t3Page.port}`;
    const opened = yield* service.open({ port: app.port, baseUrl: pageOrigin, session: operator });
    if (opened._tag !== "available") return yield* Effect.die("unavailable");
    const enterUrl = new URL(PREVIEW_DIRECT_ENTER_PATH, opened.origin);
    enterUrl.searchParams.set("ticket", Redacted.value(opened.ticket));
    enterUrl.searchParams.set("to", "/login");
    enterUrl.searchParams.set("parent", pageOrigin);
    frameSrc = enterUrl.href;

    const browser = yield* Effect.acquireRelease(
      Effect.promise(() => chromium.launch({ headless: true })),
      (browser) => Effect.promise(() => browser.close()),
    );
    const page = yield* Effect.promise(() => browser.newPage());
    yield* Effect.promise(() => page.goto(`${pageOrigin}/`));
    const report = yield* Effect.promise(() =>
      page.waitForFunction(
        `window.received.find((message) => message.url.includes("/after-login"))`,
        undefined,
        { timeout: 10_000 },
      ),
    ).pipe(Effect.flatMap((handle) => Effect.promise(() => handle.jsonValue())));
    expect(report).toMatchObject({ url: `${appUrl}/after-login?me=signed-in` });
    const frame = page.frames().find((candidate) => candidate !== page.mainFrame())!;
    expect(new URL(frame.url()).origin).toBe(opened.origin);
    expect(yield* Effect.promise(() => frame.locator("h1").textContent())).toBe(
      "Rendered /after-login?me=signed-in",
    );
  }),
);

it.live("picks an element in the framed page for the T3 page only, with the app's own URL", () =>
  Effect.gen(function* () {
    const app = yield* upstream((_request, response) => {
      response.setHeader("content-type", "text/html");
      response.setHeader("x-frame-options", "DENY");
      response.end(`<!doctype html><html><head><title>Pricing</title></head><body>
<main><section class="pricing"><div class="card" style="padding:24px">
  <h3>Pro plan</h3><button id="choose">Choose</button>
</div></section></main>
<script>window.pageClicks = 0; addEventListener("click", () => window.pageClicks++);</script>
</body></html>`);
    });
    const { service, operator } = yield* startService();
    let frameSrc = "";
    let pageOrigin = "";
    // Serves the T3 page at / and, on the other loopback name, a foreign page beside it.
    const t3Page = yield* upstream((request, response) => {
      response.setHeader("content-type", "text/html");
      if (request.url === "/foreign") {
        response.end(`<!doctype html><script>
            parent.frames[0].postMessage({ type: "t3-preview:pick-start" }, "*");
          </script>`);
        return;
      }
      response.end(`<!doctype html><body style="margin:0">
          <iframe src="${frameSrc}" style="border:0;width:800px;height:600px;display:block"></iframe>
          <iframe id="foreign"></iframe><script>
          window.received = [];
          addEventListener("message", (event) => window.received.push(event.data));
        </script>`);
    });
    pageOrigin = `http://localhost:${t3Page.port}`;
    const opened = yield* service.open({ port: app.port, baseUrl: pageOrigin, session: operator });
    if (opened._tag !== "available") return yield* Effect.die("unavailable");
    const enterUrl = new URL(PREVIEW_DIRECT_ENTER_PATH, opened.origin);
    enterUrl.searchParams.set("ticket", Redacted.value(opened.ticket));
    enterUrl.searchParams.set("to", "/pricing?plan=pro");
    enterUrl.searchParams.set("parent", pageOrigin);
    frameSrc = enterUrl.href;

    const browser = yield* Effect.acquireRelease(
      Effect.promise(() => chromium.launch({ headless: true })),
      (browser) => Effect.promise(() => browser.close()),
    );
    const page = yield* Effect.promise(() => browser.newPage());
    yield* Effect.promise(() => page.goto(`${pageOrigin}/`));
    const preview = page.frameLocator("iframe").first();
    const card = preview.locator("div.card");
    yield* Effect.promise(() => card.waitFor());
    const frame = page.frames().find((candidate) => candidate.url().startsWith(opened.origin))!;
    const pickUi = preview.locator("[data-t3-element-pick-ui]");
    const send = (message: unknown) =>
      Effect.promise(() =>
        page.evaluate(
          `document.querySelector("iframe").contentWindow.postMessage(${JSON.stringify(message)}, "*")`,
        ),
      );
    const nextMessage = (type: string) =>
      Effect.promise(() =>
        page.waitForFunction(
          `window.received.find((message) => message.type === ${JSON.stringify(type)})`,
        ),
      ).pipe(Effect.flatMap((handle) => Effect.promise(() => handle.jsonValue())));

    // A frame on another origin asks first; the page logs it, and no picker appears.
    yield* Effect.promise(() =>
      frame.evaluate(
        `window.seen = []; addEventListener("message", (event) => window.seen.push(event.origin));`,
      ),
    );
    const foreignOrigin = `http://127.0.0.1:${t3Page.port}`;
    yield* Effect.promise(() =>
      page.evaluate(
        `document.getElementById("foreign").src = ${JSON.stringify(`${foreignOrigin}/foreign`)}`,
      ),
    );
    yield* Effect.promise(() =>
      frame.waitForFunction(`window.seen.includes(${JSON.stringify(foreignOrigin)})`),
    );
    expect(yield* Effect.promise(() => pickUi.count())).toBe(0);

    yield* send({ type: "t3-preview:pick-start" });
    yield* Effect.promise(() => pickUi.first().waitFor({ state: "attached" }));
    const box = (yield* Effect.promise(() => card.boundingBox()))!;
    yield* Effect.promise(() => page.mouse.move(box.x + 4, box.y + 4));
    yield* Effect.promise(() => page.mouse.click(box.x + 4, box.y + 4));
    const picked = yield* nextMessage("t3-preview:pick");
    const rect = yield* Effect.promise(() =>
      frame.evaluate(`(() => {
          const { x, y, width, height } = document.querySelector("div.card").getBoundingClientRect();
          return { x, y, width, height };
        })()`),
    );
    expect(picked).toEqual({
      type: "t3-preview:pick",
      result: {
        pageUrl: `http://localhost:${app.port}/pricing?plan=pro`,
        pageTitle: "Pricing",
        tagName: "div",
        label: "div.card",
        location: "main > section.pricing > div.card",
        selector: "div.card",
        text: "Pro plan Choose",
        html: `<div class="card" style="padding:24px">\n  <h3>Pro plan</h3>\n  <button id="choose">Choose</button>\n</div>`,
        rect,
        viewport: { width: 800, height: 600 },
        theme: "light",
        components: [],
        source: null,
      },
    });
    expect(yield* Effect.promise(() => frame.evaluate("window.pageClicks"))).toBe(0);
    expect(yield* Effect.promise(() => pickUi.count())).toBe(0);

    // Escape inside the frame ends the next pick, and the T3 page hears it. The picker swallows
    // presses, so a click never focuses the frame; the T3 page focuses it, as it does the video.
    yield* send({ type: "t3-preview:pick-start" });
    yield* Effect.promise(() => pickUi.first().waitFor({ state: "attached" }));
    yield* Effect.promise(() => page.evaluate(`document.querySelector("iframe").focus()`));
    yield* Effect.promise(() => page.keyboard.press("Escape"));
    expect(yield* nextMessage("t3-preview:pick-cancelled")).toEqual({
      type: "t3-preview:pick-cancelled",
    });
    expect(yield* Effect.promise(() => pickUi.count())).toBe(0);

    // Enter picks the highlighted element, here the card ArrowUp reached from its heading.
    yield* Effect.promise(() =>
      frame.evaluate(
        `window.pageKeys = []; addEventListener("keydown", (event) => window.pageKeys.push(event.key)); addEventListener("keyup", (event) => window.pageKeys.push("up:" + event.key));`,
      ),
    );
    yield* send({ type: "t3-preview:pick-start" });
    yield* Effect.promise(() => pickUi.first().waitFor({ state: "attached" }));
    const heading = (yield* Effect.promise(() => preview.locator("h3").boundingBox()))!;
    yield* Effect.promise(() => page.mouse.move(heading.x + 2, heading.y + 2));
    yield* Effect.promise(() => page.evaluate(`document.querySelector("iframe").focus()`));
    yield* Effect.promise(() => page.keyboard.press("ArrowUp"));
    yield* Effect.promise(() => page.keyboard.press("Enter"));
    yield* Effect.promise(() =>
      page.waitForFunction(
        `window.received.filter((message) => message.type === "t3-preview:pick").length === 2`,
      ),
    );
    const entered = yield* Effect.promise(() =>
      page.evaluate(`window.received.filter((message) => message.type === "t3-preview:pick")[1]`),
    );
    expect((entered as { result: { label: string } }).result.label).toBe("div.card");
    expect(yield* Effect.promise(() => frame.evaluate("window.pageKeys"))).toEqual([]);
    expect(yield* Effect.promise(() => pickUi.count())).toBe(0);

    // The T3 page can disarm a pick it started.
    yield* send({ type: "t3-preview:pick-start" });
    yield* Effect.promise(() => pickUi.first().waitFor({ state: "attached" }));
    yield* send({ type: "t3-preview:pick-cancel" });
    yield* Effect.promise(() => pickUi.first().waitFor({ state: "detached" }));
  }),
);

it.live("gives identical list cards their own selectors, so the server tab crops the second", () =>
  Effect.gen(function* () {
    const app = yield* upstream((_request, response) => {
      response.setHeader("content-type", "text/html");
      response.setHeader("x-frame-options", "DENY");
      response.end(`<!doctype html><html><head><title>List</title>
<style>li { height: 80px; margin: 8px; } li:nth-child(1) { background: #00f } li:nth-child(2) { background: #f00 }</style>
</head><body style="margin:0"><main><ul class="list" style="margin:0;padding:0;list-style:none">
  <li class="card">Item</li>
  <li class="card">Item</li>
</ul></main></body></html>`);
    });
    const { service, operator } = yield* startService();
    let frameSrc = "";
    const t3Page = yield* upstream((_request, response) => {
      response.setHeader("content-type", "text/html");
      response.end(`<!doctype html><body style="margin:0">
          <iframe src="${frameSrc}" style="border:0;width:800px;height:600px;display:block"></iframe>
          <script>
          window.received = [];
          addEventListener("message", (event) => window.received.push(event.data));
        </script>`);
    });
    const pageOrigin = `http://localhost:${t3Page.port}`;
    const opened = yield* service.open({ port: app.port, baseUrl: pageOrigin, session: operator });
    if (opened._tag !== "available") return yield* Effect.die("unavailable");
    const enterUrl = new URL(PREVIEW_DIRECT_ENTER_PATH, opened.origin);
    enterUrl.searchParams.set("ticket", Redacted.value(opened.ticket));
    enterUrl.searchParams.set("to", "/list");
    enterUrl.searchParams.set("parent", pageOrigin);
    frameSrc = enterUrl.href;

    const browser = yield* Effect.acquireRelease(
      Effect.promise(() => chromium.launch({ headless: true })),
      (browser) => Effect.promise(() => browser.close()),
    );
    const page = yield* Effect.promise(() => browser.newPage());
    yield* Effect.promise(() => page.goto(`${pageOrigin}/`));
    const cards = page.frameLocator("iframe").first().locator("li.card");
    yield* Effect.promise(() => cards.nth(1).waitFor());
    const pickCard = Effect.fn(function* (index: number) {
      const before = (yield* Effect.promise(() =>
        page.evaluate(`window.received.filter((m) => m.type === "t3-preview:pick").length`),
      )) as number;
      yield* Effect.promise(() =>
        page.evaluate(
          `document.querySelector("iframe").contentWindow.postMessage({ type: "t3-preview:pick-start" }, "*")`,
        ),
      );
      yield* Effect.promise(() =>
        page
          .frameLocator("iframe")
          .first()
          .locator("[data-t3-element-pick-ui]")
          .first()
          .waitFor({ state: "attached" }),
      );
      const box = (yield* Effect.promise(() => cards.nth(index).boundingBox()))!;
      yield* Effect.promise(() => page.mouse.move(box.x + 4, box.y + 4));
      yield* Effect.promise(() => page.mouse.click(box.x + 4, box.y + 4));
      const handle = yield* Effect.promise(() =>
        page.waitForFunction(
          `window.received.filter((m) => m.type === "t3-preview:pick")[${before}]`,
        ),
      );
      return (
        (yield* Effect.promise(() => handle.jsonValue())) as {
          result: { location: string; html: string; selector: string };
        }
      ).result;
    });

    const first = yield* pickCard(0);
    const second = yield* pickCard(1);
    // The trail and HTML cannot tell the cards apart; the selector can.
    expect(second.location).toBe(first.location);
    expect(second.html).toBe(first.html);
    expect(first.selector).toBe("li.card:nth-of-type(1)");
    expect(second.selector).toBe("li.card:nth-of-type(2)");

    // The server tab shows the same page without the frame's bootstrap; the selector finds the
    // second card there, which the trail cannot.
    const tab = yield* Effect.promise(() => browser.newPage());
    yield* Effect.promise(() => tab.goto(`http://127.0.0.1:${app.port}/list`));
    const cdp = yield* Effect.promise(() => tab.context().newCDPSession(tab));
    const element = { tagName: "li", text: "Item" };
    expect(
      yield* Effect.promise(() => captureElement(cdp, { ...element, selector: second.location })),
    ).toBe(null);
    const png = yield* Effect.promise(() =>
      captureElement(cdp, { ...element, selector: second.selector }),
    );
    expect(png).not.toBe(null);
    const center = yield* Effect.promise(() =>
      tab.evaluate(`(async () => {
        const image = new Image();
        image.src = "data:image/png;base64,${png}";
        await image.decode();
        const canvas = new OffscreenCanvas(image.width, image.height);
        const draw = canvas.getContext("2d");
        draw.drawImage(image, 0, 0);
        return [...draw.getImageData(image.width / 2, image.height / 2, 1, 1).data.slice(0, 3)];
      })()`),
    );
    expect(center).toEqual([255, 0, 0]);
  }),
);

it.live("names the React components and source line of a pick in a development build", () =>
  Effect.gen(function* () {
    const fixture = yield* Effect.acquireRelease(
      Effect.promise(() => buildReactPageFixture("development")),
      (built) => Effect.promise(() => removeReactPageFixture(built)),
    );
    const app = yield* upstream((request, response) => {
      if (request.url === "/app.js") {
        response.setHeader("content-type", "text/javascript");
        response.end(fixture.script);
      } else if (request.url === "/app.js.map") {
        response.setHeader("content-type", "application/json");
        response.end(fixture.sourceMap);
      } else {
        response.setHeader("content-type", "text/html");
        response.end(reactPageHtml(fixture.mode));
      }
    });
    const { service, operator } = yield* startService();
    let frameSrc = "";
    const t3Page = yield* upstream((_request, response) => {
      response.setHeader("content-type", "text/html");
      response.end(`<!doctype html><body style="margin:0">
          <iframe src="${frameSrc}" style="border:0;width:800px;height:600px;display:block"></iframe>
          <script>
          window.received = [];
          addEventListener("message", (event) => window.received.push(event.data));
        </script>`);
    });
    const pageOrigin = `http://localhost:${t3Page.port}`;
    const opened = yield* service.open({ port: app.port, baseUrl: pageOrigin, session: operator });
    if (opened._tag !== "available") return yield* Effect.die("unavailable");
    const enterUrl = new URL(PREVIEW_DIRECT_ENTER_PATH, opened.origin);
    enterUrl.searchParams.set("ticket", Redacted.value(opened.ticket));
    enterUrl.searchParams.set("to", "/tracker");
    enterUrl.searchParams.set("parent", pageOrigin);
    frameSrc = enterUrl.href;

    const browser = yield* Effect.acquireRelease(
      Effect.promise(() => chromium.launch({ headless: true })),
      (browser) => Effect.promise(() => browser.close()),
    );
    const page = yield* Effect.promise(() => browser.newPage());
    yield* Effect.promise(() => page.goto(`${pageOrigin}/`));
    const preview = page.frameLocator("iframe").first();
    const tile = preview.locator("div.border").first();
    yield* Effect.promise(() => tile.waitFor());
    yield* Effect.promise(() =>
      page.evaluate(
        `document.querySelector("iframe").contentWindow.postMessage({ type: "t3-preview:pick-start" }, "*")`,
      ),
    );
    yield* Effect.promise(() =>
      preview.locator("[data-t3-element-pick-ui]").first().waitFor({ state: "attached" }),
    );
    const box = (yield* Effect.promise(() => tile.boundingBox()))!;
    yield* Effect.promise(() => page.mouse.move(box.x + 2, box.y + 2));
    yield* Effect.promise(() => page.mouse.click(box.x + 2, box.y + 2));
    const handle = yield* Effect.promise(() =>
      page.waitForFunction(`window.received.find((m) => m.type === "t3-preview:pick")`),
    );
    const { result } = (yield* Effect.promise(() => handle.jsonValue())) as {
      result: Record<string, unknown>;
    };

    expect(result).toMatchObject({
      label: "div.border.transition-colors",
      selector: "section.tiles > div:nth-of-type(1)",
      theme: "dark",
      components: ["ClosedVolumeTile", "TileGrid", "TrackerPage"],
      source: {
        file: `${fixture.root}/app/tracker/Tile.tsx`,
        line: TILE_DIV_LINE,
        column: TILE_DIV_COLUMN,
      },
    });
  }),
);
