import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { AgentSessionSource } from "@t3tools/contracts/agentSessions";
import type { ApplicationStoredEvent } from "@t3tools/contracts/applicationEvent";
import { EventId, ProjectId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderThread,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettingsError } from "@t3tools/contracts/settings";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as AcpRegistryRuntimeCoordinator from "@t3tools/provider-acp-registry/server/AcpRegistryRuntimeCoordinator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import {
  previousConversationRun,
  threadStartResumeAt,
} from "../orchestration-v2/ThreadRewindTargets.ts";
import * as ServerConfig from "../config.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as EffectOutbox from "../orchestration-v2/EffectOutbox.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as TurnItemPositionStore from "../orchestration-v2/TurnItemPositionStore.ts";
import { CLAUDE_MODEL_SELECTION, CODEX_MODEL_SELECTION } from "../../testkit/fixtures/shared.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { claudeTurnRunInT3Code } from "../../testkit/ImportedThreadFixtures.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ImportedHistory from "../orchestration-v2/importedHistory.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as AgentSessionImporter from "./AgentSessionImporter.ts";
import * as AgentSessionResume from "./AgentSessionResume.ts";
import * as AgentSessionScanner from "./AgentSessionScanner.ts";
import * as ClaudeSessionSources from "./ClaudeSessionSources.ts";
import * as ImportedRewindHeal from "./ImportedRewindHeal.ts";
import * as ProjectEnrichmentService from "./ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "./ProjectFaviconResolver.ts";
import * as ProjectService from "./ProjectService.ts";
import * as RepositoryIdentityResolver from "./RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "./T3ProjectFileLoader.ts";

const projectId = ProjectId.make("agent-session-import-project");
const timestamp = "2026-09-01T10:00:00.000Z";
const now = DateTime.makeUnsafe(timestamp);
const stores = Layer.mergeAll(
  EventStore.layer,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));
const persistence = Layer.mergeAll(
  stores,
  EventSink.layer.pipe(Layer.provide(stores)),
  ProviderSessionRuntime.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
  IdAllocator.layer,
  ProjectionMaintenance.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
).pipe(Layer.provideMerge(NodeCrypto.layerSecureRandom));
const layerIdAllocator = IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom));

function candidate(
  modelSelection: typeof CODEX_MODEL_SELECTION,
  providerSessionId: string,
  provider: AgentSessionSource = "codex",
) {
  const providerInstanceId = modelSelection.instanceId;
  return {
    _tag: "Importable" as const,
    source: {
      provider,
      providerInstanceId,
      providerSessionId,
      filePath: `/tmp/${providerInstanceId}/${providerSessionId}.jsonl`,
      size: 100,
      mtimeMs: 2,
      device: 3,
      inode: 4,
      birthtimeMs: 1,
    },
    thread: {
      source: provider,
      providerInstanceId,
      providerSessionId,
      title: "Imported thread",
      model: modelSelection.model,
      contextTokens: null as number | null,
      createdAt: timestamp,
      updatedAt: timestamp,
      omittedMessageCount: 0,
      messages: [
        { role: "user" as const, text: "Fix it", createdAt: timestamp },
        { role: "assistant" as const, text: "Fixed", createdAt: timestamp },
      ],
    },
    worktree: null as { path: string; branch: string | null } | null,
  } satisfies AgentSessionScanner.AgentSessionRecentThread;
}

const PI_MODEL_SELECTION = { instanceId: ProviderInstanceId.make("pi"), model: "default" };

// Pi threads are owned by their session file path, not the session UUID.
const nativeId = ({ source }: ReturnType<typeof candidate>) =>
  source.provider === "pi" ? source.filePath : source.providerSessionId;

function importId(source: ReturnType<typeof candidate>) {
  return ThreadId.make(
    `import:${source.source.providerInstanceId}:${source.source.providerSessionId}`,
  );
}

const seedOwner = Effect.fn(function* (
  source: ReturnType<typeof candidate>,
  lifecycle: "active" | "archived" | "deleted" = "active",
) {
  const sink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const { providerInstanceId, providerSessionId, provider } = source.source;
  const nativeThreadId = nativeId(source);
  const threadId = ThreadId.make(`owner:${providerInstanceId}:${providerSessionId}`);
  const driver = ProviderDriverKind.make(provider);
  const providerThread: OrchestrationV2ProviderThread = {
    id: ids.derive.providerThread({ driver, nativeThreadId }),
    driver,
    providerInstanceId,
    providerSessionId: null,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: { driver, nativeId: nativeThreadId, strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 1,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
  };
  const thread: OrchestrationV2AppThread = {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: "Native thread",
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: source.thread.model },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: providerThread.id,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: lifecycle === "archived" ? now : null,
    deletedAt: lifecycle === "deleted" ? now : null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
  };
  yield* sink.write({
    events: [
      {
        id: EventId.make(`${threadId}:created`),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: thread,
      },
      {
        id: EventId.make(`${threadId}:provider`),
        type: "provider-thread.updated",
        threadId,
        occurredAt: now,
        payload: providerThread,
      },
    ],
  });
  return threadId;
});

const makeSnapshotRuntime = (
  input: ProviderAdapter.ProviderAdapterOpenSessionInput,
  readThreadSnapshot: ProviderAdapter.ProviderAdapterSessionRuntime["readThreadSnapshot"],
  canReadThreadSnapshot = true,
): ProviderAdapter.ProviderAdapterSessionRuntime => ({
  instanceId: CODEX_MODEL_SELECTION.instanceId,
  driver: ProviderDriverKind.make("codex"),
  providerSessionId: input.providerSessionId,
  providerSession: {
    id: input.providerSessionId,
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
    status: "ready",
    cwd: input.runtimePolicy.cwd ?? "/workspace/project",
    model: CODEX_MODEL_SELECTION.model,
    capabilities: {
      ...CodexProviderCapabilities,
      threads: { ...CodexProviderCapabilities.threads, canReadThreadSnapshot },
    },
    createdAt: now,
    updatedAt: now,
    lastError: null,
  },
  events: Stream.empty,
  ensureThread: () => Effect.die("unused in AgentSessionImporter tests"),
  resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
  startTurn: () => Effect.die("unused in AgentSessionImporter tests"),
  steerTurn: () => Effect.die("unused in AgentSessionImporter tests"),
  interruptTurn: () => Effect.die("unused in AgentSessionImporter tests"),
  respondToRuntimeRequest: () => Effect.die("unused in AgentSessionImporter tests"),
  readThreadSnapshot,
  rollbackThread: () => Effect.die("unused in AgentSessionImporter tests"),
  forkThread: () => Effect.die("unused in AgentSessionImporter tests"),
});

const makeSnapshotAdapter = (
  openSession: ProviderAdapter.ProviderAdapter["Service"]["openSession"],
): ProviderAdapter.ProviderAdapter["Service"] => ({
  instanceId: CODEX_MODEL_SELECTION.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession,
});

const makeImporter = Effect.fn(function* (
  candidates: ReadonlyArray<AgentSessionScanner.AgentSessionRecentThread>,
  beforeTransaction: Effect.Effect<void> = Effect.void,
  getAdapter?: ProviderAdapterRegistry.ProviderAdapterRegistryV2Shape["get"],
  threadCommands?: ThreadCommandExecutor.ThreadCommandExecutor["Service"],
  settings: Layer.Layer<
    ServerSettings.ServerSettingsService,
    ServerSettingsError
  > = ServerSettings.layerTest(),
) {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* EventStore.EventStoreV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const published: Array<ApplicationStoredEvent> = [];
  const layerDatabase = Layer.succeed(SqlClient.SqlClient, sql);
  const layerNode = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const layerWorkspacePaths = WorkspacePaths.layer.pipe(Layer.provide(NodeServices.layer));
  const layerConfig = ServerConfig.layerTest("/workspace/project", {
    prefix: "t3-agent-importer-",
  }).pipe(Layer.provide(layerNode));
  const layerProjectStore = ProjectStore.layer.pipe(Layer.provide(layerDatabase));
  const layerSeedProject = Layer.effectDiscard(
    Effect.gen(function* () {
      const store = yield* ProjectStore.ProjectStoreV2;
      yield* store.apply({
        type: "project.created",
        eventId: EventId.make(`seed:project:${projectId}`),
        sequence: 1,
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: timestamp,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: {
          projectId,
          title: "Project",
          workspaceRoot: "/workspace/project",
          defaultModelSelection: null,
          scripts: [],
          createdAt: timestamp,
          updatedAt: timestamp,
        },
      });
    }),
  ).pipe(Layer.provide(layerProjectStore));
  const baseSinkLayer = Layer.fresh(EventSink.layerFromStores).pipe(
    Layer.provide(
      Layer.mergeAll(
        layerDatabase,
        layerProjectStore,
        CommandReceiptStore.layer.pipe(
          Layer.provide(NodeCrypto.layerDigest),
          Layer.provide(layerDatabase),
        ),
        EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
        TurnItemPositionStore.layer.pipe(Layer.provide(layerDatabase)),
        ThreadViewers.layer,
        Layer.succeed(ProjectionStore.ProjectionStoreV2, projections),
        Layer.succeed(EventStore.EventStoreV2, {
          ...events,
          publishCommitted: (batch) =>
            events.publishCommitted(batch).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  published.push(...batch);
                }),
              ),
            ),
        }),
      ),
    ),
  );
  const sinkLayer = Layer.effect(
    EventSink.EventSinkV2,
    Effect.map(EventSink.EventSinkV2, (sink) => ({
      ...sink,
      write: (input) => beforeTransaction.pipe(Effect.andThen(sink.write(input))),
    })),
  ).pipe(Layer.provide(baseSinkLayer));
  const layerProjectService = ProjectService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerProjectStore,
        layerSeedProject,
        Layer.succeed(ProjectionStore.ProjectionStoreV2, projections),
        baseSinkLayer,
        Layer.succeed(IdAllocator.IdAllocatorV2, yield* IdAllocator.IdAllocatorV2),
        LegacyV1ThreadImporter.layer.pipe(Layer.provide(baseSinkLayer)),
        layerConfig,
        settings,
        ProjectEnrichmentService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
                resolve: () => Effect.succeed(null),
              }),
              ProjectFaviconResolver.layer.pipe(
                Layer.provide(
                  Layer.mergeAll(
                    layerWorkspacePaths,
                    T3ProjectFileLoader.layer.pipe(Layer.provide(NodeServices.layer)),
                    NodeServices.layer,
                  ),
                ),
              ),
            ),
          ),
        ),
      ).pipe(
        Layer.provideMerge(layerDatabase),
        Layer.provideMerge(layerWorkspacePaths),
        Layer.provideMerge(layerNode),
      ),
    ),
  );
  const layerAdapterRegistry =
    getAdapter === undefined
      ? ProviderAdapterRegistry.layerFromAdapters([])
      : Layer.succeed(
          ProviderAdapterRegistry.ProviderAdapterRegistryV2,
          ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
            get: getAdapter,
            list: () => Effect.succeed([]),
          }),
        );
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    { name: "agent-session-importer" },
    layerAdapterRegistry,
    { databaseLayer: layerDatabase, runEffectWorker: false },
  );
  const context = yield* Layer.build(
    AgentSessionImporter.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          layerOrchestrator,
          layerProjectService,
          layerAdapterRegistry,
          sinkLayer,
          settings,
          Layer.succeed(IdAllocator.IdAllocatorV2, yield* IdAllocator.IdAllocatorV2),
          Layer.succeed(
            ProjectionMaintenance.ProjectionMaintenanceV2,
            yield* ProjectionMaintenance.ProjectionMaintenanceV2,
          ),
          Layer.succeed(
            ProviderSessionRuntime.ProviderSessionRuntimeRepository,
            yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository,
          ),
          Layer.succeed(
            AgentSessionScanner.AgentSessionScanner,
            AgentSessionScanner.AgentSessionScanner.of({
              scan: Effect.die("unused in AgentSessionImporter tests"),
              recentThreads: () => Stream.fromIterable(candidates),
              // Fork methods (resume picker, imported rewind); these tests read no transcript.
              providerHomes: () => Effect.succeed([]),
              readThread: () => Effect.succeedNone,
            }),
          ),
          Layer.succeed(
            ThreadCommandExecutor.ThreadCommandExecutor,
            threadCommands ?? (yield* ThreadCommandExecutor.make),
          ),
        ),
      ),
    ),
  );
  const importer = Context.get(context, AgentSessionImporter.AgentSessionImporter);
  return {
    run: importer.importRecentAgentThreads({ projectId }),
    importNativeHistory: importer.importNativeHistory,
    published,
  };
});

