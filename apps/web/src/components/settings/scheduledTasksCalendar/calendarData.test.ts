import { EnvironmentId, ProjectId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { mSource } from "gt-react";
import { afterAll, describe, expect, it } from "vite-plus/test";

import {
  type CalendarTask,
  describeRunLength,
  formatMinutes,
  HEAVY_RUN_MS,
  heavyClash,
  movedSchedule,
  nextRun,
  occurrencesBetween,
  runLengthOf,
  toServerSchedule,
  toViewerSchedule,
} from "./calendarData";

// Dates below are read on a New York clock (the owner's; the VPS runs Europe/Berlin), so the
// file pins the zone itself instead of relying on how CI is started.
const startingZone = process.env.TZ;
process.env.TZ = "America/New_York";
afterAll(() => {
  if (startingZone === undefined) delete process.env.TZ;
  else process.env.TZ = startingZone;
});

const DECEMBER = new Date(2026, 11, 21, 12, 0);

describe("drag-to-reschedule schedule math", () => {
  it("moves a weekly series: new time, weekdays shifted by the days moved", () => {
    const from = new Date(2026, 11, 21, 2, 0); // Mon Dec 21, 2:00 AM
    const to = new Date(2026, 11, 22, 3, 15); // Tue Dec 22, 3:15 AM
    expect(
      movedSchedule({ type: "fixed_time", timeOfDay: "02:00", weekdays: [1, 3, 5] }, from, to),
    ).toEqual({ type: "fixed_time", timeOfDay: "03:15", weekdays: [2, 4, 6] });
  });

  it("keeps a daily task daily", () => {
    const from = new Date(2026, 11, 21, 6, 0);
    const to = new Date(2026, 11, 23, 7, 30);
    expect(movedSchedule({ type: "fixed_time", timeOfDay: "06:00" }, from, to)).toEqual({
      type: "fixed_time",
      timeOfDay: "07:30",
    });
  });

  it("moves a one-time task to the exact new instant", () => {
    const to = new Date(2026, 11, 24, 15, 45);
    expect(
      movedSchedule({ type: "once", runAt: "2026-12-23T20:00:00.000Z" }, DECEMBER, to),
    ).toEqual({ type: "once", runAt: to.toISOString() });
  });

  it("round-trips the server's clock through the viewer's", () => {
    // 2:00 AM in New York is 07:00 UTC in December: the pinned zone is in effect.
    expect(new Date(2026, 11, 21, 2).toISOString()).toBe("2026-12-21T07:00:00.000Z");
    const server = { type: "fixed_time", timeOfDay: "08:00", weekdays: [1, 3, 5] } as const;
    const viewer = toViewerSchedule(server, "Europe/Berlin", DECEMBER);
    expect(viewer).toEqual({ type: "fixed_time", timeOfDay: "02:00", weekdays: [1, 3, 5] });
    expect(toServerSchedule(viewer, "Europe/Berlin", DECEMBER)).toEqual(server);
    // Sunday 7:00 PM in New York is Monday 1:00 AM in Berlin.
    expect(
      toServerSchedule(
        { type: "fixed_time", timeOfDay: "19:00", weekdays: [0] },
        "Europe/Berlin",
        DECEMBER,
      ),
    ).toEqual({ type: "fixed_time", timeOfDay: "01:00", weekdays: [1] });
    expect(
      toViewerSchedule(
        { type: "fixed_time", timeOfDay: "01:00", weekdays: [1] },
        "Europe/Berlin",
        DECEMBER,
      ),
    ).toEqual({ type: "fixed_time", timeOfDay: "19:00", weekdays: [0] });
  });

  it("leaves schedules alone when the server sends no zone", () => {
    const schedule = { type: "fixed_time", timeOfDay: "08:00" } as const;
    expect(toViewerSchedule(schedule, undefined, DECEMBER)).toBe(schedule);
    expect(toServerSchedule(schedule, undefined, DECEMBER)).toBe(schedule);
  });
});

function scheduledTask(overrides: Partial<ScheduledTask>): ScheduledTask {
  return {
    id: ScheduledTaskId.make("task"),
    title: "Task",
    prompt: "Run",
    enabled: true,
    schedule: { type: "fixed_time", timeOfDay: "02:00" },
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
    ...overrides,
  };
}

const task = (
  title: string,
  machine: string,
  typicalMinutes: number,
  longestMinutes: number,
  enabled = true,
): CalendarTask => {
  const source = scheduledTask({
    title,
    enabled,
    typicalRunMs: typicalMinutes * 60_000,
    longestRunMs: longestMinutes * 60_000,
  });
  return {
    key: `${machine}:${title}`,
    environmentId: EnvironmentId.make(machine),
    source,
    timeZone: undefined,
    title,
    enabled,
    machineLabel: machine,
    projectLabel: "project",
    schedule: source.schedule,
    lastRunStatus: "never",
    lastRunAt: null,
    color: 1,
    runLength: runLengthOf(source),
  };
};

describe("run lengths", () => {
  it("calls a task heavy from a typical run of ten minutes", () => {
    expect(HEAVY_RUN_MS).toBe(10 * 60_000);
    expect(runLengthOf(scheduledTask({ typicalRunMs: 600_000, longestRunMs: 900_000 }))).toEqual({
      typicalMinutes: 10,
      longestMinutes: 15,
      heavy: true,
    });
    expect(
      runLengthOf(scheduledTask({ typicalRunMs: 599_999, longestRunMs: 900_000 }))?.heavy,
    ).toBe(false);
  });

  it("leaves a task with no completed run unmeasured", () => {
    expect(runLengthOf(scheduledTask({}))).toBeUndefined();
  });

  it("formats run lengths the way the panel shows them", () => {
    expect(formatMinutes(49, mSource)).toBe("49 min");
    expect(formatMinutes(111, mSource)).toBe("1 h 51");
    expect(formatMinutes(240, mSource)).toBe("4 h");
    expect(formatMinutes(0.7, mSource)).toBe("1 min");
    expect(
      describeRunLength({ typicalMinutes: 49, longestMinutes: 111, heavy: true }, mSource),
    ).toBe("Usually 49 min, up to 1 h 51 · heavy on its machine");
  });
});

describe("heavy-run overlap warning", () => {
  const sync = task("T3 Sync", "vps", 49, 111); // 2:00 AM, up to 1 h 51
  const syncRun = { task: sync, at: new Date(2026, 11, 21, 2, 0) };

  it("warns when a heavy task lands inside another heavy task's longest run", () => {
    const pipeline = task("Idea Pipeline", "vps", 93, 252);
    expect(heavyClash(pipeline, new Date(2026, 11, 21, 3, 30), [syncRun])?.title).toBe("T3 Sync");
    // Starting before T3 Sync but still running when it starts also clashes.
    expect(heavyClash(pipeline, new Date(2026, 11, 20, 23, 0), [syncRun])?.title).toBe("T3 Sync");
  });

  it("does not warn once the other run's longest time is over", () => {
    const pipeline = task("Idea Pipeline", "vps", 93, 252);
    expect(heavyClash(pipeline, new Date(2026, 11, 21, 3, 51), [syncRun])).toBeUndefined();
  });

  it("ignores light tasks, paused tasks and other machines", () => {
    const at = new Date(2026, 11, 21, 2, 30);
    expect(heavyClash(task("Loop Watcher", "vps", 1, 17), at, [syncRun])).toBeUndefined();
    expect(heavyClash(task("Job Apps", "mac", 210, 264), at, [syncRun])).toBeUndefined();
    expect(heavyClash(task("Paused", "vps", 60, 90, false), at, [syncRun])).toBeUndefined();
    const paused = { task: task("Old", "vps", 120, 300, false), at: new Date(2026, 11, 21, 1, 0) };
    expect(heavyClash(task("New", "vps", 30, 60), at, [paused])).toBeUndefined();
  });
});

describe("occurrences", () => {
  const day = new Date(2026, 11, 21);
  const nextDay = new Date(2026, 11, 22);
  const clock = (dates: Date[]) =>
    dates.map(
      (at) =>
        `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`,
    );

  it("steps an interval from the server's next run, not from midnight", () => {
    const anchor = new Date(2026, 11, 21, 16, 17).toISOString();
    expect(
      clock(occurrencesBetween({ type: "interval", everyMs: 6 * 3_600_000 }, day, nextDay, anchor)),
    ).toEqual(["04:17", "10:17", "16:17", "22:17"]);
  });

  it("never steps faster than the server's one-minute floor", () => {
    const runs = occurrencesBetween({ type: "interval", everyMs: 1000 }, day, nextDay, null);
    expect(runs).toHaveLength(1440);
  });

  it("runs a fixed time every day when its weekday list is empty", () => {
    const runs = occurrencesBetween(
      { type: "fixed_time", timeOfDay: "09:00", weekdays: [] },
      day,
      new Date(2026, 11, 28),
    );
    expect(runs).toHaveLength(7);
  });

  it("takes the next run the server sent", () => {
    const sent = task("Watcher", "vps", 1, 17);
    const withNext = {
      ...sent,
      schedule: { type: "interval", everyMs: 1_800_000 } as const,
      source: { ...sent.source, nextRunAt: "2026-12-21T21:13:00.000Z" },
    };
    expect(nextRun(withNext, DECEMBER)?.toISOString()).toBe("2026-12-21T21:13:00.000Z");
  });
});
