import {
  PREVIEW_VIEWPORT_MAX_AREA,
  PREVIEW_VIEWPORT_MAX_DIMENSION,
  PREVIEW_VIEWPORT_MIN_DIMENSION,
  type PreviewViewportSetting,
} from "@t3tools/contracts/preview";
import { create } from "zustand";

import { resolveBrowserViewportLayout } from "~/browser/browserViewportLayout";

/** The page width Desktop view lays out at, whatever the panel's own width. */
export const DESKTOP_VIEW_WIDTH = 1280;

interface Size {
  readonly width: number;
  readonly height: number;
}

interface FastViewFrameLayout extends Size {
  readonly left: number;
  readonly top: number;
  readonly scale: number;
}

/** Where the framed page sits in its box; null when it simply fills the box. */
export function fastViewFrameLayout(
  box: Size | null,
  viewport: PreviewViewportSetting,
  desktopView: boolean,
): FastViewFrameLayout | null {
  if (box === null || box.width < 1 || box.height < 1) return null;
  if (viewport._tag !== "fill") {
    const layout = resolveBrowserViewportLayout(box, viewport);
    return {
      left: layout.viewportX,
      top: layout.viewportY,
      width: viewport.width,
      height: viewport.height,
      scale: layout.viewportScale,
    };
  }
  if (!desktopView || box.width >= DESKTOP_VIEW_WIDTH) return null;
  const scale = box.width / DESKTOP_VIEW_WIDTH;
  return { left: 0, top: 0, width: DESKTOP_VIEW_WIDTH, height: box.height / scale, scale };
}

/** Desktop view for the video stream, whose size lives on the server tab: as tall as the panel. */
export function desktopViewport(box: Size | null): PreviewViewportSetting {
  const height =
    box && box.width > 0 ? Math.round((box.height / box.width) * DESKTOP_VIEW_WIDTH) : 800;
  const tallest = Math.min(
    PREVIEW_VIEWPORT_MAX_DIMENSION,
    Math.floor(PREVIEW_VIEWPORT_MAX_AREA / DESKTOP_VIEW_WIDTH),
  );
  return {
    _tag: "freeform",
    width: DESKTOP_VIEW_WIDTH,
    height: Math.min(tallest, Math.max(PREVIEW_VIEWPORT_MIN_DIMENSION, height)),
  };
}

/** Tabs whose fast view shows the desktop layout. This viewer's choice, so agents keep their size. */
const useDesktopViewStore = create<{ readonly tabIds: Readonly<Record<string, true>> }>(() => ({
  tabIds: {},
}));

export const useDesktopView = (runtimeTabId: string | null) =>
  useDesktopViewStore((state) => runtimeTabId !== null && state.tabIds[runtimeTabId] === true);

export const setDesktopView = (runtimeTabId: string, on: boolean) =>
  useDesktopViewStore.setState(({ tabIds }) => {
    const { [runtimeTabId]: _removed, ...rest } = tabIds;
    return { tabIds: on ? { ...rest, [runtimeTabId]: true } : rest };
  });
