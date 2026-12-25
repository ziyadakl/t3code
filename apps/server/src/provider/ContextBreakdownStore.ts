import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderContextBreakdown } from "@t3tools/contracts/contextBreakdown";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as KeyValueStore from "effect/persistence/KeyValueStore";

import * as ServerConfig from "../config.ts";

const codec = Schema.fromJsonString(ProviderContextBreakdown);

/**
 * The last context breakdown each thread reported, kept on disk so the panel can show it
 * between replies and after a restart, when no live session can measure one.
 */
export class ContextBreakdownStore extends Context.Service<
  ContextBreakdownStore,
  {
    readonly save: (threadId: ThreadId, breakdown: ProviderContextBreakdown) => Effect.Effect<void>;
    readonly latest: (threadId: ThreadId) => Effect.Effect<ProviderContextBreakdown | null>;
  }
>()("t3/provider/ContextBreakdownStore") {}

export const make = Effect.gen(function* () {
  const backing = yield* KeyValueStore.KeyValueStore;
  const save = Effect.fn("ContextBreakdownStore.save")(
    function* (threadId: ThreadId, breakdown: ProviderContextBreakdown) {
      yield* backing.set(threadId, yield* Schema.encodeEffect(codec)(breakdown));
    },
    // A lost save only costs a staler panel; the reply itself must never fail on it.
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Failed to save a context breakdown", { threadId, cause }),
        ),
      ),
  );
  const latest = Effect.fn("ContextBreakdownStore.latest")(
    function* (threadId: ThreadId) {
      const raw = yield* backing.get(threadId);
      return raw === undefined ? null : yield* Schema.decodeEffect(codec)(raw);
    },
    // An unreadable or outdated entry reads as none; the next reply rewrites it.
    (effect) => effect.pipe(Effect.orElseSucceed(() => null)),
  );
  return ContextBreakdownStore.of({ save, latest });
});

export const readContextBreakdown = Effect.fn("readContextBreakdown")(function* (input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread | undefined;
  readonly runtime: ProviderAdapter.ProviderAdapterSessionRuntime | null;
}) {
  const store = yield* ContextBreakdownStore;
  const { providerThread, runtime } = input;
  if (providerThread === undefined || runtime?.contextBreakdown === undefined) {
    return yield* store.latest(input.threadId);
  }
  const measured = yield* runtime
    .contextBreakdown({ providerThread })
    .pipe(Effect.catchTags({ ProviderAdapterSessionStoppedError: () => Effect.succeed(null) }));
  if (measured === null) return yield* store.latest(input.threadId);
  yield* store.save(input.threadId, measured);
  return measured;
});

export const layerMemory = Layer.effect(ContextBreakdownStore, make).pipe(
  Layer.provide(KeyValueStore.layerMemory),
);

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const directory = path.join(config.providerStatusCacheDir, "context-breakdowns");
    return Layer.effect(ContextBreakdownStore, make).pipe(
      Layer.provide(
        KeyValueStore.layerFileSystem(directory).pipe(
          Layer.catch(() =>
            Layer.effectDiscard(
              Effect.logWarning("Context breakdown directory unavailable; using memory"),
            ).pipe(Layer.provideMerge(KeyValueStore.layerMemory)),
          ),
        ),
      ),
    );
  }),
);
