import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  type ScheduledTask,
  type ScheduledTaskSchedule,
} from "@t3tools/contracts/scheduledTask";
import { msg } from "gt-react";

import type { MessageResolver } from "../../../i18n/messages";

/**
 * A task is heavy when its typical run takes at least this long. Owner 2026-12-21, on which
 * overlaps to warn about: "i lean towards heavy loads".
 */
export const HEAVY_RUN_MS = 10 * 60_000;

export interface RunLength {
  /** The middle run: half the runs were shorter. */
  readonly typicalMinutes: number;
  /** The longest run seen; the faded tail of the calendar block. */
  readonly longestMinutes: number;
  /** Loads its machine enough that two at once would overload it. */
  readonly heavy: boolean;
}

export function runLengthOf(
  task: Pick<ScheduledTask, "typicalRunMs" | "longestRunMs">,
): RunLength | undefined {
  if (task.typicalRunMs === undefined || task.longestRunMs === undefined) return undefined;
  return {
    typicalMinutes: task.typicalRunMs / 60_000,
    longestMinutes: Math.max(task.longestRunMs, task.typicalRunMs) / 60_000,
    heavy: task.typicalRunMs >= HEAVY_RUN_MS,
  };
}

export type TaskColor = 1 | 2 | 3 | 4 | 5 | 6;

/** One scheduled task as the calendar draws it; `schedule` is on the viewer's clock. */
export interface CalendarTask {
  /** `environmentId:taskId`, unique across machines. */
  readonly key: string;
  readonly environmentId: EnvironmentId;
  /** The server's task, schedule on the server's clock. */
  readonly source: ScheduledTask;
  /** The server's IANA zone; fixed-time schedules convert through it. */
  readonly timeZone: string | undefined;
  readonly title: string;
  readonly enabled: boolean;
  readonly machineLabel: string;
  readonly projectLabel: string;
  readonly schedule: ScheduledTaskSchedule;
  readonly lastRunStatus: ScheduledTask["lastRunStatus"];
  readonly lastRunAt: string | null;
  readonly color: TaskColor;
  readonly runLength: RunLength | undefined;
}

export interface CalendarQuickEdit {
  readonly title?: string;
  readonly enabled?: boolean;
  /** On the viewer's clock. */
  readonly schedule?: ScheduledTaskSchedule;
}

export const taskColorVar = (color: TaskColor) => `var(--schedule-task-${color})`;

/** "49 min", "1 h 51", "4 h". */
export function formatMinutes(minutes: number, resolve: MessageResolver): string {
  const total = Math.round(minutes);
  if (total < 60) return resolve(msg`${{ minutes: Math.max(total, 1) }} min`);
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return rest === 0
    ? resolve(msg`${{ hours }} h`)
    : resolve(msg`${{ hours }} h ${{ minutes: String(rest).padStart(2, "0") }}`);
}

/** "Usually 49 min, up to 1 h 51 · heavy on its machine". */
export function describeRunLength(length: RunLength, resolve: MessageResolver): string {
  const usual = formatMinutes(length.typicalMinutes, resolve);
  const longest = formatMinutes(length.longestMinutes, resolve);
  if (usual === longest) {
    return length.heavy
      ? resolve(msg`Usually ${{ usual }} · heavy on its machine`)
      : resolve(msg`Usually ${{ usual }} · light`);
  }
  return length.heavy
    ? resolve(msg`Usually ${{ usual }}, up to ${{ longest }} · heavy on its machine`)
    : resolve(msg`Usually ${{ usual }}, up to ${{ longest }} · light`);
}

/**
 * The heavy task whose run window (start to longest run) overlaps `task` starting at `start`
 * on the same machine. Light, paused and unmeasured tasks never clash; nor does a task with itself.
 */
