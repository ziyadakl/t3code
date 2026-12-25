import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/models";
import type {
  ComposerContextRecord,
  OrchestrationMessageContext,
  PreviewAnnotationContextRecord,
} from "@t3tools/contracts/composerContext";
import type {
  PreviewCommentId,
  PreviewCommentThread,
} from "@t3tools/contracts/previewCommentThreads";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";

export interface PreviewCommentEntry {
  readonly record: PreviewAnnotationContextRecord;
  /** Absent until someone replies or changes the status: an open comment with no replies. */
  readonly thread: PreviewCommentThread | undefined;
}

function isPreviewAnnotation(
  record: ComposerContextRecord,
): record is PreviewAnnotationContextRecord {
  return !("payload" in record) && record.kind === "preview-annotation";
}

/**
 * The thread's preview comments in the order they were sent: the server's full list first,
 * then any loaded comment it has not caught up with. A reply message carries a copy of its
 * comment's record, so the first occurrence of a contextId is the comment itself.
 */
export function threadPreviewComments(
  items: ReadonlyArray<ThreadStructureVisibleTurnItem>,
  serverRecords: ReadonlyArray<PreviewAnnotationContextRecord> = [],
): ReadonlyArray<PreviewAnnotationContextRecord> {
  // A loaded record is the full one; the server's copy is slimmed, so it fills gaps only.
  const loaded = new Map<PreviewCommentId, PreviewAnnotationContextRecord>();
  for (const { item } of items) {
    if (item.type !== "user_message") continue;
    for (const record of item.context?.records ?? []) {
      if (isPreviewAnnotation(record) && !loaded.has(record.contextId)) {
        loaded.set(record.contextId, record);
      }
    }
  }
  const seen = new Set<PreviewCommentId>();
  const comments: PreviewAnnotationContextRecord[] = [];
  for (const record of [...serverRecords, ...loaded.values()]) {
    if (seen.has(record.contextId)) continue;
    seen.add(record.contextId);
    comments.push(loaded.get(record.contextId) ?? record);
  }
  return comments;
}

/** Open comments first; each group keeps the order the comments were sent in. */
export function groupPreviewComments(
  records: ReadonlyArray<PreviewAnnotationContextRecord>,
  threads: ReadonlyMap<PreviewCommentId, PreviewCommentThread>,
): { readonly open: PreviewCommentEntry[]; readonly resolved: PreviewCommentEntry[] } {
  const open: PreviewCommentEntry[] = [];
  const resolved: PreviewCommentEntry[] = [];
  for (const record of records) {
    const thread = threads.get(record.contextId);
    (thread?.status === "resolved" ? resolved : open).push({ record, thread });
  }
  return { open, resolved };
}

/**
 * The turn a reply starts. It carries a copy of the comment's record, same contextId, so the
 * agent knows which comment; the crop stays on the original message.
 */
export function previewCommentReplyMessage(
  record: PreviewAnnotationContextRecord,
  reply: string,
): { readonly text: string; readonly context: OrchestrationMessageContext } {
  const { screenshotContextId: _crop, ...copy } = record;
  return {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- the agent reads it
    text: `Reply on ${formatComposerContextReference(copy)}: ${reply}`,
    context: { version: 1, records: [copy] },
  };
}
