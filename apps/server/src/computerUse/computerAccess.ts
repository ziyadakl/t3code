import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { BLOCKED_APPS_SUMMARY } from "./blockedApps.ts";
import type { ComputerUse } from "./ComputerUse.ts";
import { ComputerUseError } from "./protocol.ts";

/** Whether the thread is in full access now. An unreadable thread is not. */
const isFullAccessThread = Effect.fn("computerAccess.isFullAccessThread")(function* (
  threadId: ThreadId,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const shell = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
  return shell?.runtimeMode === "full-access";
});

/**
 * Refuses a computer tool call unless the caller's thread is in full access now.
 * The session-creation gate is not enough: Codex, Antigravity and OpenCode switch
 * runtime mode in place, so a credential issued in full access outlives a lowered mode.
 * An unreadable thread is refused.
 */
export const requireFullAccessThread = Effect.fn("computerAccess.requireFullAccessThread")(
  function* (threadId: ThreadId) {
    if (!(yield* isFullAccessThread(threadId)))
      return yield* new ComputerUseError({ code: "requires_full_access" });
  },
);

const NEW_SESSION_MESSAGE =
  "This agent session started without the Mac app tools. T3 adds them only when a session starts with Agent computer access on and the thread in Full access. Once both are true, ask the user to start a new Full access thread, or to leave this one idle and then send a message (a few minutes for most agents, 30 for some; background work delays it). For most agents, Claude included, changing the thread's mode also starts a new session.";
const NO_APPS_ALLOWED_MESSAGE =
  "No app is allowed yet. Ask the user to enable Allow all computer apps, or to list apps in Allowed computer apps, in Settings → Devices → Computer use.";
const PERMISSIONS_UNKNOWN_MESSAGE =
  "T3's native helper did not answer, so macOS permissions could not be checked. Try computer_status again; if it keeps failing, tell the user.";

/**
 * What computer_status answers: whether this thread can use Mac apps and every reason it cannot,
 * each with the user's fix. Any thread may ask, so the app list goes only to one with access.
 */
export const describeComputerAccess = Effect.fn("computerAccess.describeComputerAccess")(function* (
  threadId: ThreadId,
  toolsGranted: boolean,
  status: Effect.Success<ComputerUse["Service"]["status"]>,
) {
  const fullAccess = yield* isFullAccessThread(threadId);
  const denied = [
    ...(status.enabled ? [] : [new ComputerUseError({ code: "disabled" }).message]),
    ...(fullAccess ? [] : [new ComputerUseError({ code: "requires_full_access" }).message]),
    ...(toolsGranted ? [] : [NEW_SESSION_MESSAGE]),
  ];
  const blocked = [
    ...(!status.allowAllApps && status.allowedApps.length === 0 ? [NO_APPS_ALLOWED_MESSAGE] : []),
    ...(status.accessibilityPermission === undefined ? [PERMISSIONS_UNKNOWN_MESSAGE] : []),
    ...(status.accessibilityPermission === false
      ? [
          `${new ComputerUseError({ code: "permissions", detail: { stage: "load", reason: "accessibility_permission" } }).message} If it already shows as on after a T3 update, they should remove T3 from that list and add it again.`,
        ]
      : []),
    ...(status.screenLocked
      ? [
          new ComputerUseError({
            code: "unavailable",
            detail: { stage: "app_lookup", reason: "screen_locked" },
          }).message,
        ]
      : []),
  ];
  // macOS 15 and earlier read apps without it, so it does not make computer use unavailable.
  const warnings =
    status.screenRecordingPermission === false
      ? [
          "macOS Screen & System Audio Recording permission is missing. Window images need it, and on macOS 26 and later so does reading more than an app's menu bar. Ask the user to grant it to the T3 host in System Settings → Privacy & Security.",
        ]
      : [];
  const problems = [...denied, ...blocked, ...warnings];
  return {
    available: denied.length === 0 && blocked.length === 0,
    ...(problems.length > 0 ? { problems } : {}),
    ...(denied.length === 0
      ? {
          allowAllApps: status.allowAllApps,
          allowedApps: status.allowedApps,
          screenCaptureEnabled: status.screenCaptureEnabled,
        }
      : {}),
    alwaysBlockedApps: BLOCKED_APPS_SUMMARY,
  };
});
