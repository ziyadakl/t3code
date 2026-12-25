import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  PreviewElementPick,
  PreviewElementPickInput,
  PreviewElementPickResult,
} from "@t3tools/client-runtime/preview/server-browser-stream";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { part, plural, T, useGT } from "gt-react";
import { useInsertionEffect, useRef, useState, type CSSProperties, type RefObject } from "react";

import type { ServerBrowserHandle } from "~/browser/ServerBrowserSurface";
import { Button } from "~/components/ui/button";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { randomUUID } from "~/lib/utils";

import { PreviewCommentBox } from "./PreviewCommentBox";
import {
  commentBoxPlacement,
  compactPageUrl,
  cropStreamScreenshot,
  pickedElementBox,
  type PreviewCommentScreenshot,
  type Box,
  type PreviewComment,
} from "./serverElementPick.logic";
import { usePreviewCommentSender } from "./usePreviewCommentSender";

const SENT_NOTICE_MS = 1_500;

/** What Annotate needs from the view that draws the page: the video canvas or the fast view. */
export interface PreviewPickSurface {
  /** The fast view answers through `answer`; a streamed tab through its own `onElementPick`. */
  readonly elementPick: (
    input: PreviewElementPickInput,
    answer: (result: PreviewElementPickResult) => void,
  ) => void;
  readonly focusPage: () => void;
  /** Where the page shows, in client px, and its size in the units `pick.viewport` scales from. */
  readonly frame: () => {
    readonly rect: Box;
    readonly width: number;
    readonly height: number;
  } | null;
  /** Called as the pick arrives, while the page still shows the element. */
  readonly screenshot: (pick: PreviewElementPick) => Promise<PreviewCommentScreenshot | null>;
}

/** The video view: a crop of the stream frame on the canvas. */
export const streamPickSurface = (handle: ServerBrowserHandle | null): PreviewPickSurface | null =>
  handle && {
    elementPick: (input) => handle.elementPick(input),
    focusPage: handle.focusPage,
    frame: () => {
      const canvas = handle.canvas();
      return canvas
        ? { rect: canvas.getBoundingClientRect(), width: canvas.width, height: canvas.height }
        : null;
    },
    screenshot: (pick) => {
      const canvas = handle.canvas();
      return Promise.resolve(canvas ? cropStreamScreenshot(canvas, pick) : null);
    },
  };

/** A comment whose crop may still be on its way from the server tab. */
interface PendingComment extends Omit<PreviewComment, "screenshot"> {
  readonly screenshot: Promise<PreviewCommentScreenshot | null>;
}

interface PickTarget {
  readonly id: string;
  readonly pick: PreviewElementPick;
  readonly screenshot: Promise<PreviewCommentScreenshot | null>;
  readonly box: Box;
  readonly placement: CSSProperties;
}

interface PickSession {
  readonly surfaceKey: string;
  /** Waiting for a click in the page; false once Escape or a navigation ends pick mode. */
  readonly armed: boolean;
  readonly target: PickTarget | null;
}

/** The text in the open box, kept with the element and thread it was written for. */
interface Draft {
  readonly targetId: string;
  readonly threadKey: string;
  readonly text: string;
}

interface WaitingComment {
  /** The thread it was written in; the preview outlives a thread switch. */
  readonly threadKey: string;
  readonly comment: PendingComment;
}

const commentFrom = (target: PickTarget, comment: string): PendingComment => ({
  id: target.id,
  pick: target.pick,
  screenshot: target.screenshot,
  comment,
});

/**
 * Annotate on a streamed tab: the button arms a picker inside the page, each click there opens
 * a comment box here, and pick mode re-arms until a send, Escape in the page or the button
 * again. Closing the box keeps pick mode on.
 * Added comments wait in a tray and go out as one message with the next send.
 */
