import type { ThreadRewindChoice } from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Textarea } from "../ui/textarea";
import type { MessageRewindMenuRow } from "./messageRewind.logic";

/** Claude Code's `/rewind` menu labels. */
const REWIND_CHOICE_LABELS: Record<ThreadRewindChoice, string> = {
  "code-and-conversation": msg("Restore code and conversation"),
  conversation: msg("Restore conversation"),
  code: msg("Restore code"),
  "summarize-from": msg("Summarize from here"),
  "summarize-up-to": msg("Summarize up to here"),
};

const isSummarizeChoice = (choice: ThreadRewindChoice) =>
  choice === "summarize-from" || choice === "summarize-up-to";

/**
 * The rewind menu for one sent user message. It lists `rows` as given, then
 * "Never mind"; an unavailable row stays in place, disabled. A summarize
 * choice first asks for optional instructions. Every row is a full-size
 * button, so it works by touch.
 */
export function RewindDialog(props: {
  open: boolean;
  /** Every choice T3 Code can carry out, in Claude Code's order. */
  rows: ReadonlyArray<MessageRewindMenuRow>;
  /** What a code restore would change, or why there is none. */
  note?: string | null;
  onChoose: (choice: ThreadRewindChoice, instructions: string | undefined) => void;
  /** "Never mind", Escape or a click outside: closes with no change. */
  onCancel: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [summarizeChoice, setSummarizeChoice] = useState<ThreadRewindChoice | null>(null);
  const [instructions, setInstructions] = useState("");
  const close = () => {
    setSummarizeChoice(null);
    setInstructions("");
    props.onCancel();
  };
  const choose = (choice: ThreadRewindChoice, text: string | undefined) => {
    setSummarizeChoice(null);
    setInstructions("");
    props.onChoose(choice, text);
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Rewind</T>
          </DialogTitle>
          <DialogDescription>
            {summarizeChoice === null
              ? gt("Go back to before this message.")
              : gt("{choice}. Your files stay as they are.", {
                  choice: m(REWIND_CHOICE_LABELS[summarizeChoice]),
                })}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {summarizeChoice === null ? (
            <div className="grid gap-2">
              {props.rows.map(({ choice, available }) => (
                <Button
                  key={choice}
                  variant="outline"
                  size="lg"
                  disabled={!available}
                  onClick={() =>
                    isSummarizeChoice(choice)
                      ? setSummarizeChoice(choice)
                      : choose(choice, undefined)
                  }
                >
                  {m(REWIND_CHOICE_LABELS[choice])}
                </Button>
              ))}
              <Button variant="ghost" size="lg" onClick={close}>
                <T>Never mind</T>
              </Button>
              {/* Below the buttons, so a note that changes length moves none of them. */}
              {props.note ? <p className="text-muted-foreground text-sm">{props.note}</p> : null}
            </div>
          ) : (
            <Textarea
              autoFocus
              aria-label={gt("Summary instructions")}
              placeholder={gt("Add context (optional)")}
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
            />
          )}
        </DialogPanel>
        {summarizeChoice === null ? null : (
          <DialogFooter>
            <Button variant="outline" onClick={() => setSummarizeChoice(null)}>
              <T>Back</T>
            </Button>
            <Button
              onClick={() => {
                const text = instructions.trim();
                choose(summarizeChoice, text.length === 0 ? undefined : text);
              }}
            >
              <T>Summarize</T>
            </Button>
          </DialogFooter>
        )}
      </DialogPopup>
    </Dialog>
  );
}
