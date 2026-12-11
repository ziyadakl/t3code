import type { PreviewElementPick } from "@t3tools/client-runtime/preview/server-browser-stream";

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** The comment's text, as the owner pasted it by hand: his words, a blank line, the payload. */
export const previewCommentMessage = (comment: string, payload: string): string =>
  `${comment.trim()}\n\n${payload}`;

/**
 * Maps the picked element from page CSS px to `container` px. The stream canvas draws the
 * page with `object-contain`, so the frame is letterboxed inside the canvas box.
 */
export function pickedElementBox(input: {
  readonly pick: PreviewElementPick;
  readonly canvas: { readonly rect: Box; readonly width: number; readonly height: number };
  readonly container: Box;
}): Box | null {
  const { pick, canvas, container } = input;
  if (canvas.width < 1 || canvas.height < 1) return null;
  if (pick.viewport.width <= 0 || pick.viewport.height <= 0) return null;
  const fit = Math.min(canvas.rect.width / canvas.width, canvas.rect.height / canvas.height);
  const frameWidth = canvas.width * fit;
  const frameHeight = canvas.height * fit;
  const scaleX = frameWidth / pick.viewport.width;
  const scaleY = frameHeight / pick.viewport.height;
  const originX = canvas.rect.left - container.left + (canvas.rect.width - frameWidth) / 2;
  const originY = canvas.rect.top - container.top + (canvas.rect.height - frameHeight) / 2;
  return {
    left: originX + pick.rect.x * scaleX,
    top: originY + pick.rect.y * scaleY,
    width: pick.rect.width * scaleX,
    height: pick.rect.height * scaleY,
  };
}

export const COMMENT_BOX_WIDTH = 320;
const COMMENT_BOX_HEIGHT = 136;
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
