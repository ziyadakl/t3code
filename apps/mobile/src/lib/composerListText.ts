// Fork feature (CUSTOM.md, "Lists in the iPhone composer").
import { nextCodeFence } from "@t3tools/shared/composerCodeFence";

const DIFF_HUNK = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m;
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/;
// Markdown reads "1995. was good" under a plain line as more of that line.
const NOT_FIRST_ITEM = /^[ \t]*(?!0*1[.)])\d{1,9}[.)][ \t]+/;

/**
 * Puts a blank line between a list and the plain line typed after it, as desktop's composer does.
 * Without it Markdown reads that line as part of the last item, and the sent message shows a later
 * "3." as "2.". A pasted diff is left alone: its "-" and "+" lines are not a list.
 */
export function separateTextFromLists(text: string): string {
  if (DIFF_HUNK.test(text)) return text;
  const lines: string[] = [];
  let fence: string | undefined;
  let previous: "gap" | "item" | "text" | "textAfterList" = "gap";
  for (const line of text.split("\n")) {
    const wasFenced = fence !== undefined;
    fence = nextCodeFence(line, fence);
    if (wasFenced || fence !== undefined || line.trim() === "") {
      previous = "gap";
    } else if (LIST_ITEM.test(line) && !(previous === "text" && NOT_FIRST_ITEM.test(line))) {
      if (previous === "textAfterList" && /^\d/.test(line)) lines.push("");
      previous = "item";
    } else if (previous === "item" && /^\S/.test(line)) {
      lines.push("");
      previous = "textAfterList";
    } else if (previous === "gap") {
      previous = "text";
    }
    lines.push(line);
  }
  return lines.join("\n");
}
