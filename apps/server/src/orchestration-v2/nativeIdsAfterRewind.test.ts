import { assert, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";

import { nativeIdsAfterRewind } from "./nativeIdsAfterRewind.ts";

const now = DateTime.makeUnsafe("2026-12-29T00:00:00.000Z");
const instanceId = ProviderInstanceId.make("claude");
const threadId = ThreadId.make("thread");
const claude = ProviderThreadId.make("claude");
const other = ProviderThreadId.make("other");

type Turn = { readonly takenBack?: true; readonly imported?: true; readonly on?: ProviderThreadId };

/** One run, attempt and provider turn per entry; the turn's prompt id is its position. */
const thread = (...turns: ReadonlyArray<Turn>) => {
  const runs: Array<OrchestrationV2Run> = [];
  const attempts: Array<OrchestrationV2RunAttempt> = [];
  const providerTurns: Array<OrchestrationV2ProviderTurn> = [];
  turns.forEach(({ takenBack, imported, on = claude }, index) => {
    const ordinal = index + 1;
    const runId = RunId.make(`run-${ordinal}`);
    const attemptId = RunAttemptId.make(`attempt-${ordinal}`);
    const providerTurnId = ProviderTurnId.make(`turn-${ordinal}`);
    const rootNodeId = NodeId.make(`node-${ordinal}`);
    runs.push({
      id: runId,
      threadId,
      ordinal,
      providerInstanceId: instanceId,
      modelSelection: { instanceId, model: "claude-haiku-5-5" },
      providerThreadId: on,
      userMessageId: MessageId.make(imported ? `${threadId}:${ordinal}` : `message-${ordinal}`),
      rootNodeId,
      activeAttemptId: attemptId,
      status: takenBack ? "rolled_back" : "completed",
      requestedAt: now,
      startedAt: now,
      completedAt: now,
      checkpointId: null,
      contextHandoffId: null,
    });
    attempts.push({
      id: attemptId,
      runId,
      attemptOrdinal: 1,
      providerInstanceId: instanceId,
      providerThreadId: on,
      providerTurnId,
      rootNodeId,
      reason: "initial",
      status: "completed",
      startedAt: now,
      completedAt: now,
    });
    providerTurns.push({
      id: providerTurnId,
      providerThreadId: on,
      nodeId: rootNodeId,
      runAttemptId: attemptId,
      nativeTurnRef: null,
      nativePromptId: `prompt-${ordinal}`,
      ordinal,
      status: "completed",
      startedAt: now,
      completedAt: now,
    });
  });
  return { runs, attempts, providerTurns };
};

it.each([
  { case: "never rewound", turns: [{}, {}], after: [] },
  { case: "nothing sent since", turns: [{}, { takenBack: true }], after: [] },
  {
    case: "two rewinds, then new work",
    turns: [{}, { takenBack: true }, { takenBack: true }, {}],
    after: ["prompt-4"],
  },
  {
    case: "imported prompts happened before the rewind, though numbered after it",
    turns: [{}, { takenBack: true }, { imported: true }, { imported: true }],
    after: [],
  },
  {
    case: "a later rewind on another provider leaves this one's work",
    turns: [{ takenBack: true }, {}, { takenBack: true, on: other }],
    after: ["prompt-2"],
  },
] satisfies ReadonlyArray<{
  case: string;
  turns: ReadonlyArray<Turn>;
  after: ReadonlyArray<string>;
}>)("finds what was sent since the newest rewind: $case", ({ turns, after }) => {
  assert.deepEqual(nativeIdsAfterRewind(thread(...turns), claude), after);
});
