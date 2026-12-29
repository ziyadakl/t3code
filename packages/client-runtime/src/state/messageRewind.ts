/**
 * Rewinding a thread to before a sent message: the choices, when each is available, and how a
 * rewind's end is recognized. Web (`messageRewind.logic.ts`) and the phone (its `messageRewind.ts`)
 * run this one copy. Fork feature (docs/adr/0003-fork-features-in-own-files.md).
 */
import type {
  CommandId,
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import {
  type OrchestrationV2ThreadRewindPreview,
  THREAD_REWIND_CHOICES,
  type ThreadRewindChoice,
  threadRewindPreviewOffersCode,
  threadRewindRestores,
} from "@t3tools/contracts/threadRewind";
import type * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource, msg, type M } from "gt-i18n";

import { findRevertCheckpoint, type ThreadCheckpointSummary } from "./threadCheckpoints.ts";
import type { threadRewindFileRestore } from "./threadRepositories.ts";
import type { EnvironmentThreadState } from "./threadState.ts";
import { waitForAtomValue } from "./waitForAtomValue.ts";

/** A git checkpoint rollback, or a Claude Code style rewind choice. */
export type RevertAction =
  | { readonly type: "checkpoint"; readonly restoreFiles: boolean }
  | {
      readonly type: "rewind";
      readonly choice: ThreadRewindChoice;
      readonly instructions?: string;
    };

/** Claude Code's `/rewind` menu labels. */
export const REWIND_CHOICE_LABELS: Record<ThreadRewindChoice, string> = {
  "code-and-conversation": msg("Restore code and conversation"),
  conversation: msg("Restore conversation"),
  code: msg("Restore code"),
  "summarize-from": msg("Summarize from here"),
  "summarize-up-to": msg("Summarize up to here"),
};

/** Whether a thread that supports rewind can go back to before `message`: it started a turn. */
export function isRewindTargetMessage(message: {
  readonly role: string;
  readonly inputIntent?: string | undefined;
  readonly runId?: RunId | null | undefined;
}): boolean {
  return (
    message.role === "user" &&
    (message.inputIntent === "turn_start" || message.inputIntent === "queued_turn") &&
    message.runId != null
  );
}

/**
 * Why a message rewind cannot start now, or null. A queued message, even one
 * Stop held, would be sent into the rewound chat; the server refuses it too.
 */
export function messageRewindBlockedReason(
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "status" | "queueHeld">>,
  m: M = mSource,
): string | null {
  return runs.some((run) => run.status === "queued")
    ? m(msg("Send or remove your queued messages before rewinding."))
    : null;
}

/** One row of the rewind menu; an unavailable row shows, disabled, in its place. */
export interface MessageRewindMenuRow {
  readonly choice: ThreadRewindChoice;
  readonly available: boolean;
}

/**
 * The rewind menu for one sent message, every choice in Claude Code's order; the code choices
 * stay disabled until the dry run says a restore would change a file, so no row moves. `note`
 * says what a code restore does, or why none. `restoresCodeAlone: false` (T3 Code's
 * checkpoints restore code only with the conversation) keeps "Restore code" disabled.
 */
export function deriveMessageRewindMenu(
  input: {
    /** Null while the dry run is in flight, or when it failed. */
    readonly preview: OrchestrationV2ThreadRewindPreview | null;
    readonly error: string | null;
    readonly restoresCodeAlone?: boolean;
  },
  m: M = mSource,
): { readonly rows: ReadonlyArray<MessageRewindMenuRow>; readonly note: string | null } {
  const offersCode = input.preview !== null && threadRewindPreviewOffersCode(input.preview);
  const restoresCodeAlone = input.restoresCodeAlone !== false;
  const rows = THREAD_REWIND_CHOICES.flatMap((choice) => {
    const restores = threadRewindRestores(choice);
    if (restores === null) return [];
    const codeAvailable = offersCode && (restores.conversation || restoresCodeAlone);
    return [{ choice, available: !restores.code || codeAvailable }];
  });
  if (input.preview === null) {
    return {
      rows,
      note:
        input.error === null
          ? "Checking for code changes..."
          : `Could not check for code changes: ${input.error}`,
    };
  }
  if (!offersCode) {
    return {
      rows,
      note: input.preview.unavailableReason ?? m(msg("No files changed after this message.")),
    };
  }
  const files = input.preview.filesChanged.length;
  const summary = `Restoring code changes ${files === 1 ? "1 file" : `${files} files`} (+${input.preview.insertions} -${input.preview.deletions}).`;
  return {
    rows,
    note: restoresCodeAlone
      ? summary
      : `${summary} ${m(msg("T3 Code restores code only together with the conversation here."))}`,
  };
}

