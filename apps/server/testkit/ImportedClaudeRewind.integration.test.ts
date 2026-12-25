import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { CommandId, EventId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderReplayTranscript } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ProviderSessionRuntime from "../src/persistence/ProviderSessionRuntime.ts";
import * as SqlitePersistence from "../src/persistence/Sqlite.ts";
import * as AgentSessionImporter from "../src/project/AgentSessionImporter.ts";
import * as AgentSessionScanner from "../src/project/AgentSessionScanner.ts";
import * as ImportedRewindHeal from "../src/project/ImportedRewindHeal.ts";
import * as ServerConfig from "../src/config.ts";
import * as ProjectService from "../src/project/ProjectService.ts";
import { ClaudeOrchestratorReplayHarness } from "../src/orchestration-v2/Adapters/ClaudeAdapter.testkit.ts";
import * as EventSink from "../src/orchestration-v2/EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Orchestrator from "../src/orchestration-v2/Orchestrator.ts";
import * as ProjectionMaintenance from "../src/orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectStore from "../src/orchestration-v2/ProjectStore.ts";
import * as ThreadCodeRewindService from "../src/orchestration-v2/ThreadCodeRewindService.ts";
import * as ThreadCommandExecutor from "../src/orchestration-v2/ThreadCommandExecutor.ts";
import { provideDeterministicTestRuntime } from "./DeterministicRuntime.ts";
import { claudeTurnRunInT3Code } from "./ImportedThreadFixtures.ts";
import {
  THREAD_ROLLBACK_AFTER_PROMPT,
  THREAD_ROLLBACK_FIRST_PROMPT,
  THREAD_ROLLBACK_SECOND_PROMPT,
} from "./fixtures/shared.ts";
import * as ServerSettings from "../src/serverSettings.ts";
import { runOrchestratorV2Scenario } from "./OrchestratorScenario.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import { readProviderReplayTranscript } from "@t3tools/provider-testing/replayTranscript";
import { materializeReplayTranscriptRuntimeInstructions } from "./ReplayRuntimeInstructions.ts";

const claudeInstanceId = ProviderInstanceId.make("claudeAgent");

// Importing into a known project reads no project record.
const layerUnusedProjects = Layer.succeed(ProjectService.ProjectService, {
  create: () => Effect.die("unused"),
  bootstrap: () => Effect.die("unused"),
  update: () => Effect.die("unused"),
  finishClone: () => Effect.die("unused"),
  delete: () => Effect.die("unused"),
  listPage: () => Effect.die("unused"),
  getById: () => Effect.die("unused"),
  getByWorkspaceRoot: () => Effect.die("unused"),
  workspaceScanDirectory: () => Effect.die("unused"),
  snapshot: Effect.die("unused"),
  getShell: () => Effect.die("unused"),
  listShells: () => Effect.die("unused"),
  topologyRevision: Effect.die("unused"),
});

/**
 * The Claude Code transcript a desktop chat left on disk, for the two turns
 * the thread_rollback recording ran before its rewind: same session, same
 * assistant uuids, prompt uuids of our own.
 */
function desktopTranscript(input: {
  readonly sessionId: string;
  readonly assistantUuids: ReadonlyArray<string>;
  readonly prompts?: ReadonlyArray<string>;
}): string {
  let parentUuid: string | null = null;
  let second = 0;
  const record = (fields: Record<string, unknown>) => {
    const line = JSON.stringify({
      sessionId: input.sessionId,
      cwd: "/workspace/desktop",
      isSidechain: false,
      parentUuid,
      timestamp: `2026-09-01T10:00:${String(second++).padStart(2, "0")}.000Z`,
      ...fields,
    });
    parentUuid = fields.uuid as string;
    return line;
  };
  return (input.prompts ?? [THREAD_ROLLBACK_FIRST_PROMPT, THREAD_ROLLBACK_SECOND_PROMPT])
    .flatMap((prompt, index) => [
      record({
        type: "user",
        uuid: `desktop-prompt-${index + 1}`,
        message: { role: "user", content: prompt },
      }),
      record({
        type: "assistant",
        uuid: input.assistantUuids[index],
        message: {
          role: "assistant",
          model: "claude-sonnet-4-6",
          content: [
            {
              type: "text",
              text: `rollback fixture ${["first", "second", "third"][index]} turn complete`,
            },
          ],
        },
      }),
    ])
    .join("\n");
}

