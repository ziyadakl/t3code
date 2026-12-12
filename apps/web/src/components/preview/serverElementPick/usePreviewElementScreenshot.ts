import type { PreviewElementPick } from "@t3tools/client-runtime/preview/server-browser-stream";
import type { PreviewTabId, ScopedThreadRef } from "@t3tools/contracts";

import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";

import { dataUrlByteLength, type PreviewCommentScreenshot } from "./serverElementPick.logic";

/**
 * Crops a fast-view pick from the server tab, which shows the same page; the browser cannot
 * read the cross-origin frame. Null when the tab shows another page or cannot find the element.
 */
export function usePreviewElementScreenshot(threadRef: ScopedThreadRef) {
  const elementScreenshot = useAtomCommand(previewEnvironment.elementScreenshot, {
    label: "preview element screenshot",
    reportFailure: false,
  });
  return async (
    tabId: PreviewTabId,
    pick: PreviewElementPick,
  ): Promise<PreviewCommentScreenshot | null> => {
    if (pick.selector === null) return null;
    const result = await elementScreenshot({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        tabId,
        pageUrl: pick.pageUrl,
        selector: pick.selector,
      },
    });
    if (result._tag !== "Success" || result.value === null) return null;
    const { dataUrl } = result.value;
    return { dataUrl, sizeBytes: dataUrlByteLength(dataUrl) };
  };
}