const runtimeOf = Effect.fn(function* (threadId: ThreadId) {
  const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
  return (yield* runtimes.list()).find((runtime) => runtime.threadId === threadId);
});

it.effect(
  "ignores owned sessions, including archived and deleted threads, but imports other instances and unowned sessions",
  () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const events = yield* EventStore.EventStoreV2;
      const active = candidate(CODEX_MODEL_SELECTION, "active");
      const archived = candidate(
        CLAUDE_MODEL_SELECTION,
        "020e7f00-dce6-406b-8ec6-ed90498945d6",
        "claudeAgent",
      );
      const deleted = candidate(CODEX_MODEL_SELECTION, "deleted");
      const ownedPi = candidate(PI_MODEL_SELECTION, "owned-pi", "pi");
      const owners = [
        yield* seedOwner(active),
        yield* seedOwner(archived, "archived"),
        yield* seedOwner(deleted, "deleted"),
        yield* seedOwner(ownedPi),
      ];
      const before = yield* Effect.forEach(owners, (id) =>
        projections.getThreadRecords(id, ["providerThreads"]),
      );
      const otherInstance = candidate(
        { ...CLAUDE_MODEL_SELECTION, instanceId: ProviderInstanceId.make("claude-other") },
        archived.source.providerSessionId,
        "claudeAgent",
      );
      const unowned = candidate(CODEX_MODEL_SELECTION, "unowned");
      unowned.thread.omittedMessageCount = 1;
      unowned.worktree = { path: "/workspace/project/.claude/worktrees/feat ", branch: "feat" };
      const unownedPi = candidate(PI_MODEL_SELECTION, "unowned-pi", "pi");
      const importer = yield* makeImporter([
        active,
        archived,
        deleted,
        ownedPi,
        otherInstance,
        unowned,
        unownedPi,
      ]);

      expect(yield* importer.run).toEqual({ importedCount: 3, skippedCount: 0 });
      for (const source of [active, archived, deleted, ownedPi]) {
        const threadId = importId(source);
        expect(yield* Effect.option(projections.getThread(threadId))).toEqual(Option.none());
        expect(yield* events.read({ threadId }).pipe(Stream.runCollect)).toEqual([]);
        expect(yield* runtimeOf(threadId)).toBeUndefined();
      }
      expect(
        yield* Effect.forEach(owners, (id) =>
          projections.getThreadRecords(id, ["providerThreads"]),
        ),
      ).toEqual(before);
      expect(
        new Set(
          importer.published.flatMap((stored) =>
            "event" in stored ? [stored.event.threadId] : [],
          ),
        ),
      ).toEqual(new Set([importId(otherInstance), importId(unowned), importId(unownedPi)]));
      for (const source of [otherInstance, unowned, unownedPi]) {
        const threadId = importId(source);
        const records = yield* projections.getThreadRecords(threadId, [
          "messages",
          "turnItems",
          "providerThreads",
        ]);
        expect(records.messages.map((message) => message.text)).toEqual(["Fix it", "Fixed"]);
        const notices = records.turnItems.filter((item) => item.type === "system_notice");
        if (source === unowned) {
          expect(records.turnItems[0]).toBe(notices[0]);
          expect(notices).toMatchObject([
            {
              ordinal: 1,
              runId: null,
              message: expect.stringContaining("1 earlier message was not imported"),
            },
          ]);
        } else {
          expect(notices).toEqual([]);
        }
        expect(records.thread.historyOrigin).toBe("v1_import");
        expect(records.thread.worktreePath).toBe(source.worktree?.path ?? null);
        expect(records.thread.branch).toBe(source.worktree?.branch ?? null);
        expect(records.thread.activeProviderThreadId).toBe(records.providerThreads[0]?.id);
        expect(records.providerThreads[0]?.nativeThreadRef?.nativeId).toBe(nativeId(source));
        expect(yield* runtimeOf(threadId)).toMatchObject({
          providerInstanceId: source.source.providerInstanceId,
          resumeCursor:
            source.source.provider === "claudeAgent"
              ? { threadId, resume: source.source.providerSessionId }
              : { threadId: nativeId(source) },
          runtimePayload: {
            cwd: source.worktree?.path ?? "/workspace/project",
            importedTranscripts: [source.source],
          },
        });
      }
    }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect(
  "retries failed commits and runtime persistence without replaying committed history",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const events = yield* EventStore.EventStoreV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
      const source = candidate(CODEX_MODEL_SELECTION, "retry");
      const threadId = importId(source);
      const importer = yield* makeImporter([source]);
      yield* sql`CREATE TEMP TRIGGER fail_import BEFORE INSERT ON orchestration_events WHEN NEW.event_type = 'message.updated' BEGIN SELECT RAISE(ABORT, 'test publication failure'); END`;
      expect(yield* importer.run).toEqual({ importedCount: 0, skippedCount: 1 });
      expect(yield* events.read({ threadId }).pipe(Stream.runCollect)).toEqual([]);
      expect(yield* Effect.option(projections.getThread(threadId))).toEqual(Option.none());
      expect(yield* runtimes.list()).toEqual([]);
      expect(importer.published).toEqual([]);
      yield* sql`DROP TRIGGER fail_import`;

      yield* sql`CREATE TEMP TRIGGER fail_runtime BEFORE INSERT ON provider_session_runtime BEGIN SELECT RAISE(ABORT, 'test runtime failure'); END`;
      expect(yield* importer.run).toEqual({ importedCount: 0, skippedCount: 1 });
      const committed = yield* events.read({ threadId }).pipe(Stream.runCollect);
      expect(committed).toHaveLength(6);
      expect(importer.published).toHaveLength(6);
      expect(yield* runtimes.list()).toEqual([]);
      yield* sql`DROP TRIGGER fail_runtime`;

      expect(yield* importer.run).toEqual({ importedCount: 0, skippedCount: 0 });
      expect(yield* importer.run).toEqual({ importedCount: 0, skippedCount: 0 });
      expect(yield* events.read({ threadId }).pipe(Stream.runCollect)).toEqual(committed);
      expect(importer.published).toHaveLength(6);
      expect(
        (yield* projections.getThreadRecords(threadId, ["messages"])).messages.map(
          (message) => message.text,
        ),
      ).toEqual(["Fix it", "Fixed"]);
      expect(yield* runtimeOf(threadId)).toMatchObject({
        providerInstanceId: source.source.providerInstanceId,
        resumeCursor: { threadId: source.source.providerSessionId },
        runtimePayload: { importedTranscripts: [source.source] },
      });
    }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("counts only new threads when re-importing cached and recovered transcripts", () =>
  Effect.gen(function* () {
    const events = yield* EventStore.EventStoreV2;
    const cached = candidate(
      CLAUDE_MODEL_SELECTION,
      "020e7f00-dce6-406b-8ec6-ed90498945d6",
      "claudeAgent",
    );
    const recovered = candidate(CODEX_MODEL_SELECTION, "recovered");
    const initial = yield* makeImporter([cached, recovered]);
    expect(yield* initial.run).toEqual({ importedCount: 2, skippedCount: 0 });
    const before = yield* events.read({ threadId: importId(recovered) }).pipe(Stream.runCollect);
    // The file changed on disk but still holds the imported messages.
    recovered.source.size += 100;
    recovered.source.mtimeMs += 1;
    const duplicate = { ...recovered.source, filePath: "/tmp/duplicate.jsonl" };
    const fresh = candidate(CODEX_MODEL_SELECTION, "fresh");
    const repeated = yield* makeImporter([
      { _tag: "AlreadyImported", source: cached.source },
      recovered,
      { _tag: "Duplicate", source: duplicate },
      fresh,
      { _tag: "Skipped", reason: "limit" },
    ]);

    expect(yield* repeated.run).toEqual({ importedCount: 1, skippedCount: 1 });
    expect(yield* events.read({ threadId: importId(recovered) }).pipe(Stream.runCollect)).toEqual(
      before,
    );
    expect(
      new Set(
        repeated.published.flatMap((stored) => ("event" in stored ? [stored.event.threadId] : [])),
      ),
    ).toEqual(new Set([importId(fresh)]));
    expect(yield* runtimeOf(importId(recovered))).toMatchObject({
      runtimePayload: { importedTranscripts: [recovered.source, duplicate] },
    });
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("re-import brings a continued transcript into an import thread with no runs", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const first = candidate(
      CLAUDE_MODEL_SELECTION,
      "7a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
      "claudeAgent",
    );
    first.thread.contextTokens = 100_000;
    const threadId = importId(first);
    yield* (yield* makeImporter([first])).run;
    const imported = yield* projections.getThreadRecords(threadId, ["runs", "providerThreads"]);
    expect(imported.runs).toEqual([]);
    expect(imported.providerThreads[0]?.contextUsage?.usedTokens).toBe(100_000);

    const continued = candidate(
      CLAUDE_MODEL_SELECTION,
      first.source.providerSessionId,
      "claudeAgent",
    );
    continued.source.size = 200;
    continued.source.mtimeMs = 3;
    continued.thread.contextTokens = 300_000;
    continued.thread.messages.push(
      { role: "user", text: "Continue in the terminal", createdAt: timestamp },
      { role: "assistant", text: "Continued in the terminal", createdAt: timestamp },
    );

    expect(yield* (yield* makeImporter([continued])).run).toMatchObject({ skippedCount: 0 });
    // The window a client opens the thread with.
    const { projection: reimported } = yield* projections.getThreadSnapshotWindow(threadId, {
      rowLimit: 10,
    });
    expect(reimported.messages.map((message) => message.text)).toEqual([
      "Fix it",
      "Fixed",
      "Continue in the terminal",
      "Continued in the terminal",
    ]);
    expect(reimported.providerThreads[0]?.contextUsage?.usedTokens).toBe(300_000);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("re-import brings back a deleted import thread with its continued transcript", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sink = yield* EventSink.EventSinkV2;
    const first = candidate(
      CLAUDE_MODEL_SELECTION,
      "8b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e",
      "claudeAgent",
    );
    const threadId = importId(first);
    yield* (yield* makeImporter([first])).run;
    const { thread } = yield* projections.getThreadRecords(threadId, []);
    yield* sink.write({
      events: [
        {
          id: EventId.make(`${threadId}:deleted`),
          type: "thread.deleted",
          threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: now,
          payload: { ...thread, deletedAt: now, updatedAt: now },
        },
      ],
    });
    const continued = candidate(
      CLAUDE_MODEL_SELECTION,
      first.source.providerSessionId,
      "claudeAgent",
    );
    continued.source.size = 200;
    continued.source.mtimeMs = 3;
    continued.thread.messages.push(
      { role: "user", text: "Continue in the terminal", createdAt: timestamp },
      { role: "assistant", text: "Continued in the terminal", createdAt: timestamp },
    );

    yield* (yield* makeImporter([continued])).run;
    const reimported = yield* projections.getThreadRecords(threadId, ["messages"]);
    expect({
      deletedAt: reimported.thread.deletedAt,
      messages: reimported.messages.map((message) => message.text),
    }).toEqual({
      deletedAt: null,
      messages: ["Fix it", "Fixed", "Continue in the terminal", "Continued in the terminal"],
    });
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("re-import brings back an import thread deleted with its previous project", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sink = yield* EventSink.EventSinkV2;
    const source = candidate(
      CLAUDE_MODEL_SELECTION,
      "9c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f",
      "claudeAgent",
    );
    const threadId = importId(source);
    yield* (yield* makeImporter([source])).run;
    const { thread } = yield* projections.getThreadRecords(threadId, []);
    yield* sink.write({
      events: [
        {
          id: EventId.make(`${threadId}:deleted`),
          type: "thread.deleted",
          threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: now,
          payload: {
            ...thread,
            projectId: ProjectId.make("deleted-project"),
            deletedAt: now,
            updatedAt: now,
          },
        },
      ],
    });

    const result = yield* (yield* makeImporter([source])).run;
    const reimported = yield* projections.getThreadRecords(threadId, ["messages"]);
    expect({
      result,
      projectId: reimported.thread.projectId,
      deletedAt: reimported.thread.deletedAt,
      messages: reimported.messages.map((message) => message.text),
    }).toEqual({
      result: { importedCount: 1, skippedCount: 0 },
      projectId,
      deletedAt: null,
      messages: ["Fix it", "Fixed"],
    });
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("re-import leaves an import thread that has runs at its stored messages", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sink = yield* EventSink.EventSinkV2;
    const first = candidate(CODEX_MODEL_SELECTION, "continued-in-t3");
    const threadId = importId(first);
    yield* (yield* makeImporter([first])).run;
    const { thread } = yield* projections.getThreadRecords(threadId, []);
    yield* sink.write({
      events: [
        {
          id: EventId.make(`${threadId}:run`),
          type: "run.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: RunId.make(`${threadId}:run`),
            threadId,
            ordinal: 1,
            providerInstanceId: thread.providerInstanceId,
            modelSelection: thread.modelSelection,
            providerThreadId: null,
            userMessageId: MessageId.make(`${threadId}:prompt`),
            rootNodeId: null,
            activeAttemptId: null,
            status: "queued",
            requestedAt: now,
            startedAt: null,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
      ],
    });
    const continued = candidate(CODEX_MODEL_SELECTION, first.source.providerSessionId);
    continued.source.size = 200;
    continued.source.mtimeMs = 3;
    continued.thread.messages.push(
      { role: "user", text: "Continue outside T3", createdAt: timestamp },
      { role: "assistant", text: "Native continuation", createdAt: timestamp },
    );

    expect(yield* (yield* makeImporter([continued])).run).toMatchObject({ skippedCount: 1 });
    expect(
      (yield* projections.getThreadRecords(threadId, ["messages"])).messages.map(
        (message) => message.text,
      ),
    ).toEqual(["Fix it", "Fixed"]);

    // A turn run here, then a transcript window that no longer reaches back to "Fixed".
    const turn = [
      { role: "user" as const, text: "Continue here", createdAt: timestamp },
      { role: "assistant" as const, text: "Continued here", createdAt: timestamp },
    ];
    yield* sink.write({
      events: turn.flatMap((message, index) =>
        ImportedHistory.importedMessageEvents({
          prefix: "turn",
          threadId,
          index: index + 2,
          message,
        }),
      ),
    });
    const windowed = candidate(CODEX_MODEL_SELECTION, first.source.providerSessionId);
    windowed.source.size = 300;
    windowed.source.mtimeMs = 4;
    windowed.thread.messages.splice(1, 1, ...turn);

    expect(yield* (yield* makeImporter([windowed])).run).toEqual({
      importedCount: 0,
      skippedCount: 0,
    });
    expect(
      (yield* projections.getThreadRecords(threadId, ["messages"])).messages.map(
        (message) => message.text,
      ),
    ).toEqual(["Fix it", "Fixed", "Continue here", "Continued here"]);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect(
  "copies native session history into the imported thread once, retrying a failed read",
  () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const source = candidate(CODEX_MODEL_SELECTION, "native-history");
      const threadId = yield* seedOwner(source);
      const resolved: Array<ProviderInstanceId> = [];
      const opened: Array<ProviderAdapter.ProviderAdapterOpenSessionInput> = [];
      let closed = false;
      let failRead = true;
      const replayed = (role: "user" | "assistant", text: string) => ({
        createdBy: role === "user" ? ("user" as const) : ("agent" as const),
        creationSource: "provider" as const,
        id: MessageId.make(`replayed:${text}`),
        threadId,
        runId: null,
        nodeId: null,
        role,
        text,
        attachments: [],
        streaming: false,
        createdAt: now,
        updatedAt: now,
      });
      const adapter = makeSnapshotAdapter((input) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            opened.push(input);
            return makeSnapshotRuntime(input, ({ providerThread }) =>
              failRead
                ? Effect.fail(
                    new ProviderAdapter.ProviderAdapterReadThreadSnapshotError({
                      driver: providerThread.driver,
                      providerThreadId: providerThread.id,
                    }),
                  )
                : Effect.succeed({
                    providerThread,
                    providerTurns: [],
                    runtimeRequests: [],
                    reasoningMessageIds: [MessageId.make("replayed:Check the build log")],
                    messages: [
                      replayed("user", "Fix the build"),
                      replayed("assistant", "Check the build log"),
                      replayed("assistant", "Fixed it"),
                      replayed("assistant", " "),
                    ],
                  }),
            );
          }),
          () =>
            Effect.sync(() => {
              closed = true;
            }),
        ),
      );
      const importer = yield* makeImporter([], Effect.void, (instanceId) =>
        Effect.sync(() => {
          resolved.push(instanceId);
          return adapter;
        }),
      );

      const importHistory = importer.importNativeHistory({
        threadId,
        workspaceRoot: "/workspace/project",
      });

      expect((yield* Effect.flip(importHistory))._tag).toBe(
        "ProviderAdapterReadThreadSnapshotError",
      );
      expect(closed).toBe(true);
      expect(
        (yield* projections.getThreadRecords(threadId, [])).thread.historyOrigin,
      ).toBeUndefined();

      failRead = false;
      expect(yield* importHistory).toBe(3);
      expect(resolved).toEqual([
        CODEX_MODEL_SELECTION.instanceId,
        CODEX_MODEL_SELECTION.instanceId,
      ]);
      expect(opened[1]).toMatchObject({
        threadId,
        initialNativeThreadId: source.source.providerSessionId,
        requireExistingSession: true,
        runtimePolicy: { cwd: "/workspace/project" },
      });
      // Forks keep run-less history only for this origin.
      expect((yield* projections.getThreadRecords(threadId, [])).thread.historyOrigin).toBe(
        "v1_import",
      );
      expect(yield* importHistory).toBe(0);
      expect(opened).toHaveLength(2);
      const page = yield* projections.getTimelinePage(threadId, { view: "activity", limit: 10 });
      expect(
        page.items.map(({ item }) => [
          item.type,
          item.runId,
          "text" in item ? item.text : undefined,
        ]),
      ).toEqual([
        ["user_message", null, "Fix the build"],
        ["reasoning", null, "Check the build log"],
        ["assistant_message", null, "Fixed it"],
      ]);
    }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("only marks empty native history as imported when the agent can replay it", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = yield* seedOwner(candidate(CODEX_MODEL_SELECTION, "resume-only"));
    let canReplay = false;
    const adapter = makeSnapshotAdapter((input) =>
      Effect.succeed(
        makeSnapshotRuntime(
          input,
          ({ providerThread }) =>
            Effect.succeed({
              providerThread,
              providerTurns: [],
              runtimeRequests: [],
              messages: [],
            }),
          canReplay,
        ),
      ),
    );
    const importer = yield* makeImporter([], Effect.void, () => Effect.succeed(adapter));
    const importHistory = importer.importNativeHistory({
      threadId,
      workspaceRoot: "/workspace/project",
    });

    expect((yield* Effect.flip(importHistory))._tag).toBe("NativeHistoryUnsupportedError");
    expect(
      (yield* projections.getThreadRecords(threadId, [])).thread.historyOrigin,
    ).toBeUndefined();

    canReplay = true;
    expect(yield* importHistory).toBe(0);
    expect((yield* projections.getThreadRecords(threadId, [])).thread.historyOrigin).toBe(
      "v1_import",
    );
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("releases the ACP import lock when a native session never answers", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const coordinator = yield* AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator;
    const threadId = yield* seedOwner(candidate(CODEX_MODEL_SELECTION, "native-history-hang"));
    const opened = yield* Deferred.make<void>();
    let closed = false;
    // An agent that only resumes sessions and never answers its first session/resume.
    const adapter = makeSnapshotAdapter((input) =>
      Effect.suspend(() => {
        if (!closed) {
          return Effect.addFinalizer(() =>
            Effect.sync(() => {
              closed = true;
            }),
          ).pipe(Effect.andThen(Deferred.succeed(opened, undefined)), Effect.andThen(Effect.never));
        }
        return Effect.succeed(
          makeSnapshotRuntime(input, ({ providerThread }) =>
            Effect.succeed({
              providerThread,
              providerTurns: [],
              runtimeRequests: [],
              messages: [
                {
                  createdBy: "user",
                  creationSource: "provider",
                  id: MessageId.make("replayed:hang"),
                  threadId,
                  runId: null,
                  nodeId: null,
                  role: "user",
                  text: "Fix the build",
                  attachments: [],
                  streaming: false,
                  createdAt: now,
                  updatedAt: now,
                },
              ],
            }),
          ),
        );
      }),
    );
    const importer = yield* makeImporter([], Effect.void, () => Effect.succeed(adapter));
    const importHistory = coordinator.withSessionMutation(
      importer.importNativeHistory({ threadId, workspaceRoot: "/workspace/project" }),
    );

    const importing = yield* importHistory.pipe(Effect.flip, Effect.forkChild);
    yield* Deferred.await(opened);
    // Any other ACP import or delete waits for the same lock.
    const next = yield* coordinator
      .withSessionMutation(Effect.succeed("next"))
      .pipe(Effect.forkChild);
    yield* TestClock.adjust("2 minutes");

    expect((yield* Fiber.join(importing))._tag).toBe("TimeoutError");
    expect(closed).toBe(true);
    expect(yield* Fiber.join(next)).toBe("next");
    expect(
      (yield* projections.getThreadRecords(threadId, [])).thread.historyOrigin,
    ).toBeUndefined();
    expect(yield* importHistory).toBe(1);
    expect((yield* projections.getThreadRecords(threadId, [])).thread.historyOrigin).toBe(
      "v1_import",
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.merge(persistence, AcpRegistryRuntimeCoordinator.layer)),
  ),
);

/**
 * Runs a thread command that read the thread before the history load ended and
 * writes once the importer is about to commit, as an unserialized write would.
 */
const importDuringCommand = Effect.fn(function* (
  name: string,
  command: (thread: OrchestrationV2AppThread) => ReadonlyArray<OrchestrationV2DomainEvent>,
) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sink = yield* EventSink.EventSinkV2;
  const threadId = yield* seedOwner(candidate(CODEX_MODEL_SELECTION, name));
  const lock = yield* ThreadCommandExecutor.make;
  const loaded = yield* Deferred.make<void>();
  const importerCommitting = yield* Deferred.make<void>();
  const commandWritten = yield* Deferred.make<void>();
  const committing = Deferred.succeed(importerCommitting, undefined);
  const adapter = makeSnapshotAdapter((input) =>
    Effect.succeed(
      makeSnapshotRuntime(input, ({ providerThread }) =>
        Deferred.await(loaded).pipe(
          Effect.as({
            providerThread,
            providerTurns: [],
            runtimeRequests: [],
            messages: [
              {
                createdBy: "user" as const,
                creationSource: "provider" as const,
                id: MessageId.make(`replayed:${name}`),
                threadId,
                runId: null,
                nodeId: null,
                role: "user" as const,
                text: "Fix the build",
                attachments: [],
                streaming: false,
                createdAt: now,
                updatedAt: now,
              },
            ],
          }),
        ),
      ),
    ),
  );
  const importer = yield* makeImporter(
    [],
    committing.pipe(Effect.andThen(Deferred.await(commandWritten))),
    () => Effect.succeed(adapter),
    {
      ...lock,
      withLock: (key, effect) => committing.pipe(Effect.andThen(lock.withLock(key, effect))),
    },
  );
  const commanding = yield* Effect.forkScoped(
    lock.withLock(
      threadId,
      Effect.gen(function* () {
        const { thread } = yield* projections.getThreadRecords(threadId, []);
        yield* Deferred.succeed(loaded, undefined);
        yield* Deferred.await(importerCommitting);
        yield* sink.write({ events: command(thread) });
        yield* Deferred.succeed(commandWritten, undefined);
      }),
    ),
  );
  const imported = yield* importer.importNativeHistory({
    threadId,
    workspaceRoot: "/workspace/project",
  });
  yield* Fiber.join(commanding);
  const records = yield* projections.getThreadRecords(threadId, ["runs"]);
  const page = yield* projections.getTimelinePage(threadId, { view: "messages", limit: 10 });
  return { imported, thread: records.thread, runs: records.runs, items: page.items };
});

it.effect("skips the native history when a run starts while it loads", () =>
  Effect.gen(function* () {
    const result = yield* importDuringCommand("run-during-load", (thread) => [
      {
        id: EventId.make(`${thread.id}:run`),
        type: "run.updated",
        threadId: thread.id,
        occurredAt: now,
        payload: {
          id: RunId.make(`${thread.id}:run`),
          threadId: thread.id,
          ordinal: 1,
          providerInstanceId: thread.providerInstanceId,
          modelSelection: thread.modelSelection,
          providerThreadId: null,
          userMessageId: MessageId.make(`${thread.id}:prompt`),
          rootNodeId: null,
          activeAttemptId: null,
          status: "queued",
          requestedAt: now,
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      },
    ]);
    expect(result.imported).toBe(0);
    expect(result.runs).toHaveLength(1);
    expect(result.thread.historyOrigin).toBeUndefined();
    expect(result.items).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect(
  "imports into the active list and later appends only the messages it has not seen",
  () => {
    const writes: Array<ReadonlyArray<OrchestrationV2DomainEvent>> = [];
    let runs: Array<unknown> = [];
    const messages = new Map<string, unknown>();
    const claudeSessionId = "11111111-1111-4111-8111-111111111111";
    const claudeInstanceId = ProviderInstanceId.make("claudeAgent");
    const claudeThreadId = ThreadId.make(`import:${claudeInstanceId}:${claudeSessionId}`);
    const source = {
      provider: "claudeAgent" as const,
      providerInstanceId: claudeInstanceId,
      providerSessionId: claudeSessionId,
      filePath: "/tmp/session.jsonl",
      size: 100,
      mtimeMs: 2,
      device: 3,
      inode: 4,
      birthtimeMs: 1,
    };
    const thread = (texts: ReadonlyArray<string>) => ({
      source: "claudeAgent" as const,
      providerInstanceId: claudeInstanceId,
      providerSessionId: claudeSessionId,
      title: "Desktop chat",
      model: null,
      createdAt: "2026-09-01T10:00:00.000Z",
      updatedAt: "2026-09-01T10:01:00.000Z",
      omittedMessageCount: 0,
      contextTokens: null,
      messages: texts.map((text, index) => ({
        role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
        text,
        createdAt: "2026-09-01T10:00:00.000Z",
      })),
    });
    const layerTest = AgentSessionImporter.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          ServerSettings.layerTest(),
          Layer.mock(AgentSessionScanner.AgentSessionScanner)({}),
          Layer.mock(ProjectService.ProjectService)({}),
          Layer.mock(Orchestrator.OrchestratorV2)({
            getThreadRecords: () =>
              writes.length === 0
                ? Effect.fail(
                    new Orchestrator.OrchestratorProjectionError({ threadId: claudeThreadId }),
                  )
                : Effect.succeed({
                    thread: {
                      id: claudeThreadId,
                      projectId,
                      historyOrigin: "v1_import",
                      deletedAt: null,
                    },
                    runs,
                    messages: [...messages.values()],
                    providerThreads: [],
                    providerTurns: [],
                  } as never),
          }),
          Layer.mock(EventSink.EventSinkV2)({
            write: (input) =>
              Effect.sync(() => {
                writes.push(input.events);
                for (const event of input.events) {
                  if (event.type === "message.updated")
                    messages.set(event.payload.id, event.payload);
                }
                return [];
              }),
          }),
          Layer.mock(ProviderSessionRuntime.ProviderSessionRuntimeRepository)({
            upsert: () => Effect.void,
            recordImportedTranscript: () => Effect.void,
          }),
          layerIdAllocator,
          Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
          ThreadCommandExecutor.layer,
          ProjectionMaintenance.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
        ),
      ),
    );

    return Effect.gen(function* () {
      const importer = yield* AgentSessionImporter.AgentSessionImporter;
      yield* importer.importThread({
        projectId,
        workspaceRoot: "/workspace/project",
        threadId: claudeThreadId,
        thread: thread(["Fix it", "Fixed"]),
        source,
        activeAt: DateTime.makeUnsafe("2026-10-05T09:00:00.000Z"),
      });
      const created = writes[0]?.find((event) => event.type === "thread.created");
      expect(created?.payload).toMatchObject({ settledOverride: "active", settledAt: null });
      expect(
        created?.type === "thread.created" && created.payload.unsettledAt != null
          ? DateTime.formatIso(created.payload.unsettledAt)
          : null,
      ).toBe("2026-10-05T09:00:00.000Z");

      const longer = thread(["Fix it", "Fixed", "Now the header", "Done"]);
      expect(
        yield* importer.appendImportedMessages({
          threadId: claudeThreadId,
          thread: longer,
          source,
        }),
      ).toBe(2);
      expect(
        writes[1]
          ?.filter((event) => event.type === "message.updated")
          .map((event) => event.payload.text),
      ).toEqual(["Now the header", "Done"]);
      expect(
        yield* importer.appendImportedMessages({
          threadId: claudeThreadId,
          thread: longer,
          source,
        }),
      ).toBe(0);

      // Once a turn ran in T3 Code, its copy of the session is the live one.
      runs = [{ userMessageId: "message-sent-in-t3", status: "completed" }];
      expect(
        yield* importer.appendImportedMessages({
          threadId: claudeThreadId,
          thread: thread(["Fix it", "Fixed", "Now the header", "Done", "More"]),
          source,
        }),
      ).toBe(0);
      expect(yield* importer.isUntouchedImport(claudeThreadId)).toBe(false);
    }).pipe(Effect.provide(layerTest));
  },
);

it.effect("imports a transcript with background tool calls as a thread at rest", () => {
  const claudeSessionId = "22222222-2222-4222-8222-222222222222";
  const claudeInstanceId = ProviderInstanceId.make("claudeAgent");
  const claudeThreadId = ThreadId.make(`import:${claudeInstanceId}:${claudeSessionId}`);
  const record = (at: string, type: "user" | "assistant", content: unknown) =>
    JSON.stringify({
      type,
      sessionId: claudeSessionId,
      cwd: "/workspace/project",
      isSidechain: false,
      timestamp: at,
      message:
        type === "user"
          ? { role: "user", content }
          : { role: "assistant", model: "claude-opus-5", type: "message", content },
    });
  const toolUse = (id: string, name: string, input: unknown) => ({
    type: "tool_use",
    id,
    name,
    input,
  });
  // Shapes copied from Claude Code transcripts: background Bash, Monitor and a
  // background Agent start whose completions never appear in the transcript.
  const contents = [
    record("2026-09-01T10:00:00.000Z", "user", "Run the checks"),
    record("2026-09-01T10:00:01.000Z", "assistant", [
      toolUse("toolu_bash", "Bash", {
        command: "pnpm typecheck 2>&1 | tail -30",
        description: "Run typecheck",
        run_in_background: true,
      }),
    ]),
    record("2026-09-01T10:00:02.000Z", "user", [
      { tool_use_id: "toolu_bash", type: "tool_result", content: "Command running in background" },
    ]),
    record("2026-09-01T10:00:03.000Z", "assistant", [
      toolUse("toolu_monitor", "Monitor", {
        command: "until grep -q done /tmp/out; do sleep 5; done",
        description: "typecheck finishes",
        timeout_ms: 300000,
        persistent: false,
      }),
      toolUse("toolu_agent", "Agent", {
        subagent_type: "Explore",
        description: "Trace the bug",
        prompt: "Find the cause",
        run_in_background: true,
      }),
    ]),
    record("2026-09-01T10:00:04.000Z", "assistant", [
      { type: "text", text: "Checks are running." },
    ]),
  ].join("\n");
  const thread = AgentSessionScanner.parseAgentSessionTranscript({
    source: "claudeAgent",
    providerInstanceId: claudeInstanceId,
    fallbackSessionId: claudeSessionId,
    lastActiveAtMs: Date.parse("2026-09-01T10:00:04.000Z"),
    contents,
  });
  const storeLayer = ProjectionStore.layer.pipe(
    Layer.provide(NodeCrypto.layerDigest),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );
  const importerLayer = Layer.unwrap(
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      return AgentSessionImporter.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            ServerSettings.layerTest(),
            Layer.mock(AgentSessionScanner.AgentSessionScanner)({}),
            Layer.mock(ProjectService.ProjectService)({}),
            Layer.mock(Orchestrator.OrchestratorV2)({
              getThreadRecords: () =>
                Effect.fail(
                  new Orchestrator.OrchestratorProjectionError({ threadId: claudeThreadId }),
                ),
            }),
            Layer.mock(EventSink.EventSinkV2)({
              write: (input) =>
                Effect.forEach(input.events, (event) => store.apply(event)).pipe(
                  Effect.as([]),
                  Effect.orDie,
                ),
            }),
            Layer.mock(ProviderSessionRuntime.ProviderSessionRuntimeRepository)({
              upsert: () => Effect.void,
              recordImportedTranscript: () => Effect.void,
            }),
            layerIdAllocator,
            Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
            ThreadCommandExecutor.layer,
            ProjectionMaintenance.layer,
          ),
        ),
      );
    }),
  );

  return Effect.gen(function* () {
    expect(thread?.messages.map((message) => message.text)).toEqual([
      "Run the checks",
      "Checks are running.",
    ]);
    const importer = yield* AgentSessionImporter.AgentSessionImporter;
    yield* importer.importThread({
      projectId,
      workspaceRoot: "/workspace/project",
      threadId: claudeThreadId,
      thread: thread!,
      source: {
        provider: "claudeAgent",
        providerInstanceId: claudeInstanceId,
        providerSessionId: claudeSessionId,
        filePath: "/tmp/session.jsonl",
        size: contents.length,
        mtimeMs: 2,
        device: 3,
        inode: 4,
        birthtimeMs: 1,
      },
      activeAt: DateTime.makeUnsafe("2026-10-05T09:00:00.000Z"),
    });
    const shell = yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadShell(claudeThreadId);
    expect(shell).toMatchObject({
      activeRunId: null,
      status: "idle",
      pendingBackgroundTasks: [],
    });
  }).pipe(Effect.provide(Layer.provideMerge(importerLayer, storeLayer)));
});

