import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  IsoDateTime,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ComposerContextId, PreviewAnnotationContextRecord } from "./composerContext.ts";

export const PREVIEW_COMMENT_REPLY_MAX_CHARS = 4_000;
export const PREVIEW_COMMENT_REPLIES_MAX = 200;

/** A preview comment is named by the contextId of its preview-annotation record. */
export const PreviewCommentId = ComposerContextId;
export type PreviewCommentId = typeof PreviewCommentId.Type;

export const PreviewCommentStatus = Schema.Literals(["open", "resolved"]);
export type PreviewCommentStatus = typeof PreviewCommentStatus.Type;

export const PreviewCommentAuthor = Schema.Literals(["user", "agent"]);
export type PreviewCommentAuthor = typeof PreviewCommentAuthor.Type;

const ReplyText = TrimmedNonEmptyString.check(Schema.isMaxLength(PREVIEW_COMMENT_REPLY_MAX_CHARS));

export const PreviewCommentReply = Schema.Struct({
  id: TrimmedNonEmptyString,
  author: PreviewCommentAuthor,
  text: ReplyText,
  createdAt: IsoDateTime,
});
export type PreviewCommentReply = typeof PreviewCommentReply.Type;

/** Only comments someone replied to or resolved have one; any other comment is open with no replies. */
export const PreviewCommentThread = Schema.Struct({
  commentId: PreviewCommentId,
  status: PreviewCommentStatus,
  /** Who last set the status; absent while it was never changed. */
  statusBy: Schema.optionalKey(PreviewCommentAuthor),
  replies: Schema.Array(PreviewCommentReply),
  updatedAt: IsoDateTime,
});
export type PreviewCommentThread = typeof PreviewCommentThread.Type;

export const PreviewCommentsSubscribeInput = Schema.Struct({ threadId: ThreadId });
export type PreviewCommentsSubscribeInput = typeof PreviewCommentsSubscribeInput.Type;

export const PreviewCommentsSnapshot = Schema.Struct({
  threadId: ThreadId,
  /**
   * Every preview comment sent in the thread, oldest first, so a client lists comments it has
   * not loaded. Slimmed to the record's required fields.
   */
  records: ForwardCompatibleArray(PreviewAnnotationContextRecord),
  comments: ForwardCompatibleArray(PreviewCommentThread),
});
export type PreviewCommentsSnapshot = typeof PreviewCommentsSnapshot.Type;

export const PreviewCommentReplyInput = Schema.Struct({
  threadId: ThreadId,
  commentId: PreviewCommentId,
  text: ReplyText,
});
export type PreviewCommentReplyInput = typeof PreviewCommentReplyInput.Type;

export const PreviewCommentSetStatusInput = Schema.Struct({
  threadId: ThreadId,
  commentId: PreviewCommentId,
  status: PreviewCommentStatus,
});
export type PreviewCommentSetStatusInput = typeof PreviewCommentSetStatusInput.Type;

export const PreviewCommentMutationResult = Schema.Struct({ comment: PreviewCommentThread });
export type PreviewCommentMutationResult = typeof PreviewCommentMutationResult.Type;

export class PreviewCommentError extends Schema.TaggedError<PreviewCommentError>()(
  "PreviewCommentError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