const noCheckpointReason = (m: M) =>
  m(
    msg(
      "T3 Code kept no checkpoint of your files before this message, so code cannot be restored.",
    ),
  );

/**
 * What restoring code from T3 Code's checkpoints would change, for a provider that cannot
 * restore code itself (OpenCode). `revertTurnCount`: the checkpoint the revert goes back to,
 * undefined when none; `fileRestore`: what `threadRewindFileRestore` allows there. An
 * `unavailableReason` disables the code rows, and the menu asks rather than rewinding at once.
 */
export function checkpointRewindPreview(
  input: {
    readonly checkpoints: ReadonlyArray<ThreadCheckpointSummary>;
    readonly revertTurnCount: number | undefined;
    readonly fileRestore: ReturnType<typeof threadRewindFileRestore>;
    readonly worktreePath: string | null;
  },
  m: M = mSource,
): OrchestrationV2ThreadRewindPreview {
  const nothing = { filesChanged: [], insertions: 0, deletions: 0 };
  if (input.revertTurnCount === undefined) {
    return { ...nothing, unavailableReason: noCheckpointReason(m) };
  }
  if (input.worktreePath === null) {
    return {
      ...nothing,
      unavailableReason: m(
        msg(
          "T3 Code restores code only in a thread with its own worktree, so code cannot be restored here.",
        ),
      ),
    };
  }
  if (input.fileRestore === null) {
    return { ...nothing, unavailableReason: noCheckpointReason(m) };
  }
  const revertTurnCount = input.revertTurnCount;
  const later = input.checkpoints.filter(
    (checkpoint) =>
      checkpoint.checkpointTurnCount > revertTurnCount && checkpoint.status !== "stale",
  );
  // Restoring only the task folder's repositories leaves the project folder's own files alone.
  const changeLists = later.flatMap((checkpoint) => [
    ...(input.fileRestore === "files" ? [{ prefix: "", changes: checkpoint }] : []),
    ...(checkpoint.repositories ?? []).map((repository) => ({
      prefix: `${repository.name}/`,
      changes: repository,
    })),
  ]);
  const filesChanged = [
    ...new Set(
      changeLists.flatMap(({ prefix, changes }) =>
        changes.files.map((file) => `${prefix}${file.path}`),
      ),
    ),
  ];
  if (filesChanged.length === 0 && later.some((checkpoint) => checkpoint.status !== "ready")) {
    return {
      ...nothing,
      unavailableReason: m(
        msg(
          "T3 Code could not record the file changes after this message, so code cannot be restored.",
        ),
      ),
    };
  }
  const sum = (key: "additions" | "deletions") =>
    changeLists.reduce(
      (total, { changes }) =>
        total +
        (changes.filesTotal?.[key] ??
          changes.files.reduce((fileTotal, file) => fileTotal + file[key], 0)),
      0,
    );
  return { filesChanged, insertions: sum("additions"), deletions: sum("deletions") };
}

/**
 * How a rewind menu choice runs: a `thread.rewind` at the message's own turn count, or, for
 * code from T3 Code's checkpoints (`codeFromCheckpoints`, OpenCode), Upstream's checkpoint
 * revert with files at `checkpointTurnCount`. `refuse`: no checkpoint to revert to.
 */