const claudeInstanceId = ProviderInstanceId.make("claudeAgent");
const rewindSessionId = "33333333-3333-4333-8333-333333333333";
const rewindThreadId = ThreadId.make(`import:${claudeInstanceId}:${rewindSessionId}`);
const rewindSource = {
  provider: "claudeAgent" as const,
  providerInstanceId: claudeInstanceId,
  providerSessionId: rewindSessionId,
  filePath: "/tmp/rewind-session.jsonl",
  size: 100,
  mtimeMs: 2,
  device: 3,
  inode: 4,
  birthtimeMs: 1,
};

/** A Claude Code transcript as written to disk: prompt, tool call, tool result, reply. */
function claudeTranscript(
  turns: ReadonlyArray<{ readonly prompt: string; readonly reply?: string }>,
): string {
  let parentUuid: string | null = null;
  let second = 0;
  const records: Array<Record<string, unknown>> = [];
  const push = (record: Record<string, unknown>) => {
    const uuid = record.uuid as string;
    records.push({
      sessionId: rewindSessionId,
      cwd: "/workspace/project",
      isSidechain: false,
      parentUuid,
      timestamp: DateTime.formatIso(
        DateTime.add(DateTime.makeUnsafe("2026-09-01T10:00:00.000Z"), { seconds: second++ }),
      ),
      ...record,
    });
    parentUuid = uuid;
  };
  turns.forEach(({ prompt, reply }, index) => {
    const n = index + 1;
    push({ type: "user", uuid: `prompt-${n}`, message: { role: "user", content: prompt } });
    records.push({
      type: "file-history-snapshot",
      messageId: `prompt-${n}`,
      snapshot: { messageId: `prompt-${n}`, trackedFileBackups: {} },
      isSnapshotUpdate: false,
    });
    if (reply === undefined) return;
    push({
      type: "assistant",
      uuid: `reply-${n}-tool`,
      message: { role: "assistant", model: "claude-opus-5", content: [{ type: "tool_use" }] },
    });
    push({
      type: "user",
      uuid: `tool-result-${n}`,
      message: { role: "user", content: [{ type: "tool_result", content: "ok" }] },
    });
    push({
      type: "assistant",
      uuid: `reply-${n}`,
      message: {
        role: "assistant",
        model: "claude-opus-5",
        content: [{ type: "text", text: reply }],
      },
    });
  });
  return records.map((record) => JSON.stringify(record)).join("\n");
}

