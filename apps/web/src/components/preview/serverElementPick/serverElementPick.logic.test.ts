import { describe, expect, it } from "vite-plus/test";

import type { PreviewElementPick } from "@t3tools/client-runtime/preview/server-browser-stream";
import { PreviewAnnotationContextRecord } from "@t3tools/contracts/composerContext";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import * as Schema from "effect/Schema";

import {
  commentBoxPlacement,
  compactPageUrl,
  dataUrlByteLength,
  pickedElementBox,
  previewCommentsMessage,
} from "./serverElementPick.logic";

const pick = (overrides: Partial<PreviewElementPick> = {}): PreviewElementPick => ({
  pageUrl: "http://localhost:5173/pricing",
  pageTitle: "Pricing",
  tagName: "div",
  label: "div.card.featured",
  location: "main > section.pricing > div.card.featured",
  selector: null,
  text: "Pro plan $29/mo Choose",
  html: '<div class="card featured">\n  <h3>Pro plan</h3>\n  <!-- 2 more children -->\n</div>',
  rect: { x: 100, y: 50, width: 200, height: 80 },
  viewport: { width: 800, height: 600 },
  theme: null,
  components: [],
  source: null,
  ...overrides,
});

const rect = (left: number, top: number, width: number, height: number) => ({
  left,
  top,
  width,
  height,
});

describe("pickedElementBox", () => {
  it("maps page px through the letterboxed stream frame into the container", () => {
    // A 4:3 frame in a wide canvas is centered with 100px bars; the canvas sits 40px down.
    expect(
      pickedElementBox({
        pick: pick(),
        frame: { rect: rect(20, 140, 1000, 600), width: 1600, height: 1200 },
        container: rect(20, 100, 1000, 640),
      }),
    ).toEqual({ left: 200, top: 90, width: 200, height: 80 });
  });
});

describe("commentBoxPlacement", () => {
  const container = { width: 1000, height: 640 };
  it("goes below the element, else above it, else on the bottom edge", () => {
    expect(commentBoxPlacement({ left: 200, top: 90, width: 200, height: 80 }, container)).toEqual({
      left: 200,
      top: 178,
    });
    expect(commentBoxPlacement({ left: 900, top: 500, width: 90, height: 60 }, container)).toEqual({
      left: 672,
      bottom: 148,
    });
    expect(commentBoxPlacement({ left: 0, top: 0, width: 1000, height: 640 }, container)).toEqual({
      left: 8,
      bottom: 8,
    });
  });
});

describe("previewCommentsMessage", () => {
  it("sends each comment as a preview-annotation chip carrying the picked element", () => {
    const { text, context, attachments } = previewCommentsMessage(
      [
        {
          id: "c1",
          pick: pick(),
          comment: " Make this stand out ",
          screenshot: { dataUrl: "data:image/png;base64,AAAA", sizeBytes: 3 },
        },
        {
          id: "c2",
          pick: pick({ label: "button", text: "" }),
          comment: "Rename it",
          screenshot: null,
        },
      ],
      "2026-12-11T20:00:00.000Z",
    );
    expect(text.split("\n")).toEqual([
      "[Make this stand out](t3-context://v1/preview-annotation/preview-annotation_c1)",
      "[Rename it](t3-context://v1/preview-annotation/preview-annotation_c2)",
    ]);
    expect(context.records).toMatchObject([
      {
        kind: "preview-annotation",
        comment: "Make this stand out",
        pageUrl: "http://localhost:5173/pricing",
        targetSummary: 'div.card.featured, text "Pro plan $29/mo Choose"',
        elements: [
          {
            selector: "main > section.pricing > div.card.featured",
            htmlPreview: pick().html,
          },
        ],
      },
      { kind: "preview-annotation", comment: "Rename it", targetSummary: "button" },
      // The crop is tied to its chip by sharing the comment's id.
      { kind: "image", attachmentId: "c1", name: "preview-annotation-c1.png" },
    ]);
    expect(context.records[0]).toMatchObject({
      screenshotContextId: context.records[2]!.contextId,
    });
    expect(context.records[1]).not.toHaveProperty("screenshotContextId");
    expect(attachments).toEqual([
      {
        id: "c1",
        type: "image",
        name: "preview-annotation-c1.png",
        mimeType: "image/png",
        sizeBytes: 3,
        dataUrl: "data:image/png;base64,AAAA",
      },
    ]);
  });
});

