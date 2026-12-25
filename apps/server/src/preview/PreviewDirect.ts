// Opens one pass-through listener per previewed loopback port, so web clients can frame the real
// page on its own origin instead of watching the server tab's video. See previewDirectListener.ts.
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { allowsPreviewTunnel } from "@t3tools/contracts/managedPolicy";
import {
  PreviewDirectError,
  type PreviewDirectOpenInput,
  type PreviewDirectOpenResult,
} from "@t3tools/contracts/preview";
import {
  disableTailscaleServe,
  ensureTailscaleServe,
  readTailscaleServeRootHolders,
  readTailscaleStatus,
  type TailscaleServeRootHolder,
} from "@t3tools/tailscale";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as EnvironmentAuthPolicy from "../auth/EnvironmentAuthPolicy.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { startPreviewListener, type PreviewListener } from "./previewDirectListener.ts";

const TICKET_TTL = Duration.minutes(1);
const COOKIE_TTL = Duration.hours(12);
const IDLE_TIMEOUT = Duration.minutes(10);

/** Publishes a listener port on this machine's Tailscale name; injected so tests never run it. */
export interface PreviewDirectTailscale {
  /** This machine's MagicDNS name, or null when Tailscale is absent or unreadable. */
  readonly magicDnsName: Effect.Effect<string | null>;
  /** What answers at the root of https `port`, or undefined when Serve's status is unreadable. */
  readonly rootHolders: (
    port: number,
    target: { readonly host: string; readonly port: number },
  ) => Effect.Effect<ReadonlyArray<TailscaleServeRootHolder> | undefined>;
  /** `tailscale serve --bg --https=<port> http://<host>:<port>`; false when Tailscale refused. */
  readonly serve: (port: number, targetHost: string) => Effect.Effect<boolean>;
  /** Removes exactly the route `serve` added for `port`. */
  readonly unserve: (port: number) => Effect.Effect<void>;
}

export interface PreviewDirectOptions {
  /** The address the main server binds; listeners bind the same one. */
  readonly bindHost: string | undefined;
  readonly serverPort: number;
  /** Managed policy allows clients from other machines, so publishing may happen. */
  readonly remoteClientsAllowed: boolean;
  readonly tailscale: PreviewDirectTailscale;
  /**
   * The Tailscale ports this server published, so a restart after a crash removes the routes it
   * left behind and no others.
   */
  readonly publishedRoutesPath: string;
  readonly reservedCookieNames?: ReadonlyArray<string>;
  readonly idleTimeout?: Duration.Duration;
}

export class PreviewDirect extends Context.Service<
  PreviewDirect,
  {
    readonly open: (
      input: PreviewDirectOpenInput & { readonly session: { readonly sessionId: AuthSessionId } },
    ) => Effect.Effect<PreviewDirectOpenResult, PreviewDirectError>;
    readonly close: (input: { readonly port: number }) => Effect.Effect<void>;
  }
>()("t3/preview/PreviewDirect") {}

interface Entry {
  readonly listener: PreviewListener;
  published: boolean;
}

const PublishedPorts = Schema.fromJsonString(Schema.Array(Schema.Int));
const encodePublishedPorts = Schema.encodeEffect(PublishedPorts);
const decodePublishedPorts = Schema.decodeUnknownEffect(PublishedPorts);

const isWildcardHost = (host: string | undefined) =>
  host === undefined || host === "" || host === "0.0.0.0" || host === "::";