function parseClaudeTranscript(
  contents: string,
  options?: { readonly allMessages?: boolean },
): AgentSessionScanner.AgentSessionThread {
  const thread = AgentSessionScanner.parseAgentSessionTranscript({
    source: "claudeAgent",
    providerInstanceId: claudeInstanceId,
    fallbackSessionId: rewindSessionId,
    lastActiveAtMs: Date.parse("2026-09-01T11:00:00.000Z"),
    contents,
    ...options,
  });
  if (thread === null) throw new Error("transcript did not parse");
  return thread;
}

/** The importer and the rewind heal over a real projection store, as the server runs them. */
const storeBackedImporter = (input?: {
  readonly scanner?: Partial<AgentSessionScanner.AgentSessionScanner["Service"]>;
  readonly runtimes?: Partial<ProviderSessionRuntime.ProviderSessionRuntimeRepository["Service"]>;
}) => {
  const storeLayer = ProjectionStore.layer.pipe(
    Layer.provide(NodeCrypto.layerDigest),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );
  const runtimesLayer = Layer.mock(ProviderSessionRuntime.ProviderSessionRuntimeRepository)({
    upsert: () => Effect.void,
    recordImportedTranscript: () => Effect.void,
    list: () => Effect.succeed([]),
    ...input?.runtimes,
  });
  const importerLayer = Layer.unwrap(
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      return AgentSessionImporter.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            ServerSettings.layerTest(),
            Layer.mock(AgentSessionScanner.AgentSessionScanner)(input?.scanner ?? {}),
            Layer.mock(ProjectService.ProjectService)({
              getById: () =>
                Effect.succeedSome({
                  id: projectId,
                  workspaceRoot: "/workspace/project",
                } as never),
            }),
            Layer.mock(Orchestrator.OrchestratorV2)({
              getThreadRecords: (threadId, fields, filter) =>
                store
                  .getThreadRecords(threadId, fields, filter)
                  .pipe(
                    Effect.mapError(
                      (cause) => new Orchestrator.OrchestratorProjectionError({ threadId, cause }),
                    ),
                  ),
            }),
            Layer.mock(EventSink.EventSinkV2)({
              write: (write) =>
                Effect.forEach(write.events, (event) => store.apply(event)).pipe(
                  Effect.as([]),
                  Effect.orDie,
                ),
            }),
            runtimesLayer,
            layerIdAllocator,
            Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
            ThreadCommandExecutor.layer,
            ProjectionMaintenance.layer,
          ),
        ),
      );
    }),
  );
  return ImportedRewindHeal.layer.pipe(
    Layer.provideMerge(importerLayer),
    Layer.provide(runtimesLayer),
    Layer.provideMerge(storeLayer),
  );
};