export function routeMessageRewindChoice(
  input: {
    readonly choice: ThreadRewindChoice;
    readonly instructions?: string | undefined;
    readonly turnCount: number;
    readonly codeFromCheckpoints: boolean;
    readonly checkpointTurnCount: number | undefined;
  },
  m: M = mSource,
):
  | { readonly kind: "run"; readonly turnCount: number; readonly action: RevertAction }
  | { readonly kind: "refuse"; readonly reason: string } {
  if (input.codeFromCheckpoints && threadRewindRestores(input.choice)?.code === true) {
    if (input.choice !== "code-and-conversation" || input.checkpointTurnCount === undefined) {
      return { kind: "refuse", reason: noCheckpointReason(m) };
    }
    return {
      kind: "run",
      turnCount: input.checkpointTurnCount,
      action: { type: "checkpoint", restoreFiles: true },
    };
  }
  return {
    kind: "run",
    turnCount: input.turnCount,
    action: {
      type: "rewind",
      choice: input.choice,
      ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
    },
  };
}

/**
 * The next step of a click on a message's rewind arrow; call again with `afterStop` and the
 * settled runs after `stop-first` (interrupt, wait). `refuse`: show `reason` (a Claude queue
 * is refused before any Stop); `check-files`: dry run, then `decideMessageRewindStart`;
 * `ask`: open the dialog (other providers after a Stop); `revert`: rewind now.
 */
export function planMessageRewind(
  input: {
    readonly canInterrupt: boolean;
    readonly isWorking: boolean;
    readonly supportsMessageRewind: boolean;
    readonly afterStop: boolean;
    readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "status" | "queueHeld">>;
  },
  m: M = mSource,
):
  | { readonly kind: "refuse"; readonly reason: string }
  | { readonly kind: "stop-first" | "check-files" | "ask" | "revert" } {
  const blockedReason = input.supportsMessageRewind
    ? messageRewindBlockedReason(input.runs, m)
    : null;
  if (blockedReason !== null) return { kind: "refuse", reason: blockedReason };
  if (input.canInterrupt) return { kind: "stop-first" };
  if (input.isWorking) {
    // Sending, or work no Stop reaches: nothing to stop, so wait.
    return { kind: "refuse", reason: "Wait for the current work to finish before rewinding." };
  }
  if (input.supportsMessageRewind) return { kind: "check-files" };
  return input.afterStop ? { kind: "ask" } : { kind: "revert" };
}
/**
 * After the dry run: rewind the conversation at once when no code choice could apply, else open
 * the menu. No answer (failed or timed out) always asks; with `asksWhenUnavailable` (T3 Code's
 * checkpoints, for OpenCode) an unknown answer asks too, so files are never kept unannounced.
 */
export function decideMessageRewindStart(input: {
  readonly preview: OrchestrationV2ThreadRewindPreview | null;
  readonly asksWhenUnavailable?: boolean;
}): { readonly kind: "rewind-now" } | { readonly kind: "ask" } {
  if (input.preview === null || threadRewindPreviewOffersCode(input.preview)) {
    return { kind: "ask" };
  }
  return input.asksWhenUnavailable === true && input.preview.unavailableReason !== undefined
    ? { kind: "ask" }
    : { kind: "rewind-now" };
}

/**
 * The checkpoint a revert to before `messageId` goes back to, by turn count: the end of the last
 * run kept before the message's own, or 0, the thread's start. Undefined while the run before it
 * is paged out, or without a checkpoint there. The server checks the revert again.
 */
export function checkpointTurnCountBefore(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "runs" | "messages" | "checkpoints" | "checkpointScopes"
  >,
  messageId: MessageId,
  hasMoreHistory: boolean,
): number | undefined {
  const runId = projection.messages.find((message) => message.id === messageId)?.runId;
  const target = projection.runs.find((run) => run.id === runId);
  if (target === undefined) return undefined;
  const previous = projection.runs.reduce<OrchestrationV2Run | undefined>(
    (latest, run) =>
      run.ordinal < target.ordinal &&
      run.status !== "rolled_back" &&
      (latest === undefined || run.ordinal > latest.ordinal)
        ? run
        : latest,
    undefined,
  );
  if (previous === undefined && hasMoreHistory) return undefined;
  const turnCount = previous?.ordinal ?? 0;
  return findRevertCheckpoint(projection, turnCount) === undefined ? undefined : turnCount;
}

