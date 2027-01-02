import { useEffectEvent, useLayoutEffect, useRef, type RefObject } from "react";

import { attachFrame, releaseFrame } from "./fastViewSessions";

/** The framed page. It outlives this component, so a thread switch does not reload it. */
export function FastViewFrame(props: {
  readonly tabId: string;
  readonly frameKey: string;
  readonly src: string;
  readonly title: string;
  readonly frameRef: RefObject<HTMLIFrameElement | null>;
  readonly onLoad: () => void;
  /** Runs while the frame can still hear messages. */
  readonly onRelease: () => void;
  /** Whether the page should keep running once this view is gone. */
  readonly keepRunning: () => boolean;
}) {
  const { tabId, frameKey, src, frameRef } = props;
  const slotRef = useRef<HTMLDivElement | null>(null);
  const loaded = useEffectEvent(() => props.onLoad());
  const released = useEffectEvent(() => props.onRelease());
  const keepRunning = useEffectEvent(() => props.keepRunning());
  const createFrame = useEffectEvent(() => {
    const frame = document.createElement("iframe");
    frame.title = props.title;
    // The frame is another origin, so it cannot lift the sandbox; the sandbox stops it navigating
    // the T3 tab. The app needs its own origin for cookies and storage.
    frame.setAttribute(
      "sandbox",
      "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads",
    );
    frame.className = "absolute inset-0 h-full w-full border-0 bg-white";
    frame.src = src;
    return frame;
  });
  // A layout effect, because its cleanup runs while the frame is still in the page and can move.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the tab's running iframe into this slot and back out
  useLayoutEffect(() => {
    const slot = slotRef.current;
    if (!slot) return;
    const frame = attachFrame(tabId, frameKey, slot, () => createFrame());
    frame.onload = () => loaded();
    frameRef.current = frame;
    return () => {
      released();
      frame.onload = null;
      frameRef.current = null;
      releaseFrame(tabId, frameKey, keepRunning());
    };
  }, [tabId, frameKey, frameRef]);
  return <div ref={slotRef} className="absolute inset-0" />;
}
