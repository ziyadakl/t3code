import { EnvironmentId, ProjectId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScheduledTask, ScheduledTaskSchedule } from "@t3tools/contracts/scheduledTask";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../../test/render";
import { type CalendarTask, runLengthOf, type TaskColor } from "./calendarData";
import { CalendarWeek } from "./CalendarWeek";

const MONDAY = new Date(2026, 11, 21);
const NOW = new Date(2026, 11, 22, 12, 0);

function calendarTask(
  title: string,
  schedule: ScheduledTaskSchedule,
  minutes: { typical: number; longest: number } | null,
  color: TaskColor = 1,
): CalendarTask {
  const source: ScheduledTask = {
    id: ScheduledTaskId.make(title),
    title,
    prompt: "Run",
    enabled: true,
    schedule,
    projectId: ProjectId.make("project"),
    threadId: null,
    sendMode: "queue",
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "web",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
    ...(minutes
      ? { typicalRunMs: minutes.typical * 60_000, longestRunMs: minutes.longest * 60_000 }
      : {}),
  };
  return {
    key: `vps:${title}`,
    environmentId: EnvironmentId.make("vps"),
    source,
    timeZone: undefined,
    title,
    enabled: true,
    machineLabel: "VPS",
    projectLabel: "tokenmaxxing",
    schedule,
    lastRunStatus: "never",
    lastRunAt: null,
    color,
    runLength: runLengthOf(source),
  };
}

const sync = calendarTask(
  "T3 Sync",
  { type: "fixed_time", timeOfDay: "02:00", weekdays: [1, 3, 5] },
  { typical: 49, longest: 111 },
);

function week(tasks: readonly CalendarTask[], props: Partial<Parameters<typeof CalendarWeek>[0]>) {
  return (
    <div style={{ width: 860, height: 800, display: "flex" }}>
      <CalendarWeek
        className="flex-1"
        tasks={tasks}
        now={NOW}
        initialDate={MONDAY}
        onZoomOut={() => {}}
        onReschedule={() => {}}
        {...props}
      />
    </div>
  );
}

