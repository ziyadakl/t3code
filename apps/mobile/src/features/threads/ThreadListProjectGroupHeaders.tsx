/** Fork (sidebar project groups): the "Needs you" label and each project group's header. */
import type { HomeProjectScope } from "@t3tools/client-runtime/state/home-project-scopes";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import {
  SIDEBAR_PROJECT_GROUP_COUNT_ORDER,
  type SidebarProjectGroupCountedStatus,
} from "@t3tools/client-runtime/state/sidebar-project-groups";
import type {
  ThreadListProjectGroupHeaderRow,
  ThreadListProjectGroupRow,
} from "@t3tools/client-runtime/state/thread-list-project-groups";
import { msg, T, useGT, useMessages, type Msg } from "gt-react-native";
import { memo } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { cn } from "../../lib/cn";

type Pane = "screen" | "sidebar";

// Labels and colors match the thread rows' badges.
const COUNT_DISPLAY: Record<
  SidebarProjectGroupCountedStatus,
  { readonly label: string | Msg; readonly className: string }
> = {
  approval: {
    label: msg({ context: "thread status, waiting for approval" })`Approval`,
    className: "text-warning-foreground",
  },
  input: {
    label: msg({ context: "thread status, waiting for user input" })`Input`,
    className: "text-adaptive-indigo-600-300",
  },
  failed: {
    label: msg({ context: "thread status" })`Failed`,
    className: "text-danger-foreground",
  },
  limited: {
    label: msg({ context: "thread status, usage limit reached" })`Limited`,
    className: "text-warning-foreground",
  },
  woke: {
    label: msg({ context: "thread came back from snooze" })`Woke`,
    className: "text-adaptive-sky-600-400",
  },
  done: {
    label: msg({ context: "thread status, turn finished" })`Done`,
    className: "text-adaptive-emerald-700-300",
  },
  waiting: {
    label: msg({ context: "thread status" })`Waiting`,
    className: "text-foreground-muted",
  },
};

const NeedsYouHeader = memo(function NeedsYouHeader(props: {
  readonly empty: boolean;
  readonly pane: Pane;
}) {
  const sidebarPane = props.pane === "sidebar";
  const mutedText = sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted";
  return (
    <View className={cn("pt-1", sidebarPane ? "px-3" : "px-5")}>
      <View className="min-h-8 flex-row items-center gap-2.5" accessibilityRole="header">
        <Text className={cn("text-xs font-t3-medium", mutedText)}>
          <T>Needs you</T>
        </Text>
        <View className={cn("h-px flex-1", sidebarPane ? "bg-drawer-border" : "bg-border")} />
      </View>
      {props.empty ? (
        <Text className={cn("pb-1.5 text-sm", mutedText)}>
          <T>Nothing is waiting on you.</T>
        </Text>
      ) : null}
    </View>
  );
});

const ProjectGroupHeader = memo(function ProjectGroupHeader(props: {
  readonly row: ThreadListProjectGroupRow;
  /** Undefined for the "No project" group, which shows a folder instead. */
  readonly scope: HomeProjectScope | undefined;
  readonly pane: Pane;
  readonly onToggle: (foldKey: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { row, scope } = props;
  const sidebarPane = props.pane === "sidebar";
  const mutedTint = sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted";
  const title = scope?.title ?? gt`No project`;
  // An open group's rows carry their own badges.
  const counts = row.expanded
    ? []
    : SIDEBAR_PROJECT_GROUP_COUNT_ORDER.flatMap((status) => {
        const count = row.statusCounts[status] ?? 0;
        const { label, className } = COUNT_DISPLAY[status];
        return count > 0 ? [{ status, className, text: `${count} ${m(label)}` }] : [];
      });
  return (
    <Pressable
      accessibilityLabel={[title, ...counts.map((count) => count.text)].join(", ")}
      accessibilityRole="button"
      accessibilityState={{ expanded: row.expanded }}
      className={cn("min-h-11 flex-row items-center gap-2", sidebarPane ? "px-3" : "px-5")}
      onPress={() => props.onToggle(row.foldKey)}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      {scope ? (
        <ProjectFavicon
          environmentId={scope.representative.environmentId}
          faviconPath={scope.representative.faviconPath}
          projectIcon={scope.representative.projectIcon}
          size={20}
          projectTitle={scope.representative.title}
          workspaceRoot={scope.representative.workspaceRoot}
          fallbackProjects={groupIconFallbacks(scope.projects, scope.representative)}
        />
      ) : (
        <SymbolView name="folder" size={18} tintColorClassName={mutedTint} type="monochrome" />
      )}
      <Text
        className={cn(
          "min-w-0 flex-1 text-base font-t3-medium",
          sidebarPane ? "text-drawer-foreground" : "text-foreground",
        )}
        numberOfLines={1}
      >
        {title}
      </Text>
      {counts.map((count) => (
        <Text
          key={count.status}
          className={cn("shrink-0 text-xs font-t3-medium tabular-nums", count.className)}
        >
          {count.text}
        </Text>
      ))}
      <SymbolView
        name="chevron.down"
        size={12}
        tintColorClassName={mutedTint}
        type="monochrome"
        style={{ transform: [{ rotate: row.expanded ? "0deg" : "-90deg" }] }}
      />
    </Pressable>
  );
});

export function renderThreadListProjectGroupHeader(input: {
  readonly row: ThreadListProjectGroupHeaderRow;
  readonly scopeByKey: ReadonlyMap<string, HomeProjectScope>;
  readonly pane: Pane;
  readonly onToggle: (foldKey: string) => void;
}) {
  const { row, pane } = input;
  if (row.type === "list-needs-you") return <NeedsYouHeader empty={row.empty} pane={pane} />;
  return (
    <ProjectGroupHeader
      row={row}
      scope={row.projectKey === null ? undefined : input.scopeByKey.get(row.projectKey)}
      pane={pane}
      onToggle={input.onToggle}
    />
  );
}