/**
 * Claude answering a code restore of an imported chat from that session's own
 * file checkpoints: a query resumed only for each call answers the menu's dry
 * run, then the restore's own dry run, then the restore. Frame shapes are from a live dry run on a desktop
 * session (CLI 2.1.280).
 */
function codeRestoreEntries(sessionId: string, promptUuid: string) {
  const open = (label: string) => ({
    type: "expect_outbound" as const,
    label,
    frame: {
      type: "query.open",
      options: {
        model: "claude-sonnet-4-6",
        tools: { type: "preset", preset: "claude_code" },
        // Opened for the call alone, with no prompt and no tools run.
        permissionMode: "default",
        resume: sessionId,
        settings: { showThinkingSummaries: true },
      },
    },
  });
  const rewind = (dryRun: boolean, answer: Record<string, unknown>) => [
    {
      type: "expect_outbound" as const,
      label: `query.rewind_files:${dryRun ? "dry-run" : "restore"}`,
      frame: { type: "query.rewind_files", userMessageId: promptUuid, dryRun },
    },
    {
      type: "emit_inbound" as const,
      label: "files.rewound",
      frame: { type: "files.rewound", ...answer },
    },
  ];
  const changes = {
    canRewind: true,
    filesChanged: ["/workspace/desktop/notes.md"],
    insertions: 0,
    deletions: 16,
  };
  return [
    open("query.open:rewind-preview"),
    ...rewind(true, changes),
    // The restore checks again before it touches a file.
    open("query.open:rewind-restore-check"),
    ...rewind(true, changes),
    open("query.open:rewind-restore"),
    ...rewind(false, { canRewind: true, skippedLinks: 0 }),
  ];
}

/**
 * The recording's resumed query as a first send on the imported chat: it resumes the
 * session at its tip, so the query names no earlier reply to resume at.
 */
function firstSendEntries(entries: ProviderReplayTranscript["entries"]) {
  return entries.map((entry, index) => {
    if (index !== 0 || entry.type !== "expect_outbound") return entry;
    const frame = entry.frame as { readonly options: Record<string, unknown> };
    const { resumeSessionAt: _cursor, ...options } = frame.options;
    return { ...entry, frame: { ...frame, options } };
  });
}

/**
 * Imports a desktop chat holding `imported` of the recording's prompts, adds `ranInT3Code`
 * as a turn run before rewind points existed, heals it, rewinds the message `rewound` picks
 * and sends a prompt. The replay fails unless the query resumes the first turn's last reply.
 */
