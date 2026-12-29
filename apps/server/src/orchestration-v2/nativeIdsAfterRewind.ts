import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import type { ProviderThreadId } from "@t3tools/contracts/baseSchemas";

/**
 * The provider's ids for what was sent and answered since the thread's newest rewind. A provider
 * thread stays pinned to the point it was rewound to until a turn finishes, so a turn the server
 * did not see finish is found only here. Fork feature (ADR 0003).
 */
export function nativeIdsAfterRewind(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "attempts" | "providerTurns">,
  providerThreadId: ProviderThreadId,
): ReadonlyArray<string> {
  // A rewind always takes back at least one run, and every later run is numbered above it.
  const takenBack = projection.runs.filter((run) => run.status === "rolled_back");
  if (takenBack.length === 0) return [];
  const rewoundUpTo = Math.max(...takenBack.map((run) => run.ordinal));
  const laterRunIds = new Set(
    projection.runs.filter((run) => run.ordinal > rewoundUpTo).map((run) => run.id),
  );
  const laterAttemptIds = new Set(
    projection.attempts
      .filter((attempt) => laterRunIds.has(attempt.runId))
      .map((attempt) => attempt.id),
  );
  return projection.providerTurns.flatMap((turn) =>
    turn.providerThreadId === providerThreadId &&
    turn.runAttemptId !== null &&
    laterAttemptIds.has(turn.runAttemptId)
      ? [turn.nativePromptId, turn.nativeUserMessageId, turn.nativeTurnRef?.nativeId].filter(
          (id) => id != null,
        )
      : [],
  );
}