export function heavyClash(
  task: CalendarTask,
  start: Date,
  others: readonly { task: CalendarTask; at: Date }[],
): CalendarTask | undefined {
  const mine = task.runLength;
  if (!task.enabled || !mine?.heavy) return undefined;
  const s = start.getTime();
  const e = s + mine.longestMinutes * 60_000;
  return others.find(({ task: other, at }) => {
    const theirs = other.runLength;
    if (other.key === task.key || !other.enabled || !theirs?.heavy) return false;
    if (other.environmentId !== task.environmentId) return false;
    const os = at.getTime();
    return os < e && s < os + theirs.longestMinutes * 60_000;
  })?.task;
}

/** True when the task can sit on a time grid (it has clock times). */
export function isTimedSchedule(schedule: ScheduledTaskSchedule): boolean {
  return schedule.type === "fixed_time" || schedule.type === "once";
}

/**
 * Every run of `schedule` (viewer's clock) in [from, to). Webhook tasks never have one. An
 * interval steps from `anchor` (the server's next run), as the server does, never faster than
 * the server's one-minute floor; without an anchor it steps from local midnight.
 */
export function occurrencesBetween(
  schedule: ScheduledTaskSchedule,
  from: Date,
  to: Date,
  anchor?: string | null,
): Date[] {
  const out: Date[] = [];
  if (schedule.type === "once") {
    const at = new Date(schedule.runAt);
    if (at >= from && at < to) out.push(at);
  } else if (schedule.type === "fixed_time") {
    const [hours = 0, minutes = 0] = schedule.timeOfDay.split(":").map(Number);
    const cursor = new Date(from.getFullYear(), from.getMonth(), from.getDate() - 1);
    while (cursor < to) {
      // An empty weekday list runs every day, as the server reads it.
      const days = schedule.weekdays;
      if (!days || days.length === 0 || days.includes(cursor.getDay())) {
        const at = new Date(
          cursor.getFullYear(),
          cursor.getMonth(),
          cursor.getDate(),
          hours,
          minutes,
        );
        if (at >= from && at < to) out.push(at);
      }
      cursor.setDate(cursor.getDate() + 1);
    }
  } else if (schedule.type === "interval" && schedule.everyMs > 0) {
    const step = Math.max(schedule.everyMs, MIN_SCHEDULED_TASK_INTERVAL_MS);
    const parsed = anchor ? Date.parse(anchor) : Number.NaN;
    const origin = Number.isFinite(parsed)
      ? parsed
      : new Date(from.getFullYear(), from.getMonth(), from.getDate()).getTime();
    const first = origin + Math.ceil((from.getTime() - origin) / step) * step;
    for (let at = first; at < to.getTime(); at += step) out.push(new Date(at));
  }
  return out;
}

/** The next run after `now`, or undefined for webhook, paused and past one-time tasks. */
/** Every run of `task` in [from, to), intervals stepping from the server's next run. */
export function taskOccurrences(task: CalendarTask, from: Date, to: Date): Date[] {
  return occurrencesBetween(task.schedule, from, to, task.source.nextRunAt);
}

/** The server's next run when it sent one; otherwise the next computed run within two weeks. */
export function nextRun(task: CalendarTask, now: Date): Date | undefined {
  if (!task.enabled) return undefined;
  if (task.source.nextRunAt) return new Date(task.source.nextRunAt);
  return taskOccurrences(task, now, new Date(now.getTime() + 14 * 86_400_000))[0];
}

function zonedParts(time: number, tz: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(new Date(time));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return {
    year: get("year"),
    month: get("month") - 1,
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
  };
}

/** The instant when the wall clock in `tz` reads y-m-d h:mi. */
function zonedInstant(y: number, mo: number, d: number, h: number, mi: number, tz: string): Date {
  const wall = Date.UTC(y, mo, d, h, mi);
  const offsetAt = (time: number) => {
    const p = zonedParts(time, tz);
    return Date.UTC(p.year, p.month, p.day, p.hour, p.minute) - Math.floor(time / 60_000) * 60_000;
  };
  let time = wall - offsetAt(wall);
  const second = offsetAt(time);
  if (wall - second !== time) time = wall - second;
  return new Date(time);
}

