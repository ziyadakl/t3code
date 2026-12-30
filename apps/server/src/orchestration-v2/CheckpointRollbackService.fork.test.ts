// The fork's rollback cases (Claude rewind feature, CUSTOM.md): upstream deleted
// CheckpointRollbackService.test.ts and its rollback history suite with it.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointRef,
  EventId,
  MessageId,
  NodeId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  CheckpointScopeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as SqlClient from "effect/sql/SqlClient";
import * as Option from "effect/Option";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import { resolveCodexRollbackTurnCount } from "./Adapters/CodexAdapter.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import { layerNoTaskFolders } from "../../testkit/ProviderTurnStartFixtures.ts";

const unrelatedProject = Option.some({
  workspaceRoot: "/nonexistent/t3-rollback-project",
} as never);
const layerCheckpointRollbackService = CheckpointRollbackService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      NodeServices.layer,
      layerNoTaskFolders,
      Layer.mock(ServerConfig.ServerConfig)({ worktreesDir: "/synthetic-worktrees" } as never),
      ServerSettings.layerTest(),
      Layer.mock(GitWorkflow.GitWorkflowService)({}),
      Layer.mock(ProjectStore.ProjectStoreV2)({ get: () => Effect.succeed(unrelatedProject) }),
    ),
  ),
);

