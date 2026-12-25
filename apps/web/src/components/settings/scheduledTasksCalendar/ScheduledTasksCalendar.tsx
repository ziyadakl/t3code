// Owner 2026-12-20: "can we start at b and zoom into c?" The page opens on the month overview;
// picking a day zooms into the week grid on that week (drag to reschedule lives there), and
// "Back to overview" zooms out, like Apple Calendar's month to week.
import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask, ScheduledTaskSchedule } from "@t3tools/contracts/scheduledTask";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { readEnvironmentScope } from "~/state/session";

import { environmentIdsKey } from "../../../state/environmentAtomList";
import { useProjects } from "../../../state/entities";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { scheduledTaskCreatePermissionsAtom, scheduledTasksListAtom } from "../scheduledTasksAtoms";
import { matchesScheduledTaskScope, quickEditUpsertInput } from "../scheduledTasksSettings.logic";
import { useSettingsScope } from "../SettingsScopeContext";
import { settingsScopeEnvironmentLabel } from "../settingsScopeAxis";
import {
  type CalendarQuickEdit,
  type CalendarTask,
  runLengthOf,
  type TaskColor,
  toServerSchedule,
  toViewerSchedule,
} from "./calendarData";
import { useCalendarFormat, useNow } from "./calendarFormat";
import { CalendarOverview } from "./CalendarOverview";
import { CalendarWeek } from "./CalendarWeek";
import { useFitToWindow } from "./useFitToWindow";

/** Every task in scope on every connected machine, schedules restated on the viewer's clock. */
function useCalendarTasks(now: Date) {
  const gt = useGT();
  const { scope, environments } = useSettingsScope();
  const projects = useProjects();
  const connectedIds = environments.flatMap((environment) =>
    environment.connection.phase === "connected" && environment.serverConfig !== null
      ? [environment.environmentId]
      : [],
  );
  const key = environmentIdsKey(connectedIds);
  const queries = useAtomValue(scheduledTasksListAtom(key));
  const permissions = useAtomValue(scheduledTaskCreatePermissionsAtom(key));
  const editable = new Set(connectedIds.filter((_id, index) => permissions[index] === true));
  const tasks: CalendarTask[] = [];
  connectedIds.forEach((environmentId, index) => {
    const query = queries[index];
    const data = query ? AsyncResult.getOrElse(query, () => null) : null;
    if (!data) return;
    const environment = environments.find((entry) => entry.environmentId === environmentId);
    const machineLabel = environment
      ? settingsScopeEnvironmentLabel(environment, environments)
      : String(environmentId);
    for (const task of data.tasks) {
      if (!matchesScheduledTaskScope(scope, environmentId, task.projectId)) continue;
      const project = projects.find(
        (entry) => entry.environmentId === environmentId && entry.id === task.projectId,
      );
      tasks.push({
        key: `${environmentId}:${task.id}`,
        environmentId,
        source: task,
        timeZone: data.timeZone,
        title: task.title,
        enabled: task.enabled,
        machineLabel,
        projectLabel: project?.title ?? gt`Unknown project`,
        schedule: toViewerSchedule(task.schedule, data.timeZone, now),
        lastRunStatus: task.lastRunStatus,
        lastRunAt: task.lastRunAt,
        color: ((tasks.length % 6) + 1) as TaskColor,
        runLength: runLengthOf(task),
      });
    }
  });
  return { tasks, editable };
}