const runImportedRewind = (input: {
  readonly name: string;
  readonly imported: ReadonlyArray<string>;
  readonly ranInT3Code?: { readonly prompt: string; readonly nativeReplyIndex: number };
  /** Imported before imports kept transcript uuids, showing the transcript from this message on. */
  readonly importedFrom?: number;
  /** Absent: the prompt is sent with no rewind first. */
  readonly rewound?: (threadId: ThreadId) => MessageId;
  /**
   * Restore code instead: the menu first asks what a restore would change,
   * then Claude restores the files; nothing is sent after.
   */
  readonly restoresCode?: boolean;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-imported-rewind-" });
    const raw = yield* readProviderReplayTranscript(
      new URL("./fixtures/thread_rollback/claude_transcript.ndjson", import.meta.url),
    );
    const sessionId = raw.metadata?.nativeSessionId as string;
    const assistantUuids = raw.metadata?.sourceAssistantMessageUuids as ReadonlyArray<string>;
    const resumeAt = raw.entries.findIndex(
      (entry) => "label" in entry && entry.label === "query.open:resume_at_cursor",
    );
    assert.isAbove(resumeAt, 0);
    const transcript = yield* ClaudeOrchestratorReplayHarness.decodeTranscript(
      materializeReplayTranscriptRuntimeInstructions(
        {
          ...raw,
          entries:
            input.restoresCode === true
              ? codeRestoreEntries(sessionId, "desktop-prompt-2")
              : input.rewound === undefined
                ? firstSendEntries(raw.entries.slice(resumeAt))
                : raw.entries.slice(resumeAt),
        },
        { driver: ProviderDriverKind.make("claudeAgent"), model: "claude-sonnet-4-6" },
      ),
    );

    const threadId = ThreadId.make(`import:${claudeInstanceId}:${sessionId}`);
    const rewindCommandId = CommandId.make("command:imported-rewind");
    const parse = (prompts: ReadonlyArray<string>) => {
      const thread = AgentSessionScanner.parseAgentSessionTranscript({
        source: "claudeAgent",
        providerInstanceId: claudeInstanceId,
        fallbackSessionId: sessionId,
        lastActiveAtMs: Date.parse("2026-09-01T10:01:00.000Z"),
        contents: desktopTranscript({ sessionId, assistantUuids, prompts }),
        allMessages: true,
      });
      assert.isNotNull(thread);
      return thread!;
    };
    const imported = parse(input.imported);
    // T3 Code continues the session, so its turn follows in the transcript on disk.
    const transcriptPath = path.join(cwd, `${sessionId}.jsonl`);
    yield* fs.writeFileString(
      transcriptPath,
      desktopTranscript({
        sessionId,
        assistantUuids,
        prompts:
          input.ranInT3Code === undefined
            ? input.imported
            : [...input.imported, input.ranInT3Code.prompt],
      }),
    );
    const scenario = {
      name: `thread_rollback/claudeAgent:${input.name}`,
      transcript,
      commands: [],
      steps: [
        ...(input.rewound === undefined
          ? []
          : [
              {
                type: "dispatch" as const,
                command: {
                  type: "thread.rewind" as const,
                  commandId: rewindCommandId,
                  threadId,
                  messageId: input.rewound(threadId),
                  choice:
                    input.restoresCode === true ? ("code" as const) : ("conversation" as const),
                },
              },
            ]),
        ...(input.restoresCode === true
          ? [
              {
                type: "await_rollback_outcome" as const,
                threadId,
                requestId: rewindCommandId,
              },
            ]
          : [
              {
                type: "dispatch" as const,
                command: {
                  type: "message.dispatch" as const,
                  createdBy: "user" as const,
                  creationSource: "web" as const,
                  commandId: CommandId.make("command:imported-rewind:after"),
                  threadId,
                  messageId: MessageId.make("message:imported-rewind:after"),
                  text: THREAD_ROLLBACK_AFTER_PROMPT,
                  attachments: [],
                  dispatchMode: { type: "start_immediately" as const },
                },
              },
              { type: "await_thread_idle" as const, threadId },
            ]),
      ],
      projectionThreadIds: [threadId],
      runtimePolicyOverride: { cwd },
    };

    const result = yield* Effect.gen(function* () {
      const read = yield* (yield* AgentSessionScanner.AgentSessionScanner).readThread({
        filePath: transcriptPath,
        source: "claudeAgent",
        providerInstanceId: claudeInstanceId,
      });
      assert.isTrue(Option.isSome(read));
      const source = Option.getOrThrow(read).source;
      // The project the desktop chat is imported into; a code restore resolves its folder.
      const projectId = ProjectId.make("project:imported-rewind");
      const at = "2026-09-01T09:00:00.000Z";
      yield* (yield* ProjectStore.ProjectStoreV2).apply({
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: at,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        sequence: 1,
        eventId: EventId.make("event:imported-rewind:project"),
        type: "project.created",
        payload: {
          projectId,
          title: "Imported rewind",
          workspaceRoot: cwd,
          defaultModelSelection: null,
          scripts: [],
          createdAt: at,
          updatedAt: at,
        },
      });
      const importer = yield* AgentSessionImporter.AgentSessionImporter;
      yield* importer.importThread({
        projectId,
        workspaceRoot: cwd,
        threadId,
        thread:
          input.ranInT3Code === undefined && input.importedFrom === undefined
            ? imported
            : {
                // Imported before imports kept transcript uuids.
                ...imported,
                messages: imported.messages
                  .slice(input.importedFrom ?? 0)
                  .map(({ nativeUserMessageId: _id, nativeTurnId: _turn, ...message }) => message),
              },
        source,
      });
      if (input.ranInT3Code !== undefined) {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const [providerThread] = (yield* orchestrator.getThreadRecords(threadId, [
          "providerThreads",
        ])).providerThreads;
        yield* (yield* EventSink.EventSinkV2).write({
          events: claudeTurnRunInT3Code({
            providerThread: providerThread!,
            ordinal: 1,
            providerTurnOrdinal: 1,
            prompt: input.ranInT3Code.prompt,
            reply: "Done in T3 Code.",
            nativeReplyId: assistantUuids[input.ranInT3Code.nativeReplyIndex]!,
            at: "2026-09-02T09:00:00.000Z",
          }),
        });
      }
      if (input.ranInT3Code !== undefined || input.importedFrom !== undefined) {
        assert.equal(yield* (yield* ImportedRewindHeal.ImportedRewindHeal).run(), 1);
      }
      const preview =
        input.restoresCode === true && input.rewound !== undefined
          ? yield* (yield* ThreadCodeRewindService.ThreadCodeRewindServiceV2).preview({
              threadId,
              messageId: input.rewound(threadId),
            })
          : null;
      return { preview, ...(yield* runOrchestratorV2Scenario(scenario)) };
    }).pipe(
      Effect.provide(
        ImportedRewindHeal.layer.pipe(
          Layer.provideMerge(AgentSessionImporter.layer),
          Layer.provideMerge(
            Layer.mergeAll(
              AgentSessionScanner.layer,
              layerUnusedProjects,
              ThreadCommandExecutor.layer,
              ProjectionMaintenance.layer,
            ).pipe(
              Layer.provideMerge(
                Layer.mergeAll(
                  ServerSettings.layerTest(),
                  ServerConfig.layerTest(cwd, { prefix: "t3-imported-rewind-config-" }),
                  ProjectStore.layer,
                  ProviderSessionRuntime.layer,
                  IdAllocator.layer,
                ),
              ),
              // The harness builds this same in-memory database, so all share it.
              Layer.provide(SqlitePersistence.layerMemory),
            ),
          ),
          // layerWithRegistry keeps the registry and code rewind service in the layer's type.
          Layer.provideMerge(
            ProviderReplayHarness.layerWithRegistry(
              scenario,
              ClaudeOrchestratorReplayHarness.makeProviderAdapterRegistryLayer(transcript),
            ),
          ),
        ),
      ),
      provideDeterministicTestRuntime,
    );

    const projection = result.projections.get(threadId);
    assert.isDefined(projection);
    const rolledBack = new Set(
      projection.runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
    );
    return {
      ...(result.preview === null ? {} : { preview: result.preview }),
      ...(input.restoresCode === true
        ? { rollbackCompletion: projection.thread.rollbackCompletion ?? null }
        : {}),
      runs: projection.runs
        .toSorted((left, right) => left.ordinal - right.ordinal)
        .map((run) => [run.ordinal, run.status]),
      shownPrompts: projection.messages
        .filter((message) => message.role === "user")
        .filter((message) => message.runId === null || !rolledBack.has(message.runId))
        .map((message) => message.text),
    };
  }).pipe(
    Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layerSecureRandom)),
    Effect.scoped,
  );

