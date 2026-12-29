import { flatToMarkdown, serializeEditorDoc } from "@t3tools/client-runtime/composer-editor/rich-text-doc";
import { flatToPm, markdownToFlat, pmToFlat } from "@t3tools/client-runtime/composer-editor/rich-text-doc";
import type { Editor } from "@tiptap/core";
import { createRef } from "react";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import listCases from "../../../mobile/modules/t3-composer-editor/tests/list-cases.json";
import { ComposerPromptEditorTiptap } from "./ComposerPromptEditorTiptap";

const KEYS = { return: "{Shift>}{Enter}{/Shift}", backspace: "{Backspace}" };

// The iPhone composer runs these cases too (tests/ios/ComposerListTests.swift). A failure here means
// desktop's list keys changed: update the case, then T3ComposerListEditing.swift to match.
it("follows the list cases the iPhone composer copies", async () => {
  const results: Record<string, string> = {};
  for (const { name, key, before } of listCases) {
    const start = before.indexOf("|");
    const value = before.replaceAll("|", "");
    await using screen = await render(
      <ComposerPromptEditorTiptap
        editorRef={createRef()}
        value={value}
        cursor={0}
        richTextEnabled
        contextRecords={new Map()}
        skills={[]}
        disabled={false}
        placeholder=""
        onChange={() => {}}
        onPaste={() => {}}
        onCommandKeyDown={() => false}
      />,
    );
    const element = screen.container.querySelector<HTMLElement & { editor: Editor }>(".tiptap");
    const editor = element!.editor;
    const at = (offset: number) => {
      const map = serializeEditorDoc(editor.state.doc);
      return flatToPm(map, markdownToFlat(map, offset));
    };
    await act(async () => {
      editor.commands.setTextSelection({
        from: at(start),
        to: at(Math.max(start, before.lastIndexOf("|") - 1)),
      });
      editor.view.focus();
    });
    await userEvent.keyboard(KEYS[key as keyof typeof KEYS]);
    const map = serializeEditorDoc(editor.state.doc);
    const caret = flatToMarkdown(map, pmToFlat(map, editor.state.selection.from));
    results[name] = `${map.value.slice(0, caret)}|${map.value.slice(caret)}`;
  }
  expect(results).toEqual(
    Object.fromEntries(listCases.map((row) => [row.name, row.desktop ?? row.after])),
  );
});
