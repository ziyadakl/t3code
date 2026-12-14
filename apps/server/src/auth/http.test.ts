// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect has no generateKeyPairSync or sign.
import * as NodeCrypto from "node:crypto";
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthTokenExchangeGrantType,
  AuthEnvironmentBootstrapTokenType,
  AuthAccessTokenType,
  AuthSessionId,
  AuthStandardClientScopes,
  EnvironmentHttpApi,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as Etag from "effect/http/Etag";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import { makeDpopKey } from "./dpop.testkit.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as AuthHttp from "./http.ts";
import * as TrustedDevices from "./TrustedDevices.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";

const DEV_TOKEN = "reusable-dev-auth-token-that-is-long-enough";
class AuthTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.auth) {}

const layerConfig = Layer.effect(
  ServerConfig.ServerConfig,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return {
      ...config,
      mode: "web",
      devUrl: new URL("http://127.0.0.1:5173"),
      devAuthToken: Redacted.make(DEV_TOKEN),
    } satisfies ServerConfig.ServerConfig["Service"];
  }),
).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-auth-http-test-" })));

const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
);
// Caller identification is covered in TrustedDevices.test.ts; here a test
// header stands in for "TrustedDevices recognised an allow-listed device".
const layerTrustedDevicesStub = Layer.succeed(TrustedDevices.TrustedDevices, {
  resolve: (request) =>
    Effect.succeed(Option.fromNullishOr(request.headers["x-test-trusted-device"])),
});
// Upstream removed GET /api/auth/clients (the access screen streams the list over RPC). The
// trusted-device tests still read the session list, so this test-only route serves it.
const layerClientsRoute = HttpRouter.add(
  "GET",
  "/api/auth/clients",
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const sessions = yield* auth.listClientSessions(AuthSessionId.make("test-observer"));
    return HttpServerResponse.jsonUnsafe(sessions);
  }),
);
const layerApiRoutes = HttpApiBuilder.layer(AuthTestApi).pipe(
  Layer.provide(AuthHttp.layer),
  Layer.provide(layerTrustedDevicesStub),
  Layer.provide(AuthHttp.layerAuthenticatedAuth),
);
const layerRoutes = Layer.merge(layerApiRoutes, layerClientsRoute).pipe(
  Layer.provideMerge(layerEnvironmentAuth),
  Layer.provide(layerConfig),
  Layer.provideMerge(
    HttpPlatform.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
      Layer.provideMerge(Etag.layerWeak),
    ),
  ),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
);

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const postJson = (path: string, body: unknown, headers?: Readonly<Record<string, string>>) =>
  new Request(`http://127.0.0.1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: encodeJson(body),
  });

it.effect("sets the selected browser session cookies through the HTTP route", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const unusedSecretStore = ServerSecretStore.ServerSecretStore.of({
      get: () => Effect.succeedNone,
      set: () => Effect.void,
      create: () => Effect.void,
      getOrCreateRandom: () => Effect.die("Not used by these routes."),
      remove: () => Effect.void,
    });
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, unusedSecretStore),
    );
    return yield* Effect.acquireUseRelease(
      Effect.sync(
        () =>
          [
            HttpRouter.toWebHandler(layerRoutes, { disableLogger: true }),
            HttpRouter.toWebHandler(layerRoutes, { disableLogger: true }),
          ] as const,
      ),
      ([environmentA, environmentB]) =>
        Effect.promise(async () => {
          const devResponse = await environmentA.handler(
            postJson("/api/auth/browser-session", { credential: DEV_TOKEN }),
            requestContext,
          );
          expect(devResponse.status).toBe(200);
          const retiredScopeResponse = await environmentA.handler(
            new Request("http://127.0.0.1/oauth/token", {
              method: "POST",
              body: new URLSearchParams({
                grant_type: AuthTokenExchangeGrantType,
                subject_token: DEV_TOKEN,
                subject_token_type: AuthEnvironmentBootstrapTokenType,
                requested_token_type: AuthAccessTokenType,
                scope: "review:write",
              }),
            }),
            requestContext,
          );
          expect(retiredScopeResponse.status).toBe(400);
          expect(await retiredScopeResponse.json()).toMatchObject({ reason: "invalid_scope" });

          const devCookies = devResponse.headers.getSetCookie();
          const devCookie = devCookies.find((cookie) => cookie.startsWith("t3_dev_session_"));
          expect(devCookie).toContain("HttpOnly");
          expect(devCookie).toContain(`=${DEV_TOKEN};`);
          expect(devCookies).toContainEqual(
            expect.stringMatching(/^t3_session_[^=]*=;.*Max-Age=0/),
          );
          expect(devCookies.filter((cookie) => /;\s*Secure/i.test(cookie))).toEqual([]);
          const httpsResponse = await environmentA.handler(
            postJson(
              "/api/auth/browser-session",
              { credential: DEV_TOKEN },
              { "x-forwarded-proto": "https" },
            ),
            requestContext,
          );
          const httpsCookies = httpsResponse.headers.getSetCookie();
          expect(httpsCookies).toHaveLength(2);
          for (const cookie of httpsCookies) expect(cookie).toMatch(/;\s*Secure/i);
          const devCookieHeader = devCookie?.split(";", 1)[0] ?? "";
          const environmentBSession = await environmentB.handler(
            new Request("http://127.0.0.1/api/auth/session", {
              headers: { cookie: devCookieHeader },
            }),
            requestContext,
          );
          expect(environmentBSession.status).toBe(200);
          expect(await environmentBSession.json()).toMatchObject({ authenticated: true });

          const pairingResponse = await environmentA.handler(
            postJson(
              "/api/auth/pairing-token",
              { scopes: ["orchestration:read"] },
              { cookie: devCookieHeader },
            ),
            requestContext,
          );
          expect(pairingResponse.status).toBe(200);
          // Only a session with a proof key can bind a code to it.
          const unboundKeyResponse = await environmentA.handler(
            postJson(
              "/api/auth/pairing-token",
              { bindToSessionKey: true },
              { cookie: devCookieHeader },
            ),
            requestContext,
          );
          expect(unboundKeyResponse.status).toBe(400);
          expect(await unboundKeyResponse.json()).toMatchObject({ reason: "session_key_required" });
          const pairing = (await pairingResponse.json()) as { credential: string };
          const restrictedResponse = await environmentA.handler(
            postJson("/api/auth/browser-session", { credential: pairing.credential }),
            requestContext,
          );
          expect(restrictedResponse.status).toBe(200);
          const restrictedCookies = restrictedResponse.headers.getSetCookie();
          expect(restrictedCookies).toHaveLength(1);
          expect(restrictedCookies[0]).toMatch(/^t3_session_/);
          expect(restrictedCookies[0]).not.toContain("t3_dev_session_");

          // Reading the session re-sends the cookie with the session's expiry, which moves
          // forward while a paired browser is used.
          const sessionResponse = await environmentA.handler(
            new Request("http://127.0.0.1/api/auth/session", {
              headers: { cookie: restrictedCookies[0]?.split(";", 1)[0] ?? "" },
            }),
            requestContext,
          );
          const sessionState = (await sessionResponse.json()) as { expiresAt: string };
          const resent = sessionResponse.headers.getSetCookie();
          expect(resent).toHaveLength(1);
          expect(resent[0]?.split(";", 1)[0]).toBe(restrictedCookies[0]?.split(";", 1)[0]);
          expect(resent[0]).toContain(
            `Expires=${DateTime.toDate(DateTime.makeUnsafe(sessionState.expiresAt)).toUTCString()}`,
          );
        }),
      ([environmentA, environmentB]) =>
        Effect.promise(() => Promise.all([environmentA.dispose(), environmentB.dispose()])),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer))),
);
it.effect("gives an allow-listed device a standard session instead of the pairing screen", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const unusedSecretStore = ServerSecretStore.ServerSecretStore.of({
      get: () => Effect.succeedNone,
      set: () => Effect.void,
      create: () => Effect.void,
      getOrCreateRandom: () => Effect.die("Not used by these routes."),
      remove: () => Effect.void,
    });
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, unusedSecretStore),
    );
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      (environment) =>
        Effect.promise(async () => {
          const untrusted = await environment.handler(
            new Request("http://127.0.0.1/api/auth/session"),
            requestContext,
          );
          expect(await untrusted.json()).toMatchObject({ authenticated: false });
          expect(untrusted.headers.getSetCookie()).toEqual([]);

          const trusted = await environment.handler(
            new Request("http://127.0.0.1/api/auth/session", {
              headers: { "x-test-trusted-device": "affinity" },
            }),
            requestContext,
          );
          expect(trusted.status).toBe(200);
          const state = (await trusted.json()) as { authenticated: boolean; scopes: string[] };
          expect(state.authenticated).toBe(true);
          expect(state.scopes).toContain("orchestration:operate");
          // The same scopes as a paired device; upstream 19108aa7b4 put access
          // management in the standard set.
          expect(state.scopes).toContain("access:write");
          const cookie = trusted.headers.getSetCookie().find((c) => c.startsWith("t3_session_"));
          expect(cookie).toContain("HttpOnly");

          // The cookie alone authenticates the next request.
          const next = await environment.handler(
            new Request("http://127.0.0.1/api/auth/session", {
              headers: { cookie: cookie?.split(";", 1)[0] ?? "" },
            }),
            requestContext,
          );
          expect(await next.json()).toMatchObject({ authenticated: true });
        }),
      (environment) => Effect.promise(() => environment.dispose()),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer))),
);

const tokenRequest = (
  subjectToken: string,
  headers?: Readonly<Record<string, string>>,
  scope?: string,
) =>
  new Request("http://127.0.0.1/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams({
      grant_type: AuthTokenExchangeGrantType,
      subject_token: subjectToken,
      subject_token_type: AuthEnvironmentBootstrapTokenType,
      requested_token_type: AuthAccessTokenType,
      ...(scope ? { scope } : {}),
    }).toString(),
  });

type ListedClient = {
  readonly subject: string;
  readonly method: string;
  readonly scopes: ReadonlyArray<string>;
  /** Every granted permission; `scopes` keeps only the pre-granular vocabulary. */
  readonly permissions: ReadonlyArray<string>;
  readonly client: { readonly label?: string };
};

// Runs requests against one fresh environment. `clients` lists sessions the
// way the connected-clients screen sees them, through the dev token.
const withEnvironment = (
  run: (environment: {
    readonly send: (request: Request) => Promise<Response>;
    readonly clients: () => Promise<ReadonlyArray<ListedClient>>;
    readonly mintPairingCode: () => Promise<string>;
  }) => Promise<void>,
) =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const unusedSecretStore = ServerSecretStore.ServerSecretStore.of({
      get: () => Effect.succeedNone,
      set: () => Effect.void,
      create: () => Effect.void,
      getOrCreateRandom: () => Effect.die("Not used by these routes."),
      remove: () => Effect.void,
    });
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, unusedSecretStore),
    );
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      (environment) =>
        Effect.promise(() => {
          const send = (request: Request) => environment.handler(request, requestContext);
          const admin = { authorization: `Bearer ${DEV_TOKEN}` };
          return run({
            send,
            clients: async () => {
              const response = await send(
                new Request("http://127.0.0.1/api/auth/clients", { headers: admin }),
              );
              expect(response.status).toBe(200);
              return (await response.json()) as ReadonlyArray<ListedClient>;
            },
            mintPairingCode: async () => {
              const response = await send(postJson("/api/auth/pairing-token", {}, admin));
              expect(response.status).toBe(200);
              return ((await response.json()) as { credential: string }).credential;
            },
          });
        }),
      (environment) => Effect.promise(() => environment.dispose()),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)));

it.effect("pairs an allow-listed device's app with any code", () =>
  withEnvironment(async ({ send, clients }) => {
    const response = await send(tokenRequest("ok", { "x-test-trusted-device": "iphone" }));
    expect(response.status).toBe(200);
    const token = (await response.json()) as { token_type: string; scope: string };
    expect(token.token_type).toBe("Bearer");
    expect(token.scope.split(" ")).toEqual([...AuthStandardClientScopes]);

    const trusted = (await clients()).find((c) => c.subject === "trusted-device:iphone");
    expect(trusted?.client.label).toBe("Trusted device: iphone");
    expect(trusted?.permissions).toEqual([...AuthStandardClientScopes]);
  }),
);

// The stub resolves no device without its header, which is also what an empty
// allow-list resolves to (TrustedDevices.test.ts), so this covers both.
it.effect("refuses a made-up code from a device that is not allow-listed", () =>
  withEnvironment(async ({ send, clients }) => {
    const response = await send(tokenRequest("ok"));
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ _tag: "EnvironmentAuthInvalidError" });
    expect((await clients()).map((c) => c.subject)).not.toContainEqual(
      expect.stringMatching(/^trusted-device:/),
    );
  }),
);

it.effect("pairs a device that is not allow-listed with a real code, once", () =>
  withEnvironment(async ({ send, clients, mintPairingCode }) => {
    const code = await mintPairingCode();
    const first = await send(tokenRequest(code));
    expect(first.status).toBe(200);
    expect((await clients()).map((c) => c.subject)).not.toContainEqual(
      expect.stringMatching(/^trusted-device:/),
    );

    const again = await send(tokenRequest(code));
    expect(again.status).toBe(401);
  }),
);

it.effect("leaves a real code unused when an allow-listed device pairs with it", () =>
  withEnvironment(async ({ send, clients, mintPairingCode }) => {
    const code = await mintPairingCode();
    const trusted = await send(tokenRequest(code, { "x-test-trusted-device": "iphone" }));
    expect(trusted.status).toBe(200);
    expect((await clients()).map((c) => c.subject)).toContain("trusted-device:iphone");

    const later = await send(tokenRequest(code));
    expect(later.status).toBe(200);
  }),
);

const signDpopProof = (url: string) => {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({
    typ: "dpop+jwt",
    alg: "ES256",
    jwk: publicKey.export({ format: "jwk" }),
  });
  const payload = encode({
    htm: "POST",
    htu: url,
    jti: NodeCrypto.randomUUID(),
    // The server checks iat against its real clock.
    // oxlint-disable-next-line effecttsgo/global-date
    iat: Math.floor(Date.now() / 1000), // oxlint-disable-line t3code/no-wall-clock-in-tests -- the server compares iat with its real clock
  });
  const signature = NodeCrypto.sign("sha256", Buffer.from(`${header}.${payload}`), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `${header}.${payload}.${signature}`;
};

it.effect("binds an allow-listed device's app token to its DPoP key", () =>
  withEnvironment(async ({ send, clients }) => {
    const response = await send(
      tokenRequest("ok", {
        "x-test-trusted-device": "iphone",
        // A web Request carries no host header, so the server sees localhost.
        dpop: signDpopProof("http://localhost/oauth/token"),
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ token_type: "DPoP" });
    expect(await clients()).toContainEqual(
      expect.objectContaining({ subject: "trusted-device:iphone", method: "dpop-access-token" }),
    );
  }),
);

it.effect("narrows an allow-listed device's app token to the scopes it asks for", () =>
  withEnvironment(async ({ send }) => {
    const trusted = { "x-test-trusted-device": "iphone" };
    const narrowed = await send(tokenRequest("ok", trusted, "orchestration:read"));
    expect(await narrowed.json()).toMatchObject({ scope: "orchestration:read" });

    // A scope outside the standard set is refused. Since upstream 19108aa7b4 every
    // grantable scope is standard, so the retired review:write stands in.
    const beyond = await send(tokenRequest("ok", trusted, "review:write"));
    expect(beyond.status).toBe(400);
  }),
);

// The web handler runs on its own runtime, so proofs need wall-clock time.
it.live("checks token-endpoint DPoP proofs without writing replay state", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const written: Array<string> = [];
    const recordingSecretStore = ServerSecretStore.ServerSecretStore.of({
      get: () => Effect.succeedNone,
      set: () => Effect.void,
      create: (name) => Effect.sync(() => void written.push(name)),
      getOrCreateRandom: () => Effect.die("Not used by these routes."),
      remove: () => Effect.void,
    });
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, recordingSecretStore),
    );
    const url = "http://127.0.0.1/oauth/token";
    const key = makeDpopKey();
    const iat = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);
    const tokenRequest = (subjectToken: string, proof: string) =>
      new Request(url, {
        method: "POST",
        headers: { host: "127.0.0.1", dpop: proof },
        body: new URLSearchParams({
          grant_type: AuthTokenExchangeGrantType,
          subject_token: subjectToken,
          subject_token_type: AuthEnvironmentBootstrapTokenType,
          requested_token_type: AuthAccessTokenType,
        }),
      });
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      (environment) =>
        Effect.promise(async () => {
          const unknownToken = await environment.handler(
            tokenRequest("not-a-pairing-token", key.sign({ method: "POST", url, token: "", iat })),
            requestContext,
          );
          expect(unknownToken.status).toBe(401);
          expect(await unknownToken.json()).not.toHaveProperty("dpopFailureReason");

          const accepted = await environment.handler(
            tokenRequest(DEV_TOKEN, key.sign({ method: "POST", url, token: "", iat })),
            requestContext,
          );
          expect(accepted.status).toBe(200);
          expect(await accepted.json()).toMatchObject({ token_type: "DPoP" });

          const badProof = await environment.handler(
            tokenRequest(DEV_TOKEN, "not-a-proof"),
            requestContext,
          );
          expect(badProof.status).toBe(401);
          expect(badProof.headers.get("www-authenticate")).toBe("DPoP");
          expect(written).toEqual([]);
        }),
      (environment) => Effect.promise(() => environment.dispose()),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer))),
);

it.effect("reports expired and revoked sessions on 401 without revealing unverified tokens", () =>
  Effect.gen(function* () {
    const services = yield* Layer.build(
      HttpRouter.serve(layerRoutes, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.provideMerge(layerEnvironmentAuth),
        Layer.provide(ServerSecretStore.layer.pipe(Layer.provide(layerConfig))),
        Layer.provideMerge(NodeHttpServer.layerTest),
      ),
    );
    const serverAuth = Context.get(services, EnvironmentAuth.EnvironmentAuth);
    const client = Context.get(services, HttpClient.HttpClient);

    const expired = yield* serverAuth.issueSession();
    const revoked = yield* serverAuth.issueSession();
    yield* serverAuth.revokeSession(revoked.sessionId);

    const ticket = (authorization: string) =>
      client
        .execute(
          HttpClientRequest.post("/api/auth/websocket-ticket/rpc").pipe(
            HttpClientRequest.setHeader("authorization", authorization),
          ),
        )
        .pipe(
          Effect.flatMap((response) =>
            response.json.pipe(Effect.map((body) => ({ status: response.status, body }))),
          ),
        );

    const revokedReply = yield* ticket(`Bearer ${revoked.token}`);
    expect(revokedReply.status).toBe(401);
    expect(revokedReply.body).toMatchObject({
      code: "auth_invalid",
      reason: "invalid_credential",
      credentialFailureReason: "session_revoked",
    });

    yield* TestClock.adjust("31 days");
    const expiredReply = yield* ticket(`Bearer ${expired.token}`);
    expect(expiredReply.status).toBe(401);
    expect(expiredReply.body).toMatchObject({
      code: "auth_invalid",
      reason: "invalid_credential",
      credentialFailureReason: "session_expired",
    });

    const forgedReply = yield* ticket("Bearer forged.token");
    expect(forgedReply.status).toBe(401);
    expect(forgedReply.body).toMatchObject({
      code: "auth_invalid",
      reason: "invalid_credential",
    });
    expect(forgedReply.body).not.toHaveProperty("credentialFailureReason");
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer))),
);
