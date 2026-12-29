// Fork (rewind on the phone): turns a sent message back into a composer draft.
import { collectComposerModelMentions } from "@t3tools/client-runtime/composer-model-mentions";
import { withoutVoiceReferences } from "@t3tools/client-runtime/user-message";
import type { ThreadFeedMessage } from "@t3tools/client-runtime/work-log/thread-feed";
import type {
  ComposerContextRecord,
  OrchestrationMessageContext,
} from "@t3tools/contracts/composerContext";
import { stripAttachmentOnlyBootstrapPrompt } from "@t3tools/shared/composerContextReferences";
import {
  collectComposerInlineTokens,
  restoreTrailingTokenSpace,
} from "@t3tools/shared/composerInlineTokens";
import { markdownMathRanges } from "@t3tools/shared/markdownMath";

import { referencedComposerContext } from "../../lib/composerContext";
import type { DraftComposerAttachment } from "../../lib/composerImages";

const CLAUDE_ULTRATHINK_PREFIX = "Ultrathink:\n";

/** A sent message as the composer can hold it; its file chips point at the phone's copies. */
export function restoredMessageDraft(
  message: Pick<ThreadFeedMessage, "text" | "context" | "attachments">,
  copies: ReadonlyArray<Pick<DraftComposerAttachment, "id">>,
): { readonly text: string; readonly context?: OrchestrationMessageContext } {
  const sent = message.attachments ?? [];
  const stripped = stripAttachmentOnlyBootstrapPrompt(message.text);
  const text = restoreTrailingTokenSpace(
    withoutVoiceReferences(
      stripped.startsWith(CLAUDE_ULTRATHINK_PREFIX)
        ? stripped.slice(CLAUDE_ULTRATHINK_PREFIX.length)
        : stripped,
      message.context,
      sent,
    ).trim(),
    (value) => [
      ...collectComposerInlineTokens(value, { findMath: markdownMathRanges }),
      ...collectComposerModelMentions(value).filter((mention) =>
        /\s/u.test(value[mention.end] ?? ""),
      ),
    ],
  );
  if (message.context === undefined) return { text };
  const copyIds = new Map(sent.map((attachment, index) => [attachment.id, copies[index]?.id]));
  const context = referencedComposerContext(text, {
    version: 1,
    records: message.context.records.flatMap((record): ReadonlyArray<ComposerContextRecord> => {
      if (!("attachmentId" in record)) return [record];
      const attachmentId = copyIds.get(record.attachmentId);
      return attachmentId === undefined ? [] : [{ ...record, attachmentId }];
    }),
  });
  return context === undefined ? { text } : { text, context };
}
