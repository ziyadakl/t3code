import { describe, expect, it } from "vite-plus/test";

import listCases from "../../modules/t3-composer-editor/tests/list-cases.json";
import { serializeComposerMessageForServer } from "./composerContext";
import { separateTextFromLists } from "./composerListText";

const sent = (text: string) => serializeComposerMessageForServer(text, undefined).text;

describe("separateTextFromLists", () => {
  it.each([
    ["text after a list", "1. eggs\n2. milk\nthanks", "1. eggs\n2. milk\n\nthanks"],
    ["a list that goes on after the text", "1. a\nb\n3. c", "1. a\n\nb\n\n3. c"],
    ["several lines of text", "- a\nb\nc", "- a\n\nb\nc"],
    ["a checkbox", "- [ ] a\nb", "- [ ] a\n\nb"],
  ])("sends %s as desktop does", (_, text, expected) => {
    expect(sent(text)).toBe(expected);
  });

  it.each([
    ["a list", "1. a\n   - b\n2. c"],
    ["text above a list", "Buy:\n1. a"],
    ["an indented line in an item", "1. a\n   more\n2. b"],
    ["a gap that is already there", "1. a\n\nb"],
    ["a code block", "```\n1. a\nb\n```"],
    ["a pasted diff", "@@ -1,2 +1,2 @@\n-  return a\n-}\n+  return b;\n+}"],
    ["ordinary lines", "hello\n1995. was good\nbye"],
  ])("leaves %s alone", (_, text) => {
    expect(sent(text)).toBe(text);
  });

  it("matches what desktop stores for a line taken out of a list", () => {
    const rows = listCases.filter((row) => row.key === "backspace" && row.desktop !== undefined);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      // The first line of a draft has no list above it to be read into.
      if (row.after.startsWith("|")) continue;
      // A row where desktop also renumbers is a key the iPhone has yet to follow (ziyadakl/t3code#127),
      // not a blank line the send step adds.
      const withoutGaps = (text: string) => text.replace("|", "").replace(/\n{2,}/g, "\n");
      if (withoutGaps(row.after) !== withoutGaps(row.desktop!)) continue;
      expect(separateTextFromLists(row.after.replace("|", ""))).toBe(row.desktop!.replace("|", ""));
    }
  });
});
