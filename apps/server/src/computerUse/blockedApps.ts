/**
 * Apps never driven, whatever the allow settings: T3 Code, terminals and permission or script apps
 * would let an agent act above its thread's approval mode. `open -a` takes paths and `.app` names
 * too, so matching uses the last path part without `.app`.
 */
const BLOCKED_NAMES = new Set(
  [
    // Terminals
    "Terminal",
    "iTerm",
    "iTerm2",
    "Ghostty",
    "Warp",
    "WezTerm",
    "Alacritty",
    "kitty",
    "Hyper",
    "Tabby",
    "Rio",
    // Permissions, secrets and approval prompts
    "System Settings",
    "System Preferences",
    "Keychain Access",
    "Passwords",
    "SecurityAgent",
    "UserNotificationCenter",
    "universalAccessAuthWarn",
    "coreautha",
    // Script runners
    "Script Editor",
    "Automator",
    "Shortcuts",
    // Bundle identifiers of the same apps, which `open` can resolve too
    "com.apple.Terminal",
    "com.googlecode.iterm2",
    "com.mitchellh.ghostty",
    "dev.warp.Warp-Stable",
    "com.github.wez.wezterm",
    "org.alacritty",
    "net.kovidgoyal.kitty",
    "co.zeit.hyper",
    "com.apple.systempreferences",
    "com.apple.keychainaccess",
    "com.apple.Passwords",
    "com.apple.ScriptEditor2",
    "com.apple.Automator",
    "com.apple.shortcuts",
  ].map((name) => name.toLowerCase()),
);

const BLOCKED_PREFIXES = ["t3 code", "com.t3tools."];

/** The block list as agents read it in computer_status. */
export const BLOCKED_APPS_SUMMARY =
  "T3 Code, terminal apps (Terminal, iTerm, Ghostty, Warp and others), System Settings, Keychain Access, Passwords, Script Editor, Automator and Shortcuts. No setting unblocks them.";

export const BLOCKED_APP_MESSAGE =
  "This app is always blocked for computer use: T3 Code itself, terminal apps, and apps that grant macOS permissions, hold passwords or run scripts. Driving one could bypass this thread's approval mode. Do the task another way, or ask the user to do it.";

export function isBlockedComputerApp(name: string): boolean {
  const key = (
    name
      .trim()
      .split("/")
      .findLast((part) => part !== "") ?? ""
  )
    .replace(/\.app$/i, "")
    .trim()
    .toLowerCase();
  return BLOCKED_NAMES.has(key) || BLOCKED_PREFIXES.some((prefix) => key.startsWith(prefix));
}
