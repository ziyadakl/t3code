import type { ScopedThreadRef } from "@t3tools/contracts/environment";

const PREVIEW_WINDOW_PATH = "/browser-window/";

export const isPreviewWindowPage = (pathname: string) => pathname.startsWith(PREVIEW_WINDOW_PATH);

/** The address of a tab's own window; `url` is the page this viewer reached in the fast view. */
export function previewWindowHref(threadRef: ScopedThreadRef, tabId: string, url: string): string {
  const path = [threadRef.environmentId, threadRef.threadId, tabId]
    .map(encodeURIComponent)
    .join("/");
  return `${PREVIEW_WINDOW_PATH}${path}${url ? `?${new URLSearchParams({ url })}` : ""}`;
}

/** Call from the click itself, or the browser blocks it. False when it was blocked. */
export function openPreviewWindow(threadRef: ScopedThreadRef, tabId: string, url: string): boolean {
  const width = Math.min(1440, window.screen.availWidth);
  const height = Math.min(960, window.screen.availHeight);
  // Named after the tab, so a second click reuses its window.
  const opened = window.open(
    previewWindowHref(threadRef, tabId, url),
    `t3-browser-${tabId}`,
    `popup,width=${width},height=${height}`,
  );
  opened?.focus();
  return opened !== null;
}