/**
 * What a rewind to just before each prompt of an imported thread would use:
 * the Claude uuid the resumed session continues after (null: the session
 * starts over) and the prompt uuid Claude restores files by.
 */
const rewindPoints = Effect.fn("rewindPoints")(function* (threadId: ThreadId) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const records = yield* store.getThreadRecords(threadId, [
    "messages",
    "runs",
    "attempts",
    "providerTurns",
  ]);
  const turnOf = (run: OrchestrationV2Run) => {
    const attempt = records.attempts.find((candidate) => candidate.id === run.activeAttemptId);
    return records.providerTurns.find((turn) => turn.runAttemptId === attempt?.id);
  };
  return records.messages
    .filter((message) => message.role === "user")
    .map((message) => {
      const run = records.runs.find((candidate) => candidate.userMessageId === message.id);
      if (run === undefined) return { prompt: message.text, rewind: "none" as const };
      const previous = previousConversationRun(records, run);
      return {
        prompt: message.text,
        resumeAfter:
          previous === undefined
            ? (threadStartResumeAt(records.providerTurns, turnOf(run)!.providerThreadId) ?? null)
            : (turnOf(previous)?.nativeTurnRef?.nativeId ?? "missing"),
        restoreFilesBy: turnOf(run)?.nativeUserMessageId ?? "missing",
        hiddenWithIt: records.messages
          .filter((candidate) => candidate.runId === run.id)
          .map((candidate) => candidate.text),
      };
    });
});

