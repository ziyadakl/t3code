import { T, useGT } from "gt-react";
import { useState, type CSSProperties } from "react";

import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";

import { COMMENT_BOX_WIDTH } from "./serverElementPick.logic";

/**
 * A comment field in T3's own UI, over the streamed page. Its keys stay here: a streamed page
 * only hears keys typed into its surface's own hidden field.
 */
export function PreviewCommentBox(props: {
  /** The page the element is on, as `compactPageUrl` writes it. */
  readonly page: string;
  readonly label: string;
  readonly style: CSSProperties;
  /** Comments already added and waiting; Send takes them along with this one. */
  readonly waiting: number;
  /** Resolves true once sent; false keeps the box and its text for another try. */
  readonly onSend: (comment: string) => Promise<boolean>;
  readonly onAdd: (comment: string) => void;
  /** Held by the caller, so a pick elsewhere can keep the unsent text. */
  readonly comment: string;
  readonly onCommentChange: (comment: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { comment } = props;
  const [sending, setSending] = useState(false);
  const ready = comment.trim().length > 0 && !sending;

  const submit = async () => {
    if (!ready) return;
    setSending(true);
    const sent = await props.onSend(comment);
    if (!sent) setSending(false);
  };
  const add = () => {
    if (ready) props.onAdd(comment);
  };

  return (
    <div
      className="pointer-events-auto absolute flex flex-col gap-1.5 rounded-lg border bg-popover p-2 text-popover-foreground shadow-lg"
      style={{ width: COMMENT_BOX_WIDTH, maxWidth: "calc(100% - 16px)", ...props.style }}
      data-preview-comment-box
    >
      <div className="truncate font-mono text-xs text-muted-foreground">{props.page}</div>
      <div className="truncate font-mono text-xs text-muted-foreground">{props.label}</div>
      <Textarea
        autoFocus
        rows={3}
        size="sm"
        value={comment}
        disabled={sending}
        aria-label={gt`Comment on this element`}
        placeholder={gt`Comment on this element`}
        onChange={(event) => props.onCommentChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            props.onClose();
            return;
          }
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.metaKey || event.ctrlKey) add();
          else void submit();
        }}
      />
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 text-xs leading-tight text-muted-foreground">
          <T>Enter sends · Shift+Enter new line · Esc closes</T>
        </span>
        <div className="flex shrink-0 gap-1">
          <Button size="xs" variant="outline" disabled={!ready} onClick={add}>
            <T>Add</T>
          </Button>
          <Button size="xs" disabled={!ready} onClick={() => void submit()}>
            {props.waiting > 0 ? gt`Send all (${{ count: props.waiting + 1 }})` : <T>Send</T>}
          </Button>
        </div>
      </div>
    </div>
  );
}