const decodeAnnotationRecord = Schema.decodeUnknownSync(PreviewAnnotationContextRecord);

describe("previewCommentsMessage for the agent", () => {
  // What the agent reads, after the record crosses the server's schema.
  const agentText = (message: ReturnType<typeof previewCommentsMessage>) =>
    projectComposerContextForProvider({
      text: message.text,
      records: message.context.records.map((record) =>
        record.kind === "preview-annotation" ? decodeAnnotationRecord(record) : record,
      ),
    });

  it("names the component stack, the source line, a unique selector, theme and viewport", () => {
    const message = previewCommentsMessage(
      [
        {
          id: "c1",
          pick: pick({
            pageUrl: "http://localhost:4152/tracker",
            pageTitle: "Affinity OS",
            label: "div.border",
            location: "div > div > div > div.border",
            selector: "section.tiles > div:nth-of-type(1)",
            theme: "dark",
            viewport: { width: 1280, height: 800 },
            components: ["ClosedVolumeTile", "TileGrid", "TrackerPage"],
            source: { file: "/home/me/affinity-os/app/tracker/Tile.tsx", line: 42, column: 7 },
          }),
          comment: "Redesign these tiles",
          screenshot: null,
        },
      ],
      "2026-12-13T20:00:00.000Z",
      { sourceRoots: ["/home/me/other", "/home/me/affinity-os/"] },
    );
    const lines = agentText(message).split("\n");
    const page = lines.indexOf("page: Affinity OS");
    expect(lines.slice(page, page + 5)).toEqual([
      "page: Affinity OS",
      "url: http://localhost:4152/tracker",
      "theme: dark",
      "viewport: 1280x800",
      "comment: Redesign these tiles",
    ]);
    expect(lines).toEqual(
      expect.arrayContaining([
        "  selector: section.tiles > div:nth-of-type(1)",
        "  path: div > div > div > div.border",
        "  components: ClosedVolumeTile < TileGrid < TrackerPage",
        "  source: app/tracker/Tile.tsx:42:7",
      ]),
    );
  });

  it("leaves out what a production build cannot tell, and a path equal to the selector", () => {
    const message = previewCommentsMessage(
      [{ id: "c1", pick: pick({ selector: pick().location }), comment: "x", screenshot: null }],
      "2026-12-13T20:00:00.000Z",
    );
    const text = agentText(message);
    expect(text).toContain("  selector: main > section.pricing > div.card.featured");
    expect(text).not.toMatch(/^\s*(path|components?|source|theme):/m);
    expect(text).toContain("viewport: 800x600");
  });
});

describe("dataUrlByteLength", () => {
  it("counts decoded bytes, not base64 padding", () => {
    expect(dataUrlByteLength(`data:image/png;base64,${btoa("a")}`)).toBe(1);
    expect(dataUrlByteLength(`data:image/png;base64,${btoa("ab")}`)).toBe(2);
    expect(dataUrlByteLength(`data:image/png;base64,${btoa("abc")}`)).toBe(3);
  });
});

describe("compactPageUrl", () => {
  it("drops only the scheme, so the host, path and query stay readable", () => {
    expect(compactPageUrl("http://localhost:4151/tracker?view=personal&variant=E")).toBe(
      "localhost:4151/tracker?view=personal&variant=E",
    );
    expect(compactPageUrl("http://localhost:5173/docs#install")).toBe(
      "localhost:5173/docs#install",
    );
    expect(compactPageUrl("https://example.com/")).toBe("example.com");
  });

  it("shows text that is not a web address as it came", () => {
    expect(compactPageUrl("about:blank")).toBe("about:blank");
    expect(compactPageUrl("not a url")).toBe("not a url");
  });
});