const makeWith = Effect.fn("PreviewDirect.make")(function* (options: PreviewDirectOptions) {
  const fs = yield* FileSystem.FileSystem;
  const sessions = yield* SessionStore.SessionStore;
  const serverSettings = yield* ServerSettingsService;
  const managedPolicy = serverSettings.managedPolicy;
  const context = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(context);
  const runFork = Effect.runForkWith(context);
  const lock = yield* Semaphore.make(1);
  const entries = new Map<number, Entry>();
  const idleTimeoutMs = Duration.toMillis(options.idleTimeout ?? IDLE_TIMEOUT);
  const dialHost = isWildcardHost(options.bindHost) ? "127.0.0.1" : options.bindHost!;
  const serveTarget = dialHost.includes(":") ? `[${dialHost}]` : dialHost;

  // Shares the preview tunnel's switch: both are "let clients reach my loopback ports".
  const allowedBy = (settings: { readonly enablePreviewTunnel: boolean }) =>
    allowsPreviewTunnel({ settings, managedPolicy });
  const enabled = serverSettings.getSettings.pipe(
    Effect.map(allowedBy),
    Effect.orElseSucceed(() => false),
  );

  // Enter tickets this service issued and nobody has spent yet, with their expiry.
  const unspentTickets = new Map<string, number>();

  /** A token of `audience` whose session may still operate terminals. */
  const verifyPreviewToken = (token: string, audience: "preview" | "preview-cookie") =>
    sessions.verifyWebSocketToken(token).pipe(
      Effect.map((session) =>
        session.audience === audience && session.scopes.includes(AuthTerminalOperateScope)
          ? {
              sessionId: session.sessionId,
              ...(session.proofKeyThumbprint
                ? { proofKeyThumbprint: session.proofKeyThumbprint }
                : {}),
            }
          : undefined,
      ),
      Effect.orElseSucceed(() => undefined),
    );

  const spendTicket = (ticket: string) =>
    Effect.suspend(() =>
      unspentTickets.delete(ticket) ? verifyPreviewToken(ticket, "preview") : Effect.undefined,
    );

  // T3 never touches a Tailscale route it did not create: it publishes only on a free port and
  // removes only a route that still proxies to the listener it published.
  const published = new Set<number>();
  const savePublished = Effect.suspend(() =>
    encodePublishedPorts([...published]).pipe(
      Effect.flatMap((text) => fs.writeFileString(options.publishedRoutesPath, text)),
    ),
  ).pipe(
    Effect.as(true),
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not record the preview routes on Tailscale", { cause }).pipe(
        Effect.as(false),
      ),
    ),
  );
  const holdersOf = (listenerPort: number) =>
    options.tailscale.rootHolders(listenerPort, { host: dialHost, port: listenerPort });
  const unserveIfOurs = Effect.fnUntraced(function* (listenerPort: number) {
    const holders = yield* holdersOf(listenerPort);
    if (holders === undefined) return false;
    if (holders.length > 0 && holders.every((holder) => holder.ours)) {
      yield* options.tailscale.unserve(listenerPort);
    }
    return true;
  });
  const publish = Effect.fnUntraced(function* (listenerPort: number) {
    const holders = yield* holdersOf(listenerPort);
    if (holders === undefined || holders.length > 0) return false;
    // Recorded first, so a crash during `serve` still leaves the route for the next start to find.
    published.add(listenerPort);
    if ((yield* savePublished) && (yield* options.tailscale.serve(listenerPort, serveTarget))) {
      return true;
    }
    published.delete(listenerPort);
    yield* savePublished;
    return false;
  });

  const closeEntry = Effect.fnUntraced(function* (port: number) {
    const entry = entries.get(port);
    if (!entry) return;
    entries.delete(port);
    yield* Effect.promise(() => entry.listener.close());
    if (!entry.published) return;
    yield* unserveIfOurs(entry.listener.port);
    published.delete(entry.listener.port);
    yield* savePublished;
  });

  const close: PreviewDirect["Service"]["close"] = Effect.fn("PreviewDirect.close")(function* ({
    port,
  }) {
    yield* Effect.annotateCurrentSpan({ port });
    yield* lock.withPermits(1)(closeEntry(port));
  });

  const closeAll = lock.withPermits(1)(
    Effect.suspend(() => Effect.forEach([...entries.keys()], closeEntry, { discard: true })),
  );

  const listen = (port: number) =>
    Effect.tryPromise({
      try: () => {
        let listener: PreviewListener | undefined;
        return startPreviewListener({
          bindHost: isWildcardHost(options.bindHost) ? undefined : options.bindHost,
          targetPort: port,
          secure: () => entries.get(port)?.published ?? false,
          reservedCookieNames: [
            sessions.cookieName,
            ...(sessions.legacyCookieName ? [sessions.legacyCookieName] : []),
            ...(options.reservedCookieNames ?? []),
          ],
          enter: (ticket) =>
            runPromise(
              spendTicket(ticket).pipe(
                Effect.flatMap((session) =>
                  session
                    ? sessions
                        .issueWebSocketToken(session.sessionId, {
                          audience: "preview-cookie",
                          ttl: COOKIE_TTL,
                        })
                        .pipe(
                          Effect.map((issued) => ({
                            token: issued.token,
                            maxAgeSeconds: Math.floor(Duration.toSeconds(COOKIE_TTL)),
                          })),
                          Effect.orElseSucceed(() => undefined),
                        )
                    : Effect.undefined,
                ),
              ),
            ),
          verify: (token) => runPromise(verifyPreviewToken(token, "preview-cookie")),
          watchInvalidation: (session, onInvalid) => {
            const fiber = runFork(
              sessions
                .awaitInvalidation(session.sessionId as AuthSessionId, session.proofKeyThumbprint)
                .pipe(Effect.ignore, Effect.andThen(Effect.sync(onInvalid))),
            );
            return () => void runFork(Fiber.interrupt(fiber));
          },
          idleTimeoutMs,
          onIdle: () => {
            if (listener && entries.get(port)?.listener === listener) runFork(close({ port }));
          },
        }).then((started) => {
          listener = started;
          return started;
        });
      },
      catch: (cause) => new PreviewDirectError({ reason: "listen-failed", port, cause }),
    });

  const open: PreviewDirect["Service"]["open"] = Effect.fn("PreviewDirect.open")(function* ({
    port,
    baseUrl,
    session,
  }) {
    yield* Effect.annotateCurrentSpan({ port });
    if (!(yield* enabled)) return { _tag: "unavailable", reason: "disabled" } as const;
    const base = URL.parse(baseUrl);
    if (!base || (base.protocol !== "http:" && base.protocol !== "https:")) {
      return { _tag: "unavailable", reason: "invalid-base-url" } as const;
    }
    const https = base.protocol === "https:";
    if (https) {
      // Tailscale serves only this machine's own name; any other https host (T3 Connect) can't
      // reach a new port, so the client keeps the video view.
      const magicDnsName = yield* options.tailscale.magicDnsName;
      const isThisMachine =
        magicDnsName !== null && base.hostname.toLowerCase() === magicDnsName.toLowerCase();
      if (!options.remoteClientsAllowed || !isThisMachine) {
        return { _tag: "unavailable", reason: "https-not-published" } as const;
      }
    }
    const listenerPort = yield* lock.withPermits(1)(
      Effect.gen(function* () {
        // A listener in front of this server or of another listener would loop or bypass auth.
        const ownPorts = new Set([
          options.serverPort,
          ...[...entries.values()].map((entry) => entry.listener.port),
        ]);
        if (ownPorts.has(port)) {
          return yield* new PreviewDirectError({ reason: "port-refused", port });
        }
        let entry = entries.get(port);
        if (!entry) {
          entry = { listener: yield* listen(port), published: false };
          entries.set(port, entry);
        }
        if (https && !entry.published) {
          if (!(yield* publish(entry.listener.port))) return undefined;
          entry.published = true;
        }
        return entry.listener.port;
      }),
    );
    if (listenerPort === undefined) {
      return { _tag: "unavailable", reason: "publish-failed" } as const;
    }
    const issued = yield* sessions
      .issueWebSocketToken(session.sessionId, { audience: "preview", ttl: TICKET_TTL })
      .pipe(Effect.orDie);
    const now = yield* Clock.currentTimeMillis;
    for (const [unspent, expiresAt] of unspentTickets) {
      if (expiresAt <= now) unspentTickets.delete(unspent);
    }
    unspentTickets.set(issued.token, issued.expiresAt.epochMilliseconds);
    base.port = String(listenerPort);
    return {
      _tag: "available",
      origin: base.origin,
      listenerPort,
      ticket: Redacted.make(issued.token),
      expiresAt: DateTime.toUtc(issued.expiresAt),
    } as const;
  });

  // Routes a crashed run left behind; a port whose status cannot be read waits for the next start.
  const leftBehind = yield* fs.readFileString(options.publishedRoutesPath).pipe(
    Effect.flatMap(decodePublishedPorts),
    Effect.orElseSucceed((): ReadonlyArray<number> => []),
  );
  if (leftBehind.length > 0) {
    for (const port of leftBehind) {
      if (!(yield* unserveIfOurs(port))) published.add(port);
    }
    yield* savePublished;
  }

  yield* Effect.addFinalizer(() => closeAll);
  yield* serverSettings.subscribeChanges.pipe(
    Effect.flatMap((changes) =>
      changes.pipe(
        Stream.filter((settings) => !allowedBy(settings)),
        Stream.runForEach(() => closeAll),
      ),
    ),
    Effect.forkScoped,
  );

  return PreviewDirect.of({ open, close });
});

