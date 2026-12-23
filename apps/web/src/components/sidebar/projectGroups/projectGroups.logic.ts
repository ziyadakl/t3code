/**
 * Fork (grouped layout): what the web sidebar adds to the shared grouping rules
 * in `client-runtime/state/sidebarProjectGroups.ts`: attention from local
 * visits, how a status reads, and the sidebar's list items.
 */
import {
  resolveThreadLastVisitedAt,
  type SidebarListItem,
  type SidebarTopStatusKind,
} from "../../Sidebar.logic";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import {
  SIDEBAR_PROJECT_GROUP_COUNT_ORDER,
  sidebarProjectGroupFoldKey,
  type SidebarGroupedActiveModel,
  type SidebarProjectGroupCountedStatus,
  type SidebarThreadAttention,
} from "@t3tools/client-runtime/state/sidebar-project-groups";
import { mSource, msg, type Msg } from "gt-react";
import type { MessageResolver } from "../../../i18n/messages";
import { parseTimestampDate } from "../../../timestampFormat";
import type { SidebarThreadSummary } from "../../../types";

export {
  buildSidebarGroupedActiveModel,
  sidebarProjectGroupFoldKey,
  sidebarProjectGroupToOpenOnDrop,
  toggleSidebarProjectGroupOpen,
} from "@t3tools/client-runtime/state/sidebar-project-groups";

type ThreadStatusInput = Parameters<typeof hasUnseenCompletion>[0];

/** Unread and woke, as the sidebar row's badge reads them, so the layout
    floats and counts what the badge shows. */
export function resolveSidebarThreadAttention(input: {
  readonly thread: ThreadStatusInput & {
    readonly settledOverride?: SidebarThreadSummary["settledOverride"] | undefined;
  };
  readonly localLastVisitedAt: string | undefined;
  readonly wokeAt: string | null;
}): SidebarThreadAttention {
  const lastVisitedAt = resolveThreadLastVisitedAt(
    input.thread.lastVisitedAt,
    input.localLastVisitedAt,
  );
  // An unparseable visit counts as never-visited, so corrupt local data
  // cannot eat the wake signal.
  const lastVisitedDate = lastVisitedAt === undefined ? null : parseTimestampDate(lastVisitedAt);
  const wokeAtDate = input.wokeAt === null ? null : parseTimestampDate(input.wokeAt);
  return {
    // Same semantics as the legacy sidebar (never-visited counts as read).
    isUnread: hasUnseenCompletion({ ...input.thread, lastVisitedAt }),
    isWoke:
      wokeAtDate !== null &&
      (lastVisitedDate === null || lastVisitedDate < wokeAtDate) &&
      input.thread.settledOverride !== "settled",
  };
}

export type SidebarTopStatusIcon =
  | "working"
  | "waiting"
  | "approval"
  | "input"
  | "request"
  | "failed"
  | "woke"
  | "done";

/**
 * One table for how each top status reads in a group header's counts. Hues match the row's
 * badge and the mobile Live Activity/widgets.
 */
const SIDEBAR_TOP_STATUS_DISPLAY = {
  approval: {
    label: msg({ context: "thread status" })`Approval`,
    icon: "approval",
    className: "text-warning-foreground",
  },
  input: {
    label: msg({ context: "thread status" })`Input`,
    icon: "input",
    className: "text-indigo-600 dark:text-indigo-300",
  },
  // A guest is waiting on the owner.
  request: {
    label: msg({ context: "thread status" })`Request`,
    icon: "request",
    className: "text-guest-foreground",
  },
  failed: {
    label: msg({ context: "thread status" })`Failed`,
    icon: "failed",
    className: "text-error-foreground",
  },
  limited: {
    label: msg({ context: "thread status" })`Limited`,
    icon: "failed",
    className: "text-warning-foreground",
  },
  woke: {
    label: msg({ context: "thread status" })`Woke`,
    icon: "woke",
    className: "text-warning-foreground",
  },
  done: {
    label: msg({ context: "thread status" })`Done`,
    icon: "done",
    className: "text-success-foreground",
  },
  // Waiting is calm background presence (post-settle background roster), not
  // active progress, so the label keeps full strength.
  waiting: {
    label: msg({ context: "thread status" })`Waiting`,
    icon: "waiting",
    className: "text-muted-foreground",
  },
  // No shimmer: a label that animates forever is noise in a sidebar full of
  // them (and repaints every vsync on high-refresh displays).
  working: {
    label: msg({ context: "thread status" })`Working`,
    icon: "working",
    className: "text-info-foreground",
  },
} as const satisfies Record<
  SidebarTopStatusKind,
  {
    readonly label: string | Msg;
    readonly icon: SidebarTopStatusIcon | null;
    readonly className: string;
  }
>;

export type SidebarCountedStatus = SidebarProjectGroupCountedStatus;

/** The per-status counts a group header shows: only while folded, since an
    open group's rows carry their own badges. */
export function resolveSidebarProjectGroupCounts(
  statusCounts: Readonly<Partial<Record<SidebarTopStatusKind, number>>>,
  options: { readonly open: boolean },
  resolve: MessageResolver = mSource,
): Array<{
  readonly status: SidebarCountedStatus;
  readonly count: number;
  readonly label: string;
  readonly className: string;
}> {
  if (options.open) return [];
  return SIDEBAR_PROJECT_GROUP_COUNT_ORDER.flatMap((status) => {
    const count = statusCounts[status] ?? 0;
    const { label, className } = SIDEBAR_TOP_STATUS_DISPLAY[status];
    return count > 0 ? [{ status, count, label: resolve(label), className }] : [];
  });
}

/**
 * The active section's rows in the grouped layout: "Needs you" and its rows,
 * then each group's header with its one-line rows when open. A folded group
 * keeps the open thread visible. `visibleThreads` is the rendered order.
 */
export function buildSidebarGroupedActiveRows<TThread>(input: {
  readonly model: SidebarGroupedActiveModel<TThread>;
  readonly openFoldKeys: readonly string[];
  readonly routeThreadKey: string | null;
  readonly threadKey: (thread: TThread) => string;
}): { readonly items: SidebarListItem[]; readonly visibleThreads: TThread[] } {
  const items: SidebarListItem[] = [{ kind: "marker", marker: "needs-you-header" }];
  const visibleThreads: TThread[] = [];
  for (const thread of input.model.floating) {
    items.push({ kind: "thread", key: input.threadKey(thread), section: "active" });
    visibleThreads.push(thread);
  }
  const openFoldKeys = new Set(input.openFoldKeys);
  for (const group of input.model.groups) {
    const foldKey = sidebarProjectGroupFoldKey(group.projectKey);
    const open = openFoldKeys.has(foldKey);
    items.push({
      kind: "marker",
      marker: "project-group",
      foldKey,
      open,
      projectKey: group.projectKey,
      displayName: group.displayName,
      statusCounts: group.statusCounts,
    });
    for (const thread of group.threads) {
      const key = input.threadKey(thread);
      if (!open && key !== input.routeThreadKey) continue;
      items.push({ kind: "thread", key, section: "active" });
      visibleThreads.push(thread);
    }
  }
  return { items, visibleThreads };
}
