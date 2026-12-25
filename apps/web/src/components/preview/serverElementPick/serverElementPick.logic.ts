import type { PreviewElementPick } from "@t3tools/client-runtime/preview/server-browser-stream";
import type { UploadChatImageAttachment } from "@t3tools/contracts/chatAttachment";
import type {
  ImageContextRecord,
  OrchestrationMessageContext,
} from "@t3tools/contracts/composerContext";
import type { PreviewAnnotationPayload } from "@t3tools/contracts/ipc";
import {
  formatComposerContextReference,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";

import { previewAnnotationContextRecord } from "~/lib/composerContextRecords";

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface PreviewCommentScreenshot {
  readonly dataUrl: string;
  readonly sizeBytes: number;
}

export interface PreviewComment {
  /** Also the screenshot's attachment id, which is how T3 ties the crop to its chip. */
  readonly id: string;
  readonly pick: PreviewElementPick;
  readonly comment: string;
  readonly screenshot: PreviewCommentScreenshot | null;
}

/** `file` relative to the first root it sits in, else as the page's source map named it. */
function projectRelativeSource(file: string, roots: ReadonlyArray<string>): string {
  for (const root of roots) {
    const prefix = root.replace(/[\\/]+$/, "") + "/";
    if (prefix.length > 1 && file.startsWith(prefix)) return file.slice(prefix.length);
  }
  return file;
}

const previewCommentAnnotation = (
  { id, pick, comment }: PreviewComment,
  createdAt: string,
  sourceRoots: ReadonlyArray<string>,
): PreviewAnnotationPayload => ({
  id,
  pageUrl: pick.pageUrl,
  pageTitle: pick.pageTitle,
  comment: comment.trim(),
  elements: [
    {
      id: `${id}:element`,
      element: {
        pageUrl: pick.pageUrl,
        pageTitle: pick.pageTitle,
        tagName: pick.tagName,
        selector: pick.selector ?? pick.location,
        htmlPreview: pick.html,
        componentName: pick.components[0] ?? null,
        source: pick.source
          ? {
              functionName: pick.components[0] ?? null,
              fileName: projectRelativeSource(pick.source.file, sourceRoots),
              lineNumber: pick.source.line,
              columnNumber: pick.source.column,
            }
          : null,
        stack: [],
        styles: "",
        pickedAt: createdAt,
      },
      rect: pick.rect,
    },
  ],
  regions: [],
  strokes: [],
  styleChanges: [],
  screenshot: null,
  createdAt,
});

/**
 * One message whose comments ride as preview-annotation chips, the record desktop Annotate sends,
 * so the thread shows them as comments and the agent reads each element's page, path and HTML.
 */
export function previewCommentsMessage(
  comments: ReadonlyArray<PreviewComment>,
  createdAt: string,
  /** The thread's worktree and project folders; a source file inside one is shown relative to it. */
  options: { readonly sourceRoots?: ReadonlyArray<string> } = {},
): {
  readonly text: string;
  readonly context: OrchestrationMessageContext;
  readonly attachments: ReadonlyArray<UploadChatImageAttachment>;
} {
  const attachments: UploadChatImageAttachment[] = [];
  const imageRecords: ImageContextRecord[] = [];
  const records = comments.map((comment) => {
    const { label, text } = comment.pick;
    if (comment.screenshot) {
      const name = `preview-annotation-${comment.id}.png`;
      const image = { name, mimeType: "image/png", sizeBytes: comment.screenshot.sizeBytes };
      attachments.push({
        id: comment.id,
        type: "image",
        dataUrl: comment.screenshot.dataUrl,
        ...image,
      });
      imageRecords.push({
        version: 1,
        kind: "image",
        contextId: toKindScopedComposerContextId("image", comment.id),
        label: name,
        attachmentId: comment.id,
        ...image,
      });
    }
    const { pick } = comment;
    const record = previewAnnotationContextRecord(
      previewCommentAnnotation(comment, createdAt, options.sourceRoots ?? []),
      { screenshotContextId: comment.screenshot ? comment.id : undefined },
    );
    // These ride on the record, which the desktop element payload has no fields for.
    const elements = record.elements?.map((element) => ({
      ...element,
      ...(pick.components.length > 0 ? { componentStack: pick.components } : {}),
      ...(pick.selector && pick.selector !== pick.location ? { path: pick.location } : {}),
    }));
    return {
      ...record,
      ...(elements ? { elements } : {}),
      // The agent reads this line; the element's visible text survives the HTML trim here.
      targetSummary: text ? `${label}, text "${text}"` : label,
      ...(pick.theme ? { theme: pick.theme } : {}),
      viewport: {
        width: Math.round(Math.max(0, pick.viewport.width)),
        height: Math.round(Math.max(0, pick.viewport.height)),
      },
    };
  });
  return {
    text: records.map((record) => formatComposerContextReference(record)).join("\n"),
    context: { version: 1, records: [...records, ...imageRecords] },
    attachments,
  };
}

/** A page address without its scheme, e.g. `localhost:4151/tracker?view=personal`. */
export function compactPageUrl(pageUrl: string): string {
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return pageUrl;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return pageUrl;
  const path = url.pathname === "/" ? "" : url.pathname;
  return url.host + path + url.search + url.hash;
}

/** The server checks this against the decoded payload, so base64 padding must not count. */
export function dataUrlByteLength(dataUrl: string): number {
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return (base64.length * 3) / 4 - padding;
}

const SCREENSHOT_PADDING_PX = 8;
const SCREENSHOT_MAX_SIDE = 1200;

/** Crops the picked element, with a little margin, out of the stream frame on `canvas`. */
export function cropStreamScreenshot(
  canvas: HTMLCanvasElement,
  pick: PreviewElementPick,
): PreviewCommentScreenshot | null {
  if (canvas.width < 1 || pick.viewport.width <= 0) return null;
  const scale = canvas.width / pick.viewport.width;
  const left = Math.max(0, (pick.rect.x - SCREENSHOT_PADDING_PX) * scale);
  const top = Math.max(0, (pick.rect.y - SCREENSHOT_PADDING_PX) * scale);
  const right = Math.min(
    canvas.width,
    (pick.rect.x + pick.rect.width + SCREENSHOT_PADDING_PX) * scale,
  );
  const bottom = Math.min(
    canvas.height,
    (pick.rect.y + pick.rect.height + SCREENSHOT_PADDING_PX) * scale,
  );
  const width = right - left;
  const height = bottom - top;
  if (width < 1 || height < 1) return null;
  const shrink = Math.min(1, SCREENSHOT_MAX_SIDE / Math.max(width, height));
  const crop = document.createElement("canvas");
  crop.width = Math.max(1, Math.round(width * shrink));
  crop.height = Math.max(1, Math.round(height * shrink));
  const context = crop.getContext("2d");
  if (!context) return null;
  context.drawImage(canvas, left, top, width, height, 0, 0, crop.width, crop.height);
  const dataUrl = crop.toDataURL("image/png");
  return { dataUrl, sizeBytes: dataUrlByteLength(dataUrl) };
}

/**
 * Maps the picked element from page CSS px to `container` px. The stream canvas draws the
 * page with `object-contain`, so the frame is letterboxed inside the canvas box.
 */
export function pickedElementBox(input: {
  readonly pick: PreviewElementPick;
  /** The video canvas or the fast view's iframe. */
  readonly frame: { readonly rect: Box; readonly width: number; readonly height: number };
  readonly container: Box;
}): Box | null {
  const { pick, frame, container } = input;
  if (frame.width < 1 || frame.height < 1) return null;
  if (pick.viewport.width <= 0 || pick.viewport.height <= 0) return null;
  const fit = Math.min(frame.rect.width / frame.width, frame.rect.height / frame.height);
  const shownWidth = frame.width * fit;
  const shownHeight = frame.height * fit;
  const scaleX = shownWidth / pick.viewport.width;
  const scaleY = shownHeight / pick.viewport.height;
  const originX = frame.rect.left - container.left + (frame.rect.width - shownWidth) / 2;
  const originY = frame.rect.top - container.top + (frame.rect.height - shownHeight) / 2;
  return {
    left: originX + pick.rect.x * scaleX,
    top: originY + pick.rect.y * scaleY,
    width: pick.rect.width * scaleX,
    height: pick.rect.height * scaleY,
  };
}

export const COMMENT_BOX_WIDTH = 320;
const COMMENT_BOX_HEIGHT = 158;
const GAP = 8;

/** Below the element when it fits, else above, else pinned to the container's bottom edge. */
export function commentBoxPlacement(
  element: Box,
  container: { readonly width: number; readonly height: number },
):
  | { readonly left: number; readonly top: number }
  | { readonly left: number; readonly bottom: number } {
  const width = Math.min(COMMENT_BOX_WIDTH, Math.max(0, container.width - 2 * GAP));
  const left = Math.min(Math.max(element.left, GAP), Math.max(GAP, container.width - width - GAP));
  const below = element.top + element.height + GAP;
  if (below + COMMENT_BOX_HEIGHT <= container.height - GAP)
    return { left, top: Math.max(GAP, below) };
  const above = element.top - GAP;
  if (above - COMMENT_BOX_HEIGHT >= GAP) {
    return { left, bottom: Math.max(GAP, container.height - above) };
  }
  return { left, bottom: GAP };
}