export const layerWith = (options: PreviewDirectOptions) =>
  Layer.effect(PreviewDirect, makeWith(options));

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const policy = yield* ManagedPolicy.ManagedPolicy;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const path = yield* Path.Path;
    // The same address the main server binds; the main server would not have started otherwise.
    const bindHost = yield* ManagedLimits.checkServerReachability(policy, {
      authPolicy: EnvironmentAuthPolicy.resolveServerAuthPolicy(config),
      host: config.host,
      tailscaleServeEnabled: config.tailscaleServeEnabled,
      privateNetworkOnly: config.privateNetworkOnly,
    }).pipe(Effect.orElseSucceed(() => "127.0.0.1"));
    const withSpawner = Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner);
    return layerWith({
      bindHost,
      serverPort: config.port,
      remoteClientsAllowed: ManagedLimits.allowsRemoteClients(policy),
      publishedRoutesPath: path.join(config.stateDir, "preview-direct-routes.json"),
      tailscale: {
        magicDnsName: readTailscaleStatus.pipe(
          Effect.map((status) => status.magicDnsName),
          Effect.orElseSucceed(() => null),
          withSpawner,
        ),
        rootHolders: (port, target) =>
          readTailscaleServeRootHolders(port, target).pipe(
            Effect.orElseSucceed(() => undefined),
            withSpawner,
          ),
        serve: (port, targetHost) =>
          ensureTailscaleServe({
            localPort: port,
            servePort: port,
            localHost: targetHost,
            allowSudo: true,
          }).pipe(
            Effect.as(true),
            // Tailscale errors carry only labelled diagnostics, never raw stderr.
            Effect.catchCause((cause) =>
              Effect.logWarning("Tailscale Serve could not publish a preview listener", {
                cause,
              }).pipe(Effect.as(false)),
            ),
            withSpawner,
          ),
        unserve: (port) =>
          disableTailscaleServe({ servePort: port, mount: "/", allowSudo: true }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Tailscale Serve kept a closed preview listener's route", {
                cause,
              }),
            ),
            withSpawner,
          ),
      },
    });
  }),
);
