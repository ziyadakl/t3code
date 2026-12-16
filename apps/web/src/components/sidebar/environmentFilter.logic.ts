import {
  getProjectOrderKey,
  type ProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import {
  getThreadSortTimestamp,
  toSortableTimestamp,
} from "@t3tools/client-runtime/state/thread-sort";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SidebarProjectSortOrder } from "@t3tools/contracts/settings";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import { legacyProjectCwdPreferenceKey } from "../../uiStateStore";
import { orderItemsByPreferredIds } from "../Sidebar.logic";

// The machine the sidebar is actually filtered to. A filter on a machine that
// is no longer in the saved machine list, or when only one machine is known,
// means "all machines". The persisted choice is left alone, so it applies again
// if that machine comes back.
export function resolveSidebarEnvironmentFilter(
  selectedEnvironmentId: EnvironmentId | null,
  knownEnvironmentIds: ReadonlyArray<EnvironmentId>,
): EnvironmentId | null {
  if (
    selectedEnvironmentId === null ||
    knownEnvironmentIds.length < 2 ||
    !knownEnvironmentIds.includes(selectedEnvironmentId)
  ) {
    return null;
  }
  return selectedEnvironmentId;
}

// Returns `items` itself when unfiltered so memoized consumers stay stable.
// `keep` lets an item on another machine through, e.g. the thread that is open.
export function filterToEnvironment<T extends { readonly environmentId: EnvironmentId }>(
  items: ReadonlyArray<T>,
  environmentId: EnvironmentId | null,
  keep?: (item: T) => boolean,
): ReadonlyArray<T> {
  if (environmentId === null) {
    return items;
  }
  return items.filter((item) => item.environmentId === environmentId || keep?.(item) === true);
}

// Search asks only connected servers: a query to one still connecting never
// settles, so a filtered machine that is offline searches nothing.
export function sidebarSearchEnvironmentIds(
  connectedEnvironmentIds: ReadonlyArray<EnvironmentId>,
  environmentFilterId: EnvironmentId | null,
): ReadonlyArray<EnvironmentId> {
  if (environmentFilterId === null) {
    return connectedEnvironmentIds;
  }
  return connectedEnvironmentIds.filter((id) => id === environmentFilterId);
}

// Whether a draft session gets a sidebar row under the project scope and
// machine filter. The open draft stays visible on any machine, like the open
// thread, so the filter never hides what the user is looking at.
export function isDraftSessionInSidebarScope(
  session: { readonly environmentId: EnvironmentId; readonly projectId: string },
  scope: {
    readonly scopedProjectKeys: ReadonlySet<string> | null;
    readonly environmentFilterId: EnvironmentId | null;
    readonly isRouteDraft: boolean;
  },
): boolean {
  if (
    scope.scopedProjectKeys !== null &&
    !scope.scopedProjectKeys.has(`${session.environmentId}:${session.projectId}`)
  ) {
    return false;
  }
  return (
    scope.environmentFilterId === null ||
    scope.isRouteDraft ||
    session.environmentId === scope.environmentFilterId
  );
}

// Label of the project scope trigger. A saved project scope that the machine
// filter hides is kept, not cleared, so the label says it is paused rather
// than reading like "All projects".
export function sidebarProjectScopeTriggerLabel(
  input: {
    readonly projectScopeKey: string | null;
    readonly scopedProjectName: string | null;
    readonly savedProjectName: string | null;
    readonly environmentFilterLabel: string | null;
  },
  resolve: MessageResolver = mSource,
): string {
  if (input.scopedProjectName !== null) {
    return resolve(msg`Filter threads by project: ${{ project: input.scopedProjectName }}`);
  }
  if (input.projectScopeKey !== null && input.environmentFilterLabel !== null) {
    return input.savedProjectName === null
      ? resolve(
          msg`Project filter paused: the saved project is not on ${{ machine: input.environmentFilterLabel }}`,
        )
      : resolve(
          msg`Project filter paused: ${{ project: input.savedProjectName }} is not on ${{ machine: input.environmentFilterLabel }}`,
        );
  }
  return resolve(msg("Filter threads by project"));
}

/**
 * One machine's project groups: a copy of Upstream's `hooks/useSidebarProjectGroups.ts`, its
 * rank sort (`projectSortRanksAtomFamily`, `sortLogicalProjectsByRanks`) redone on plain
 * timestamps, which gives the same order. A sync should diff this against it.
 */
export function buildEnvironmentProjectGroups(input: {
  /** Already narrowed to the machine. */
  readonly projects: ReadonlyArray<EnvironmentProject>;
  /** Already narrowed to the machine. */
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projectOrder: ReadonlyArray<string>;
  readonly sortOrder: SidebarProjectSortOrder;
  readonly groupingSettings: ProjectGroupingSettings;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly environmentLabelById: ReadonlyMap<EnvironmentId, string>;
  readonly delegatedUnderParent: ReadonlySet<string>;
}) {
  const { projects, sortOrder } = input;
  const groups = buildSidebarProjectSnapshots({
    projects:
      sortOrder === "manual"
        ? orderItemsByPreferredIds({
            items: projects,
            preferredIds: input.projectOrder,
            getId: getProjectOrderKey,
            getPreferenceIds: (project) => [
              getProjectOrderKey(project),
              legacyProjectCwdPreferenceKey(project.workspaceRoot),
            ],
          })
        : projects,
    groupScratchProjects: true,
    settings: input.groupingSettings,
    primaryEnvironmentId: input.primaryEnvironmentId,
    resolveEnvironmentLabel: (environmentId) =>
      input.environmentLabelById.get(environmentId) ?? null,
  });
  if (sortOrder === "manual") return groups;

  const fallbackByKey = new Map<string, number>();
  for (const project of projects) {
    fallbackByKey.set(
      `${project.environmentId}\0${project.id}`,
      (sortOrder === "created_at"
        ? toSortableTimestamp(project.createdAt)
        : toSortableTimestamp(project.updatedAt ?? project.createdAt)) ?? Number.NEGATIVE_INFINITY,
    );
  }
  const newestThreadByKey = new Map<string, number>();
  const visibleThreads = filterVisibleThreadListThreads(input.threads, {
    delegatedUnderParent: input.delegatedUnderParent,
  });
  for (const thread of visibleThreads) {
    if (thread.archivedAt !== null) continue;
    const key = `${thread.environmentId}\0${thread.projectId}`;
    if (!fallbackByKey.has(key)) continue;
    const timestamp = getThreadSortTimestamp(thread, sortOrder);
    const existing = newestThreadByKey.get(key);
    if (existing === undefined || timestamp > existing) newestThreadByKey.set(key, timestamp);
  }
  const compareDescending = (left: number, right: number) =>
    left === right ? 0 : left > right ? -1 : 1;
  return groups
    .map((group) => {
      let newestThread: number | null = null;
      for (const ref of group.memberProjectRefs) {
        const timestamp = newestThreadByKey.get(`${ref.environmentId}\0${ref.projectId}`);
        if (timestamp !== undefined) {
          newestThread = newestThread === null ? timestamp : Math.max(newestThread, timestamp);
        }
      }
      const rank =
        newestThread ??
        fallbackByKey.get(`${group.environmentId}\0${group.id}`) ??
        Number.NEGATIVE_INFINITY;
      return { group, rank };
    })
    .toSorted(
      (left, right) =>
        compareDescending(left.rank, right.rank) ||
        left.group.title.localeCompare(right.group.title) ||
        left.group.projectKey.localeCompare(right.group.projectKey),
    )
    .map(({ group }) => group);
}
