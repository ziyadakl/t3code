import { msg } from "gt-react";
import type { SettingsSearchItem } from "../../settings/settingsSearch";

/** Search entries for the project-group rows; `settingsSearch.ts` spreads them into its list. */
export const PROJECT_GROUPS_SETTINGS_SEARCH_ITEMS = [
  {
    id: "sidebar-project-groups",
    title: msg("Group threads by project"),
    to: "/settings/general",
    searchTerms: [msg("fold collapse threads project headers groups sidebar flat list layout")],
  },
  {
    id: "sidebar-float-to-top",
    title: msg("Float to the top"),
    to: "/settings/general",
    searchTerms: [
      msg("needs you statuses done input approval failed woke limited waiting sidebar groups"),
    ],
    requiresSidebarProjectGroups: true,
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;
