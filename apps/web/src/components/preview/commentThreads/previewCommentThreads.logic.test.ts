import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/models";
import {
  ComposerContextId,
  type PreviewAnnotationContextRecord,
} from "@t3tools/contracts/composerContext";
import type { PreviewCommentThread } from "@t3tools/contracts/previewCommentThreads";
import { describe, expect, it } from "vite-plus/test";

import {
  groupPreviewComments,
  previewCommentReplyMessage,
  threadPreviewComments,
} from "./previewCommentThreads.logic";

const comment = (id: string, text: string): PreviewAnnotationContextRecord => ({
  version: 1,
  kind: "preview-annotation",
  contextId: ComposerContextId.make(id),
  label: `div.${id}`,
  annotationId: id,
  pageUrl: "http://localhost:5173/pricing",
  pageTitle: "Pricing",
  comment: text,
  targetSummary: `div.${id}`,
  styleChanges: [],
  screenshotContextId: ComposerContextId.make(`${id}-crop`),
});

const message = (records: ReadonlyArray<unknown>) =>
  ({
    item: { type: "user_message", context: { version: 1, records } },
  }) as unknown as ThreadStructureVisibleTurnItem;

const state = (id: string, status: PreviewCommentThread["status"]): PreviewCommentThread => ({
  commentId: ComposerContextId.make(id),
  status,
  replies: [],
  updatedAt: "2026-12-11T00:00:00.000Z",
});

describe("threadPreviewComments", () => {
  it("lists each comment once, as first sent, skipping other records and items", () => {
    const first = comment("a", "Bigger");
    const reply = previewCommentReplyMessage(first, "Still small");
    const items = [
      message([first, { version: 1, kind: "image", contextId: "img" }]),
      { item: { type: "assistant_message" } } as unknown as ThreadStructureVisibleTurnItem,
      message(reply.context.records),
      message([comment("b", "Rename")]),
    ];

    expect(
      threadPreviewComments(items).map((record) => [record.contextId, record.comment]),
    ).toEqual([
      ["a", "Bigger"],
      ["b", "Rename"],
    ]);
  });

  it("keeps comments older than the loaded history, from the server's list", () => {
    const older = comment("old", "Older than the loaded turns");
    const loaded = comment("new", "Just sent");

    expect(
      threadPreviewComments([message([loaded])], [older]).map((record) => record.contextId),
    ).toEqual(["old", "new"]);
  });

  it("prefers the full loaded record over the server's slimmed copy", () => {
    const full = comment("a", "Bigger");
    const { screenshotContextId: _crop, ...slim } = full;

    expect(threadPreviewComments([message([full])], [slim])).toEqual([full]);
  });
});

describe("groupPreviewComments", () => {
  it("puts open comments first and keeps the sent order within each group", () => {
    const records = ["a", "b", "c", "d"].map((id) => comment(id, id));
    const threads = new Map([
      [ComposerContextId.make("a"), state("a", "resolved")],
      [ComposerContextId.make("c"), state("c", "open")],
      [ComposerContextId.make("d"), state("d", "resolved")],
    ]);

    const { open, resolved } = groupPreviewComments(records, threads);

    expect(open.map((entry) => entry.record.contextId)).toEqual(["b", "c"]);
    expect(resolved.map((entry) => entry.record.contextId)).toEqual(["a", "d"]);
  });
});
