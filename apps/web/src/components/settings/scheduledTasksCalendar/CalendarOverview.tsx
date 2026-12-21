// The calendar's opening view: an up-next tile with a countdown, a quiet month (picking a day
// zooms into its week), the chosen day's agenda, and an "Always on" lane for interval and webhook
// tasks. Colour comes from dots, tints and full borders; no one-sided borders.
import {
  CalendarClockIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  RepeatIcon,
  WebhookIcon,
} from "lucide-react";
import { useState } from "react";
import { msg, part, plural, T, useGT, Var } from "gt-react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

import {
  type CalendarTask,
  isTimedSchedule,
  nextRun,
  taskColorVar,
  taskOccurrences,
} from "./calendarData";
import {
  addDays,
  type CalendarFormat,
  formatCountdown,
  sameDay,
  startOfDay,
  useCalendarFormat,
} from "./calendarFormat";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Monday first, as days of `Date.getDay()`. */
const MONTH_WEEKDAYS = [1, 2, 3, 4, 5, 6, 0] as const;

const chart = (task: CalendarTask) => taskColorVar(task.color);
const tint = (color: string, percent: number) =>
  `color-mix(in oklab, ${color} ${percent}%, transparent)`;

/** A day of the week by `Date.getDay()` index, in a week known to start on a Sunday. */
const weekdayDate = (day: number) => new Date(2026, 0, 4 + day);

function relativeDay(date: Date, now: Date, format: CalendarFormat): string {
  if (sameDay(date, now)) return format.m(msg({ context: "relative day" })`Today`);
  if (sameDay(date, addDays(now, 1))) return format.m(msg({ context: "relative day" })`Tomorrow`);
  return format.date(date, { weekday: "long" });
}

function describeLastRun(task: CalendarTask, format: CalendarFormat): string {
  if (task.lastRunStatus === "running") return format.m(msg("Running now"));
  if (task.lastRunStatus === "never" || !task.lastRunAt) return format.m(msg("Never run"));
  const at = new Date(task.lastRunAt);
  const when = `${format.date(at, { weekday: "short", month: "short", day: "numeric" })}, ${format.time(at)}`;
  return task.lastRunStatus === "failed"
    ? format.m(msg`Failed, ${{ when }}`)
    : format.m(msg`Succeeded, ${{ when }}`);
}

/** A clock task with no weekday filter would dot every cell of the month. */
function runsEveryDay(task: CalendarTask): boolean {
  const { schedule } = task;
  return schedule.type === "fixed_time" && (schedule.weekdays ?? []).length === 0;
}

interface Run {
  readonly task: CalendarTask;
  readonly at: Date;
}

function runsBetween(
  tasks: readonly CalendarTask[],
  from: Date,
  to: Date,
  include: (task: CalendarTask) => boolean,
): Run[] {
  return tasks
    .filter((task) => task.enabled && include(task))
    .flatMap((task) => taskOccurrences(task, from, to).map((at) => ({ task, at })))
    .toSorted((a, b) => a.at.getTime() - b.at.getTime());
}

/** A Monday-first grid of whole weeks covering the month that starts on `monthStart`. */
function monthGrid(monthStart: Date) {
  const lead = (monthStart.getDay() + 6) % 7;
  const daysInMonth = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0).getDate();
  return {
    gridStart: addDays(monthStart, -lead),
    cellCount: Math.ceil((lead + daysInMonth) / 7) * 7,
  };
}

const MAX_LISTED_INTERVAL_RUNS = 24;
/** Past this many runs a day the timeline is a solid line, not a dot per run. */
const MAX_DRAWN_TICKS = 48;

const tileClass = "rounded-2xl border border-border bg-card";
const tileTitleClass = "font-medium text-sm";