const pad2 = (value: number) => String(value).padStart(2, "0");

function shiftWeekdays(weekdays: readonly number[] | undefined, shift: number) {
  return weekdays?.map((day) => (((day + shift) % 7) + 7) % 7).toSorted((a, b) => a - b);
}

function withClock(
  schedule: Extract<ScheduledTaskSchedule, { type: "fixed_time" }>,
  timeOfDay: string,
  weekdays: readonly number[] | undefined,
): ScheduledTaskSchedule {
  const { weekdays: _old, ...rest } = schedule;
  return weekdays ? { ...rest, timeOfDay, weekdays } : { ...rest, timeOfDay };
}

/**
 * A server task's fixed_time is wall-clock time in the server's zone. Restate it in the viewer's
 * zone (time and weekdays) so every helper and label reads in the viewer's clock.
 */
export function toViewerSchedule(
  schedule: ScheduledTaskSchedule,
  tz: string | undefined,
  now = new Date(),
): ScheduledTaskSchedule {
  if (schedule.type !== "fixed_time" || !tz) return schedule;
  const [hours = 0, minutes = 0] = schedule.timeOfDay.split(":").map(Number);
  const today = zonedParts(now.getTime(), tz);
  const at = zonedInstant(today.year, today.month, today.day, hours, minutes, tz);
  const serverDay = Date.UTC(today.year, today.month, today.day) / 86_400_000;
  const viewerDay = Date.UTC(at.getFullYear(), at.getMonth(), at.getDate()) / 86_400_000;
  return withClock(
    schedule,
    `${pad2(at.getHours())}:${pad2(at.getMinutes())}`,
    shiftWeekdays(schedule.weekdays, Math.round(viewerDay - serverDay)),
  );
}

/** Inverse of `toViewerSchedule`. Other schedule types pass through: `runAt` is an instant. */
export function toServerSchedule(
  schedule: ScheduledTaskSchedule,
  tz: string | undefined,
  now = new Date(),
): ScheduledTaskSchedule {
  if (schedule.type !== "fixed_time" || !tz) return schedule;
  const [hours = 0, minutes = 0] = schedule.timeOfDay.split(":").map(Number);
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes);
  const server = zonedParts(at.getTime(), tz);
  const viewerDay = Date.UTC(at.getFullYear(), at.getMonth(), at.getDate()) / 86_400_000;
  const serverDay = Date.UTC(server.year, server.month, server.day) / 86_400_000;
  return withClock(
    schedule,
    `${pad2(server.hour)}:${pad2(server.minute)}`,
    shiftWeekdays(schedule.weekdays, Math.round(serverDay - viewerDay)),
  );
}

/**
 * The schedule after one run is dragged from `from` to `to` (viewer's clock). A repeating task
 * has no single-run exceptions, so the whole series moves: new time of day, and its weekdays
 * shift by the days moved (Mon/Wed/Fri dragged one day right becomes Tue/Thu/Sat). A daily task
 * stays daily. A one-time task moves to the exact new date and time.
 */
export function movedSchedule(
  schedule: ScheduledTaskSchedule,
  from: Date,
  to: Date,
): ScheduledTaskSchedule {
  if (schedule.type === "once") return { type: "once", runAt: to.toISOString() };
  if (schedule.type !== "fixed_time") return schedule;
  const dayShift = Math.round(
    (Date.UTC(to.getFullYear(), to.getMonth(), to.getDate()) -
      Date.UTC(from.getFullYear(), from.getMonth(), from.getDate())) /
      86_400_000,
  );
  const weekdays = shiftWeekdays(schedule.weekdays, dayShift);
  return withClock(
    schedule,
    `${pad2(to.getHours())}:${pad2(to.getMinutes())}`,
    weekdays && weekdays.length > 0 && weekdays.length < 7 ? weekdays : undefined,
  );
}
