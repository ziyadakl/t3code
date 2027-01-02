import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PreviewAnnotationPayload } from "@t3tools/contracts/ipc";

import { readComposerImageBytes } from "~/components/chat/composerAttachmentFiles";
import { type ComposerImageAttachment, useComposerDraftStore } from "~/composerDraftStore";
import { dataUrlToFile } from "~/lib/imageCompression";

import {
  previewCommentAnnotation,
  type PreviewComment,
  type PreviewCommentScreenshot,
} from "./serverElementPick.logic";
import { usePreviewSourceRoots } from "./usePreviewCommentSender";

const SCREENSHOT_WAIT_MS = 3_000;

/** A comment whose crop may still be on its way from the server tab. */
export interface PendingComment extends Omit<PreviewComment, "screenshot"> {
  readonly screenshot: Promise<PreviewCommentScreenshot | null>;
}

/** The thread's chat box, which takes page comments as chips, as it takes citations. */
export interface PreviewCommentComposer {
  readonly add: (comment: PendingComment) => void;
  /** Adds the comments and sends the chat box with everything in it. */
  readonly send: (comments: ReadonlyArray<PendingComment>) => Promise<void>;
}

const cropImage = async (
  id: string,
  pending: PendingComment["screenshot"],
): Promise<ComposerImageAttachment | null> => {
  // A chip without its picture beats one that never arrives.
  const crop = await Promise.race([
    pending.catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), SCREENSHOT_WAIT_MS)),
  ]);
  if (!crop) return null;
  try {
    const name = `preview-annotation-${id}.png`;
    const file = dataUrlToFile(crop.dataUrl, name, "image/png");
    await readComposerImageBytes(file);
    return {
      type: "image",
      id,
      name,
      mimeType: file.type,
      sizeBytes: file.size,
      previewUrl: crop.dataUrl,
      file,
    };
  } catch {
    return null;
  }
};

// One after another, so chips land in the order the elements were picked.
let lastAdd: Promise<unknown> = Promise.resolve();

export function usePreviewCommentComposer(
  threadRef: ScopedThreadRef,
  sendComposer:
    | ((annotation: PreviewAnnotationPayload, image: ComposerImageAttachment | null) => void)
    | undefined,
): PreviewCommentComposer | null {
  const sourceRoots = usePreviewSourceRoots(threadRef);
  if (!sendComposer) return null;
  const add = (comment: PendingComment) => {
    const annotation = previewCommentAnnotation(comment, new Date().toISOString(), sourceRoots);
    const image = cropImage(comment.id, comment.screenshot);
    const added = lastAdd.then(async () => {
      const crop = await image;
      const store = useComposerDraftStore.getState();
      store.addPreviewAnnotation(threadRef, annotation);
      if (crop) store.addImage(threadRef, crop);
      return { annotation, image: crop };
    });
    lastAdd = added.catch(() => undefined);
    return added;
  };
  return {
    add: (comment) => void add(comment),
    send: async (comments) => {
      const added = await Promise.all(comments.map(add));
      const last = added.at(-1);
      if (last) sendComposer(last.annotation, last.image);
    },
  };
}
