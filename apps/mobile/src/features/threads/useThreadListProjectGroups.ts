/** Fork (sidebar project groups): the grouped layout's settings and fold state on this device. */
import { useAtomValue } from "@effect/atom-react";
import type { HomeProjectScope } from "@t3tools/client-runtime/state/home-project-scopes";
import { toggleSidebarProjectGroupOpen } from "@t3tools/client-runtime/state/sidebar-project-groups";
import type { ThreadListProjectGroups } from "@t3tools/client-runtime/state/thread-list-project-groups";
import {
  DEFAULT_CLIENT_SETTINGS,
  resolveSidebarFloatToTopStatusSet,
  type SidebarFloatToTopStatus,
} from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMemo } from "react";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

export function useProjectGroupsPreferences() {
  const result = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const loaded = AsyncResult.isSuccess(result);
  const preferences = loaded ? result.value : null;
  return {
    // On while loading too, so a launch does not show the flat list first.
    enabled: preferences?.sidebarProjectGroupsEnabled !== false,
    // Upstream's boring sidebar has its own folders, which take precedence as on web.
    suppressed: preferences?.boringSidebarEnabled === true,
    floatToTop:
      preferences?.sidebarFloatToTopStatuses ?? DEFAULT_CLIENT_SETTINGS.sidebarFloatToTopStatuses,
    openFoldKeys: preferences?.threadListOpenProjectGroups ?? null,
    setEnabled: (sidebarProjectGroupsEnabled: boolean) =>
      void savePreferences({ sidebarProjectGroupsEnabled }),
    setFloatToTop: (status: SidebarFloatToTopStatus, floats: boolean) =>
      void savePreferences({
        transform: (current) => ({
          sidebarFloatToTopStatuses: {
            ...(current.sidebarFloatToTopStatuses ??
              DEFAULT_CLIENT_SETTINGS.sidebarFloatToTopStatuses),
            [status]: floats,
          },
        }),
      }),
    toggleOpen: (foldKey: string) => {
      if (!loaded) return;
      void savePreferences({
        transform: (current) => {
          const open = current.threadListOpenProjectGroups ?? [];
          // A machine filter hides other machines' projects, so a key without one stays.
          return {
            threadListOpenProjectGroups: toggleSidebarProjectGroupOpen(open, foldKey, open),
          };
        },
      });
    },
  };
}

export function useThreadListProjectGroups(projectScopes: ReadonlyArray<HomeProjectScope>) {
  const { enabled, suppressed, floatToTop, openFoldKeys, toggleOpen } =
    useProjectGroupsPreferences();
  const active = enabled && !suppressed;
  const projectGroups = useMemo(
    (): ThreadListProjectGroups | null =>
      active
        ? {
            projects: projectScopes.map((scope) => ({
              projectKey: scope.key,
              displayName: scope.title,
              memberProjectRefs: scope.projectRefs,
            })),
            floatStatuses: resolveSidebarFloatToTopStatusSet(floatToTop),
            openFoldKeys: new Set(openFoldKeys ?? []),
          }
        : null,
    [active, projectScopes, floatToTop, openFoldKeys],
  );
  const scopeByKey = useMemo(
    () => new Map(projectScopes.map((scope) => [scope.key, scope] as const)),
    [projectScopes],
  );
  return {
    projectGroups,
    projectGroupScopeByKey: scopeByKey,
    toggleProjectGroup: toggleOpen,
  };
}