export function ScheduledTasksCalendar({
  taskList,
  onNewTask,
  onEditTask,
}: {
  /** The page's task list, folded into one collapsible under the calendar. */
  readonly taskList: ReactNode;
  readonly onNewTask: (() => void) | undefined;
  readonly onEditTask: (environmentId: EnvironmentId, task: ScheduledTask) => void;
}) {
  const gt = useGT();
  const format = useCalendarFormat();
  const now = useNow();
  const { tasks, editable } = useCalendarTasks(now);
  const [week, setWeek] = useState<Date | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const [fitRef, fit] = useFitToWindow<HTMLDivElement>(listOpen);
  const upsert = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "scheduled task quick edit",
  });
  const runNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "scheduled task run now",
  });
  const byKey = (key: string) => tasks.find((task) => task.key === key);

  const save = async (
    environmentId: EnvironmentId,
    task: ScheduledTask,
    change: Parameters<typeof quickEditUpsertInput>[1],
  ) => {
    const input = quickEditUpsertInput(task, change);
    if (!input || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      return false;
    }
    const result = await upsert({ environmentId, input });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not update scheduled task`,
          description: String(squashAtomCommandFailure(result)),
        }),
      );
    }
    return result._tag !== "Failure";
  };

  // One save path for drag and quick edit: changed fields only, and Undo restores all of them.
  const onQuickEdit = (key: string, change: CalendarQuickEdit) => {
    const entry = byKey(key);
    if (!entry || entry.source.schedule.type === "webhook") return;
    const { environmentId, source } = entry;
    let schedule: Exclude<ScheduledTaskSchedule, { type: "webhook" }> | undefined;
    if (change.schedule) {
      const server = toServerSchedule(change.schedule, entry.timeZone, new Date());
      if (server.type === "webhook") return;
      schedule = server;
    }
    const saved = save(environmentId, source, {
      ...(change.title !== undefined ? { title: change.title } : {}),
      ...(change.enabled !== undefined ? { enabled: change.enabled } : {}),
      ...(schedule ? { schedule } : {}),
    });
    void saved.then((ok) => {
      if (!ok) return;
      const description = change.schedule
        ? format.schedule(change.schedule)
        : change.enabled !== undefined
          ? change.enabled
            ? gt`Switched on`
            : gt`Paused`
          : (change.title ?? "");
      const original = source.schedule;
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: gt`Updated ${{ title: change.title ?? source.title }}`,
          description,
          timeout: 8_000,
          actionProps: {
            children: gt`Undo`,
            onClick: () => {
              if (original.type === "webhook") return;
              void save(environmentId, source, {
                title: source.title,
                enabled: source.enabled,
                schedule: original,
              });
            },
          },
          data: { hideCopyButton: true },
        }),
      );
    });
  };

  const onRunNow = (key: string) => {
    const entry = byKey(key);
    if (!entry || !readEnvironmentScope(entry.environmentId, AuthOrchestrationOperateScope)) return;
    void runNow({ environmentId: entry.environmentId, input: { id: entry.source.id } }).then(
      (result) => {
        if (result._tag === "Failure" && isAtomCommandInterrupted(result)) return;
        toastManager.add(
          stackedThreadToast(
            result._tag === "Failure"
              ? {
                  type: "error",
                  title: gt`Could not run scheduled task`,
                  description: String(squashAtomCommandFailure(result)),
                }
              : { type: "success", title: gt`Started ${{ title: entry.source.title }}` },
          ),
        );
      },
    );
  };

  const pausedCount = tasks.filter((task) => !task.enabled).length;
  const count = tasks.length;

  return (
    <div ref={fitRef} style={fit.rootStyle} className={cn("gap-3", fit.rootClass)}>
      <div className={cn("flex flex-col", fit.topClass)}>
        {week ? (
          <CalendarWeek
            key="week"
            className="min-h-0 flex-1 animate-schedule-zoom-in motion-reduce:animate-none"
            tasks={tasks}
            now={now}
            initialDate={week}
            onZoomOut={() => setWeek(null)}
            onReschedule={(key, schedule) => onQuickEdit(key, { schedule })}
            onQuickEdit={onQuickEdit}
            onRunNow={onRunNow}
            onOpenEditor={(key) => {
              const entry = byKey(key);
              if (entry) onEditTask(entry.environmentId, entry.source);
            }}
            canEdit={(task) => editable.has(task.environmentId)}
          />
        ) : (
          <CalendarOverview
            key="overview"
            className="min-h-0 flex-1 overflow-y-auto animate-schedule-zoom-out motion-reduce:animate-none"
            tasks={tasks}
            now={now}
            onZoomToDay={setWeek}
          />
        )}
      </div>

      <div className={cn("rounded-xl border border-border bg-card", fit.listClass)}>
        <Collapsible
          open={listOpen}
          onOpenChange={setListOpen}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="flex items-center gap-2 pr-2">
            <CollapsibleTrigger className="group flex min-w-0 flex-1 items-center gap-2 rounded-xl py-3 pl-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
              <ChevronDownIcon className="size-4 shrink-0 -rotate-90 text-muted-foreground transition-transform group-data-[panel-open]:rotate-0 motion-reduce:transition-none" />
              <span className="shrink-0 font-medium">{gt`Scheduled tasks`}</span>
              <span className="truncate text-sm text-muted-foreground tabular-nums">
                {pausedCount > 0
                  ? gt`${{ count }}, ${{ paused: pausedCount }} paused`
                  : String(count)}
              </span>
            </CollapsibleTrigger>
            <Button size="xs" variant="outline" onClick={onNewTask} disabled={!onNewTask}>
              <PlusIcon />
              <T>New task</T>
            </Button>
          </div>
          <CollapsiblePanel className="min-h-0 flex-1 overflow-y-auto">
            <div className="border-t border-border p-3">{taskList}</div>
          </CollapsiblePanel>
        </Collapsible>
      </div>
    </div>
  );
}
