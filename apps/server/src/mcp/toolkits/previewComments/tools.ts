import {
  NonNegativeInt,
  OrchestratorMcpFailure,
  PreviewCommentError,
  PreviewCommentId,
  PreviewCommentReplyInput,
  PreviewCommentStatus,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PreviewCommentThreads from "../../../previewComments/PreviewCommentThreads.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const PreviewCommentReplyTool = Tool.make("t3_preview_comment_reply", {
  description:
    'Reply to a comment the user left on the preview. commentId is the id in the comment\'s <context kind="preview-annotation" id="...">. After doing what it asks, reply with what changed and set resolve:true. The reply reaches the user; no chat message needed. Pass text, resolve:true, or both.',
  parameters: Schema.Struct({
    commentId: PreviewCommentId,
    text: Schema.optional(PreviewCommentReplyInput.fields.text),
    resolve: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    status: PreviewCommentStatus,
    replyCount: NonNegativeInt,
  }),
  failure: Schema.Union([PreviewCommentError, OrchestratorMcpFailure]),
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    PreviewCommentThreads.PreviewCommentThreads,
  ],
})
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const PreviewCommentsToolkit = Toolkit.make(PreviewCommentReplyTool);