it.effect("gives every prompt of a new Claude import a rewind point", () =>
  Effect.gen(function* () {
    const importer = yield* AgentSessionImporter.AgentSessionImporter;
    yield* importer.importThread({
      projectId,
      workspaceRoot: "/workspace/project",
      threadId: rewindThreadId,
      thread: parseClaudeTranscript(
        claudeTranscript([
          { prompt: "Create notes.md", reply: "Created notes.md." },
          { prompt: "Add a title", reply: "Added the title." },
        ]),
      ),
      source: rewindSource,
    });

    expect(yield* rewindPoints(rewindThreadId)).toEqual([
      {
        prompt: "Create notes.md",
        resumeAfter: null,
        restoreFilesBy: "prompt-1",
        hiddenWithIt: ["Create notes.md", "Created notes.md."],
      },
      {
        prompt: "Add a title",
        resumeAfter: "reply-1",
        restoreFilesBy: "prompt-2",
        hiddenWithIt: ["Add a title", "Added the title."],
      },
    ]);
    const shell = yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadShell(rewindThreadId);
    // At rest like a native thread whose last turn finished, so it reads as ready.
    expect(shell).toMatchObject({ activeRunId: null, status: "completed" });
  }).pipe(Effect.provide(storeBackedImporter())),
);

it.effect("keeps rewind points current as the desktop app's transcript grows", () =>
  Effect.gen(function* () {
    const importer = yield* AgentSessionImporter.AgentSessionImporter;
    yield* importer.importThread({
      projectId,
      workspaceRoot: "/workspace/project",
      threadId: rewindThreadId,
      // Imported while Claude was still on the first prompt.
      thread: parseClaudeTranscript(claudeTranscript([{ prompt: "Create notes.md" }])),
      source: rewindSource,
    });
    const grown = parseClaudeTranscript(
      claudeTranscript([
        { prompt: "Create notes.md", reply: "Created notes.md." },
        { prompt: "Add a title", reply: "Added the title." },
      ]),
    );

    expect(
      yield* importer.appendImportedMessages({
        threadId: rewindThreadId,
        thread: grown,
        source: rewindSource,
      }),
    ).toBe(3);
    expect(
      yield* importer.appendImportedMessages({
        threadId: rewindThreadId,
        thread: grown,
        source: rewindSource,
      }),
    ).toBe(0);

    expect(yield* rewindPoints(rewindThreadId)).toEqual([
      expect.objectContaining({ prompt: "Create notes.md", resumeAfter: null }),
      {
        prompt: "Add a title",
        resumeAfter: "reply-1",
        restoreFilesBy: "prompt-2",
        hiddenWithIt: ["Add a title", "Added the title."],
      },
    ]);
    expect(yield* importer.isUntouchedImport(rewindThreadId)).toBe(true);
  }).pipe(Effect.provide(storeBackedImporter())),
);

it.effect("heals chats imported before rewind points, once, from their transcripts", () => {
  const transcript = parseClaudeTranscript(
    claudeTranscript([
      { prompt: "Create notes.md", reply: "Created notes.md." },
      { prompt: "Add a title", reply: "Added the title." },
    ]),
  );
  // What the importer wrote before it kept transcript uuids.
  const beforeRewindPoints = {
    ...transcript,
    messages: transcript.messages.map(
      ({ nativeUserMessageId: _id, nativeTurnId: _turn, ...message }) => message,
    ),
  };
  const nativeThreadId = ThreadId.make("thread-started-in-t3");
  const reads: Array<string> = [];
  return Effect.gen(function* () {
    const importer = yield* AgentSessionImporter.AgentSessionImporter;
    const heal = yield* ImportedRewindHeal.ImportedRewindHeal;
    yield* importer.importThread({
      projectId,
      workspaceRoot: "/workspace/project",
      threadId: rewindThreadId,
      thread: beforeRewindPoints,
      source: rewindSource,
    });
    expect(yield* rewindPoints(rewindThreadId)).toEqual([
      { prompt: "Create notes.md", rewind: "none" },
      { prompt: "Add a title", rewind: "none" },
    ]);

    expect(yield* heal.run()).toBe(1);
    expect(yield* rewindPoints(rewindThreadId)).toEqual([
      {
        prompt: "Create notes.md",
        resumeAfter: null,
        restoreFilesBy: "prompt-1",
        hiddenWithIt: ["Create notes.md", "Created notes.md."],
      },
      {
        prompt: "Add a title",
        resumeAfter: "reply-1",
        restoreFilesBy: "prompt-2",
        hiddenWithIt: ["Add a title", "Added the title."],
      },
    ]);

    const store = yield* ProjectionStore.ProjectionStoreV2;
    const before = yield* store.getThreadRecords(rewindThreadId, ["messages", "runs"]);
    expect(yield* heal.run()).toBe(0);
    const after = yield* store.getThreadRecords(rewindThreadId, ["messages", "runs"]);
    expect(after.messages).toEqual(before.messages);
    expect(after.runs).toEqual(before.runs);
    // A thread started in T3 Code is never read, and a healed one is not read again.
    expect(reads).toEqual([rewindSource.filePath]);
  }).pipe(
    Effect.provide(
      storeBackedImporter({
        runtimes: {
          list: () =>
            Effect.succeed([
              {
                threadId: nativeThreadId,
                providerName: "claudeAgent",
                runtimePayload: { importedTranscripts: [{ ...rewindSource, filePath: "/native" }] },
              },
              {
                threadId: rewindThreadId,
                providerName: "claudeAgent",
                runtimePayload: { cwd: "/workspace/project", importedTranscripts: [rewindSource] },
              },
            ] as never),
        },
        scanner: {
          readThread: (input) =>
            Effect.sync(() => {
              reads.push(input.filePath);
              return Option.some({ thread: transcript, source: rewindSource });
            }),
        },
      }),
    ),
  );
});

it.live("a first turn sent while the heal reads the transcript keeps its own run", () => {
  const transcript = parseClaudeTranscript(
    claudeTranscript([
      { prompt: "Create notes.md", reply: "Created notes.md." },
      { prompt: "Add a title", reply: "Added the title." },
    ]),
  );
  const beforeRewindPoints = {
    ...transcript,
    messages: transcript.messages.map(
      ({ nativeUserMessageId: _id, nativeTurnId: _turn, ...message }) => message,
    ),
  };
  return Effect.gen(function* () {
    const reading = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const importerLayer = storeBackedImporter({
      runtimes: {
        list: () =>
          Effect.succeed([
            {
              threadId: rewindThreadId,
              providerName: "claudeAgent",
              runtimePayload: { cwd: "/workspace/project", importedTranscripts: [rewindSource] },
            },
          ] as never),
      },
      scanner: {
        readThread: () =>
          Deferred.succeed(reading, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as(Option.some({ thread: transcript, source: rewindSource })),
          ),
      },
    });
    yield* Effect.gen(function* () {
      const importer = yield* AgentSessionImporter.AgentSessionImporter;
      const heal = yield* ImportedRewindHeal.ImportedRewindHeal;
      const threadLocks = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const ids = yield* IdAllocator.IdAllocatorV2;
      yield* importer.importThread({
        projectId,
        workspaceRoot: "/workspace/project",
        threadId: rewindThreadId,
        thread: beforeRewindPoints,
        source: rewindSource,
      });

      const healing = yield* Effect.forkChild(heal.run());
      yield* Deferred.await(reading);
      // What starting a turn does under the thread's dispatch lock: the next
      // ordinal, and the run id the orchestrator derives from it.
      const firstTurn = yield* Effect.forkChild(
        threadLocks.withLock(
          rewindThreadId,
          Effect.gen(function* () {
            const records = yield* store.getThreadRecords(rewindThreadId, [
              "runs",
              "providerThreads",
            ]);
            const ordinal = records.runs.length + 1;
            const events = claudeTurnRunInT3Code({
              providerThread: records.providerThreads[0]!,
              ordinal,
              providerTurnOrdinal: ordinal,
              prompt: "Sent right after the restart",
              reply: "Done in T3 Code.",
              nativeReplyId: "reply-live",
              at: "2026-09-02T09:00:00.000Z",
              runId: ids.derive.run({ threadId: rewindThreadId, ordinal }),
            });
            yield* Effect.forEach(events, (event) => store.apply(event));
          }),
        ),
      );
      // Give the turn every chance to land while the heal is still reading.
      yield* Fiber.await(firstTurn).pipe(Effect.timeoutOption("200 millis"));
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(healing);
      yield* Fiber.join(firstTurn);

      const records = yield* store.getThreadRecords(rewindThreadId, ["messages", "runs"]);
      expect(
        records.messages
          .filter((message) => message.role === "user")
          .map((message) => ({
            prompt: message.text,
            ownRun:
              records.runs.find((run) => run.id === message.runId)?.userMessageId === message.id,
          })),
      ).toEqual([
        { prompt: "Create notes.md", ownRun: true },
        { prompt: "Add a title", ownRun: true },
        { prompt: "Sent right after the restart", ownRun: true },
      ]);
      expect(new Set(records.runs.map((run) => run.ordinal)).size).toBe(3);
    }).pipe(
      Effect.provide(Layer.mergeAll(importerLayer, ThreadCommandExecutor.layer, layerIdAllocator)),
    );
  });
});

