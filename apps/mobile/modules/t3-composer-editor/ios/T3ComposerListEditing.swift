import Foundation

/// What Return or Backspace changes in a list, as the smallest replacements in document order, so
/// chips on the lines around them stay in place. The caret ends after the first replacement.
struct ComposerListEdit {
  struct Replacement {
    let range: NSRange
    let text: String
  }

  let replacements: [Replacement]

  var caret: Int {
    replacements[0].range.location + (replacements[0].text as NSString).length
  }
}

/// The desktop composer's list keys on plain text. Desktop runs `splitOrLiftListItem` and
/// `backspaceAcrossList` (packages/client-runtime/src/composerEditor/richTextDoc.ts); both editors
/// are tested against tests/list-cases.json.
struct ComposerListText {
  private enum Kind: Equatable {
    case task
    case bullet(String)
    case ordered(delimiter: String)
  }

  private struct Item {
    let line: NSRange
    var indent: String
    let kind: Kind
    var marker: String
    var space: String
    /// `[x] ` with its trailing space. Only `- [ ]` is a task; other markers keep a box as text.
    let box: String

    var prefix: String { indent + marker + space + box }
    var contentStart: Int { line.location + (prefix as NSString).length }
    var width: Int { ComposerListText.width(of: indent) }

    /// Column a nested item must reach. Padding wider than four columns counts as one.
    var contentColumn: Int {
      let markerEnd = width + marker.utf16.count
      let padding = ComposerListText.width(of: space, from: markerEnd)
      return markerEnd + ((1...4).contains(padding) ? padding : 1)
    }
  }

