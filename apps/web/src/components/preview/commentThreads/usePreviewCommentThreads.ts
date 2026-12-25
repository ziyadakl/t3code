import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { PreviewAnnotationContextRecord } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  PreviewCommentId,
  PreviewCommentStatus,
  PreviewCommentThread,
} from "@t3tools/contracts/previewCommentThreads";
import { useGT, useMessages } from "gt-react";

import { newMessageId } from "~/lib/utils";
import { useQuietThreadShell, useServerConfigs } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";

import { previewCommentReplyMessage } from "./previewCommentThreads.logic";

/** Older servers keep no replies or statuses. */
export function usePreviewCommentThreadsSupported(threadRef: ScopedThreadRef | null): boolean {
  const configs = useServerConfigs();
  return (
    threadRef !== null &&
    configs.get(threadRef.environmentId)?.environment.capabilities.previewCommentThreads === true
  );
}

/** The thread's comment replies and statuses, live. */
export function usePreviewCommentThreads(threadRef: ScopedThreadRef | null): {
  readonly supported: boolean;
  /** Every comment the server holds for the thread, including ones this client never loaded. */
  readonly records: ReadonlyArray<PreviewAnnotationContextRecord>;
  readonly threads: ReadonlyMap<PreviewCommentId, PreviewCommentThread>;
} {
  const supported = usePreviewCommentThreadsSupported(threadRef);
  const query = useEnvironmentQuery(
    supported && threadRef
      ? serverEnvironment.previewCommentsLive({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  const threads = new Map(
    (query.data?.comments ?? []).map((thread) => [thread.commentId, thread] as const),
  );
  return { supported, records: query.data?.records ?? [], threads };
}

export function usePreviewCommentActions(threadRef: ScopedThreadRef) {
  const gt = useGT();
  const m = useMessages();
  const thread = useQuietThreadShell(threadRef);
  const canOperate = useAtomValue(
    serverEnvironment.replyToPreviewComment.permissionAtom(threadRef.environmentId),
  );
  const storeReply = useAtomCommand(serverEnvironment.replyToPreviewComment, {
    reportFailure: false,
  });
  const storeStatus = useAtomCommand(serverEnvironment.setPreviewCommentStatus, {
    reportFailure: false,
  });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const failure = (result: Parameters<typeof squashAtomCommandFailure>[0]) =>
    thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`;

  return {
    canOperate,
    /**
     * Stores the reply, then starts a turn ("auto" joins a running one) so the agent answers.
     * `stored` skips the store on a retry whose turn failed, so the reply is not kept twice.
     */
    reply: async (
      record: PreviewAnnotationContextRecord,
      text: string,
      stored: boolean,
    ): Promise<{ readonly stored: boolean; readonly error: string | null }> => {
      if (!thread) return { stored, error: gt`An error occurred.` };
      if (!stored) {
        const result = await storeReply({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, commentId: record.contextId, text },
        });
        if (result._tag === "Failure") return { stored: false, error: failure(result) };
      }
      const message = previewCommentReplyMessage(record, text);
      const result = await startTurn({
        environmentId: threadRef.environmentId,
        input: {
          threadId: threadRef.threadId,
          message: { messageId: newMessageId(), role: "user", ...message, attachments: [] },
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
          dispatchMode: "auto",
        },
      });
      return { stored: true, error: result._tag === "Success" ? null : failure(result) };
    },
    setStatus: async (
      commentId: PreviewCommentId,
      status: PreviewCommentStatus,
    ): Promise<string | null> => {
      const result = await storeStatus({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, commentId, status },
      });
      return result._tag === "Success" ? null : failure(result);
    },
  };
}
