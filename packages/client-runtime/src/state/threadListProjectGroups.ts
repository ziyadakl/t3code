/**
 * Fork (sidebar project groups): places "Needs you" and the project group
 * headers in a mobile thread list. The rules are `sidebarProjectGroups.ts`.
 */
import type { EnvironmentThreadShell } from "./models.ts";
import {
  buildSidebarGroupedActiveModel,
  sidebarProjectGroupFoldKey,
  type SidebarProjectGroupStatus,
} from "./sidebarProjectGroups.ts";
import { resolveThreadListWokeAt } from "./threadList.ts";
import { hasUnseenCompletion } from "./threadStatus.ts";

export interface ThreadListNeedsYouRow {
  readonly type: "list-needs-you";
  readonly key: "list-needs-you";
  readonly empty: boolean;
}

export interface ThreadListProjectGroupRow {
  readonly type: "list-project-group";
  readonly key: string;
  readonly foldKey: string;
  /** Null for the "No project" group. */
  readonly projectKey: string | null;
  readonly expanded: boolean;
  readonly statusCounts: Readonly<Partial<Record<SidebarProjectGroupStatus, number>>>;
}

export type ThreadListProjectGroupHeaderRow = ThreadListNeedsYouRow | ThreadListProjectGroupRow;

/** The active section, grouped: its rows in order, and the headers between them. */
export interface ThreadListGroupedActive {
  readonly floating: ReadonlyArray<EnvironmentThreadShell>;
  /** The rows under the headers. A folded group lists only the open thread. */
  readonly grouped: ReadonlyArray<EnvironmentThreadShell>;
  /** `index` counts the section's thread rows above the header. */
  readonly headers: ReadonlyArray<{
    readonly index: number;
    readonly row: ThreadListProjectGroupHeaderRow;
  }>;
}

export interface ThreadListProjectGroups {
  readonly projects: Parameters<typeof buildSidebarGroupedActiveModel>[0]["projects"];
  readonly floatStatuses: ReadonlySet<SidebarProjectGroupStatus>;
  /** A group not listed is folded, so new projects start folded. */
  readonly openFoldKeys: ReadonlySet<string>;
}

export function groupActiveThreads(
  input: ThreadListProjectGroups & {
    readonly activeThreads: ReadonlyArray<EnvironmentThreadShell>;
    readonly observedReturnAt: ((thread: EnvironmentThreadShell) => number | undefined) | undefined;
    readonly selectedThreadKey: string | null;
    readonly now: string;
  },
): ThreadListGroupedActive {
  const { floating, groups } = buildSidebarGroupedActiveModel({
    activeThreads: input.activeThreads,
    projects: input.projects,
    floatStatuses: input.floatStatuses,
    resolveAttention: (thread: EnvironmentThreadShell) => ({
      isUnread: hasUnseenCompletion(thread),
      isWoke: resolveThreadListWokeAt(thread, { now: input.now }) !== null,
    }),
    ...(input.observedReturnAt === undefined ? {} : { observedReturnAt: input.observedReturnAt }),
  });
  const grouped: EnvironmentThreadShell[] = [];
  const headers: Array<ThreadListGroupedActive["headers"][number]> = [
    {
      index: 0,
      row: { type: "list-needs-you", key: "list-needs-you", empty: floating.length === 0 },
    },
  ];
  for (const group of groups) {
    const foldKey = sidebarProjectGroupFoldKey(group.projectKey);
    const expanded = input.openFoldKeys.has(foldKey);
    headers.push({
      index: floating.length + grouped.length,
      row: {
        type: "list-project-group",
        key: `list-project-group:${foldKey}`,
        foldKey,
        projectKey: group.projectKey,
        expanded,
        statusCounts: group.statusCounts,
      },
    });
    for (const thread of group.threads) {
      if (expanded || `${thread.environmentId}:${thread.id}` === input.selectedThreadKey) {
        grouped.push(thread);
      }
    }
  }
  return { floating, grouped, headers };
}

const SHELF_TYPES: ReadonlySet<string> = new Set([
  "list-working-shelf",
  "list-snoozed-shelf",
  "list-settled-shelf",
]);

/** `startIndex` counts the list's thread rows above the active section. */
export function insertProjectGroupHeaders<Row extends { readonly type: string }>(
  rows: ReadonlyArray<Row>,
  headers: ThreadListGroupedActive["headers"],
  startIndex: number,
): Array<Row | ThreadListProjectGroupHeaderRow> {
  // With no thread and no group there is nothing to label, so the list keeps its own empty state.
  const labels = headers.some(({ row }) => row.type === "list-project-group");
  if (!labels && !rows.some((row) => row.type === "list-thread" || SHELF_TYPES.has(row.type))) {
    return [...rows];
  }
  const out: Array<Row | ThreadListProjectGroupHeaderRow> = [];
  let threadIndex = 0;
  let next = 0;
  const insertThrough = (index: number) => {
    for (; next < headers.length && startIndex + headers[next]!.index <= index; next += 1) {
      const above = out.at(-1);
      if (above !== undefined && "showTrailingDivider" in above) {
        out[out.length - 1] = { ...(above as Row), showTrailingDivider: false };
      }
      out.push(headers[next]!.row);
    }
  };
  for (const row of rows) {
    if (row.type === "list-thread") {
      insertThrough(threadIndex);
      threadIndex += 1;
    } else if (SHELF_TYPES.has(row.type)) {
      insertThrough(Number.POSITIVE_INFINITY);
    }
    out.push(row);
  }
  insertThrough(Number.POSITIVE_INFINITY);
  return out;
}

export function projectGroupHeadersEqual(
  previous: ThreadListProjectGroupHeaderRow | { readonly type: string },
  row: ThreadListProjectGroupHeaderRow,
): boolean {
  if (row.type === "list-needs-you") {
    return (
      previous.type === "list-needs-you" && (previous as ThreadListNeedsYouRow).empty === row.empty
    );
  }
  if (previous.type !== "list-project-group") return false;
  const { foldKey, expanded, statusCounts } = previous as ThreadListProjectGroupRow;
  const counts = Object.entries(row.statusCounts);
  return (
    foldKey === row.foldKey &&
    expanded === row.expanded &&
    Object.keys(statusCounts).length === counts.length &&
    counts.every(([status, count]) => statusCounts[status as SidebarProjectGroupStatus] === count)
  );
}
