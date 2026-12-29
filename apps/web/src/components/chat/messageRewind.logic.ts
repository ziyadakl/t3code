// Fork (Claude rewind): the rewind menu's decisions on web. The rules both screens share live in
// `client-runtime/state/messageRewind.ts`; this file binds them to the web's atoms and keeps what
// reads the web timeline, out of Upstream's ChatView.logic.ts and MessagesTimeline.logic.ts.
import {
  createMessageRewindSteps,
  isRewindTargetMessage,
} from "@t3tools/client-runtime/state/message-rewind";
import type { ThreadCheckpointSummary } from "@t3tools/client-runtime/state/thread-checkpoints";
import type { ThreadHistoryGapSeam } from "@t3tools/client-runtime/state/threads";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import { getMessages } from "gt-react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { deriveRevertTurnCountByUserMessageId, type TimelineEntry } from "../../session-logic";
import { orchestrationEnvironment } from "../../state/orchestration";
import { formatEnvironmentQueryError } from "../../state/query";
import { environmentThreadDetails } from "../../state/threads";
import type { ChatMessage } from "../../types";

export {
  checkpointRewindPreview,
  decideMessageRewindStart,
  deriveMessageRewindMenu,
  messageRewindBlockedReason,
  type MessageRewindMenuRow,
  planMessageRewind,
  routeMessageRewindChoice,
} from "@t3tools/client-runtime/state/message-rewind";

export const { waitForThreadToStop, loadThreadRewindPreview, waitForRewindOutcome } =
  createMessageRewindSteps({
    registry: appAtomRegistry,
    threadStateAtom: (ref) => environmentThreadDetails.stateAtom(ref),
    threadRewindPreviewAtom: (target) => orchestrationEnvironment.threadRewindPreview(target),
    formatQueryError: async (cause) => formatEnvironmentQueryError(cause, await getMessages()),
  });

/**
 * Whether reverting to `turnCount` earlier turns could change files: a later
 * run recorded file changes, or its checkpoint is missing so its changes are
 * unknown. Rolled-back (stale) checkpoints no longer count. When this is false
 * the revert keeps the workspace without asking about files.
 */
export function revertTouchesFiles(
  checkpoints: ReadonlyArray<ThreadCheckpointSummary>,
  turnCount: number,
): boolean {
  return checkpoints.some(
    (checkpoint) =>
      checkpoint.checkpointTurnCount > turnCount &&
      checkpoint.status !== "stale" &&
      (checkpoint.status !== "ready" || checkpoint.files.length > 0),
  );
}

/**
 * Claude threads rewind to any sent message that started a turn, with or
 * without a file checkpoint; the server refuses what it cannot do. The value
 * is how many earlier turns the rewind keeps.
 */
export function deriveRewindTurnCountByUserMessageId(
  timelineEntries: ReadonlyArray<TimelineEntry>,
): Map<ChatMessage["id"], number> {
  const byUserMessageId = new Map<ChatMessage["id"], number>();
  for (const entry of timelineEntries) {
    if (entry.kind !== "message" || !isRewindTargetMessage(entry.message)) continue;
    byUserMessageId.set(entry.message.id, byUserMessageId.size);
  }
  return byUserMessageId;
}

/**
 * Which sent messages a thread can rewind to, and how many earlier turns each
 * rewind keeps. The rewind arrows and the rewind picker share it, so both
 * offer the same messages.
 */
export function deriveMessageRewindTargets(input: {
  readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  readonly turnDiffSummaries: ReadonlyArray<ThreadCheckpointSummary>;
  readonly historyGaps?: ReadonlyArray<ThreadHistoryGapSeam> | undefined;
  readonly supportsConversationRollback: boolean;
  readonly supportsMessageRewind: boolean;
  readonly threadStartCheckpointReady?: boolean;
  readonly availableRevertTurnCounts?: ReadonlyMap<RunId | null, number> | undefined;
  readonly unsettledRunId?: RunId | null;
}): Map<ChatMessage["id"], number> {
  if (input.supportsMessageRewind) {
    return deriveRewindTurnCountByUserMessageId(input.timelineEntries);
  }
  if (input.supportsConversationRollback) {
    return deriveRevertTurnCountByUserMessageId({
      timelineEntries: input.timelineEntries,
      checkpoints: input.turnDiffSummaries,
      historyGaps: input.historyGaps,
      threadStartCheckpointAvailable: input.threadStartCheckpointReady === true,
      availableRevertTurnCounts: input.availableRevertTurnCounts,
      unsettledRunId: input.unsettledRunId ?? null,
    });
  }
  return new Map();
}

/**
 * The rewind arrow is off during a rewind and while work runs that no Stop
 * reaches; a stoppable turn leaves it on, since the click stops the turn first.
 */
export function isMessageRewindDisabled(input: {
  isRevertingCheckpoint: boolean;
  isWorking: boolean;
  canInterrupt: boolean;
}): boolean {
  return input.isRevertingCheckpoint || (input.isWorking && !input.canInterrupt);
}