describe("imported Claude desktop chats", () => {
  it.effect(
    "the first prompt resumes the imported Claude session without resending its history",
    () =>
      Effect.gen(function* () {
        // The replay fails unless the query resumes the session at the imported reply
        // and sends only the new prompt.
        const result = yield* runImportedRewind({
          name: "imported-first-send",
          imported: [THREAD_ROLLBACK_FIRST_PROMPT],
        });
        assert.deepEqual(result, {
          runs: [
            [1, "completed"],
            [2, "completed"],
          ],
          shownPrompts: [THREAD_ROLLBACK_FIRST_PROMPT, THREAD_ROLLBACK_AFTER_PROMPT],
        });
      }),
  );

  it.effect("restore conversation resumes the original Claude session before the message", () =>
    Effect.gen(function* () {
      const result = yield* runImportedRewind({
        name: "imported-rewind-conversation",
        imported: [THREAD_ROLLBACK_FIRST_PROMPT, THREAD_ROLLBACK_SECOND_PROMPT],
        rewound: (threadId) => MessageId.make(`${threadId}:000002`),
      });
      assert.deepEqual(result, {
        runs: [
          [1, "completed"],
          [2, "rolled_back"],
          [3, "completed"],
        ],
        shownPrompts: [THREAD_ROLLBACK_FIRST_PROMPT, THREAD_ROLLBACK_AFTER_PROMPT],
      });
    }),
  );

  it.effect(
    "rewinding the first prompt of a chat imported mid-transcript keeps the turns before it",
    () =>
      Effect.gen(function* () {
        const result = yield* runImportedRewind({
          name: "imported-rewind-mid-transcript",
          imported: [THREAD_ROLLBACK_FIRST_PROMPT, THREAD_ROLLBACK_SECOND_PROMPT],
          // The chat shows the first turn's reply, then the second prompt.
          importedFrom: 1,
          rewound: (threadId) => MessageId.make(`${threadId}:000001`),
        });
        assert.deepEqual(result, {
          runs: [
            [1, "rolled_back"],
            [2, "completed"],
          ],
          shownPrompts: [THREAD_ROLLBACK_AFTER_PROMPT],
        });
      }),
  );

  it.effect("rewinding T3 Code's first turn in a healed chat resumes after the import", () =>
    Effect.gen(function* () {
      const result = yield* runImportedRewind({
        name: "imported-rewind-t3-turn",
        imported: [THREAD_ROLLBACK_FIRST_PROMPT],
        ranInT3Code: { prompt: THREAD_ROLLBACK_SECOND_PROMPT, nativeReplyIndex: 1 },
        rewound: () => MessageId.make("message:t3-code-turn-1:prompt"),
      });
      assert.deepEqual(result, {
        // T3 Code's turn keeps ordinal 1; the imported turn healed after it is 2.
        runs: [
          [1, "rolled_back"],
          [2, "completed"],
          [3, "completed"],
        ],
        shownPrompts: [THREAD_ROLLBACK_FIRST_PROMPT, THREAD_ROLLBACK_AFTER_PROMPT],
      });
    }),
  );

  it.effect("rewinding an imported prompt of a healed chat also undoes T3 Code's turns", () =>
    Effect.gen(function* () {
      const result = yield* runImportedRewind({
        name: "imported-rewind-before-t3-turn",
        imported: [THREAD_ROLLBACK_FIRST_PROMPT, THREAD_ROLLBACK_SECOND_PROMPT],
        ranInT3Code: { prompt: "Tighten the wording", nativeReplyIndex: 1 },
        rewound: (threadId) => MessageId.make(`${threadId}:000002`),
      });
      assert.deepEqual(result, {
        runs: [
          [1, "rolled_back"],
          [2, "completed"],
          [3, "rolled_back"],
          [4, "completed"],
        ],
        shownPrompts: [THREAD_ROLLBACK_FIRST_PROMPT, THREAD_ROLLBACK_AFTER_PROMPT],
      });
    }),
  );

  it.effect(
    "an imported chat not yet continued offers and restores code from its own file checkpoints",
    () =>
      Effect.gen(function* () {
        const result = yield* runImportedRewind({
          name: "imported-rewind-code",
          imported: [THREAD_ROLLBACK_FIRST_PROMPT, THREAD_ROLLBACK_SECOND_PROMPT],
          rewound: (threadId) => MessageId.make(`${threadId}:000002`),
          restoresCode: true,
        });
        assert.deepEqual(result, {
          preview: { filesChanged: ["/workspace/desktop/notes.md"], insertions: 0, deletions: 16 },
          rollbackCompletion: { requestId: CommandId.make("command:imported-rewind") },
          // The conversation stays as it is.
          runs: [
            [1, "completed"],
            [2, "completed"],
          ],
          shownPrompts: [THREAD_ROLLBACK_FIRST_PROMPT, THREAD_ROLLBACK_SECOND_PROMPT],
        });
      }),
  );
});
