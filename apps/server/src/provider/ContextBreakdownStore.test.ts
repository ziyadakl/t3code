import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderContextBreakdown } from "@t3tools/contracts/contextBreakdown";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as KeyValueStore from "effect/persistence/KeyValueStore";

import * as ContextBreakdownStore from "./ContextBreakdownStore.ts";

const threadId = ThreadId.make("thread-1");
const providerThread = { id: "provider-thread-1" } as unknown as OrchestrationV2ProviderThread;

const breakdown = (measuredAt: string, totalTokens: number): ProviderContextBreakdown => ({
  measuredAt,
  model: "claude-opus-4-7",
  totalTokens,
  maxTokens: 200_000,
  autoCompactThreshold: null,
  categories: [{ id: "messages", name: "Messages", tokens: totalTokens, kind: "used" }],
  mcpTools: [],
  deferredMcpTools: [],
  deferredSystemTools: [{ name: "WebFetch", group: null, tokens: 300 }],
  memoryFiles: [],
  agents: [],
  skills: [],
});

const runtimeReturning = (
  result: Effect.Effect<ProviderContextBreakdown, ProviderAdapter.ProviderAdapterError>,
) =>
  ({ contextBreakdown: () => result }) as unknown as ProviderAdapter.ProviderAdapterSessionRuntime;

describe("readContextBreakdown", () => {
  // The 2026-12-23 trace: the panel opened between replies, the session had unloaded, and the
  // server answered null in 5 ms, so the panel showed only "appears after Claude's next reply".
  it.effect("answers with the last saved breakdown when no session is loaded", () =>
    Effect.gen(function* () {
      const store = yield* ContextBreakdownStore.ContextBreakdownStore;
      const saved = breakdown("2026-12-23T22:40:00.000Z", 52_000);
      yield* store.save(threadId, saved);

      const result = yield* ContextBreakdownStore.readContextBreakdown({
        threadId,
        providerThread,
        runtime: null,
      });

      assert.deepStrictEqual(result, saved);
    }).pipe(Effect.provide(ContextBreakdownStore.layerMemory)),
  );

  it.effect("answers null before the thread has any breakdown", () =>
    Effect.gen(function* () {
      const result = yield* ContextBreakdownStore.readContextBreakdown({
        threadId,
        providerThread: undefined,
        runtime: null,
      });
      assert.strictEqual(result, null);
    }).pipe(Effect.provide(ContextBreakdownStore.layerMemory)),
  );

  it.effect("measures a loaded session and keeps its answer for later", () =>
    Effect.gen(function* () {
      const live = breakdown("2026-12-23T22:44:34.000Z", 61_000);
      const measured = yield* ContextBreakdownStore.readContextBreakdown({
        threadId,
        providerThread,
        runtime: runtimeReturning(Effect.succeed(live)),
      });
      assert.deepStrictEqual(measured, live);

      const afterUnload = yield* ContextBreakdownStore.readContextBreakdown({
        threadId,
        providerThread,
        runtime: null,
      });
      assert.deepStrictEqual(afterUnload, live);
    }).pipe(Effect.provide(ContextBreakdownStore.layerMemory)),
  );

  it.effect("falls back to the saved breakdown when the session stopped", () =>
    Effect.gen(function* () {
      const store = yield* ContextBreakdownStore.ContextBreakdownStore;
      const saved = breakdown("2026-12-23T22:40:00.000Z", 52_000);
      yield* store.save(threadId, saved);

      const result = yield* ContextBreakdownStore.readContextBreakdown({
        threadId,
        providerThread,
        runtime: runtimeReturning(
          Effect.fail(
            new ProviderAdapter.ProviderAdapterSessionStoppedError({
              driver: ProviderDriverKind.make("claude"),
            }),
          ),
        ),
      });

      assert.deepStrictEqual(result, saved);
    }).pipe(Effect.provide(ContextBreakdownStore.layerMemory)),
  );
});

describe("ContextBreakdownStore on disk", () => {
  it.effect("keeps a thread's breakdown across a server restart", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-context-breakdown-" });
      const open = ContextBreakdownStore.make.pipe(
        Effect.provide(KeyValueStore.layerFileSystem(directory)),
      );
      const saved = breakdown("2026-12-23T22:40:00.000Z", 52_000);

      yield* (yield* open).save(threadId, saved);
      const restarted = yield* open;

      assert.deepStrictEqual(yield* restarted.latest(threadId), saved);
      assert.strictEqual(yield* restarted.latest(ThreadId.make("other-thread")), null);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("reads an unreadable entry as none", () =>
    Effect.gen(function* () {
      const backing = yield* KeyValueStore.KeyValueStore;
      yield* backing.set(threadId, "{not json");
      const store = yield* ContextBreakdownStore.make;
      assert.strictEqual(yield* store.latest(threadId), null);
    }).pipe(Effect.provide(KeyValueStore.layerMemory)),
  );
});
