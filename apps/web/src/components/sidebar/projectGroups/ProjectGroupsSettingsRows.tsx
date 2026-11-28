/**
 * Fork (grouped layout): the "Group threads by project" and "Float to the top"
 * rows of Settings → General, with their "Restore defaults" pieces.
 */
import {
  DEFAULT_UNIFIED_SETTINGS,
  type SidebarFloatToTopStatus,
} from "@t3tools/contracts/settings";
import * as Equal from "effect/Equal";
import { msg, useGT, useMessages } from "gt-react";

import { Switch } from "../../ui/switch";
import { SettingResetButton, SettingsRow } from "../../settings/settingsLayout";
import { m, type MessageResolver } from "../../../i18n/messages";
import { useSearchableSetting } from "../../settings/settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "../../settings/useScopedSettings";

const SIDEBAR_FLOAT_TO_TOP_STATUS_OPTIONS: ReadonlyArray<{
  readonly status: SidebarFloatToTopStatus;
  readonly label: string;
  readonly ariaLabel: string;
}> = [
  {
    status: "done",
    label: msg("Done", { $context: "thread status" }),
    ariaLabel: msg("Float Done threads to the top"),
  },
  {
    status: "input",
    label: msg("Needs input", { $context: "thread status" }),
    ariaLabel: msg("Float Needs input threads to the top"),
  },
  {
    status: "approval",
    label: msg("Needs approval", { $context: "thread status" }),
    ariaLabel: msg("Float Needs approval threads to the top"),
  },
  {
    status: "failed",
    label: msg("Failed", { $context: "thread status" }),
    ariaLabel: msg("Float Failed threads to the top"),
  },
  {
    status: "woke",
    label: msg("Woke", { $context: "thread status" }),
    ariaLabel: msg("Float Woke threads to the top"),
  },
  {
    status: "limited",
    label: msg("Limited", { $context: "thread status" }),
    ariaLabel: msg("Float Limited threads to the top"),
  },
  {
    status: "waiting",
    label: msg("Waiting", { $context: "thread status" }),
    ariaLabel: msg("Float Waiting threads to the top"),
  },
];

/** The "Restore defaults" labels for the project-group settings that differ from their defaults. */
export function projectGroupsChangedLabels(
  settings: {
    readonly sidebarProjectGroupsEnabled: boolean;
    readonly sidebarFloatToTopStatuses: unknown;
  },
  resolve: MessageResolver = m,
): string[] {
  return [
    ...(settings.sidebarProjectGroupsEnabled !==
    DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupsEnabled
      ? [resolve(msg("Group threads by project"))]
      : []),
    ...(!Equal.equals(
      settings.sidebarFloatToTopStatuses,
      DEFAULT_UNIFIED_SETTINGS.sidebarFloatToTopStatuses,
    )
      ? [resolve(msg("Float to the top"))]
      : []),
  ];
}

/** What "Restore defaults" writes for the project-group settings. */
export const PROJECT_GROUPS_RESTORE_DEFAULTS = {
  sidebarProjectGroupsEnabled: DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupsEnabled,
  sidebarFloatToTopStatuses: DEFAULT_UNIFIED_SETTINGS.sidebarFloatToTopStatuses,
};

export function ProjectGroupsSettingsRows() {
  const gt = useGT();
  const messages = useMessages();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <>
      <SettingsRow
        {...searchableSetting("sidebar-project-groups")}
        description={gt(
          "Fold active threads under one header per project. Turn off for a flat list.",
        )}
        resetAction={
          settings.sidebarProjectGroupsEnabled !==
          DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupsEnabled ? (
            <SettingResetButton
              ariaLabel={gt("Reset project groups to default")}
              onClick={() =>
                updateSettings({
                  sidebarProjectGroupsEnabled: DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupsEnabled,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.sidebarProjectGroupsEnabled}
            onCheckedChange={(checked) =>
              updateSettings({ sidebarProjectGroupsEnabled: Boolean(checked) })
            }
            aria-label={gt("Group threads by project")}
          />
        }
      />

      {settings.sidebarProjectGroupsEnabled ? (
        <SettingsRow
          {...searchableSetting("sidebar-float-to-top")}
          description={gt(
            "Threads with these statuses sit above the project groups until the status clears.",
          )}
          resetAction={
            !Equal.equals(
              settings.sidebarFloatToTopStatuses,
              DEFAULT_UNIFIED_SETTINGS.sidebarFloatToTopStatuses,
            ) ? (
              <SettingResetButton
                ariaLabel={gt("Reset float to the top to default")}
                onClick={() =>
                  updateSettings({
                    sidebarFloatToTopStatuses: DEFAULT_UNIFIED_SETTINGS.sidebarFloatToTopStatuses,
                  })
                }
              />
            ) : null
          }
        >
          <div className="mt-3 grid max-w-2xl gap-x-6 gap-y-2 pb-3.5 sm:grid-cols-2">
            {SIDEBAR_FLOAT_TO_TOP_STATUS_OPTIONS.map(({ status, label, ariaLabel }) => (
              <label key={status} className="flex items-center justify-between gap-3">
                <span className="text-sm">{messages(label)}</span>
                <Switch
                  checked={settings.sidebarFloatToTopStatuses[status]}
                  onCheckedChange={(checked) =>
                    updateSettings({
                      sidebarFloatToTopStatuses: {
                        ...settings.sidebarFloatToTopStatuses,
                        [status]: Boolean(checked),
                      },
                    })
                  }
                  aria-label={messages(ariaLabel)}
                />
              </label>
            ))}
          </div>
        </SettingsRow>
      ) : null}
    </>
  );
}
