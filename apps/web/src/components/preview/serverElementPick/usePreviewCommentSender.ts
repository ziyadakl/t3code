import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";

import { newMessageId } from "~/lib/utils";
import { useProject, useQuietThreadShell } from "~/state/entities";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";

import { previewCommentsMessage, type PreviewComment } from "./serverElementPick.logic";

/** The folders a dev server runs from, so its source paths read relative to whichever holds them. */
export function usePreviewSourceRoots(threadRef: ScopedThreadRef): ReadonlyArray<string> {
  const thread = useQuietThreadShell(threadRef);
  const project = useProject(
    thread ? { environmentId: threadRef.environmentId, projectId: thread.projectId } : null,
  );
  return [thread?.worktreePath, project?.workspaceRoot].filter(
    (root): root is string => typeof root === "string" && root !== "",
  );
}

/**
 * Sends preview comments straight to the thread that owns the preview, apart from the
 * composer, for views that show none: the separate window and the full-size panel. "auto" joins the running turn
 * when the agent is busy, like a composer send. Resolves null on success, else the reason.
 */
export function usePreviewCommentSender(threadRef: ScopedThreadRef) {
  const gt = useGT();
  const m = useMessages();
  const thread = useQuietThreadShell(threadRef);
  const sourceRoots = usePreviewSourceRoots(threadRef);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  return async (comments: ReadonlyArray<PreviewComment>, note: string): Promise<string | null> => {
    if (!thread) return gt`Send a first message in this chat, then comment again.`;
    const { text, context, attachments } = previewCommentsMessage(
      comments,
      new Date().toISOString(),
      { sourceRoots, note },
    );
    const result = await startTurn({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        message: { messageId: newMessageId(), role: "user", text, context, attachments },
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        dispatchMode: "auto",
      },
    });
    if (result._tag === "Success") return null;
    return thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`;
  };
}