const seedRollbackHistory = Effect.gen(function* () {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  const threadId = ThreadId.make("rollback-history");
  const providerThreadId = ProviderThreadId.make("rollback-history-provider");
  const providerSessionId = ProviderSessionId.make("rollback-history-session");
  const providerInstanceId = ProviderInstanceId.make("codex");
  const driver = ProviderDriverKind.make("codex");
  const modelSelection = { instanceId: providerInstanceId, model: "test" };
  const scopeId = CheckpointScopeId.make("rollback-history-root");
  const otherScopeId = CheckpointScopeId.make("rollback-history-child");
  const repositoryScopeId = CheckpointScopeId.make("rollback-history-repository");
  const runId = (ordinal: number) => RunId.make(`rollback-history-run-${ordinal}`);
  const nodeId = (ordinal: number) => NodeId.make(`rollback-history-node-${ordinal}`);
  const attemptId = (ordinal: number) => RunAttemptId.make(`rollback-history-attempt-${ordinal}`);
  const turnId = (ordinal: number) => ProviderTurnId.make(`rollback-history-turn-${ordinal}`);
  const checkpointId = (ordinal: number) =>
    CheckpointId.make(`rollback-history-checkpoint-${ordinal}`);
  type EventInput<Event = OrchestrationV2DomainEvent> = Event extends OrchestrationV2DomainEvent
    ? Omit<Event, "id" | "occurredAt" | "threadId">
    : never;
  let sequence = 0;
  const apply = (event: EventInput) =>
    store.apply({
      ...event,
      id: EventId.make(`rollback-history-event-${sequence++}`),
      threadId,
      occurredAt: now,
    } as OrchestrationV2DomainEvent);
  yield* apply({
    type: "thread.created",
    payload: {
      id: threadId,
      createdBy: "user",
      creationSource: "web",
      projectId: ProjectId.make("rollback-history-project"),
      title: "Rollback history",
      providerInstanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: process.cwd(),
      activeProviderThreadId: providerThreadId,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  });
  const providerThread = {
    id: providerThreadId,
    driver,
    providerInstanceId,
    providerSessionId,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status: "idle" as const,
    contextUsage: { usedTokens: 180_000, maxTokens: 200_000 },
    firstRunOrdinal: 1,
    lastRunOrdinal: 6,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
  };
  yield* apply({ type: "provider-thread.updated", payload: providerThread });
  for (const id of [scopeId, otherScopeId]) {
    yield* apply({
      type: "checkpoint-scope.created",
      payload: {
        id,
        threadId,
        runId: runId(1),
        nodeId: nodeId(1),
        parentScopeId: id === scopeId ? null : scopeId,
        providerThreadId,
        kind: id === scopeId ? "root_run" : "subagent",
        ordinalWithinParent: 0,
        advancesAppRunCount: id === scopeId,
        cwd: process.cwd(),
        createdAt: now,
      },
    });
  }
  const statuses = [
    "completed",
    "completed",
    "completed",
    "interrupted",
    "failed",
    "cancelled",
    "rolled_back",
  ] as const;
  for (const [index, status] of statuses.entries()) {
    const ordinal = index + 1;
    yield* apply({
      type: "run.created",
      payload: {
        id: runId(ordinal),
        threadId,
        ordinal,
        providerInstanceId,
        modelSelection,
        providerThreadId,
        userMessageId: MessageId.make(`rollback-history-message-${ordinal}`),
        rootNodeId: nodeId(ordinal),
        activeAttemptId: attemptId(ordinal),
        status,
        requestedAt: now,
        startedAt: now,
        completedAt: now,
        checkpointId: checkpointId(ordinal),
        contextHandoffId: null,
      },
    });
    yield* apply({
      type: "node.updated",
      payload: {
        id: nodeId(ordinal),
        threadId,
        runId: runId(ordinal),
        parentNodeId: null,
        rootNodeId: nodeId(ordinal),
        kind: "root_turn",
        status,
        countsForRun: true,
        providerThreadId,
        providerTurnId: turnId(ordinal),
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: scopeId,
        startedAt: now,
        completedAt: now,
      },
    });
    // Rollback must exclude every attempt of discarded runs, including an inactive retry.
    for (const attemptOrdinal of ordinal === 7 ? [6.5, 7] : [ordinal]) {
      yield* apply({
        type: "run-attempt.created",
        runId: runId(ordinal),
        payload: {
          id: attemptId(attemptOrdinal),
          runId: runId(ordinal),
          attemptOrdinal: attemptOrdinal === ordinal ? 2 : 1,
          rootNodeId: nodeId(ordinal),
          providerInstanceId,
          providerThreadId,
          providerTurnId: turnId(attemptOrdinal),
          reason: "initial",
          status: "completed",
          startedAt: now,
          completedAt: now,
        },
      });
      yield* apply({
        type: "provider-turn.updated",
        payload: {
          id: turnId(attemptOrdinal),
          providerThreadId,
          nodeId: nodeId(ordinal),
          runAttemptId: attemptId(attemptOrdinal),
          nativeTurnRef: { driver, nativeId: `native-turn-${attemptOrdinal}`, strength: "strong" },
          ordinal: attemptOrdinal * 2,
          status: status === "rolled_back" ? "completed" : status,
          startedAt: now,
          completedAt: now,
        },
      });
    }
  }
  // A continuation shares the target attempt; its first provider turn is no longer the boundary.
  yield* apply({
    type: "provider-turn.updated",
    payload: {
      id: turnId(2.5),
      providerThreadId,
      nodeId: nodeId(2),
      runAttemptId: attemptId(2),
      nativeTurnRef: { driver, nativeId: "native-turn-2-continuation", strength: "strong" },
      ordinal: 5,
      status: "completed",
      startedAt: now,
      completedAt: now,
    },
  });
  for (let ordinal = 0; ordinal <= 8; ordinal++) {
    yield* apply({
      type: "checkpoint.captured",
      payload: {
        id: checkpointId(ordinal),
        threadId,
        scopeId: ordinal === 8 ? otherScopeId : scopeId,
        runId: ordinal === 0 ? null : runId(Math.min(ordinal, 7)),
        nodeId: nodeId(Math.max(1, Math.min(ordinal, 7))),
        parentCheckpointId: null,
        ordinalWithinScope: ordinal,
        appRunOrdinal: ordinal === 0 ? null : ordinal,
        ref: CheckpointRef.make(`refs/t3/rollback-history/${ordinal}`),
        status: ordinal === 7 ? "stale" : "ready",
        files: [],
        capturedAt: now,
      },
    });
  }

  // A tracked repository records only the turns that changed it: runs 2 and 4 here.
  yield* apply({
    type: "checkpoint-scope.created",
    payload: {
      id: repositoryScopeId,
      threadId,
      runId: runId(2),
      nodeId: nodeId(2),
      parentScopeId: scopeId,
      providerThreadId,
      kind: "manual",
      ordinalWithinParent: 1,
      advancesAppRunCount: false,
      cwd: process.cwd(),
      label: "api",
      repositoryPath: process.cwd(),
      createdAt: now,
    },
  });
  for (const ordinal of [2, 4]) {
    yield* apply({
      type: "checkpoint.captured",
      payload: {
        id: CheckpointId.make(`rollback-history-repository-checkpoint-${ordinal}`),
        threadId,
        scopeId: repositoryScopeId,
        runId: runId(ordinal),
        nodeId: nodeId(ordinal),
        parentCheckpointId: null,
        ordinalWithinScope: ordinal,
        appRunOrdinal: null,
        ref: CheckpointRef.make(`refs/t3/rollback-history/repository/${ordinal}`),
        status: "ready",
        files: [],
        capturedAt: now,
      },
    });
  }

  const rollbackCounts: number[] = [];
  const restored: CheckpointId[] = [];
  const deletedRefs: CheckpointId[] = [];
  const discardedRepositoryOrdinals: number[] = [];
  const committed: OrchestrationV2DomainEvent[] = [];
  // Stands in for the folder lock a running turn-end capture holds.
  const cleanupLock = { wait: Effect.void };
  const serviceLayer = layerCheckpointRollbackService.pipe(
    Layer.provide(
      Layer.mergeAll(
        ThreadCommandExecutor.layer,
        IdAllocator.layer,
        Layer.mock(CheckpointService.CheckpointServiceV2)({
          repositoryScopesIfReadable: () => Effect.succeed([]),
          validateRestore: () => Effect.void,
          restore: ({ targets }) =>
            Effect.sync(() => {
              restored.push(
                ...targets.map((target) => checkpointId(target.checkpoint.ordinalWithinScope)),
              );
            }),
          deleteStaleRefs: ({ checkpoints }) =>
            Effect.suspend(() => cleanupLock.wait).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  deletedRefs.push(...checkpoints.map((checkpoint) => checkpoint.id));
                }),
              ),
            ),
          discardRepositorySnapshots: ({ ordinals }) =>
            Effect.suspend(() => cleanupLock.wait).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  discardedRepositoryOrdinals.push(...ordinals);
                }),
              ),
            ),
        }),
        Layer.mock(EventSink.EventSinkV2)({
          write: ({ events }) =>
            Effect.gen(function* () {
              for (const event of events) yield* store.apply(event);
              committed.push(...events);
              return [];
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new EventSink.EventSinkWriteError({
                    eventCount: events.length,
                    cause,
                  }),
              ),
            ),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          open: () =>
            Effect.succeed({
              rollbackThread: (input: ProviderAdapter.ProviderAdapterRollbackThreadInput) =>
                Effect.gen(function* () {
                  rollbackCounts.push(yield* resolveCodexRollbackTurnCount(input));
                  return { providerThread: input.providerThread };
                }),
            } as never),
        }),
        Layer.mock(RuntimePolicy.RuntimePolicyV2)({ resolve: () => Effect.succeed({} as never) }),
      ),
    ),
  );
  const rollback = (ordinal: number, restoreFiles?: boolean) =>
    Effect.gen(function* () {
      const service = yield* CheckpointRollbackService.CheckpointRollbackServiceV2;
      yield* service.execute({
        threadId,
        providerThreadId,
        scopeId,
        checkpointId: checkpointId(ordinal),
        ...(restoreFiles === undefined ? {} : { restoreFiles }),
      });
    }).pipe(Effect.provide(serviceLayer));

  return {
    store,
    now,
    threadId,
    runId,
    nodeId,
    checkpointId,
    rollback,
    rollbackCounts,
    restored,
    deletedRefs,
    discardedRepositoryOrdinals,
    repositoryScopeId,
    committed,
    cleanupLock,
  };
});

