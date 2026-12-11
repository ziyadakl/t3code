import type {
  PreviewElementPick,
  PreviewElementPickResult,
} from "@t3tools/client-runtime/preview/server-browser-stream";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useRef, useState, type CSSProperties, type RefObject } from "react";

import type { ServerBrowserHandle } from "~/browser/ServerBrowserSurface";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { randomUUID } from "~/lib/utils";

import { PreviewCommentBox } from "./PreviewCommentBox";
import {
  commentBoxPlacement,
  pickedElementBox,
  previewCommentMessage,
  type Box,
} from "./serverElementPick.logic";
import { usePreviewCommentSender } from "./usePreviewCommentSender";

const SENT_NOTICE_MS = 1_500;

interface PickTarget {
  readonly id: string;
  readonly pick: PreviewElementPick;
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
  const [sent, setSent] = useState<{ readonly tabId: string; readonly box: Box } | null>(null);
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
    if (box && container) {
      const placement = commentBoxPlacement(box, {
        width: container.clientWidth,
        height: container.clientHeight,
      });
      setSession({
        tabId: runtimeTabId,
        armed: true,
        target: { id: result.id, pick, box, placement },
      });
    }
    arm();
  };

  const closeBox = () => {
    setSession((current) => (current?.armed ? { ...current, target: null } : null));
    surfaceRef.current?.focusPage();
  };

  const send = async (target: PickTarget, comment: string) => {
    const failure = await sendComment(previewCommentMessage(comment, target.pick.payload));
    if (failure !== null) {
      toastManager.add(
        stackedThreadToast({ type: "error", title: gt`Comment not sent`, description: failure }),
      );
      return false;
    }
    if (runtimeTabId) {
      const notice = { tabId: runtimeTabId, box: target.box };
      setSent(notice);
      window.setTimeout(
        () => setSent((current) => (current === notice ? null : current)),
        SENT_NOTICE_MS,
      );
    }
    closeBox();
    return true;
  };

  const target = live?.target ?? null;
  const sentBox = sent !== null && sent.tabId === runtimeTabId && !target ? sent.box : null;
  const overlay =
    target || sentBox ? (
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
              onSend={(comment) => send(target, comment)}
              onClose={closeBox}
            />
          </>
        ) : null}
        {sentBox ? (
          <div
            role="status"
            className="absolute rounded-md bg-primary px-2 py-1 font-medium text-primary-foreground text-xs shadow"
            style={{ left: Math.max(8, sentBox.left), top: Math.max(8, sentBox.top) }}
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
