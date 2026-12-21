import { describe, expect, it } from "vite-plus/test";

import { filterAvailableSettingsSearchItems, searchSettings } from "../../settings/settingsSearch";

describe("project groups settings search", () => {
  it("finds the sidebar project group settings", () => {
    expect(searchSettings("fold threads by project")[0]?.id).toBe("sidebar-project-groups");
    expect(searchSettings("float to the top")[0]?.id).toBe("sidebar-float-to-top");
    // Upstream's "Only when a thread needs you" title outranks this search-term match.
    expect(searchSettings("needs you").map((item) => item.id)).toContain("sidebar-float-to-top");
  });

  it("offers Float to the top only while project groups are on", () => {
    const itemIds = (sidebarProjectGroupsEnabled: boolean) =>
      searchSettings(
        "float to the top",
        filterAvailableSettingsSearchItems({
          hasCloudPublicConfig: false,
          hasEnvironment: false,
          hasProviderSettingsEnvironment: false,
          canManageLocalBackend: false,
          isWslSettingsRowVisible: false,
          hasThreadAutoSettlement: false,
          hasThreadAutoArchive: false,
          sidebarProjectGroupsEnabled,
        }),
      ).map((item) => item.id);

    expect(itemIds(false)).not.toContain("sidebar-float-to-top");
    expect(itemIds(true)).toContain("sidebar-float-to-top");
  });
});