const layerProjections = ProjectionStore.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(NodeCrypto.layer),
);

it.layer(layerProjections)("rollback history reads in imported chats", (it) => {
  it.effect.each([
    {
      name: "keeps the imported prompts numbered after the target",
      target: 1,
      rolledBack: [2, 3, 4],
      untouched: [5, 6],
    },
    {
      name: "rolls back the turns T3 Code ran after an imported target",
      target: 5,
      rolledBack: [1, 2, 3, 4, 6],
      untouched: [],
    },
  ])("checkpoint rollback in an imported chat $name", ({ target, rolledBack, untouched }) =>
    Effect.gen(function* () {
      const history = yield* seedRollbackHistory;
      const sql = yield* SqlClient.SqlClient;
      const { threadId } = history;
      // The desktop-app prompts come first in the conversation but carry the higher ordinals.
      for (const ordinal of [5, 6]) {
        yield* sql`UPDATE orchestration_v2_projection_runs
          SET payload_json = json_set(payload_json, '$.userMessageId', ${`${threadId}:imported-${ordinal}`})
          WHERE thread_id = ${threadId} AND ordinal = ${ordinal}`;
      }
      yield* history.rollback(target);
      const runs = yield* sql<{ ordinal: number; status: string }>`
        SELECT ordinal, status FROM orchestration_v2_projection_runs
        WHERE thread_id = ${threadId} ORDER BY ordinal`;
      const statusOf = (ordinal: number) => runs.find((run) => run.ordinal === ordinal)?.status;
      for (const ordinal of rolledBack)
        assert.equal(statusOf(ordinal), "rolled_back", `run ${ordinal}`);
      const original = [
        "completed",
        "completed",
        "completed",
        "interrupted",
        "failed",
        "cancelled",
      ];
      for (const ordinal of untouched) assert.equal(statusOf(ordinal), original[ordinal - 1]);
      assert.sameMembers(history.deletedRefs, rolledBack.map(history.checkpointId));
    }),
  );
});

