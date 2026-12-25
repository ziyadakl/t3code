import type { PreviewAnnotationContextRecord } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  PREVIEW_COMMENT_REPLY_MAX_CHARS,
  type PreviewCommentThread,
} from "@t3tools/contracts/previewCommentThreads";
import { T, useGT, useMessages } from "gt-react";
import { CircleCheckIcon, MousePointerClickIcon } from "lucide-react";
import { use, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { useClientSettings } from "~/hooks/useSettings";
import { formatDayAwareTimestamp } from "~/timestampFormat";

import { TimelineRowCtx } from "../../chat/timelineRowContext";
import { usePreviewCommentActions, usePreviewCommentThreads } from "./usePreviewCommentThreads";

/** A sent comment's replies and Open/Resolved state. Renders nothing on servers without them. */
export function PreviewCommentThreadSection(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly record: PreviewAnnotationContextRecord;
}) {
  const { supported, threads } = usePreviewCommentThreads(props.threadRef);
  if (!supported || !props.threadRef) return null;
  return (
    <CommentThread
      threadRef={props.threadRef}
      record={props.record}
      thread={threads.get(props.record.contextId)}
    />
  );
}

/** The sent chip's icon, a check once its comment is resolved. */
export function PreviewCommentChipIcon(props: { readonly record: PreviewAnnotationContextRecord }) {
  const { threadRef } = use(TimelineRowCtx);
  const { threads } = usePreviewCommentThreads(threadRef);
  return threads.get(props.record.contextId)?.status === "resolved" ? (
    <CircleCheckIcon />
  ) : (
    <MousePointerClickIcon />
  );
}

function CommentThread(props: {
  readonly threadRef: ScopedThreadRef;
  readonly record: PreviewAnnotationContextRecord;
  readonly thread: PreviewCommentThread | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const actions = usePreviewCommentActions(props.threadRef);
  const [draft, setDraft] = useState("");
  // The reply text the server already holds, after its turn failed to start.
  const [storedDraft, setStoredDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resolved = props.thread?.status === "resolved";
  const replies = props.thread?.replies ?? [];
  const text = draft.trim();
  const ready = text.length > 0 && !busy;

  const send = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    const result = await actions.reply(props.record, text, storedDraft === text);
    setBusy(false);
    setStoredDraft(result.error && result.stored ? text : null);
    setError(result.error);
    if (!result.error) setDraft("");
  };
  const toggleStatus = async () => {
    setBusy(true);
    setError(null);
    setError(await actions.setStatus(props.record.contextId, resolved ? "open" : "resolved"));
    setBusy(false);
  };

  return (
    <div
      className="mt-2 flex flex-col gap-2 border-t border-border/60 pt-2"
      data-preview-comment-thread
    >
      <div className="flex items-center justify-between gap-2">
        <Badge variant={resolved ? "success" : "info"} size="sm">
          {resolved
            ? props.thread?.statusBy === "agent"
              ? gt`Resolved by agent`
              : gt`Resolved`
            : gt({ context: "comment status" })`Open`}
        </Badge>
        {actions.canOperate ? (
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void toggleStatus()}>
            {resolved ? <T>Reopen</T> : <T>Resolve</T>}
          </Button>
        ) : null}
      </div>
      {replies.length > 0 ? (
        <ol className="flex flex-col gap-1.5">
          {replies.map((reply) => (
            <li key={reply.id} className="min-w-0">
              <div className="flex items-baseline gap-1.5 text-xs">
                <span className="font-medium text-message-foreground">
                  {reply.author === "agent" ? gt`Agent` : gt`You`}
                </span>
                <time dateTime={reply.createdAt} className="text-secondary-label text-3xs">
                  {formatDayAwareTimestamp(
                    reply.createdAt,
                    timestampFormat,
                    undefined,
                    undefined,
                    messages,
                  )}
                </time>
              </div>
              <div className="whitespace-pre-wrap wrap-break-word text-sm">{reply.text}</div>
            </li>
          ))}
        </ol>
      ) : null}
      {actions.canOperate ? (
        <>
          <Textarea
            rows={2}
            size="sm"
            value={draft}
            disabled={busy}
            maxLength={PREVIEW_COMMENT_REPLY_MAX_CHARS}
            aria-label={gt`Reply to this comment`}
            placeholder={gt`Reply to this comment`}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              void send();
            }}
          />
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 text-xs leading-tight text-muted-foreground">
              <T>Enter sends · Shift+Enter new line</T>
            </span>
            <Button size="xs" disabled={!ready} onClick={() => void send()}>
              <T context="verb, sends a reply">Reply</T>
            </Button>
          </div>
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}
