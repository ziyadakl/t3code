import type {
  PreviewElementPick,
  PreviewElementPickResult,
} from "@t3tools/client-runtime/preview/server-browser-stream";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { part, plural, T, useGT } from "gt-react";
import { useRef, useState, type CSSProperties, type RefObject } from "react";

import type { ServerBrowserHandle } from "~/browser/ServerBrowserSurface";
import { Button } from "~/components/ui/button";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { randomUUID } from "~/lib/utils";

import { PreviewCommentBox } from "./PreviewCommentBox";
import {
  commentBoxPlacement,
  cropStreamScreenshot,
  pickedElementBox,
  type PreviewCommentScreenshot,
  type Box,
  type PreviewComment,
} from "./serverElementPick.logic";
import { usePreviewCommentSender } from "./usePreviewCommentSender";

const SENT_NOTICE_MS = 1_500;

interface PickTarget {
  readonly id: string;
  readonly pick: PreviewElementPick;
  readonly screenshot: PreviewCommentScreenshot | null;
  readonly box: Box;
  readonly placement: CSSProperties;
}

interface PickSession {
  readonly tabId: string;
  /** Waiting for a click in the page; false once Escape or a navigation ends pick mode. */
  readonly armed: boolean;
  readonly target: PickTarget | null;
}

/**
 * Annotate on a streamed tab: the button arms a picker inside the page, each click there opens
 * a comment box here, and pick mode re-arms until Escape in the page or the button again.
 * Added comments wait in a tray and go out as one message with the next send.
 */
export function useServerElementPick(input: {
  readonly threadRef: ScopedThreadRef;
  readonly runtimeTabId: string | null;
  readonly surfaceRef: RefObject<ServerBrowserHandle | null>;
  readonly containerRef: RefObject<HTMLDivElement | null>;
}) {
  const { threadRef, runtimeTabId, surfaceRef, containerRef } = input;
  const gt = useGT();
  const sendComment = usePreviewCommentSender(threadRef);
  const [session, setSession] = useState<PickSession | null>(null);
  const [sent, setSent] = useState<{ readonly tabId: string; readonly box: Box | null } | null>(
    null,
  );
  const [waiting, setWaiting] = useState<ReadonlyArray<PreviewComment>>([]);
  const pickIdRef = useRef<string | null>(null);
  // The surface remounts per tab, and the old viewer's picker ends with it.
  const live = session !== null && session.tabId === runtimeTabId ? session : null;
  const active = live?.armed === true;

  const arm = () => {
    const id = randomUUID();
    pickIdRef.current = id;
    surfaceRef.current?.elementPick({ type: "pickElement", id });
  };

  const toggle = () => {
    if (!runtimeTabId) return;
    if (active) {
      pickIdRef.current = null;
      setSession(null);
      surfaceRef.current?.elementPick({ type: "cancelPick" });
      return;
    }
    setSession({ tabId: runtimeTabId, armed: true, target: live?.target ?? null });
    arm();
    surfaceRef.current?.focusPage();
  };

  const onPick = (result: PreviewElementPickResult) => {
    if (result.id !== pickIdRef.current || !runtimeTabId) return;
    if (!result.pick) {
      pickIdRef.current = null;
      setSession((current) => (current?.target ? { ...current, armed: false } : null));
      return;
    }
    const pick = result.pick;
    const canvas = surfaceRef.current?.canvas();
    const container = containerRef.current;
    const box =
      canvas && container
        ? pickedElementBox({
            pick,
            canvas: {
              rect: canvas.getBoundingClientRect(),
              width: canvas.width,
              height: canvas.height,
            },
            container: container.getBoundingClientRect(),
          })
        : null;
    if (box && container && canvas) {
      const placement = commentBoxPlacement(box, {
        width: container.clientWidth,
        height: container.clientHeight,
      });
      setSession({
        tabId: runtimeTabId,
        armed: true,
        target: {
          id: result.id,
          pick,
          screenshot: cropStreamScreenshot(canvas, pick),
          box,
          placement,
        },
      });
    }
    arm();
  };

  const closeBox = () => {
    setSession((current) => (current?.armed ? { ...current, target: null } : null));
    surfaceRef.current?.focusPage();
  };

  const deliver = async (comments: ReadonlyArray<PreviewComment>, box: Box | null) => {
    const failure = await sendComment(comments);
    if (failure !== null) {
      toastManager.add(
        stackedThreadToast({ type: "error", title: gt`Comment not sent`, description: failure }),
      );
      return false;
    }
    setWaiting((current) => current.filter((comment) => !comments.includes(comment)));
    if (runtimeTabId) {
      const notice = { tabId: runtimeTabId, box };
      setSent(notice);
      window.setTimeout(
        () => setSent((current) => (current === notice ? null : current)),
        SENT_NOTICE_MS,
      );
    }
    return true;
  };

  const sendFromBox = async (target: PickTarget, comment: string) => {
    const sentAll = await deliver(
      [...waiting, { id: target.id, pick: target.pick, screenshot: target.screenshot, comment }],
      target.box,
    );
    if (sentAll) closeBox();
    return sentAll;
  };

  const addFromBox = (target: PickTarget, comment: string) => {
    setWaiting((current) => [
      ...current,
      { id: target.id, pick: target.pick, screenshot: target.screenshot, comment },
    ]);
    closeBox();
  };

  const target = live?.target ?? null;
  const sentNotice = sent !== null && sent.tabId === runtimeTabId && !target ? sent : null;
  const tray = runtimeTabId !== null && waiting.length > 0 && !target;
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
              label={target.pick.label}
              style={target.placement}
              waiting={waiting.length}
              onSend={(comment) => sendFromBox(target, comment)}
              onAdd={(comment) => addFromBox(target, comment)}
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
            <Button size="xs" variant="ghost" onClick={() => setWaiting([])}>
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
    onPick,
    overlay,
    canvasClassName: active ? "[&_canvas]:cursor-crosshair" : undefined,
  };
}