it.effect(
  "a Codex rollback marks the context's later checkpoints stale and deletes their refs",
  () => {
    const threadId = ThreadId.make("codex-two-scopes");
    const providerThreadId = ProviderThreadId.make("codex-two-scopes-provider");
    const providerSessionId = ProviderSessionId.make("codex-two-scopes-session");
    const instanceId = ProviderInstanceId.make("codex");
    const restoredScopeId = CheckpointScopeId.make("codex-two-scopes-restored");
    const otherScopeId = CheckpointScopeId.make("codex-two-scopes-other");
    const providerThread = {
      id: providerThreadId,
      providerSessionId,
      providerInstanceId: instanceId,
    };
    const checkpoint = (
      id: string,
      scopeId: CheckpointScopeId,
      ordinal: number | null,
      status: string,
    ) => ({
      id: CheckpointId.make(id),
      scopeId,
      status,
      appRunOrdinal: ordinal,
      runId: null,
      nodeId: null,
    });
    const projection = {
      thread: {
        deletedAt: null,
        worktreePath: process.cwd(),
        activeProviderThreadId: providerThreadId,
        modelSelection: { instanceId, model: "gpt-5.1-codex" },
      },
      providerThreads: [providerThread],
      providerSessions: [],
      providerTurns: [1, 2].map((ordinal) => ({
        id: `turn-${ordinal}`,
        providerThreadId,
        runAttemptId: `attempt-${ordinal}`,
        ordinal,
        status: "completed",
      })),
      nodes: [],
      attempts: [1, 2].map((ordinal) => ({ id: `attempt-${ordinal}`, runId: `run-${ordinal}` })),
      checkpoints: [
        checkpoint("restored-start", restoredScopeId, null, "ready"),
        checkpoint("restored-1", restoredScopeId, 1, "ready"),
        checkpoint("restored-2", restoredScopeId, 2, "ready"),
        checkpoint("restored-2-missing", restoredScopeId, 2, "missing"),
        checkpoint("other-2", otherScopeId, 2, "ready"),
      ],
      checkpointScopes: [
        { id: restoredScopeId, cwd: process.cwd() },
        { id: otherScopeId, cwd: process.cwd() },
      ],
      runs: [1, 2].map((ordinal) => ({
        id: `run-${ordinal}`,
        threadId,
        userMessageId: `message-${ordinal}`,
        ordinal,
        status: "completed",
        rootNodeId: null,
        activeAttemptId: `attempt-${ordinal}`,
      })),
    } as unknown as OrchestrationV2ThreadProjection;
    const deletedRefs: Array<string> = [];
    const markedStale: Array<string> = [];
    const layerTest = layerCheckpointRollbackService.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(CheckpointService.CheckpointServiceV2)({
            repositoryScopesIfReadable: () => Effect.succeed([]),
            validateRestore: () => Effect.void,
            restore: () => Effect.void,
            discardRepositorySnapshots: () => Effect.void,
            deleteStaleRefs: ({ scope, checkpoints }) =>
              Effect.sync(() => {
                deletedRefs.push(...checkpoints.map((candidate) => `${scope.id}:${candidate.id}`));
              }),
          }),
          Layer.mock(EventSink.EventSinkV2)({
            write: ({ events }) =>
              Effect.sync(() => {
                for (const event of events) {
                  if (event.type === "checkpoint.captured") markedStale.push(event.payload.id);
                }
                return [];
              }),
          }),
          ThreadCommandExecutor.layer,
          IdAllocator.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThread: () => Effect.succeed(projection.thread),
            getProviderControlContext: () => Effect.succeed({ attempt: undefined } as never),
            getCheckpointRollbackContext: () =>
              Effect.succeed({
                thread: projection.thread,
                providerThread,
                providerSession: undefined,
                checkpoint: projection.checkpoints[1],
                scope: projection.checkpointScopes[0],
                targetAttempt: projection.attempts[0],
                providerTurns: projection.providerTurns,
                rolledBackAttemptIds: [],
                runsToRollback: [projection.runs[1]],
                rootNodes: [],
                // The store's query keeps one scope's ready checkpoints after the target.
                staleCheckpoints: [projection.checkpoints[2]],
              } as never),
            getThreadProviderContext: () => Effect.succeed({ providerSessions: [] } as never),
            getCheckpointContext: () =>
              Effect.succeed({
                checkpointScopes: [{ cwd: process.cwd() }],
                runs: [],
                checkpoints: [],
              } as never),
            getShellSnapshot: () =>
              Effect.succeed({
                schemaVersion: 1,
                snapshotSequence: 0,
                threads: [],
                archivedThreads: [],
              }),
            getRestoreIsolationThreads: () => Effect.succeed({ threads: [], peers: [] }),
            getCheckpointScopeCwds: () => Effect.succeed(new Map()),
            getLiveSessionCwds: () => Effect.succeed(new Map()),
          }),
          Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
            open: () =>
              Effect.succeed({
                rollbackThread: () => Effect.succeed({ providerThread }),
              } as never),
          }),
          Layer.mock(RuntimePolicy.RuntimePolicyV2)({ resolve: () => Effect.succeed({} as never) }),
        ),
      ),
    );
    return Effect.gen(function* () {
      const service = yield* CheckpointRollbackService.CheckpointRollbackServiceV2;
      yield* service.execute({
        threadId,
        providerThreadId,
        checkpointId: CheckpointId.make("restored-1"),
        scopeId: restoredScopeId,
      });

      // The other scope and non-ready checkpoints are left alone.
      assert.deepEqual(markedStale, ["restored-2"]);
      assert.deepEqual(deletedRefs, [`${restoredScopeId}:restored-2`]);
    }).pipe(Effect.provide(layerTest.pipe(Layer.provideMerge(NodeCrypto.layer))));
  },
);
