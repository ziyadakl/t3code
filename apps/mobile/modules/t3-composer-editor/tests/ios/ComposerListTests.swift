import UIKit

private struct ListCase: Decodable {
  let name: String
  let key: String
  let before: String
  let after: String
}

/// Inserts `text` as the on-screen keyboard does: UIKit asks the delegate first.
private func type(_ text: String, in view: T3ComposerEditorView) {
  let editor = view.editor
  if view.textView(editor, shouldChangeTextIn: editor.selectedRange, replacementText: text) {
    editor.insertText(text)
  }
}

private func press(_ key: String, in view: T3ComposerEditorView) {
  if key == "backspace" { view.editor.deleteBackward() } else { type("\n", in: view) }
}

/// Lets UIKit close the undo group of the current key press.
private func endKeyPress() {
  RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.001))
}

private func marked(_ view: T3ComposerEditorView) -> String {
  let text = NSMutableString(string: view.editor.text)
  text.insert("|", at: view.editor.selectedRange.location)
  return text as String
}

private func makeEditor(marked: String) -> T3ComposerEditorView {
  let parts = marked.components(separatedBy: "|")
  let view = makeEditor(parts.joined())
  let start = parts[0].utf16.count
  view.editor.selectedRange = NSRange(location: start, length: parts.count > 2 ? parts[1].utf16.count : 0)
  view.onComposerChange.payloads = []
  return view
}

func runComposerListTests() {
  // Desktop passes the same cases: apps/web/src/components/ComposerListCases.browser.test.tsx.
  let file = URL(fileURLWithPath: CommandLine.arguments[1])
  // swiftlint:disable:next force_try
  let cases = try! JSONDecoder().decode([ListCase].self, from: Data(contentsOf: file))
  for row in cases {
    let view = makeEditor(marked: row.before)
    let before = view.text
    endKeyPress()
    press(row.key, in: view)
    check(marked(view) == row.after, "\(row.name): expected \(row.after.debugDescription), got \(marked(view).debugDescription)")
    let changes = view.onComposerChange.payloads
    check(changes.count == 1, "\(row.name): one key press must send one change, sent \(changes.count)")
    check(changes.last?["value"] as? String == view.text, "\(row.name): the draft differs from the screen")
    let caret = row.after.components(separatedBy: "|")[0].utf16.count
    check(changes.last?["selection"] as? [String: Int] == ["start": caret, "end": caret], "\(row.name): wrong caret sent")
    endKeyPress()
    view.editor.undoManager?.undo()
    check(view.text == before, "\(row.name): one undo must restore the list, got \(view.text.debugDescription)")
  }
  print("Composer list cases passed: \(cases.count)")

  // The parent answers keystrokes late while the user types fast; its stale payloads change nothing.
  do {
    let view = makeEditor("")
    var sent = 0
    for key in ["1", ".", " ", "e", "g", "g", "s", "\n", "m", "i", "l", "k", "\n", "b", "r", "e", "a", "d", "\n", "\n"] {
      type(key, in: view)
      let changes = view.onComposerChange.payloads
      if changes.count > 3 {
        let late = changes[changes.count - 3]
        view.setControlledDocumentJson(document(late["value"] as! String, revision: late["eventCount"] as! Int, isNativeEcho: true))
        sent += 1
      }
    }
    check(sent > 10, "The parent never answered")
    check(marked(view) == "1. eggs\n2. milk\n3. bread\n|", "Fast typing broke the list: \(marked(view))")
  }

  // Backspace right after typing a marker fixes the typing; it does not remove the marker.
  do {
    let view = makeEditor("")
    for key in ["1", ".", " "] { type(key, in: view) }
    press("backspace", in: view)
    check(marked(view) == "1.|", "Backspace after typing a marker removed more than its space: \(marked(view))")

    // Once the caret has moved away and back, Backspace removes the marker again.
    type(" ", in: view)
    view.editor.selectedRange = NSRange(location: 0, length: 0)
    view.editor.selectedRange = NSRange(location: 3, length: 0)
    press("backspace", in: view)
    check(marked(view) == "|", "Backspace kept a marker the caret came back to: \(marked(view))")
  }

  // Chips on the item and on a renumbered line stay chips.
  do {
    let source = "@README.md"
    let value = "1. see \(source)\n2. \(source)"
    let tokens = [7, 21].map { start in
      ["type": "mention", "source": source, "label": "README.md", "start": start, "end": start + source.utf16.count]
    }
    // swiftlint:disable:next force_try
    let json = String(data: try! JSONSerialization.data(withJSONObject: tokens), encoding: .utf8)!
    let view = makeEditor(value, tokensJson: json)
    let chips = [view.chip(at: 7), view.chip(at: 12)]
    check(!chips.contains { $0 == nil }, "The chips did not render")
    view.editor.selectedRange = NSRange(location: 8, length: 0)
    press("return", in: view)
    check(view.text == "1. see \(source)\n2. \n3. \(source)", "Wrong list around chips: \(view.text)")
    check(view.chip(at: 7) === chips[0] && view.chip(at: 16) === chips[1], "A list edit rebuilt a chip")
  }

  // A grey prediction the user did not accept does not stop the list or join it.
  for coversPrediction in [false, true] {
    let view = makeEditor(marked: "1. mil|\n2. eggs")
    let prediction = NSAttributedString(string: "k", attributes: [.foregroundColor: UIColor.systemGray])
    view.editor.setAttributedMarkedText(prediction, selectedRange: NSRange(location: 0, length: 0))
    let range = NSRange(location: 6, length: coversPrediction ? 1 : 0)
    check(!view.textView(view.editor, shouldChangeTextIn: range, replacementText: "\n"), "A prediction stopped the list")
    check(marked(view) == "1. mil\n2. |\n3. eggs", "A prediction broke the list: \(marked(view))")
  }

  // Return belongs to an input method while it composes, a paste stays as copied, and a locked draft stays put.
  do {
    let view = makeEditor(marked: "1. |")
    view.editor.setMarkedText("にほ", selectedRange: NSRange(location: 2, length: 0))
    check(view.textView(view.editor, shouldChangeTextIn: view.editor.selectedRange, replacementText: "\n"),
          "The list took Return from an input method")

    let pasted = makeEditor(marked: "1. a|")
    let saved = UIPasteboard.general.items
    UIPasteboard.general.string = "\n"
    pasted.editor.paste(nil)
    // UIKit inserts pasted text on a later main-queue turn.
    let deadline = Date(timeIntervalSinceNow: 5)
    while pasted.onComposerChange.payloads.isEmpty, Date() < deadline { endKeyPress() }
    UIPasteboard.general.items = saved
    check(marked(pasted) == "1. a\n|", "A pasted line break continued the list: \(marked(pasted))")

    let locked = makeEditor(marked: "1. a|")
    locked.setReadOnly(true)
    press("return", in: locked)
    press("backspace", in: locked)
    check(marked(locked) == "1. a|", "A read-only list changed: \(marked(locked))")
  }
  print("Composer list typing checks passed")
}
