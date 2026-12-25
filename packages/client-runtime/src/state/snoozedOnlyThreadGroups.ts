import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ServerSettings } from "@t3tools/contracts/settings";

import type { EnvironmentThreadShell } from "./models.ts";
import { effectiveSnoozed } from "./threadSettled.ts";

/** Which of a machine's threads show their group: none, all, or only the ones in Snoozed. */
export type ThreadGroupsMode = boolean | "snoozed";

export function threadGroupsMode(
  settings:
    | Pick<ServerSettings, "threadGroupsEnabled" | "threadGroupsSnoozedOnly">
    | null
    | undefined,
): ThreadGroupsMode {
  if (settings?.threadGroupsEnabled !== true) return false;
  return settings.threadGroupsSnoozedOnly === true ? "snoozed" : true;
}

/** Whether a thread, snoozed or not, shows its group and can change it. */
export function threadGroupsApply(mode: ThreadGroupsMode, snoozed: boolean): boolean {
  return mode === "snoozed" ? snoozed : mode;
}

/** A timer set before the computer slept fires late, so the wait for a wake is cut into minutes. */
const MAX_WAIT_MS = 60_000;

/**
 * `threads` with the group taken off each one outside Snoozed, and how long that holds: null
 * while no snooze can end. `ungroup` must return the same copy for the same thread.
 */
export function groupOnlySnoozedThreads(input: {
  readonly threads: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly present: (thread: OrchestrationV2ThreadShell) => EnvironmentThreadShell;
  readonly ungroup: (thread: OrchestrationV2ThreadShell) => OrchestrationV2ThreadShell;
}): {
  readonly threads: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly recheckInMs: number | null;
} {
  // oxlint-disable-next-line effecttsgo/global-date -- A snooze ends at a wall-clock time.
  const nowMs = Date.now();
  // oxlint-disable-next-line effecttsgo/global-date -- A snooze ends at a wall-clock time.
  const now = new Date(nowMs).toISOString();
  let recheckInMs: number | null = null;
  const threads = input.threads.map((thread) => {
    if (!thread.group) return thread;
    const shell = input.present(thread);
    if (!effectiveSnoozed(shell, { now })) return input.ungroup(thread);
    const wakesInMs = Date.parse(shell.snoozedUntil!) - nowMs;
    recheckInMs = Math.min(recheckInMs ?? MAX_WAIT_MS, wakesInMs);
    return thread;
  });
  return { threads, recheckInMs };
}