  private static let itemPattern = pattern(
    #"([ \t]*)(?:(-)([ \t]+)(\[[ xX]\][ \t]+)|([0-9]{1,9}[.)]|[-*+])([ \t]+))"#
  )
  private static let checkboxPattern = pattern(#"\[[ xX]\](?:[ \t]+|$)"#)

  private let text: NSString

  init(_ text: String) {
    self.text = text as NSString
  }

  /// nil leaves Return to insert a plain line break.
  func returnEdit(replacing selection: NSRange) -> ComposerListEdit? {
    guard !text.substring(with: selection).contains("\n"),
          let item = item(on: line(at: selection.location)),
          selection.location >= item.contentStart,
          !isInCodeBlock(item.line) else {
      return nil
    }
    let content = NSRange(location: item.contentStart, length: NSMaxRange(item.line) - item.contentStart)
    let checkbox = item.kind == .task ? "" : firstMatch(Self.checkboxPattern, in: content) ?? ""
    let checkboxEnd = item.contentStart + (checkbox as NSString).length
    let continuesCheckbox = !checkbox.isEmpty && selection.location >= checkboxEnd
    let hasContent = NSMaxRange(content) > (continuesCheckbox ? checkboxEnd : item.contentStart)
    let hasNestedItems = self.item(after: item.line).map { $0.width > item.width } ?? false
    if !hasContent && (continuesCheckbox || !hasNestedItems) {
      return lift(item, replacingThrough: NSMaxRange(item.line), afterReturn: true)
    }

    var next = item
    next.marker = Self.marker(after: item.marker)
    let box = item.box + (continuesCheckbox ? checkbox : "")
    let start = next.indent + next.marker
    let split: ComposerListEdit.Replacement
    if hasContent, selection.length == 0, selection.location == checkboxEnd, box.lowercased().hasPrefix("[x]") {
      // The new item goes above, so the tick stays with its text.
      let above = item.indent + item.marker + item.space + Self.unticked(box)
      split = .init(
        range: NSRange(location: item.line.location, length: selection.location - item.line.location),
        text: above + "\n" + start + item.space + box
      )
    } else {
      let nextBox = item.kind == .task ? item.space + Self.unticked(box) : continuesCheckbox ? " [ ] " : " "
      split = .init(range: selection, text: "\n" + start + nextBox)
    }
    return ComposerListEdit(replacements: [split] + changesBelow(item.line, under: next))
  }

  /// nil leaves Backspace to delete one character.
  func backspaceEdit(at caret: Int) -> ComposerListEdit? {
    guard let item = item(on: line(at: caret)), caret == item.contentStart, !isInCodeBlock(item.line) else {
      return nil
    }
    if let edit = lift(item, replacingThrough: caret, afterReturn: false) {
      return edit
    }
    let lineBreak = item.line.location - 1
    return ComposerListEdit(replacements: [
      .init(range: NSRange(location: lineBreak, length: caret - lineBreak), text: "")
    ])
  }

  /// Moves an item out one level, or out of the list. nil when desktop cannot: a task moves only
  /// into a task list, and other items only into other lists.
  private func lift(_ item: Item, replacingThrough end: Int, afterReturn: Bool) -> ComposerListEdit? {
    let range = NSRange(location: item.line.location, length: end - item.line.location)
    guard let parent = parent(of: item) else {
      return ComposerListEdit(replacements: [.init(range: range, text: "")])
    }
    guard (item.kind == .task) == (parent.kind == .task) else { return nil }
    var lifted = Item(
      line: item.line, indent: parent.indent, kind: parent.kind,
      marker: Self.marker(after: parent.marker), space: afterReturn ? " " : item.space,
      box: afterReturn ? Self.unticked(item.box) : item.box
    )
    if item.kind == .task { lifted.space = parent.space }
    return ComposerListEdit(
      replacements: [.init(range: range, text: lifted.prefix)]
        + changesBelow(item.line, under: lifted, restarting: afterReturn ? item : nil)
    )
  }

  /// Renumbers the items after `item`, and moves nested items right where a wider number (9 to 10)
  /// would leave them short of it. `former` is the nested item just lifted out; the siblings it
  /// leaves behind are now nested under it and count from 1.
  private func changesBelow(_ line: NSRange, under item: Item, restarting former: Item? = nil)
    -> [ComposerListEdit.Replacement] {
    var below: [Item] = []
    var last = line
    // Items of one list may be indented unevenly; it ends where an item reaches the level above.
    let margin = min(item.width, parent(of: item)?.contentColumn ?? 0)
    while let next = self.item(after: last), next.width >= margin {
      below.append(next)
      last = next.line
    }
    let nested = below.prefix { $0.width > item.width }.map(\.width).min()
    var shift = max(0, item.contentColumn - (nested ?? .max))
    var previous = item.marker
    var formerMarker: String?
    if let former, case .ordered(let delimiter) = former.kind { formerMarker = "0" + delimiter }

    var changes: [ComposerListEdit.Replacement] = []
    for next in below {
      var moved = next
      if next.width > item.width {
        moved.indent += String(repeating: " ", count: shift)
        if let marker = formerMarker, next.width == former?.width, next.kind == former?.kind {
          moved.marker = Self.marker(after: marker)
          formerMarker = moved.marker
        }
      } else {
        guard case .ordered = item.kind, next.kind == item.kind else { break }
        formerMarker = nil
        moved.marker = Self.marker(after: previous)
        previous = moved.marker
        shift = max(0, moved.contentColumn - next.contentColumn)
      }
      if moved.prefix != next.prefix {
        let old = next.indent + next.marker
        changes.append(.init(
          range: NSRange(location: next.line.location, length: (old as NSString).length),
          text: moved.indent + moved.marker
        ))
      }
    }
    return changes
  }

  private func parent(of item: Item) -> Item? {
    var line = item.line
    while line.location > 0, let above = self.item(on: self.line(at: line.location - 1)) {
      if above.width < item.width { return above }
      line = above.line
    }
    return nil
  }

  private func item(after line: NSRange) -> Item? {
    NSMaxRange(line) < text.length ? item(on: self.line(at: NSMaxRange(line) + 1)) : nil
  }

  private func item(on line: NSRange) -> Item? {
    guard let match = Self.itemPattern.firstMatch(in: text as String, options: .anchored, range: line) else {
      return nil
    }
    let group = { (index: Int) -> String? in
      let range = match.range(at: index)
      return range.location == NSNotFound ? nil : text.substring(with: range)
    }
    let indent = group(1) ?? ""
    if let box = group(4) {
      return Item(line: line, indent: indent, kind: .task, marker: "-", space: group(3) ?? " ", box: box)
    }
    guard let marker = group(5), let space = group(6) else { return nil }
    let kind: Kind = marker.utf16.count > 1 ? .ordered(delimiter: String(marker.suffix(1))) : .bullet(marker)
    return Item(line: line, indent: indent, kind: kind, marker: marker, space: space, box: "")
  }

  private func line(at location: Int) -> NSRange {
    let before = text.range(of: "\n", options: .backwards, range: NSRange(location: 0, length: location))
    let start = before.location == NSNotFound ? 0 : NSMaxRange(before)
    let after = text.range(of: "\n", range: NSRange(location: location, length: text.length - location))
    return NSRange(location: start, length: (after.location == NSNotFound ? text.length : after.location) - start)
  }

  /// The fences desktop draws as code blocks: packages/shared/src/composerCodeFence.ts.
  private func isInCodeBlock(_ line: NSRange) -> Bool {
    var fence: String?
    for candidate in text.substring(to: line.location).components(separatedBy: "\n").dropLast() {
      guard let first = candidate.first, first == "`" || first == "~" else { continue }
      let run = String(candidate.prefix { $0 == first })
      let rest = candidate.dropFirst(run.count)
      if let open = fence {
        if run.hasPrefix(open), rest.allSatisfy(\.isWhitespace) { fence = nil }
      } else if run.count >= 3, first == "~" || !rest.contains("`") {
        fence = run
      }
    }
    return fence != nil
  }

  private func firstMatch(_ pattern: NSRegularExpression, in range: NSRange) -> String? {
    pattern.firstMatch(in: text as String, options: .anchored, range: range).map { text.substring(with: $0.range) }
  }

  /// The next number, keeping leading zeros. Markdown allows nine digits; a bullet repeats.
  private static func marker(after marker: String) -> String {
    let digits = String(marker.dropLast())
    guard let number = Int(digits) else { return marker }
    let next = String(number + 1)
    guard next.count <= 9 else { return marker }
    return String(repeating: "0", count: max(0, digits.count - next.count)) + next + marker.suffix(1)
  }

  private static func unticked(_ box: String) -> String {
    box.replacingOccurrences(of: "x", with: " ", options: .caseInsensitive)
  }

  /// Markdown tabs advance to the next four-column stop.
  private static func width(of whitespace: String, from start: Int = 0) -> Int {
    whitespace.reduce(start) { $1 == "\t" ? $0 + 4 - $0 % 4 : $0 + 1 } - start
  }

  private static func pattern(_ source: String) -> NSRegularExpression {
    // The patterns are the literals above, so a failure is a typing mistake the tests catch.
    // swiftlint:disable:next force_try
    try! NSRegularExpression(pattern: source)
  }
}
