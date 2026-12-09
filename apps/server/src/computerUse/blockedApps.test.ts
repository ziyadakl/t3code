import { expect, it } from "@effect/vitest";
import { isBlockedComputerApp } from "./blockedApps.ts";

it.each([
  "T3 Code",
  "T3 Code (Alpha)",
  "T3 Code Dev",
  "t3 code",
  "Terminal",
  "terminal",
  "iTerm2",
  "ITERM",
  "Ghostty",
  "Warp",
  "WezTerm",
  "Alacritty",
  "kitty",
  "Hyper",
  "Tabby",
  "Rio",
  "System Settings",
  "System Preferences",
  "Keychain Access",
  "SecurityAgent",
  "Script Editor",
  "Automator",
  "  Terminal  ",
  "Terminal.app",
  "/System/Applications/Utilities/Terminal.app",
  "/Applications/T3 Code.app/",
  "com.apple.Terminal",
  "com.googlecode.iterm2",
  "com.apple.systempreferences",
  "com.t3tools.t3code",
])("blocks %j", (name) => {
  expect(isBlockedComputerApp(name)).toBe(true);
});

it.each(["Calculator", "TextEdit", "Notes", "Finder", "Terminally Online", "My T3 Code", ""])(
  "allows %j",
  (name) => {
    expect(isBlockedComputerApp(name)).toBe(false);
  },
);