it.live("a first turn sent while the mirror appends desktop messages keeps its own run", () => {
  const imported = parseClaudeTranscript(
    claudeTranscript([{ prompt: "Create notes.md", reply: "Created notes.md." }]),
  );
  // The desktop app went on in the same session after the import.
  const grown = parseClaudeTranscript(
    claudeTranscript([
      { prompt: "Create notes.md", reply: "Created notes.md." },
      { prompt: "Add a title", reply: "Added the title." },
    ]),
  );
  const claudeHome = "/claude-home";
  const workspaceRoot = "/workspace/project";
  // Already in T3 Code's Claude home, so the hand-off copies nothing.
  const transcriptPath = `${claudeHome}/projects/${ClaudeSessionSources.encodeClaudeProjectDir(workspaceRoot)}/${rewindSessionId}.jsonl`;
  const scanner = {
    providerHomes: () =>
      Effect.succeed([{ providerInstanceId: claudeInstanceId, homePath: claudeHome }] as never),
    readThread: () => Effect.succeedSome({ thread: grown, source: rewindSource }),
  };
  const importerLayer = storeBackedImporter({ scanner });
  const resumeLayer = AgentSessionResume.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        importerLayer,
        Layer.mock(AgentSessionScanner.AgentSessionScanner)(scanner),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(ServerSettings.ServerSettingsService)({}),
        FileSystem.layerNoop({}),
        Path.layer,
      ),
    ),
  );
  return Effect.gen(function* () {
    const importer = yield* AgentSessionImporter.AgentSessionImporter;
    const resume = yield* AgentSessionResume.AgentSessionResume;
    const threadLocks = yield* ThreadCommandExecutor.ThreadCommandExecutor;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const ids = yield* IdAllocator.IdAllocatorV2;
    yield* importer.importThread({
      projectId,
      workspaceRoot,
      threadId: rewindThreadId,
      thread: imported,
      source: rewindSource,
    });

    const planned = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    // What starting a turn does under the thread's dispatch lock: read the
    // next ordinal, do the work of starting the turn, then write its run.
    const firstTurn = yield* Effect.forkChild(
      threadLocks.withLock(
        rewindThreadId,
        Effect.gen(function* () {
          const records = yield* store.getThreadRecords(rewindThreadId, [
            "runs",
            "providerThreads",
          ]);
          const ordinal = records.runs.length + 1;
          yield* Deferred.succeed(planned, undefined);
          yield* Deferred.await(release);
          const events = claudeTurnRunInT3Code({
            providerThread: records.providerThreads[0]!,
            ordinal,
            providerTurnOrdinal: ordinal,
            prompt: "Sent from T3 Code",
            reply: "Done in T3 Code.",
            nativeReplyId: "reply-live",
            at: "2026-09-02T09:00:00.000Z",
            runId: ids.derive.run({ threadId: rewindThreadId, ordinal }),
          });
          yield* Effect.forEach(events, (event) => store.apply(event));
        }),
      ),
    );
    yield* Deferred.await(planned);
    const mirroring = yield* Effect.forkChild(
      resume.refreshSession({
        project: { id: projectId, workspaceRoot },
        session: {
          providerSessionId: rewindSessionId,
          title: "Rewind session",
          updatedAtMs: 2,
          origin: "desktop",
          archived: false,
          transcriptPath,
          cwd: workspaceRoot,
        },
        threadId: rewindThreadId,
      }),
    );
    // Give the mirror every chance to append while the turn is being started.
    yield* Fiber.await(mirroring).pipe(Effect.timeoutOption("200 millis"));
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(firstTurn);
    yield* Fiber.join(mirroring);

    const records = yield* store.getThreadRecords(rewindThreadId, ["messages", "runs"]);
    const prompts = records.messages
      .filter((message) => message.role === "user")
      .map((message) => ({
        prompt: message.text,
        ownRun: records.runs.find((run) => run.id === message.runId)?.userMessageId === message.id,
      }));
    expect(prompts).toContainEqual({ prompt: "Sent from T3 Code", ownRun: true });
    expect(prompts.every((prompt) => prompt.ownRun)).toBe(true);
    expect(new Set(records.runs.map((run) => run.ordinal)).size).toBe(records.runs.length);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(resumeLayer, importerLayer, ThreadCommandExecutor.layer, layerIdAllocator),
    ),
  );
});

/** `count` Claude turns, "Prompt n" answered by "Reply n", as the desktop app writes them. */
const longChat = (count: number) =>
  claudeTranscript(
    Array.from({ length: count }, (_, index) => ({
      prompt: `Prompt ${index + 1}`,
      reply: `Reply ${index + 1}`,
    })),
  );

/** What the importer wrote before it kept transcript uuids. */
const withoutRewindPoints = (
  thread: AgentSessionScanner.AgentSessionThread,
): AgentSessionScanner.AgentSessionThread => ({
  ...thread,
  messages: thread.messages.map(
    ({ nativeUserMessageId: _id, nativeTurnId: _turn, ...message }) => message,
  ),
});

/** A transcript the scanner reads capped, as imports and the mirror do, or whole. */
const transcriptReader = (contents: string, reads?: Array<{ readonly allMessages: boolean }>) => ({
  readThread: (input: { readonly allMessages?: boolean }) =>
    Effect.sync(() => {
      reads?.push({ allMessages: input.allMessages === true });
      return Option.some({
        thread: parseClaudeTranscript(contents, { allMessages: input.allMessages === true }),
        source: rewindSource,
      });
    }),
});

const importRow = {
  threadId: rewindThreadId,
  providerName: "claudeAgent",
  runtimePayload: { cwd: "/workspace/project", importedTranscripts: [rewindSource] },
};

it.effect("heals a long chat whose kept messages shifted since it was imported", () =>
  Effect.gen(function* () {
    const importer = yield* AgentSessionImporter.AgentSessionImporter;
    const heal = yield* ImportedRewindHeal.ImportedRewindHeal;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    // Imported at 110 turns: the first prompt, then the last 199 messages.
    yield* importer.importThread({
      projectId,
      workspaceRoot: "/workspace/project",
      threadId: rewindThreadId,
      thread: withoutRewindPoints(parseClaudeTranscript(longChat(110))),
      source: rewindSource,
    });
    const imported = yield* store.getThreadRecords(rewindThreadId, ["messages"]);
    expect(imported.messages.slice(0, 3).map((message) => message.text)).toEqual([
      "Prompt 1",
      "Reply 11",
      "Prompt 12",
    ]);

    // The desktop chat has since grown to 130 turns, so its newest 199 messages start later.
    expect(yield* heal.run()).toBe(1);

    const points = yield* rewindPoints(rewindThreadId);
    expect(points).toHaveLength(100);
    expect(points[0]).toEqual({
      prompt: "Prompt 1",
      resumeAfter: null,
      restoreFilesBy: "prompt-1",
      // Turns 2 to 10 were never shown; Claude's own session still holds them.
      hiddenWithIt: ["Prompt 1", "Reply 11"],
    });
    expect(points[1]).toEqual({
      prompt: "Prompt 12",
      resumeAfter: "reply-11",
      restoreFilesBy: "prompt-12",
      hiddenWithIt: ["Prompt 12", "Reply 12"],
    });
    expect(points.at(-1)).toEqual({
      prompt: "Prompt 110",
      resumeAfter: "reply-109",
      restoreFilesBy: "prompt-110",
      hiddenWithIt: ["Prompt 110", "Reply 110"],
    });
    expect(
      points.filter(
        (point) =>
          "restoreFilesBy" in point &&
          point.restoreFilesBy !== point.prompt.replace("Prompt ", "prompt-"),
      ),
    ).toEqual([]);
    const healed = yield* store.getThreadRecords(rewindThreadId, ["messages"]);
    expect(healed.messages.map((message) => message.text)).toEqual(
      imported.messages.map((message) => message.text),
    );

    const runs = (yield* store.getThreadRecords(rewindThreadId, ["runs"])).runs;
    expect(yield* heal.run()).toBe(0);
    expect((yield* store.getThreadRecords(rewindThreadId, ["runs"])).runs).toEqual(runs);
  }).pipe(
    Effect.provide(
      storeBackedImporter({
        runtimes: { list: () => Effect.succeed([importRow] as never) },
        scanner: transcriptReader(longChat(130)),
      }),
    ),
  ),
);

/** The desktop app writing the records of turns `from` to `to` of `contents` again, after them. */
const withRewrittenHistory = (contents: string, from: number, to: number) => {
  const lines = contents.split("\n");
  // claudeTranscript writes five records per answered turn.
  const block = lines.slice((from - 1) * 5, to * 5).map((line) => {
    const record = JSON.parse(line) as Record<string, unknown>;
    return JSON.stringify({ ...record, slug: "rewritten", gitBranch: "main", promptId: "again" });
  });
  return [...lines.slice(0, to * 5), ...block, ...lines.slice(to * 5)].join("\n");
};

it.effect("heals a chat whose transcript the desktop app wrote parts of again", () =>
  Effect.gen(function* () {
    const importer = yield* AgentSessionImporter.AgentSessionImporter;
    const heal = yield* ImportedRewindHeal.ImportedRewindHeal;
    yield* importer.importThread({
      projectId,
      workspaceRoot: "/workspace/project",
      threadId: rewindThreadId,
      thread: withoutRewindPoints(parseClaudeTranscript(longChat(3))),
      source: rewindSource,
    });

    expect(yield* heal.run()).toBe(1);

    expect(yield* rewindPoints(rewindThreadId)).toEqual([
      {
        prompt: "Prompt 1",
        resumeAfter: null,
        restoreFilesBy: "prompt-1",
        hiddenWithIt: ["Prompt 1", "Reply 1"],
      },
      {
        prompt: "Prompt 2",
        resumeAfter: "reply-1",
        restoreFilesBy: "prompt-2",
        hiddenWithIt: ["Prompt 2", "Reply 2"],
      },
      {
        prompt: "Prompt 3",
        resumeAfter: "reply-2",
        restoreFilesBy: "prompt-3",
        hiddenWithIt: ["Prompt 3", "Reply 3"],
      },
    ]);
  }).pipe(
    Effect.provide(
      storeBackedImporter({
        runtimes: { list: () => Effect.succeed([importRow] as never) },
        scanner: transcriptReader(withRewrittenHistory(longChat(3), 1, 2)),
      }),
    ),
  ),
);

it.effect("heals a chat whose first message is a reply from the turns before it", () =>
  Effect.gen(function* () {
    const importer = yield* AgentSessionImporter.AgentSessionImporter;
    const heal = yield* ImportedRewindHeal.ImportedRewindHeal;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const whole = parseClaudeTranscript(longChat(4));
    // Imported showing Reply 2 onward.
    yield* importer.importThread({
      projectId,
      workspaceRoot: "/workspace/project",
      threadId: rewindThreadId,
      thread: withoutRewindPoints({ ...whole, messages: whole.messages.slice(3) }),
      source: rewindSource,
    });

    expect(yield* heal.run()).toBe(1);

    expect(yield* rewindPoints(rewindThreadId)).toEqual([
      {
        prompt: "Prompt 3",
        // Rewinding the first prompt shown keeps the turns before it in the session.
        resumeAfter: "reply-2",
        restoreFilesBy: "prompt-3",
        hiddenWithIt: ["Prompt 3", "Reply 3"],
      },
      {
        prompt: "Prompt 4",
        resumeAfter: "reply-3",
        restoreFilesBy: "prompt-4",
        hiddenWithIt: ["Prompt 4", "Reply 4"],
      },
    ]);
    const { messages } = yield* store.getThreadRecords(rewindThreadId, ["messages"]);
    expect(messages.find((message) => message.text === "Reply 2")?.runId).toBeNull();
  }).pipe(
    Effect.provide(
      storeBackedImporter({
        runtimes: { list: () => Effect.succeed([importRow] as never) },
        scanner: transcriptReader(longChat(4)),
      }),
    ),
  ),
);

