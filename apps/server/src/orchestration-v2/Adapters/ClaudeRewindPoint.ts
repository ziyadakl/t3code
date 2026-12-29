/**
 * Resuming a Claude session at the point a rewind left it. Fork feature (ADR 0003);
 * `ClaudeAdapter.ts` keeps short seams into this file. It imports that file's types only.
 */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as PlatformError from "effect/PlatformError";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type {
  ClaudeAgentSdkQueryOpenInput,
  ClaudeAgentSdkQueryRunnerError,
  ClaudeAgentSdkQueryRunnerShape,
  ClaudeAgentSdkQuerySession,
} from "./ClaudeAdapter.ts";

// Claude Code's `--resume-session-at` refusal, reported before it reads any prompt.
const CLAUDE_REWIND_POINT_NOT_FOUND = "No message found with message.uuid";

export class ClaudeRewindPointRefusedError extends Schema.TaggedError<ClaudeRewindPointRefusedError>()(
  "ClaudeRewindPointRefusedError",
  { messageId: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return "Claude Code could not reopen this chat at the message it should continue from. Send the message again, or start a new thread.";
  }
}
const isClaudeRewindPointRefusedError = Schema.is(ClaudeRewindPointRefusedError);

/**
 * Fails when Claude refuses the point it was opened at. It says so while starting, before any
 * prompt reaches it. Every other startup failure is reported where it always was.
 */
export const awaitClaudeRewindPoint = (
  messageId: string,
  initialization: () => Promise<unknown>,
): Effect.Effect<void, ClaudeRewindPointRefusedError> =>
  Effect.promise(() =>
    initialization().then(
      () => undefined,
      (cause: unknown) => cause,
    ),
  ).pipe(
    Effect.flatMap((cause) =>
      Predicate.isError(cause) && cause.message.includes(CLAUDE_REWIND_POINT_NOT_FOUND)
        ? Effect.fail(new ClaudeRewindPointRefusedError({ messageId, cause }))
        : Effect.void,
    ),
  );

/** How a session reopened without its rewind point: on a copy that ends there, or whole. */
export type ClaudeRewindPointRecovery =
  | { readonly type: "copied"; readonly sessionId: string }
  | { readonly type: "whole_session" };

export const claudeRewindPointRecoveryNotice = (recovery: ClaudeRewindPointRecovery): string =>
  recovery.type === "copied"
    ? "Claude could not reopen this chat at the message it should continue from, so T3 Code reopened a copy that ends exactly there."
    : "Claude could not reopen this chat at the message it should continue from, so T3 Code reopened the whole chat, including any messages you had taken back.";

// Queue and title lines also name a prompt, and Claude can write them without storing it.
const decodeConversationLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ type: Schema.Literals(["user", "assistant"]), uuid: Schema.String }),
  ),
);

/**
 * Whether a transcript holds a message with one of `ids`. Reads line by line: transcripts reach
 * hundreds of MB, and a killed Claude can leave a torn line that must not hide the rest.
 */
const transcriptHoldsAny = (
  transcript: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
  ids: ReadonlyArray<string>,
): Effect.Effect<boolean, PlatformError.PlatformError> =>
  transcript.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter(
      (line) =>
        ids.some((id) => line.includes(id)) &&
        Option.exists(decodeConversationLine(line), ({ uuid }) => ids.includes(uuid)),
    ),
    Stream.take(1),
    Stream.runCount,
    Effect.map((count) => count > 0),
  );

/**
 * Where a rewound session resumes. Once the transcript holds a later turn, resuming at the rewind
 * point would forget it, so the point no longer counts. When that cannot be read, showing
 * taken-back messages again costs less than forgetting work, and the user is told.
 */
export const resolveClaudeRewindPoint = Effect.fn("ClaudeRewindPoint.resolve")(function* (input: {
  readonly rewindPoint: string | undefined;
  readonly readNativeIdsAfterRewind: Effect.Effect<ReadonlyArray<string> | undefined> | undefined;
  /** Undefined when the session has no transcript. */
  readonly transcript: Effect.Effect<
    Stream.Stream<Uint8Array, PlatformError.PlatformError> | undefined,
    PlatformError.PlatformError
  >;
}): Effect.fn.Return<{
  readonly resumeSessionAt: string | undefined;
  readonly recovery?: ClaudeRewindPointRecovery;
}> {
  const resumeSessionAt = input.rewindPoint;
  if (resumeSessionAt === undefined || input.readNativeIdsAfterRewind === undefined) {
    return { resumeSessionAt };
  }
  const ids = yield* input.readNativeIdsAfterRewind;
  if (ids?.length === 0) return { resumeSessionAt };
  const holdsLaterTurn =
    ids === undefined
      ? undefined
      : yield* input.transcript.pipe(
          Effect.flatMap((transcript) =>
            transcript === undefined ? Effect.succeed(false) : transcriptHoldsAny(transcript, ids),
          ),
          Effect.catch((cause) =>
            Effect.logWarning("orchestration-v2.claude-rewind-transcript-unreadable", {
              cause,
            }).pipe(Effect.as(undefined)),
          ),
        );
  if (holdsLaterTurn === false) return { resumeSessionAt };
  return {
    resumeSessionAt: undefined,
    ...(holdsLaterTurn === undefined ? { recovery: { type: "whole_session" } } : {}),
  };
});

/**
 * Opens sessions that recover when Claude refuses the point they resume at. Claude loads only what
 * follows the newest compaction, so it refuses a point from before one; a copy ending there has no
 * such boundary after it. When even that fails, the whole session still beats a chat that never
 * answers.
 */
export const withClaudeRewindPointRecovery = (
  runner: ClaudeAgentSdkQueryRunnerShape,
): ClaudeAgentSdkQueryRunnerShape => ({
  ...runner,
  open: Effect.fn("ClaudeRewindPoint.open")(function* (input: ClaudeAgentSdkQueryOpenInput) {
    const { resumeSessionAt: _refused, ...options } = input.options;
    const { resume } = options;
    if (resume === undefined) return yield* runner.open(input);
    const { threadId, providerSessionId } = input;
    const recover = Effect.fn("ClaudeRewindPoint.recover")(function* (
      refused: ClaudeRewindPointRefusedError,
    ): Effect.fn.Return<ClaudeAgentSdkQuerySession, ClaudeAgentSdkQueryRunnerError> {
      yield* Effect.logWarning("orchestration-v2.claude-rewind-point-refused", {
        threadId,
        cause: refused,
      });
      const recovery = yield* runner
        .forkSession({
          sessionId: resume,
          options: { upToMessageId: refused.messageId, readHead: false },
          environment: options.env ?? process.env,
          threadId,
          providerSessionId,
        })
        .pipe(
          Effect.map(({ sessionId }): ClaudeRewindPointRecovery => ({ type: "copied", sessionId })),
          Effect.catch((cause) =>
            Effect.logWarning("orchestration-v2.claude-rewind-point-copy-failed", {
              threadId,
              cause,
            }).pipe(Effect.as<ClaudeRewindPointRecovery>({ type: "whole_session" })),
          ),
        );
      const session = yield* runner.open({
        ...input,
        options: recovery.type === "copied" ? { ...options, resume: recovery.sessionId } : options,
      });
      return { ...session, rewindPointRecovery: recovery };
    });
    return yield* runner.open(input).pipe(
      Effect.catchIf(
        (error) => isClaudeRewindPointRefusedError(error.cause),
        ({ cause }) => recover(cause as ClaudeRewindPointRefusedError),
      ),
    );
  }),
});