export function CalendarOverview({
  tasks,
  now,
  className,
  onZoomToDay,
}: {
  readonly tasks: readonly CalendarTask[];
  readonly now: Date;
  readonly className?: string;
  readonly onZoomToDay: (day: Date) => void;
}) {
  const [selectedDay, setSelectedDay] = useState(() => startOfDay(now));
  const [monthCursor, setMonthCursor] = useState(() => {
    const d = startOfDay(now);
    d.setDate(1);
    return d;
  });
  const upcoming = runsBetween(tasks, now, new Date(now.getTime() + 14 * DAY_MS), (task) =>
    isTimedSchedule(task.schedule),
  );
  const alwaysOn = tasks.filter((task) => !isTimedSchedule(task.schedule));

  return (
    <div className={cn("grid grid-cols-1 content-start gap-3 md:grid-cols-12", className)}>
      <UpNextTile className="md:col-span-7" runs={upcoming} now={now} />
      <MonthTile
        className="md:col-span-5"
        tasks={tasks}
        now={now}
        monthCursor={monthCursor}
        onMonthChange={setMonthCursor}
        selectedDay={selectedDay}
        onSelectDay={(day, zoom) => {
          setSelectedDay(day);
          if (zoom) onZoomToDay(day);
        }}
      />
      <AgendaTile className="md:col-span-7" tasks={tasks} day={selectedDay} now={now} />
      <AlwaysOnTile className="md:col-span-5" tasks={alwaysOn} now={now} />
    </div>
  );
}

