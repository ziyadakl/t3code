/** Fork (sidebar project groups): "Group threads by project" and "Float to the top". */
import type { SidebarFloatToTopStatus } from "@t3tools/contracts/settings";
import { msg, T, useGT, useMessages, type Msg } from "gt-react-native";
import type { ComponentProps } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useProjectGroupsPreferences } from "../threads/useThreadListProjectGroups";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

const FLOAT_OPTIONS: ReadonlyArray<{
  readonly status: SidebarFloatToTopStatus;
  readonly icon: ComponentProps<typeof SettingsSwitchRow>["icon"];
  readonly label: string | Msg;
}> = [
  {
    status: "done",
    icon: "checkmark.circle.fill",
    label: msg({ context: "thread status, turn finished" })`Done`,
  },
  {
    status: "input",
    icon: "questionmark.circle.fill",
    label: msg({ context: "thread status" })`Needs input`,
  },
  {
    status: "approval",
    icon: "exclamationmark.shield.fill",
    label: msg({ context: "thread status" })`Needs approval`,
  },
  {
    status: "failed",
    icon: "exclamationmark.circle.fill",
    label: msg({ context: "thread status" })`Failed`,
  },
  {
    status: "woke",
    icon: "alarm.fill",
    label: msg({ context: "thread came back from snooze" })`Woke`,
  },
  {
    status: "limited",
    icon: "exclamationmark.triangle",
    label: msg({ context: "thread status, usage limit reached" })`Limited`,
  },
  {
    status: "waiting",
    icon: "clock",
    label: msg({ context: "thread status" })`Waiting`,
  },
];

export function ProjectGroupsSettings() {
  const gt = useGT();
  const m = useMessages();
  const { enabled, floatToTop, setEnabled, setFloatToTop } = useProjectGroupsPreferences();
  return (
    <>
      <View className="gap-3">
        <SettingsSection title={gt`Project groups`}>
          <SettingsSwitchRow
            icon="folder"
            label={gt`Group threads by project`}
            value={enabled}
            onValueChange={setEnabled}
          />
        </SettingsSection>
        <Text className="px-2 text-sm text-foreground-muted">
          <T>Fold active threads under one header per project. Turn off for a flat list.</T>
        </Text>
      </View>
      {enabled ? (
        <View className="gap-3">
          <SettingsSection title={gt`Float to the top`}>
            {FLOAT_OPTIONS.map(({ status, icon, label }) => (
              <SettingsSwitchRow
                key={status}
                icon={icon}
                label={m(label)}
                value={floatToTop[status]}
                onValueChange={(floats) => setFloatToTop(status, floats)}
              />
            ))}
          </SettingsSection>
          <Text className="px-2 text-sm text-foreground-muted">
            <T>Threads with these statuses sit above the project groups until the status clears.</T>
          </Text>
        </View>
      ) : null}
    </>
  );
}
