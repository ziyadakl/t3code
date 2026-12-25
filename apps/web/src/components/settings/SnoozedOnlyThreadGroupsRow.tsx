import { useGT } from "gt-react";

import { ScopedSwitch } from "./ScopedSwitch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

/** Fork: keeps Labs → Thread groups to the sidebar's Snoozed section. */
export function SnoozedOnlyThreadGroupsRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("thread-groups-snoozed-only")}
      settingKeys={["threadGroupsSnoozedOnly"]}
      description={gt`With Thread groups on, show groups only in Snoozed. Forks and agent-started threads no longer join by themselves. A thread that wakes up leaves its group until you snooze it again.`}
      control={
        <ScopedSwitch
          settingKeys={["threadGroupsSnoozedOnly"]}
          checked={settings.threadGroupsSnoozedOnly}
          onCheckedChange={(checked) =>
            updateSettings({ threadGroupsSnoozedOnly: Boolean(checked) })
          }
          aria-label={gt`Only in Snoozed`}
        />
      }
    />
  );
}
