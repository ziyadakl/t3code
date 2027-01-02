import { expect, it } from "vite-plus/test";

import { previewWindowHref } from "../separateWindow/openPreviewWindow";
import { desktopViewport, fastViewFrameLayout } from "./previewDesktopView";

const fill = { _tag: "fill" } as const;

it("lays the page out at desktop width and scales it to fill a narrow panel", () => {
  const layout = fastViewFrameLayout({ width: 640, height: 900 }, fill, true);
  expect(layout).toEqual({ left: 0, top: 0, width: 1280, height: 1800, scale: 0.5 });
});

it("lets the page fill the box without Desktop view, or once the box is that wide", () => {
  expect(fastViewFrameLayout({ width: 640, height: 900 }, fill, false)).toBeNull();
  expect(fastViewFrameLayout({ width: 1400, height: 900 }, fill, true)).toBeNull();
});

it("centres the device toolbar's size, scaled down to fit", () => {
  const phone = { _tag: "freeform", width: 400, height: 800 } as const;
  expect(fastViewFrameLayout({ width: 600, height: 400 }, phone, true)).toEqual({
    left: 200,
    top: 0,
    width: 400,
    height: 800,
    scale: 0.5,
  });
});

it("gives the video stream a desktop size in the panel's proportions", () => {
  expect(desktopViewport({ width: 640, height: 800 })).toEqual({
    _tag: "freeform",
    width: 1280,
    height: 1600,
  });
});

it("carries the page the viewer reached to the separate window", () => {
  const ref = { environmentId: "env-1", threadId: "thread-1" } as never;
  const href = new URL(
    previewWindowHref(ref, "tab_1", "http://localhost:4151/tracker?variant=J&a=1"),
    "http://t3",
  );
  expect(href.pathname).toBe("/browser-window/env-1/thread-1/tab_1");
  expect(href.searchParams.get("url")).toBe("http://localhost:4151/tracker?variant=J&a=1");
});