function UpNextTile({
  className,
  runs,
  now,
}: {
  className?: string;
  runs: readonly Run[];
  now: Date;
}) {
  const gt = useGT();
  const format = useCalendarFormat();
  const [first, ...rest] = runs;
  if (!first) {
    return (
      <section
        aria-label={gt`Up next`}
        className={cn(tileClass, "flex flex-col justify-center gap-2 p-6", className)}
      >
        <CalendarClockIcon className="size-5 text-muted-foreground" />
        <h3 className="font-medium text-base">
          <T>Nothing scheduled in the next two weeks</T>
        </h3>
        <p className="text-muted-foreground text-sm">
          <T>Tasks with a clock time show up here with a countdown.</T>
        </p>
      </section>
    );
  }
  const color = chart(first.task);
  return (
    <section
      aria-label={gt`Up next`}
      className={cn(tileClass, "flex flex-col gap-6 p-5 sm:p-6", className)}
      style={{
        backgroundImage: `radial-gradient(120% 90% at 0% 0%, ${tint(color, 13)}, transparent 70%)`,
      }}
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2 text-muted-foreground text-xs">
          <CalendarClockIcon className="size-3.5" style={{ color }} aria-hidden />
          <span>
            {gt`${{ project: first.task.projectLabel }} on ${{ machine: first.task.machineLabel }}`}
          </span>
        </div>
        <h3 className="text-balance font-semibold text-2xl leading-tight tracking-tight">
          {first.task.title}
        </h3>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="font-semibold text-lg tabular-nums" style={{ color }}>
            {gt`in ${{ countdown: formatCountdown(first.at.getTime() - now.getTime(), format.m) }}`}
          </span>
          <span className="text-muted-foreground text-sm tabular-nums">
            {relativeDay(first.at, now, format)}, {format.time(first.at)}
          </span>
        </div>
        <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
          <dt className="text-muted-foreground">
            <T>Repeats</T>
          </dt>
          <dd>{format.schedule(first.task.schedule)}</dd>
          <dt className="text-muted-foreground">
            <T>Last run</T>
          </dt>
          <dd>{describeLastRun(first.task, format)}</dd>
        </dl>
      </div>

      {rest.length > 0 ? (
        <div className="mt-auto flex flex-col gap-1.5">
          <h4 className="text-muted-foreground text-xs">
            <T>After that</T>
          </h4>
          <ol className="flex flex-col">
            {rest.slice(0, 3).map((run) => (
              <li
                key={`${run.task.key}-${run.at.getTime()}`}
                className="grid grid-cols-[auto_1fr_auto] items-center gap-3 py-1.5 text-sm"
              >
                <span
                  className="size-2 rounded-full"
                  style={{ backgroundColor: chart(run.task) }}
                  aria-hidden
                />
                <span className="truncate">{run.task.title}</span>
                <span className="text-muted-foreground tabular-nums">
                  {format.date(run.at, { weekday: "short" })}, {format.time(run.at)}
                </span>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </section>
  );
}

function MonthTile({
  className,
  tasks,
  now,
  monthCursor,
  onMonthChange,
  selectedDay,
  onSelectDay,
}: {
  className?: string;
  tasks: readonly CalendarTask[];
  now: Date;
  monthCursor: Date;
  onMonthChange: (date: Date) => void;
  selectedDay: Date;
  onSelectDay: (date: Date, zoom: boolean) => void;
}) {
  const gt = useGT();
  const format = useCalendarFormat();
  const { gridStart, cellCount } = monthGrid(monthCursor);
  const today = startOfDay(now);

  // Dots only for tasks that pick their days. Daily and interval tasks would dot every cell the
  // same way, so they are named once under the grid instead.
  const dotted = (task: CalendarTask) => isTimedSchedule(task.schedule) && !runsEveryDay(task);
  const daily = tasks.filter((task) => task.enabled && runsEveryDay(task));
  const runsByDay = new Map<string, Run[]>();
  for (const run of runsBetween(tasks, gridStart, addDays(gridStart, cellCount), dotted)) {
    const key = run.at.toDateString();
    runsByDay.set(key, [...(runsByDay.get(key) ?? []), run]);
  }

  const shift = (months: number) => {
    const d = new Date(monthCursor);
    d.setMonth(d.getMonth() + months);
    onMonthChange(d);
  };
  const isCurrentMonth =
    monthCursor.getMonth() === now.getMonth() && monthCursor.getFullYear() === now.getFullYear();

  return (
    <section className={cn(tileClass, "flex flex-col gap-2 p-4 sm:p-5", className)}>
      <header className="-mr-1.5 -mt-1 flex items-center gap-1">
        <h3 className={cn(tileTitleClass, "flex-1")}>
          {format.date(monthCursor, { month: "long", year: "numeric" })}
        </h3>
        {!isCurrentMonth ? (
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => {
              const d = startOfDay(now);
              d.setDate(1);
              onMonthChange(d);
              onSelectDay(startOfDay(now), false);
            }}
          >
            <T context="jump to the current date">Today</T>
          </Button>
        ) : null}
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Previous month`}
          onClick={() => shift(-1)}
        >
          <ChevronLeftIcon />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Next month`}
          onClick={() => shift(1)}
        >
          <ChevronRightIcon />
        </Button>
      </header>

      <div className="grid grid-cols-7 text-center">
        {MONTH_WEEKDAYS.map((day) => (
          <span key={day} className="pb-1.5 font-medium text-2xs text-muted-foreground">
            <span aria-hidden>{format.date(weekdayDate(day), { weekday: "narrow" })}</span>
            <span className="sr-only">{format.date(weekdayDate(day), { weekday: "long" })}</span>
          </span>
        ))}
        {Array.from({ length: cellCount }, (_, i) => {
          const day = addDays(gridStart, i);
          const runs = runsByDay.get(day.toDateString()) ?? [];
          const inMonth = day.getMonth() === monthCursor.getMonth();
          const isToday = sameDay(day, now);
          const isSelected = sameDay(day, selectedDay);
          const isPast = day < today;
          const colors = [...new Set(runs.map((run) => chart(run.task)))].slice(0, 3);
          const date = format.date(day, { weekday: "long", month: "long", day: "numeric" });
          const count = runs.length;
          return (
            <button
              key={day.toISOString()}
              type="button"
              onClick={() => onSelectDay(startOfDay(day), true)}
              aria-pressed={isSelected}
              aria-current={isToday ? "date" : undefined}
              aria-label={gt`${{ date }}, ${plural({ count }, { one: part`${{ count }} run`, other: part`${{ count }} runs` })}`}
              className="group flex h-10 flex-col items-center justify-start gap-0.5 pt-0.5 outline-none"
            >
              <span
                className={cn(
                  "flex size-7 items-center justify-center rounded-full text-xs tabular-nums transition-[background-color,color,scale] duration-150 group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-inset group-active:scale-90",
                  isSelected
                    ? isToday
                      ? "bg-primary font-semibold text-primary-foreground"
                      : "bg-foreground/10 font-semibold text-foreground"
                    : cn(
                        "group-hover:bg-foreground/6",
                        isToday && "font-semibold text-primary",
                        !isToday && !inMonth && "text-muted-foreground/45",
                        !isToday && inMonth && isPast && "text-muted-foreground",
                      ),
                )}
              >
                {day.getDate()}
              </span>
              <span
                className={cn("flex h-1 gap-0.75", (isPast || !inMonth) && "opacity-40")}
                aria-hidden
              >
                {colors.map((color) => (
                  <span
                    key={color}
                    className="size-1 rounded-full"
                    style={{ backgroundColor: color }}
                  />
                ))}
              </span>
            </button>
          );
        })}
      </div>

      {daily.length > 0 ? (
        <p className="mt-auto flex items-center gap-2 border-border border-t pt-3 text-muted-foreground text-xs">
          <RepeatIcon className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">
            <T>
              Every day: <Var>{daily.map((task) => task.title).join(", ")}</Var>
            </T>
          </span>
        </p>
      ) : null}
    </section>
  );
}

function AgendaTile({
  className,
  tasks,
  day,
  now,
}: {
  className?: string;
  tasks: readonly CalendarTask[];
  day: Date;
  now: Date;
}) {
  const gt = useGT();
  const format = useCalendarFormat();
  // Interval runs are listed too: on a single day they are real, countable events.
  const dayEnd = addDays(day, 1);
  // An interval that runs more often than this is named once instead of listed run by run.
  const frequent = tasks.filter(
    (task) =>
      task.enabled &&
      task.schedule.type === "interval" &&
      taskOccurrences(task, day, dayEnd).length > MAX_LISTED_INTERVAL_RUNS,
  );
  const runs = runsBetween(
    tasks,
    day,
    dayEnd,
    (task) => task.schedule.type !== "webhook" && !frequent.includes(task),
  );
  const isToday = sameDay(day, now);
  const nowIndex = isToday ? runs.findIndex((run) => run.at > now) : -1;
  const nowAt = nowIndex === -1 ? runs.length : nowIndex;
  // Folded intervals still count toward the day's total.
  const count =
    runs.length +
    frequent.reduce((sum, task) => sum + taskOccurrences(task, day, dayEnd).length, 0);

  return (
    <section className={cn(tileClass, "flex flex-col gap-3 p-4 sm:p-5", className)}>
      <header className="flex items-baseline gap-2">
        <h3 className={tileTitleClass}>{relativeDay(day, now, format)}</h3>
        <span className="text-muted-foreground text-xs">
          {format.date(day, { month: "long", day: "numeric" })}
        </span>
        <span className="ml-auto text-muted-foreground text-xs tabular-nums">
          {gt`${plural({ count }, { one: part`${{ count }} run`, other: part`${{ count }} runs` })}`}
        </span>
      </header>
      {runs.length === 0 && frequent.length > 0 ? null : runs.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-1 py-6 text-center">
          <p className="text-sm">
            <T>Nothing runs on this day</T>
          </p>
          <p className="text-muted-foreground text-xs">
            <T>Days with a dot on the calendar have runs.</T>
          </p>
        </div>
      ) : (
        <ol className="flex flex-col">
          {runs.map((run, index) => {
            const past = run.at < now;
            const isLastRun =
              past &&
              run.task.lastRunAt !== null &&
              new Date(run.task.lastRunAt).getTime() === run.at.getTime();
            const failed = isLastRun && run.task.lastRunStatus === "failed";
            return (
              <li key={`${run.task.key}-${run.at.getTime()}`} className="contents">
                {isToday && index === nowAt ? <NowLine now={now} /> : null}
                <div
                  className={cn(
                    "grid grid-cols-[4.25rem_auto_1fr_auto] items-center gap-3 rounded-lg py-1.5 text-sm",
                    past && "text-muted-foreground",
                  )}
                >
                  <span className="text-right text-xs tabular-nums">{format.time(run.at)}</span>
                  <span
                    className="size-2 rounded-full"
                    style={{ backgroundColor: chart(run.task), opacity: past ? 0.45 : 1 }}
                    aria-hidden
                  />
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className={cn("truncate", !past && "font-medium")}>{run.task.title}</span>
                  </span>
                  <span
                    className={cn("text-xs", failed && "font-medium text-destructive-foreground")}
                  >
                    {failed
                      ? gt({ context: "scheduled task run status" })`Failed`
                      : past
                        ? isLastRun
                          ? gt({ context: "a scheduled run happened" })`Ran`
                          : ""
                        : gt`in ${{ countdown: formatCountdown(run.at.getTime() - now.getTime(), format.m) }}`}
                  </span>
                </div>
              </li>
            );
          })}
          {isToday && nowAt === runs.length ? <NowLine now={now} /> : null}
        </ol>
      )}
      {frequent.map((task) => (
        <p key={task.key} className="flex items-center gap-2 text-muted-foreground text-xs">
          <RepeatIcon className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">
            {gt`${{ schedule: format.schedule(task.schedule) }}: ${{ task: task.title }}`}
          </span>
        </p>
      ))}
    </section>
  );
}

function NowLine({ now }: { now: Date }) {
  const gt = useGT();
  const format = useCalendarFormat();
  const time = format.time(now);
  return (
    <div
      className="grid grid-cols-[4.25rem_1fr] items-center gap-3 py-1"
      aria-label={gt`Now, ${{ time }}`}
    >
      <span className="text-right font-medium text-2xs text-primary tabular-nums">{time}</span>
      <span className="relative h-px bg-primary/60" aria-hidden>
        <span className="absolute -left-1 -top-[3px] size-[7px] rounded-full bg-primary" />
      </span>
    </div>
  );
}

const AXIS_HOURS = [0, 6, 12, 18, 24] as const;

function AlwaysOnTile({
  className,
  tasks,
  now,
}: {
  className?: string;
  tasks: readonly CalendarTask[];
  now: Date;
}) {
  const gt = useGT();
  const format = useCalendarFormat();
  const today = startOfDay(now);
  const tomorrow = addDays(today, 1);
  const nowPercent = ((now.getTime() - today.getTime()) / DAY_MS) * 100;

  return (
    <section className={cn(tileClass, "flex flex-col gap-4 p-4 sm:p-5", className)}>
      <h3 className={tileTitleClass}>
        <T>Always on</T>
      </h3>
      {tasks.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          <T>No repeating or webhook tasks.</T>
        </p>
      ) : (
        <ul className="flex flex-col gap-5">
          {tasks.map((task) => {
            const color = chart(task);
            const next = nextRun(task, now);
            const isWebhook = task.schedule.type === "webhook";
            const ticks = isWebhook ? [] : taskOccurrences(task, today, tomorrow);
            const failed = task.lastRunStatus === "failed";
            const count = ticks.length;
            return (
              <li key={task.key} className={cn("flex gap-3", !task.enabled && "opacity-55")}>
                <span
                  className="flex size-7 shrink-0 items-center justify-center rounded-lg"
                  style={{ backgroundColor: tint(color, 15), color }}
                  aria-hidden
                >
                  {isWebhook ? (
                    <WebhookIcon className="size-3.5" />
                  ) : (
                    <RepeatIcon className="size-3.5" />
                  )}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-medium text-sm">
                      {task.title}
                    </span>
                    {failed ? (
                      <span className="shrink-0 rounded-md bg-destructive/10 px-1.5 py-0.5 font-medium text-2xs text-destructive-foreground">
                        <T>Last run failed</T>
                      </span>
                    ) : task.lastRunStatus === "never" ? (
                      <span className="shrink-0 text-2xs text-muted-foreground">
                        <T>Never run</T>
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-baseline justify-between gap-2 text-muted-foreground text-xs">
                    <span>
                      {!task.enabled
                        ? gt`Paused`
                        : isWebhook
                          ? gt`Runs when a webhook arrives`
                          : format.schedule(task.schedule)}
                    </span>
                    {next ? (
                      <span className="shrink-0 tabular-nums">
                        {gt`next ${{ time: format.time(next) }}`}
                      </span>
                    ) : null}
                  </div>
                  {count > 0 ? (
                    <div
                      className="relative mt-1.5 h-2.5"
                      aria-label={gt`${plural({ count }, { one: part`${{ count }} run today`, other: part`${{ count }} runs today` })}`}
                    >
                      <span
                        className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-border"
                        aria-hidden
                      />
                      <span
                        className="absolute top-1/2 left-0 h-px -translate-y-1/2"
                        style={{ width: `${nowPercent}%`, backgroundColor: tint(color, 45) }}
                        aria-hidden
                      />
                      {(ticks.length > MAX_DRAWN_TICKS ? [] : ticks).map((at) => (
                        <span
                          key={at.getTime()}
                          className="absolute top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
                          style={{
                            left: `${Math.max(1.5, ((at.getTime() - today.getTime()) / DAY_MS) * 100)}%`,
                            backgroundColor: color,
                            opacity: at < now ? 0.45 : 1,
                          }}
                          aria-hidden
                        />
                      ))}
                      <span
                        className="absolute top-0 h-2.5 w-0.5 -translate-x-1/2 rounded-full bg-foreground"
                        style={{ left: `${nowPercent}%` }}
                        aria-hidden
                      />
                    </div>
                  ) : null}
                  {count > 0 ? (
                    <div
                      className="flex justify-between text-3xs text-muted-foreground/80 tabular-nums"
                      aria-hidden
                    >
                      {AXIS_HOURS.map((hour) => (
                        <span key={hour}>{format.hour(new Date(2000, 0, 1, hour % 24))}</span>
                      ))}
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