/** A timer this late did not run late; the phone was asleep. */
const SLEEP_LATENESS_MS = 5_000;
// oxlint-disable-next-line effecttsgo/global-date -- a promise API for UI code, outside any Effect runtime
const wallClock = () => Date.now();

export interface MessageRewindDeps<E> {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly threadStateAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadState>;
  /** The `threadRewindPreview` query of the client's orchestration atoms. */
  readonly threadRewindPreviewAtom: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly threadId: ThreadId; readonly messageId: MessageId };
  }) => Atom.Atom<AsyncResult.AsyncResult<OrchestrationV2ThreadRewindPreview, E>>;
  readonly formatQueryError: (cause: Cause.Cause<E>) => string | Promise<string>;
}

/** The rewind steps that read a client's live thread state. */
export function createMessageRewindSteps<E>(deps: MessageRewindDeps<E>) {
  /**
   * Resolves with the thread's runs once none is live, the server's condition
   * for a rewind (Orchestrator `hasLiveRun`), after Stop was sent. Rejects when
   * the run has not stopped within `timeoutMs`.
   */
  async function waitForThreadToStop(
    threadRef: ScopedThreadRef,
    timeoutMs = 15_000,
  ): Promise<ReadonlyArray<OrchestrationV2Run>> {
    const threadAtom = deps.threadStateAtom(threadRef);
    const stopped = await waitForAtomValue({
      registry: deps.registry,
      atom: threadAtom,
      predicate: (state) => {
        const projection = Option.getOrNull(state.data);
        return (
          projection !== null &&
          !projection.runs.some(
            (run) =>
              run.status === "preparing" || run.status === "starting" || run.status === "running",
          )
        );
      },
      timeoutMs,
    });
    if (!stopped) throw new Error("The current turn did not stop. Press Stop, then rewind again.");
    return Option.getOrNull(deps.registry.get(threadAtom).data)?.runs ?? [];
  }

  /**
   * Fetches Claude's dry run of a code restore for one message through the
   * query the rewind menu reads. The query stays mounted until `release`, so a
   * menu opened before then shows the answer without checking again. Answers
   * `{ preview: null, error: null }` when the dry run is still out at the timeout.
   */
  async function loadThreadRewindPreview(
    target: {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
      readonly messageId: MessageId;
    },
    timeoutMs = 20_000,
  ): Promise<{
    readonly preview: OrchestrationV2ThreadRewindPreview | null;
    readonly error: string | null;
    readonly release: () => void;
  }> {
    const atom = deps.threadRewindPreviewAtom({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, messageId: target.messageId },
    });
    const release = deps.registry.subscribe(atom, () => {});
    await waitForAtomValue({
      registry: deps.registry,
      atom,
      predicate: (result) => result._tag !== "Initial" && !result.waiting,
      timeoutMs,
    });
    // Only a settled answer counts: a stale success while refetching is not one.
    const result = deps.registry.get(atom);
    if (result.waiting) return { preview: null, error: null, release };
    return {
      preview: result._tag === "Success" ? result.value : null,
      error: result._tag === "Failure" ? await deps.formatQueryError(result.cause) : null,
      release,
    };
  }

  /**
   * Runs `revert` and resolves with the server's notice once the rewind is done; rejects on its
   * recorded failure. `turnCount` bounds the wait on web when the message is paged out, but drifts
   * from run ordinals; with `forPhone`, a later rewind's record makes it look for the message.
   */
  async function waitForRewindOutcome(
    threadRef: ScopedThreadRef,
    messageId: MessageId,
    requestId: CommandId,
    revert: () => Promise<void>,
    options: {
      readonly awaitsRecordedOutcome?: boolean;
      readonly timeoutMs?: number;
      readonly turnCount?: number;
      readonly forPhone?: boolean;
    } = {},
  ): Promise<string | null> {
    const timeoutMs = options.timeoutMs ?? 120_000;
    const threadAtom = deps.threadStateAtom(threadRef);
    const readProjection = () => Option.getOrNull(deps.registry.get(threadAtom).data);
    const initial = readProjection();
    const messageRunId = initial?.messages.find((message) => message.id === messageId)?.runId;
    const targetRun = initial?.runs.find((run) => run.id === messageRunId);
    const isSettledRun = (status: string) =>
      status === "completed" ||
      status === "interrupted" ||
      status === "failed" ||
      status === "cancelled";
    const turnCount = options.turnCount;
    // Paging can omit the message and its run. The rollback commits the whole settled suffix at once.
    const pagedOutWitness =
      targetRun === undefined && turnCount !== undefined
        ? initial?.runs.reduce<(typeof initial.runs)[number] | undefined>(
            (latest, run) =>
              run.ordinal <= turnCount || !isSettledRun(run.status)
                ? latest
                : latest === undefined || run.ordinal > latest.ordinal
                  ? run
                  : latest,
            undefined,
          )
        : undefined;
    if (targetRun === undefined && pagedOutWitness === undefined && options.forPhone !== true) {
      throw new Error(
        turnCount === undefined
          ? "The message to rewind is no longer available."
          : "The thread has changed. Select a message to rewind again.",
      );
    }
    if (targetRun?.status === "rolled_back") {
      throw new Error("The thread has changed. Select a message to rewind again.");
    }
    return new Promise<string | null>((resolve, reject) => {
      let settled = false;
      let accepted = false;
      let recordedOurs = false;
      let unsubscribe = () => {};
      let timeout: ReturnType<typeof globalThis.setTimeout> | undefined;
      const finish = (error?: unknown, notice: string | null = null) => {
        if (settled) return;
        settled = true;
        if (timeout !== undefined) globalThis.clearTimeout(timeout);
        unsubscribe();
        if (error !== undefined) reject(error);
        else resolve(notice);
      };
      const inspect = () => {
        const thread = readProjection();
        if (!thread) return;
        const failure = thread.thread.rollbackFailure;
        if (failure?.requestId === requestId) {
          finish(new Error(failure.message));
          return;
        }
        const completion = thread.thread.rollbackCompletion;
        if (completion?.requestId === requestId) {
          finish(undefined, completion.notice ?? null);
          return;
        }
        const currentRequestId = thread.thread.rollbackRequestId;
        if (currentRequestId === requestId) recordedOurs = true;
        if (options.forPhone === true) {
          if (!accepted) return;
          const replaced =
            currentRequestId !== requestId &&
            (recordedOurs || currentRequestId !== initial?.thread.rollbackRequestId);
          if (options.awaitsRecordedOutcome === true && !replaced) return;
          const run = thread.runs.find((candidate) => candidate.id === messageRunId);
          const rewound =
            !thread.messages.some((message) => message.id === messageId) ||
            run?.status === "rolled_back";
          if (rewound) finish();
          else if (recordedOurs && replaced) {
            finish(new Error("The thread has changed. Select a message to rewind again."));
          }
          return;
        }
        if (
          accepted &&
          (options.awaitsRecordedOutcome !== true || currentRequestId !== requestId) &&
          (pagedOutWitness === undefined
            ? thread.runs.some((run) => run.id === messageRunId && run.status === "rolled_back")
            : thread.runs.some(
                (run) => run.id === pagedOutWitness.id && run.status === "rolled_back",
              ) &&
              !thread.runs.some(
                (run) => run.ordinal > (turnCount ?? 0) && isSettledRun(run.status),
              ))
        )
          finish();
      };
      unsubscribe = deps.registry.subscribe(threadAtom, inspect);
      const startTimeout = () => {
        const deadline = wallClock() + timeoutMs;
        // oxlint-disable-next-line effecttsgo/global-timers -- a promise API for UI code, outside any Effect runtime
        timeout = globalThis.setTimeout(() => {
          // A phone that slept fires this on waking, before the thread has caught up. Wait again.
          if (options.forPhone === true && wallClock() > deadline + SLEEP_LATENESS_MS) {
            startTimeout();
          } else finish(new Error("Timed out waiting for the thread to rewind."));
        }, timeoutMs);
      };
      startTimeout();
      Promise.resolve()
        .then(revert)
        .then(() => {
          accepted = true;
          inspect();
        }, finish);
    });
  }

  return { waitForThreadToStop, loadThreadRewindPreview, waitForRewindOutcome };
}
