import { ChatAttachmentId, type ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { ComposerContextId, type ComposerContextRecord } from "@t3tools/contracts/composerContext";
import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  formatComposerContextReference,
} from "@t3tools/shared/composerContextReferences";
import { describe, expect, it } from "vite-plus/test";

import { restoredMessageDraft } from "./restoredMessageDraft";

const file: ChatAttachment = {
  type: "file",
  id: ChatAttachmentId.make("server-file"),
  name: "notes.md",
  mimeType: "text/markdown",
  sizeBytes: 12,
};
const record: ComposerContextRecord = {
  version: 1,
  kind: "file",
  contextId: ComposerContextId.make("chip"),
  label: "notes.md",
  attachmentId: file.id,
  name: file.name,
  mimeType: file.mimeType,
  sizeBytes: file.sizeBytes,
};

describe("restoredMessageDraft", () => {
  it("returns the text as it was typed, without what sending added", () => {
    expect(restoredMessageDraft({ text: "Fix the header", attachments: [] }, [])).toEqual({
      text: "Fix the header",
    });
    expect(
      restoredMessageDraft({ text: "Ultrathink:\nFix the header", attachments: [] }, []).text,
    ).toBe("Fix the header");
    expect(
      restoredMessageDraft({ text: ATTACHMENT_ONLY_BOOTSTRAP_PROMPT, attachments: [] }, []).text,
    ).toBe("");
  });

  it("points a file's chip at the phone's copy of that file", () => {
    const text = `Read ${formatComposerContextReference(record)} first`;
    const draft = restoredMessageDraft(
      { text, attachments: [file], context: { version: 1, records: [record] } },
      [{ id: "phone-copy" }],
    );
    expect(draft).toEqual({
      text,
      context: { version: 1, records: [{ ...record, attachmentId: "phone-copy" }] },
    });
  });
});
