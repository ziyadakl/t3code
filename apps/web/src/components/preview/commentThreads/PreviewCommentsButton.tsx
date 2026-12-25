import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PreviewCommentId } from "@t3tools/contracts/previewCommentThreads";
import { part, plural, T, useGT } from "gt-react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  MessageSquareIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/components/ui/popover";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useQuietThreadVisibleTurnItems } from "~/state/entities";

import { PreviewCommentThreadSection } from "./PreviewCommentThreadSection";
import {
  groupPreviewComments,
  threadPreviewComments,
  type PreviewCommentEntry,
} from "./previewCommentThreads.logic";
import {
  usePreviewCommentThreads,
  usePreviewCommentThreadsSupported,
} from "./usePreviewCommentThreads";

/** The preview bar's list of this thread's comments, open ones counted on the button. */
export function PreviewCommentsButton(props: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const [showResolved, setShowResolved] = useState(false);
  const [expanded, setExpanded] = useState<PreviewCommentId | null>(null);
  const supported = usePreviewCommentThreadsSupported(props.threadRef);
  const items = useQuietThreadVisibleTurnItems(supported ? props.threadRef : null);
  const { records, threads } = usePreviewCommentThreads(props.threadRef);
  // The server lists comments older than the loaded history; loaded ones show before it catches up.
  const comments = threadPreviewComments(items, records);
  if (comments.length === 0) return null;
  const { open, resolved } = groupPreviewComments(comments, threads);
  const label = gt`Comments`;

  const row = (entry: PreviewCommentEntry) => {
    const id = entry.record.contextId;
    const isExpanded = expanded === id;
    const replyCount = entry.thread?.replies.length ?? 0;
    const Chevron = isExpanded ? ChevronDownIcon : ChevronRightIcon;
    return (
      <li key={id} className="min-w-0 border-b border-border/60 last:border-b-0">
        <button
          type="button"
          className="flex w-full min-w-0 items-start gap-1.5 py-2 text-left"
          aria-expanded={isExpanded}
          onClick={() => setExpanded(isExpanded ? null : id)}
        >
          <Chevron className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 text-sm wrap-break-word">
              {entry.record.comment || entry.record.targetSummary}
            </span>
            <span className="flex min-w-0 items-center gap-2 text-secondary-label text-3xs">
              <span className="truncate">
                {entry.record.pageTitle?.trim() || entry.record.pageUrl}
              </span>
              {replyCount > 0 ? (
                <span className="shrink-0">
                  {gt`${plural(
                    { count: replyCount },
                    {
                      one: part`${{ count: replyCount }} reply`,
                      other: part`${{ count: replyCount }} replies`,
                    },
                  )}`}
                </span>
              ) : null}
            </span>
          </span>
          {entry.thread?.status === "resolved" ? (
            <CircleCheckIcon className="mt-0.5 size-3.5 shrink-0 text-success" />
          ) : null}
        </button>
        {isExpanded ? (
          <div className="pb-2 pl-5">
            <PreviewCommentThreadSection threadRef={props.threadRef} record={entry.record} />
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <Popover>
      <SharedTooltipTrigger
        render={
          <PopoverTrigger
            render={
              <Button
                variant="ghost"
                size={open.length > 0 ? "xs" : "icon-xs"}
                type="button"
                aria-label={gt`Comments, ${{ count: open.length }} open`}
              />
            }
          />
        }
        label={label}
      >
        <MessageSquareIcon />
        {open.length > 0 ? <span className="tabular-nums">{open.length}</span> : null}
      </SharedTooltipTrigger>
      <PopoverPopup side="bottom" align="end" width="lg" padding="compact">
        <div className="flex flex-col gap-2">
          <PopoverTitle>{label}</PopoverTitle>
          <div className="max-h-[60vh] overflow-y-auto">
            {open.length > 0 ? (
              <ul>{open.map(row)}</ul>
            ) : (
              <p className="py-2 text-muted-foreground text-xs">
                <T>No open comments.</T>
              </p>
            )}
            {resolved.length > 0 ? (
              <>
                <Button size="xs" variant="ghost" onClick={() => setShowResolved(!showResolved)}>
                  {showResolved
                    ? gt`Hide resolved`
                    : gt`Show resolved (${{ count: resolved.length }})`}
                </Button>
                {showResolved ? <ul>{resolved.map(row)}</ul> : null}
              </>
            ) : null}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