describe("CalendarWeek", () => {
  it("draws a solid block for the typical run with a tail out to the longest", async () => {
    await page.viewport(1280, 900);
    const unmeasured = calendarTask(
      "Inbox",
      { type: "fixed_time", timeOfDay: "09:00", weekdays: [2] },
      null,
      2,
    );
    await using screen = await render(week([sync, unmeasured], {}));
    const run = screen.getByRole("button", { name: /^T3 Sync, 2:00/ }).first();
    await expect.element(run).toHaveAccessibleName(/Usually 49 min, up to 1 h 51/);
    expect(screen.getByTestId("schedule-run-tail").elements()).toHaveLength(3);
    const inbox = screen.getByRole("button", { name: /^Inbox, 9:00/ });
    await expect.element(inbox).toBeVisible();
    expect(inbox.element().querySelector("[data-testid=schedule-run-tail]")).toBeNull();
  });

  it("marks two heavy runs that overlap on the same machine", async () => {
    await page.viewport(1280, 900);
    const build = calendarTask(
      "Big build",
      { type: "fixed_time", timeOfDay: "02:30", weekdays: [1] },
      { typical: 60, longest: 90 },
      3,
    );
    const watcher = calendarTask(
      "Loop watcher",
      { type: "fixed_time", timeOfDay: "02:15", weekdays: [3] },
      { typical: 1, longest: 17 },
      4,
    );
    await using screen = await render(week([sync, build, watcher], {}));
    await expect
      .element(
        screen.getByRole("button", { name: /^Big build, 2:30.*Overlaps another heavy task/ }),
      )
      .toBeVisible();
    // Monday holds both heavy runs. Wednesday's light watcher beside T3 Sync never warns.
    expect(screen.getByTestId("schedule-run-overlap").elements()).toHaveLength(2);
  });

  it("selects a run with a plain click, without moving it", async () => {
    await page.viewport(1280, 900);
    const onReschedule = vi.fn();
    await using screen = await render(week([sync], { onReschedule }));
    await userEvent.click(screen.getByRole("button", { name: /^T3 Sync, 2:00/ }).first());
    await expect.element(screen.getByText("Select a run to see its task.")).not.toBeInTheDocument();
    await expect.element(screen.getByText("tokenmaxxing on VPS")).toBeVisible();
    expect(onReschedule).not.toHaveBeenCalled();
  });

  it("unselects with the close button, by clicking the run again, or by clicking empty space", async () => {
    await page.viewport(1280, 900);
    await using screen = await render(week([sync], { onQuickEdit: () => {} }));
    const run = screen.getByRole("button", { name: /^T3 Sync, 2:00/ }).first();
    const hint = screen.getByText("Select a run to see its task.");
    await userEvent.click(run);
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await expect.element(hint).toBeVisible();
    await userEvent.click(run);
    await userEvent.click(run);
    await expect.element(hint).toBeVisible();
    await userEvent.click(run);
    await expect.element(hint).not.toBeInTheDocument();
    run.element().parentElement!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await expect.element(hint).toBeVisible();
  });

  it("the quick editor saves only what changed", async () => {
    await page.viewport(1280, 900);
    const onQuickEdit = vi.fn();
    await using screen = await render(week([sync], { onQuickEdit }));
    await userEvent.click(screen.getByRole("button", { name: /^T3 Sync, 2:00/ }).first());
    await expect.element(screen.getByRole("textbox", { name: "Task name" })).toHaveValue("T3 Sync");
    await expect.element(screen.getByText(/Usually 49 min, up to 1 h 51 · heavy/)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await userEvent.fill(screen.getByLabelText("Time"), "03:30");
    await userEvent.click(screen.getByRole("button", { name: "Tuesday" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onQuickEdit).toHaveBeenCalledExactlyOnceWith(sync.key, {
      schedule: { type: "fixed_time", timeOfDay: "03:30", weekdays: [1, 2, 3, 5] },
    });
  });

  it("restarts the quick editor when the task is saved elsewhere", async () => {
    await page.viewport(1280, 900);
    await using screen = await render(week([sync], { onQuickEdit: () => {} }));
    await userEvent.click(screen.getByRole("button", { name: /^T3 Sync, 2:00/ }).first());
    await expect.element(screen.getByLabelText("Time")).toHaveValue("02:00");
    // A drag (or Undo, a rename, another machine) saves 3:00; the list streams the new task.
    const schedule = { type: "fixed_time", timeOfDay: "03:00", weekdays: [1, 3, 5] } as const;
    const moved: CalendarTask = {
      ...sync,
      schedule,
      source: { ...sync.source, schedule, updatedAt: "2026-12-21T10:00:00.000Z" },
    };
    await screen.rerender(week([moved], { onQuickEdit: () => {} }));
    await expect.element(screen.getByLabelText("Time")).toHaveValue("03:00");
    await expect.element(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Discard" }).query()).toBeNull();
  });

  it("keeps an unsaved quick edit when the task only starts or finishes a run", async () => {
    await page.viewport(1280, 900);
    await using screen = await render(week([sync], { onQuickEdit: () => {} }));
    await userEvent.click(screen.getByRole("button", { name: /^T3 Sync, 2:00/ }).first());
    await userEvent.fill(screen.getByLabelText("Time"), "03:30");
    // A run starting bumps updatedAt and lastRunAt, nothing the editor shows.
    const ran: CalendarTask = {
      ...sync,
      source: {
        ...sync.source,
        updatedAt: "2026-12-21T10:00:00.000Z",
        lastRunAt: "2026-12-21T10:00:00.000Z",
      },
    };
    await screen.rerender(week([ran], { onQuickEdit: () => {} }));
    await expect.element(screen.getByLabelText("Time")).toHaveValue("03:30");
    await expect.element(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("shows a task read-only to a viewer who may not change it", async () => {
    await page.viewport(1280, 900);
    await using screen = await render(
      week([sync], { onQuickEdit: () => {}, canEdit: () => false }),
    );
    await userEvent.click(screen.getByRole("button", { name: /^T3 Sync, 2:00/ }).first());
    await expect.element(screen.getByText("tokenmaxxing on VPS")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Task name" }).query()).toBeNull();
  });
});
