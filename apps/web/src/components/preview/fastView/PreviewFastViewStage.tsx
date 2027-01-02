import type { PreviewViewportSetting } from "@t3tools/contracts/preview";
import { type ReactNode, type RefObject, useEffect, useState } from "react";

import { observeResize } from "~/lib/observeResize";

import { fastViewFrameLayout } from "./previewDesktopView";

/** Sizes the fast view's frame to the device toolbar or Desktop view, scaled to fit the panel. */
export function PreviewFastViewStage(props: {
  readonly boxRef: RefObject<HTMLDivElement | null>;
  readonly top: number;
  readonly viewport: PreviewViewportSetting;
  readonly desktopView: boolean;
  readonly frame: ReactNode;
  readonly children?: ReactNode;
}) {
  const { boxRef } = props;
  const [box, setBox] = useState<{ readonly width: number; readonly height: number } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ResizeObserver on the box scales the framed page to it
  useEffect(() => {
    const element = boxRef.current;
    if (!element) return;
    return observeResize(element, ([entry]) => {
      if (entry) setBox({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
  }, [boxRef]);
  const layout = fastViewFrameLayout(box, props.viewport, props.desktopView);
  return (
    <div
      ref={boxRef}
      className="absolute inset-x-0 bottom-0 z-30 overflow-hidden bg-background"
      style={{ top: props.top }}
    >
      {/* One element in every layout: moving the iframe in the tree would reload its page. */}
      <div
        className="absolute origin-top-left"
        style={
          layout
            ? {
                left: layout.left,
                top: layout.top,
                width: layout.width,
                height: layout.height,
                transform: `scale(${layout.scale})`,
              }
            : { left: 0, top: 0, width: "100%", height: "100%" }
        }
      >
        {props.frame}
      </div>
      {props.children}
    </div>
  );
}