export function useServerElementPick(input: {
  readonly threadRef: ScopedThreadRef;
  /** The tab and the view drawing it; a pick belongs to one. Null turns Annotate off. */
  readonly surfaceKey: string | null;
  readonly surface: () => PreviewPickSurface | null;
  /** Holds the overlay; the surface's frame is mapped into it. */
  readonly containerRef: RefObject<HTMLDivElement | null>;
}) {
  const { threadRef, surfaceKey, surface, containerRef } = input;
  const gt = useGT();
  const sendComment = usePreviewCommentSender(threadRef);
  const [session, setSession] = useState<PickSession | null>(null);
  const [sent, setSent] = useState<{
    readonly surfaceKey: string;
    readonly box: Box | null;
  } | null>(null);
  const [queued, setQueued] = useState<ReadonlyArray<WaitingComment>>([]);
  const threadKey = scopedThreadKey(threadRef);
  const waiting = queued.filter((entry) => entry.threadKey === threadKey).map((e) => e.comment);
  const pickIdRef = useRef<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const deliveringRef = useRef(false);
  // The surface remounts per tab, and the old viewer's picker ends with it.
  const live = session !== null && session.surfaceKey === surfaceKey ? session : null;
  const active = live?.armed === true;

  const addToWaiting = (forThread: string, comment: PendingComment) =>
    setQueued((current) => [...current, { threadKey: forThread, comment }]);

  // The fast view keeps the handler it was armed with for every later pick, so that handler
  // forwards to the latest render's state.
  const answerRef = useRef<(result: PreviewElementPickResult) => void>(() => {});
  const [onPick] = useState(() => (result: PreviewElementPickResult) => answerRef.current(result));

  const arm = () => {
    const id = randomUUID();
    pickIdRef.current = id;
    surface()?.elementPick({ type: "pickElement", id }, onPick);
  };

  const toggle = () => {
    if (!surfaceKey) return;
    if (active) {
      pickIdRef.current = null;
      setSession(null);
      surface()?.elementPick({ type: "cancelPick" }, onPick);
      return;
    }
    setSession({ surfaceKey, armed: true, target: live?.target ?? null });
    arm();
    surface()?.focusPage();
  };

  /** Ends Annotate on this view, which is going away; a comment being written waits in the tray. */
  const stop = () => {
    const target = live?.target;
    if (target && draft?.targetId === target.id && draft.text.trim()) {
      addToWaiting(draft.threadKey, commentFrom(target, draft.text));
    }
    setDraft(null);
    setSession(null);
    if (active) {
      pickIdRef.current = null;
      surface()?.elementPick({ type: "cancelPick" }, onPick);
    }
  };

  const answerPick = (result: PreviewElementPickResult) => {
    if (result.id !== pickIdRef.current || !surfaceKey) return;
    if (!result.pick) {
      pickIdRef.current = null;
      setSession((current) => (current?.target ? { ...current, armed: false } : null));
      return;
    }
    // The box is mid-send; this click waits for the next pick.
    if (deliveringRef.current) {
      arm();
      return;
    }
    const pick = result.pick;
    const current = surface();
    const frame = current?.frame();
    const container = containerRef.current;
    const box =
      frame && container
        ? pickedElementBox({ pick, frame, container: container.getBoundingClientRect() })
        : null;
    if (box && container && current) {
      // A click on the next element keeps the comment being written instead of dropping it.
      const unsent = live?.target && draft?.targetId === live.target.id ? draft : null;
      if (live?.target && unsent?.text.trim()) {
        addToWaiting(unsent.threadKey, commentFrom(live.target, unsent.text));
      }
      setDraft(null);
      const placement = commentBoxPlacement(box, {
        width: container.clientWidth,
        height: container.clientHeight,
      });
      setSession({
        surfaceKey,
        armed: true,
        target: {
          id: result.id,
          pick,
          screenshot: current.screenshot(pick).catch(() => null),
          box,
          placement,
        },
      });
    }
    arm();
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- points the stable pick handler at this render's state before any answer can arrive
  useInsertionEffect(() => {
    answerRef.current = answerPick;
  });

  /** Add or a closed box: the box goes, and pick mode stays for the next element. */
  const closeBox = () => {
    setDraft(null);
    setSession((current) => (current?.armed ? { ...current, target: null } : null));
    surface()?.focusPage();
  };

  /** A send ends pick mode; Annotate starts the next one. */
  const endPicking = () => {
    setDraft(null);
    setSession(null);
    // The ref, not this render's `active`: a send resolves after later renders.
    if (pickIdRef.current !== null) {
      pickIdRef.current = null;
      surface()?.elementPick({ type: "cancelPick" }, onPick);
    }
  };

  const deliver = async (comments: ReadonlyArray<PendingComment>, box: Box | null) => {
    if (deliveringRef.current) return false;
    deliveringRef.current = true;
    const failure = await Promise.all(
      comments.map(async (comment) => ({ ...comment, screenshot: await comment.screenshot })),
    )
      .then(sendComment)
      .finally(() => {
        deliveringRef.current = false;
      });
    if (failure !== null) {
      toastManager.add(
        stackedThreadToast({ type: "error", title: gt`Comment not sent`, description: failure }),
      );
      return false;
    }
    setQueued((current) => current.filter((entry) => !comments.includes(entry.comment)));
    endPicking();
    if (surfaceKey) {
      const notice = { surfaceKey, box };
      setSent(notice);
      window.setTimeout(
        () => setSent((current) => (current === notice ? null : current)),
        SENT_NOTICE_MS,
      );
    }
    return true;
  };

  const sendFromBox = (target: PickTarget, comment: string) =>
    deliver([...waiting, commentFrom(target, comment)], target.box);

  const addFromBox = (target: PickTarget, comment: string) => {
    addToWaiting(threadKey, commentFrom(target, comment));
    closeBox();
  };

  const target = live?.target ?? null;
  const sentNotice = sent !== null && sent.surfaceKey === surfaceKey && !target ? sent : null;
  const tray = surfaceKey !== null && waiting.length > 0 && !target;
  const overlay =
    target || sentNotice || tray ? (
      <div className="pointer-events-none absolute inset-0 z-30 overflow-hidden">
        {target ? (
          <>
            <div
              className="absolute rounded-sm border-2 border-primary"
              style={{
                left: target.box.left,
                top: target.box.top,
                width: target.box.width,
                height: target.box.height,
              }}
            />
            <PreviewCommentBox
              key={target.id}
              page={compactPageUrl(target.pick.pageUrl)}
              label={target.pick.label}
              style={target.placement}
              waiting={waiting.length}
              onSend={(comment) => sendFromBox(target, comment)}
              onAdd={(comment) => addFromBox(target, comment)}
              comment={draft?.targetId === target.id ? draft.text : ""}
              onCommentChange={(text) => setDraft({ targetId: target.id, threadKey, text })}
              onClose={closeBox}
            />
          </>
        ) : null}
        {tray ? (
          <div className="pointer-events-auto absolute bottom-3 left-3 flex items-center gap-2 rounded-lg border bg-popover py-1 pr-1 pl-3 text-popover-foreground text-xs shadow-lg">
            <span>
              {gt`${plural(
                { count: waiting.length },
                {
                  one: part`${{ count: waiting.length }} comment ready`,
                  other: part`${{ count: waiting.length }} comments ready`,
                },
              )}`}
            </span>
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                setQueued((current) => current.filter((entry) => entry.threadKey !== threadKey))
              }
            >
              <T>Discard</T>
            </Button>
            <Button size="xs" onClick={() => void deliver(waiting, null)}>
              <T>Send all</T>
            </Button>
          </div>
        ) : null}
        {sentNotice ? (
          <div
            role="status"
            className="absolute rounded-md bg-primary px-2 py-1 font-medium text-primary-foreground text-xs shadow"
            style={
              sentNotice.box
                ? { left: Math.max(8, sentNotice.box.left), top: Math.max(8, sentNotice.box.top) }
                : { left: 12, bottom: 12 }
            }
          >
            <T>Sent</T>
          </div>
        ) : null}
      </div>
    ) : null;

  return {
    active,
    toggle,
    stop,
    onPick,
    overlay,
    canvasClassName: active ? "[&_canvas]:cursor-crosshair" : undefined,
  };
}
