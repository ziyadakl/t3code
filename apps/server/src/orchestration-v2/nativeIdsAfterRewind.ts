import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import type { ProviderThreadId } from "@t3tools/contracts/baseSchemas";

import { compareConversationOrder } from "./ThreadRewindTargets.ts";

/**
 * The provider's ids for what was sent and answered since a provider thread's newest rewind. The
 * thread stays pinned to the point it was rewound to until a turn finishes, so a turn the server
 * did not see finish is found only here. Fork feature (ADR 0003).
 */
export function nativeIdsAfterRewind(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "attempts" | "providerTurns">,
  providerThreadId: ProviderThreadId,
): ReadonlyArray<string> {
  // A rewind always takes back at least one run. Imported prompts happened first, whatever their
  // ordinals say.
  const newestTakenBack = projection.runs
    .filter((run) => run.status === "rolled_back" && run.providerThreadId === providerThreadId)
    .toSorted(compareConversationOrder)
    .at(-1);
  if (newestTakenBack === undefined) return [];
  const laterRunIds = new Set(
    projection.runs
      .filter((run) => compareConversationOrder(run, newestTakenBack) > 0)
      .map((run) => run.id),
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
