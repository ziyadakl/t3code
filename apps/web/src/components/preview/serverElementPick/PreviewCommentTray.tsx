import { part, plural, T, useGT } from "gt-react";

import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";

import { COMMENT_BOX_WIDTH } from "./serverElementPick.logic";

/** The comments waiting where no chat box shows, and what the user says about all of them. */
export function PreviewCommentTray(props: {
  readonly count: number;
  readonly note: string;
  readonly onNoteChange: (note: string) => void;
  readonly onSend: () => void;
  readonly onDiscard: () => void;
}) {
  const gt = useGT();
  return (
    <div
      className="pointer-events-auto absolute bottom-3 left-3 flex flex-col gap-1.5 rounded-lg border bg-popover p-2 text-popover-foreground text-xs shadow-lg"
      style={{ width: COMMENT_BOX_WIDTH, maxWidth: "calc(100% - 24px)" }}
    >
      <Textarea
        rows={2}
        size="sm"
        value={props.note}
        aria-label={gt`Note for all comments`}
        placeholder={gt`Add a note for all of them (optional)`}
        onChange={(event) => props.onNoteChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (!event.repeat) props.onSend();
        }}
      />
      <div className="flex items-center gap-1">
        <span className="mr-auto">
          {gt`${plural(
            { count: props.count },
            {
              one: part`${{ count: props.count }} comment ready`,
              other: part`${{ count: props.count }} comments ready`,
            },
          )}`}
        </span>
        <Button size="xs" variant="ghost" onClick={props.onDiscard}>
          <T>Discard</T>
        </Button>
        <Button size="xs" onClick={props.onSend}>
          <T>Send all</T>
        </Button>
      </div>
    </div>
  );
}
