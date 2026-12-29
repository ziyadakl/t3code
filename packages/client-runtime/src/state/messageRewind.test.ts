import {
  CommandId,
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  checkpointTurnCountBefore,
  createMessageRewindSteps,
  isRewindTargetMessage,
} from "./messageRewind.ts";
import type { EnvironmentThreadState } from "./threadState.ts";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
const messageId = MessageId.make("message-2");
const ours = CommandId.make("ours");
const theirs = CommandId.make("theirs");

type Run = { ordinal: number; status: string };

function projection(input: {
  readonly rollbackRequestId?: CommandId;
  readonly rollbackCompletion?: { requestId: CommandId; notice?: string };
  readonly runs?: ReadonlyArray<Run>;
  readonly messages?: ReadonlyArray<number>;
  readonly checkpoints?: ReadonlyArray<number>;
}) {
  const { runs = [1, 2, 3].map((ordinal) => ({ ordinal, status: "completed" })) } = input;
  return {
    thread: {
      rollbackRequestId: input.rollbackRequestId,
      rollbackCompletion: input.rollbackCompletion,
    },
    runs: runs.map((run) => ({ ...run, id: RunId.make(`run-${run.ordinal}`) })),
    messages: (input.messages ?? [1, 2, 3]).map((ordinal) => ({
      id: MessageId.make(`message-${ordinal}`),
      runId: RunId.make(`run-${ordinal}`),
    })),
    checkpoints: (input.checkpoints ?? []).map((ordinal) => ({
      appRunOrdinal: ordinal === 0 ? null : ordinal,
      ordinalWithinScope: ordinal,
      status: "ready",
      scopeId: "scope",
    })),
    checkpointScopes: [],
  };
}

function rewinding(initial: Parameters<typeof projection>[0] = {}) {
  const registry = AtomRegistry.make();
  const state = (input: Parameters<typeof projection>[0]) =>
    ({ data: Option.some(projection(input)) }) as unknown as EnvironmentThreadState;
  const atom = Atom.make(state(initial)).pipe(Atom.keepAlive);
  const steps = createMessageRewindSteps({
    registry,
    threadStateAtom: () => atom,
    threadRewindPreviewAtom: () => Atom.make(AsyncResult.initial<never, never>()),
    formatQueryError: () => "",
  });
  return {
    update: (input: Parameters<typeof projection>[0]) => registry.set(atom, state(input)),
    outcome: steps.waitForRewindOutcome(threadRef, messageId, ours, async () => {}, {
      awaitsRecordedOutcome: true,
      forPhone: true,
      timeoutMs: 1_000,
    }),
  };
}

const settle = () => new Promise<void>((resolve) => queueMicrotask(() => queueMicrotask(resolve)));

describe("waitForRewindOutcome with forPhone", () => {
  it("resolves with the recorded notice when the message's run is not loaded", async () => {
    const { outcome, update } = rewinding({ runs: [{ ordinal: 9, status: "completed" }] });
    await settle();
    update({ rollbackRequestId: ours, rollbackCompletion: { requestId: ours, notice: "Kept 1" } });
    await expect(outcome).resolves.toBe("Kept 1");
  });

  it("resolves when a later rewind replaced the record and the message is gone", async () => {
    const { outcome, update } = rewinding();
    await settle();
    update({ rollbackRequestId: theirs, messages: [1] });
    await expect(outcome).resolves.toBeNull();
  });

  it("rejects when a later rewind replaced ours and the message is still there", async () => {
    const { outcome, update } = rewinding();
    await settle();
    update({ rollbackRequestId: ours });
    update({ rollbackRequestId: theirs });
    await expect(outcome).rejects.toThrow("The thread has changed.");
  });

  it("does not take another client's earlier rewind for ours", async () => {
    const { outcome, update } = rewinding();
    await settle();
    update({ rollbackRequestId: theirs });
    await settle();
    update({ rollbackRequestId: ours, rollbackCompletion: { requestId: ours } });
    await expect(outcome).resolves.toBeNull();
  });
});

describe("waitForRewindOutcome on a phone that slept", () => {
  it("waits for the thread to catch up instead of timing out on waking", async () => {
    vi.useFakeTimers();
    try {
      const { outcome, update } = rewinding();
      await settle();
      vi.setSystemTime(vi.getMockedSystemTime()!.getTime() + 180_000);
      await vi.advanceTimersByTimeAsync(1_000);
      update({ rollbackRequestId: ours, rollbackCompletion: { requestId: ours } });
      await expect(outcome).resolves.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("checkpointTurnCountBefore", () => {
  const before = (input: Parameters<typeof projection>[0], hasMoreHistory = false) =>
    checkpointTurnCountBefore(projection(input) as never, messageId, hasMoreHistory);

  it("goes back to the end of the last run still in the thread", () => {
    expect(before({ checkpoints: [0, 1, 2] })).toBe(1);
    expect(
      before({
        checkpoints: [0, 1],
        runs: [
          { ordinal: 1, status: "rolled_back" },
          { ordinal: 2, status: "completed" },
        ],
      }),
    ).toBe(0);
  });

  it("has no answer without a checkpoint, or while the run before is paged out", () => {
    expect(before({ checkpoints: [2] })).toBeUndefined();
    const paged = { checkpoints: [0], runs: [{ ordinal: 2, status: "completed" }] };
    expect(before(paged)).toBe(0);
    expect(before(paged, true)).toBeUndefined();
  });
});

describe("isRewindTargetMessage", () => {
  it("takes only sent messages that started a turn", () => {
    const sent = { role: "user", inputIntent: "turn_start", runId: RunId.make("run-1") };
    expect(isRewindTargetMessage(sent)).toBe(true);
    expect(isRewindTargetMessage({ ...sent, inputIntent: "steer" })).toBe(false);
    expect(isRewindTargetMessage({ ...sent, runId: null })).toBe(false);
    expect(isRewindTargetMessage({ ...sent, role: "assistant" })).toBe(false);
  });
});
