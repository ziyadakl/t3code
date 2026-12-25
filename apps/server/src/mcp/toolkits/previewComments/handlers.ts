import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { PreviewCommentThread } from "@t3tools/contracts/previewCommentThreads";
import * as Effect from "effect/Effect";

import * as PreviewCommentThreads from "../../../previewComments/PreviewCommentThreads.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { PreviewCommentsToolkit } from "./tools.ts";

const summary = (comment: PreviewCommentThread) => ({
  status: comment.status,
  replyCount: comment.replies.length,
});

export const layer = McpToolAccess.toLayer(PreviewCommentsToolkit, {
  t3_preview_comment_reply: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(
        scope,
        "t3_preview_comment_reply",
      );
      const comments = yield* PreviewCommentThreads.PreviewCommentThreads;
      const target = { threadId: thread.threadId, commentId: input.commentId };
      const resolve = input.resolve === true;
      if (input.text !== undefined) {
        return summary(
          yield* comments.reply({
            ...target,
            author: "agent",
            text: input.text,
            ...(resolve ? { status: "resolved" as const } : {}),
          }),
        );
      }
      if (!resolve) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Pass text to reply, resolve:true to resolve, or both.",
        });
      }
      return summary(yield* comments.setStatus({ ...target, status: "resolved", by: "agent" }));
    }),
  ),
});