it.effect("keeps a long mirrored chat's messages and rewind points as it grows", () =>
  Effect.gen(function* () {
    const importer = yield* AgentSessionImporter.AgentSessionImporter;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    yield* importer.importThread({
      projectId,
      workspaceRoot: "/workspace/project",
      threadId: rewindThreadId,
      thread: parseClaudeTranscript(longChat(110)),
      source: rewindSource,
    });
    const imported = yield* store.getThreadRecords(rewindThreadId, ["messages"]);
    const before = yield* rewindPoints(rewindThreadId);

    const grown = parseClaudeTranscript(longChat(112), { allMessages: true });
    expect(
      yield* importer.appendImportedMessages({
        threadId: rewindThreadId,
        thread: grown,
        source: rewindSource,
      }),
    ).toBe(4);
    expect(
      yield* importer.appendImportedMessages({
        threadId: rewindThreadId,
        thread: grown,
        source: rewindSource,
      }),
    ).toBe(0);

    const after = yield* store.getThreadRecords(rewindThreadId, ["messages"]);
    expect(after.messages.map((message) => message.text)).toEqual([
      ...imported.messages.map((message) => message.text),
      "Prompt 111",
      "Reply 111",
      "Prompt 112",
      "Reply 112",
    ]);
    const points = yield* rewindPoints(rewindThreadId);
    expect(points.slice(0, -2)).toEqual(before);
    expect(points.slice(-2)).toEqual([
      {
        prompt: "Prompt 111",
        resumeAfter: "reply-110",
        restoreFilesBy: "prompt-111",
        hiddenWithIt: ["Prompt 111", "Reply 111"],
      },
      {
        prompt: "Prompt 112",
        resumeAfter: "reply-111",
        restoreFilesBy: "prompt-112",
        hiddenWithIt: ["Prompt 112", "Reply 112"],
      },
    ]);
  }).pipe(Effect.provide(storeBackedImporter())),
);

it.effect("leaves a message it cannot place for certain without a rewind point", () => {
  // The desktop app wrote the second prompt twice, same text and time, two uuids.
  const lines = longChat(3).split("\n");
  const second = lines.findIndex((line) => line.includes('"uuid":"prompt-2"'));
  const contents = [
    ...lines.slice(0, second + 1),
    lines[second]!.replace('"uuid":"prompt-2"', '"uuid":"prompt-2-copy"'),
    ...lines.slice(second + 1),
  ].join("\n");
  return Effect.gen(function* () {
    const importer = yield* AgentSessionImporter.AgentSessionImporter;
    const heal = yield* ImportedRewindHeal.ImportedRewindHeal;
    yield* importer.importThread({
      projectId,
      workspaceRoot: "/workspace/project",
      threadId: rewindThreadId,
      thread: withoutRewindPoints(parseClaudeTranscript(contents)),
      source: rewindSource,
    });

    expect(yield* heal.run()).toBe(1);
    expect(yield* rewindPoints(rewindThreadId)).toEqual([
      {
        prompt: "Prompt 1",
        resumeAfter: null,
        restoreFilesBy: "prompt-1",
        // Claude's session holds both copies after the first turn, so they go with it.
        hiddenWithIt: ["Prompt 1", "Reply 1", "Prompt 2", "Prompt 2", "Reply 2"],
      },
      { prompt: "Prompt 2", rewind: "none" },
      { prompt: "Prompt 2", rewind: "none" },
      {
        prompt: "Prompt 3",
        resumeAfter: "reply-2",
        restoreFilesBy: "prompt-3",
        hiddenWithIt: ["Prompt 3", "Reply 3"],
      },
    ]);
  }).pipe(
    Effect.provide(
      storeBackedImporter({
        runtimes: { list: () => Effect.succeed([importRow] as never) },
        scanner: transcriptReader(contents),
      }),
    ),
  );
});

it.effect("heals the imported part of a chat that already ran turns in T3 Code", () => {
  const desktop = [
    { prompt: "Prompt 1", reply: "Reply 1" },
    { prompt: "Prompt 2", reply: "Reply 2" },
  ];
  // T3 Code continued the session, so its turn follows in the same transcript.
  const transcript = claudeTranscript([
    ...desktop,
    { prompt: "Tighten the wording", reply: "Tightened." },
  ]);
  return Effect.gen(function* () {
    const importer = yield* AgentSessionImporter.AgentSessionImporter;
    const heal = yield* ImportedRewindHeal.ImportedRewindHeal;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    yield* importer.importThread({
      projectId,
      workspaceRoot: "/workspace/project",
      threadId: rewindThreadId,
      thread: withoutRewindPoints(parseClaudeTranscript(claudeTranscript(desktop))),
      source: rewindSource,
    });
    const [providerThread] = (yield* store.getThreadRecords(rewindThreadId, ["providerThreads"]))
      .providerThreads;
    for (const event of claudeTurnRunInT3Code({
      providerThread: providerThread!,
      ordinal: 1,
      providerTurnOrdinal: 1,
      prompt: "Tighten the wording",
      reply: "Tightened.",
      nativeReplyId: "reply-3",
      at: "2026-09-02T09:00:00.000Z",
    })) {
      yield* store.apply(event);
    }
    const t3CodeRecords = (records: { readonly runs: ReadonlyArray<OrchestrationV2Run> }) =>
      records.runs.filter((run) => run.ordinal === 1);
    const before = yield* store.getThreadRecords(rewindThreadId, ["runs", "providerTurns"]);
    expect(yield* importer.isUntouchedImport(rewindThreadId)).toBe(false);

    expect(yield* heal.run()).toBe(1);
    expect(yield* rewindPoints(rewindThreadId)).toEqual([
      {
        prompt: "Prompt 1",
        resumeAfter: null,
        restoreFilesBy: "prompt-1",
        hiddenWithIt: ["Prompt 1", "Reply 1"],
      },
      {
        prompt: "Prompt 2",
        resumeAfter: "reply-1",
        restoreFilesBy: "prompt-2",
        hiddenWithIt: ["Prompt 2", "Reply 2"],
      },
      {
        // T3 Code's own turn now resumes after the imported part, not at the thread start.
        prompt: "Tighten the wording",
        resumeAfter: "reply-2",
        restoreFilesBy: "missing",
        hiddenWithIt: ["Tighten the wording", "Tightened."],
      },
    ]);
    const after = yield* store.getThreadRecords(rewindThreadId, ["runs", "providerTurns"]);
    expect(t3CodeRecords(after)).toEqual(t3CodeRecords(before));
    expect(after.providerTurns.filter((turn) => turn.id === before.providerTurns[0]?.id)).toEqual(
      before.providerTurns,
    );
    expect(after.runs.map((run) => run.ordinal).toSorted()).toEqual([1, 2, 3]);

    const healed = yield* store.getThreadRecords(rewindThreadId, ["runs", "messages"]);
    expect(yield* heal.run()).toBe(0);
    expect(yield* store.getThreadRecords(rewindThreadId, ["runs", "messages"])).toEqual(healed);
  }).pipe(
    Effect.provide(
      storeBackedImporter({
        runtimes: { list: () => Effect.succeed([importRow] as never) },
        scanner: transcriptReader(transcript),
      }),
    ),
  );
});

it.effect("leaves a chat that ran turns in T3 Code alone when its transcript hides where", () => {
  const desktop = [{ prompt: "Prompt 1", reply: "Reply 1" }];
  // Prompts follow the imported part, but none is the one T3 Code sent.
  const transcript = claudeTranscript([...desktop, { prompt: "Something else", reply: "Done." }]);
  return Effect.gen(function* () {
    const importer = yield* AgentSessionImporter.AgentSessionImporter;
    const heal = yield* ImportedRewindHeal.ImportedRewindHeal;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    yield* importer.importThread({
      projectId,
      workspaceRoot: "/workspace/project",
      threadId: rewindThreadId,
      thread: withoutRewindPoints(parseClaudeTranscript(claudeTranscript(desktop))),
      source: rewindSource,
    });
    const [providerThread] = (yield* store.getThreadRecords(rewindThreadId, ["providerThreads"]))
      .providerThreads;
    for (const event of claudeTurnRunInT3Code({
      providerThread: providerThread!,
      ordinal: 1,
      providerTurnOrdinal: 1,
      prompt: "Tighten the wording",
      reply: "Tightened.",
      nativeReplyId: "reply-in-another-file",
      at: "2026-09-02T09:00:00.000Z",
    })) {
      yield* store.apply(event);
    }

    expect(yield* heal.run()).toBe(0);
    expect((yield* rewindPoints(rewindThreadId))[0]).toEqual({
      prompt: "Prompt 1",
      rewind: "none",
    });
  }).pipe(
    Effect.provide(
      storeBackedImporter({
        runtimes: { list: () => Effect.succeed([importRow] as never) },
        scanner: transcriptReader(transcript),
      }),
    ),
  );
});
it.effect("skips the native history when the thread is deleted while it loads", () =>
  Effect.gen(function* () {
    const result = yield* importDuringCommand("deleted-during-load", (thread) => [
      {
        id: EventId.make(`${thread.id}:deleted`),
        type: "thread.deleted",
        threadId: thread.id,
        occurredAt: now,
        payload: { ...thread, deletedAt: now, updatedAt: now },
      },
    ]);
    expect(result.imported).toBe(0);
    expect(result.thread.deletedAt).toEqual(now);
    expect(result.thread.historyOrigin).toBeUndefined();
    expect(result.items).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("imports under a policy ceiling in the project's default, kept under the ceiling", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const source = candidate(CODEX_MODEL_SELECTION, "ceiling");
    const threadId = importId(source);
    const importer = yield* makeImporter(
      [source],
      Effect.void,
      undefined,
      undefined,
      ServerSettings.layerTest(
        { defaultRuntimeMode: "full-access" },
        {
          organization: "Example Corp",
          lockedSettings: [],
          limits: { maxRuntimeMode: "auto-accept-edits" },
        },
      ),
    );
    expect(yield* importer.run).toEqual({ importedCount: 1, skippedCount: 0 });
    expect((yield* projections.getThread(threadId)).runtimeMode).toBe("auto-accept-edits");
    expect((yield* runtimeOf(threadId))?.runtimeMode).toBe("auto-accept-edits");
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);
