/**
 * Resuming a Claude session at the point a rewind left it. Fork feature (ADR 0003);
 * `ClaudeAdapter.ts` keeps short seams into this file. It imports that file's types only.
 */
import * as Effect from "effect/Effect";
import type * as PlatformError from "effect/PlatformError";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type {
  ClaudeAgentSdkQueryOpenInput,
  ClaudeAgentSdkQueryRunnerError,
  ClaudeAgentSdkQueryRunnerShape,
} from "./ClaudeAdapter.ts";

// Claude Code's `--resume-session-at` refusal, reported before it reads any prompt.
const CLAUDE_REWIND_POINT_NOT_FOUND = "No message found with message.uuid";

export class ClaudeRewindPointRefusedError extends Schema.TaggedError<ClaudeRewindPointRefusedError>()(
  "ClaudeRewindPointRefusedError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Claude Code could not reopen this chat at the message it should continue from. Send the message again, or start a new thread.";
  }
}

/**
 * Fails when Claude refuses the point it was opened at. It says so while starting, before any
 * prompt reaches it. Every other startup failure is reported where it always was.
 */
export const awaitClaudeRewindPoint = (
  initialization: () => Promise<unknown>,
): Effect.Effect<void, ClaudeRewindPointRefusedError> =>
  Effect.tryPromise({
    try: initialization,
    catch: (cause) => new ClaudeRewindPointRefusedError({ cause }),
  }).pipe(
    Effect.asVoid,
    Effect.catchIf(
      ({ cause }) =>
        !(Predicate.isError(cause) && cause.message.includes(CLAUDE_REWIND_POINT_NOT_FOUND)),
      () => Effect.void,
    ),
  );

/** How a refused rewind point was recovered: a copy that ends there, or the whole session. */
export type ClaudeRewindPointRecovery =
  | { readonly type: "copied"; readonly sessionId: string }
  | { readonly type: "whole_session" };

export const claudeRewindPointRecoveryNotice = (recovery: ClaudeRewindPointRecovery): string =>
  recovery.type === "copied"
    ? "Claude could not reopen this chat where you went back to, so T3 Code reopened a copy that ends exactly there."
    : "Claude could not find the message you went back to, so T3 Code reopened the whole chat, including the messages you had taken back.";

/**
 * Whether a transcript holds an entry with one of `ids`. Reads line by line: transcripts reach
 * hundreds of MB, and a killed Claude can leave a torn line that must not hide the rest.
 */
export const claudeTranscriptHoldsAny = (
  transcript: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
  ids: ReadonlyArray<string>,
): Effect.Effect<boolean, PlatformError.PlatformError> =>
  transcript.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter((line) => {
      if (!ids.some((id) => line.includes(id))) return false;
      try {
        const entry: unknown = JSON.parse(line);
        // Queue and title lines also name a prompt, and Claude can write them without storing it.
        return (
          Predicate.isObject(entry) &&
          (entry.type === "user" || entry.type === "assistant") &&
          ids.some((id) => entry.uuid === id)
        );
      } catch {
        return false;
      }
    }),
    Stream.take(1),
    Stream.runCount,
    Effect.map((count) => count > 0),
  );

/**
 * Opens sessions that recover when Claude refuses their rewind point. Claude loads only what
 * follows the newest compaction, so it refuses a point from before one; a copy ending there has no
 * such boundary after it. When even that fails, the whole session still beats a chat that never
 * answers.
 */
export const withClaudeRewindPointRecovery = (
  runner: ClaudeAgentSdkQueryRunnerShape,
): ClaudeAgentSdkQueryRunnerShape => ({
  ...runner,
  open: Effect.fn("ClaudeRewindPoint.open")(function* (input: ClaudeAgentSdkQueryOpenInput) {
    const { resumeSessionAt, ...options } = input.options;
    const { resume } = options;
    if (resume === undefined || resumeSessionAt === undefined) return yield* runner.open(input);
    const { threadId, providerSessionId } = input;
    const recover = Effect.fnUntraced(function* (refused: ClaudeAgentSdkQueryRunnerError) {
      yield* Effect.logWarning("orchestration-v2.claude-rewind-point-refused", {
        threadId,
        cause: refused,
      });
      const recovery = yield* runner
        .forkSession({
          sessionId: resume,
          options: { upToMessageId: resumeSessionAt, readHead: false },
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
    return yield* runner
      .open(input)
      .pipe(
        Effect.catchIf(
          (error) => Predicate.isTagged(error.cause, "ClaudeRewindPointRefusedError"),
          recover,
        ),
      );
  }),
});
