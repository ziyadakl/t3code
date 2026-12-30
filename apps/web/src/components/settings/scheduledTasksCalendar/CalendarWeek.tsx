// A week time grid (Fantastical / Apple Calendar) whose empty hours fold shut, so a week of agent
// runs fits on screen. Interval and webhook tasks ride in lanes above the grid, like all-day
// events. On a phone the grid shows three days.
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  RepeatIcon,
  TriangleAlertIcon,
  WebhookIcon,
  XIcon,
} from "lucide-react";
import {
  DndContext,
  PointerSensor,
  useDraggable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragMoveEvent,
} from "@dnd-kit/core";
import { CSS } from "@dnd-kit/utilities";
import type { ScheduledTaskSchedule } from "@t3tools/contracts/scheduledTask";
import { T, useGT } from "gt-react";
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

import { weekdayShortLabel } from "../scheduledTasksSettings.logic";
import { toDateTimeLocalValue } from "@t3tools/client-runtime/scheduled-task-time-zone";
import {
  type CalendarQuickEdit,
  type CalendarTask,
  describeRunLength,
  heavyClash,
  isTimedSchedule,
  movedSchedule,
  nextRun,
  type TaskColor,
  taskColorVar,
  taskOccurrences,
} from "./calendarData";
import { addDays, type CalendarFormat, startOfDay, useCalendarFormat } from "./calendarFormat";

const FOLD_PX = 12;
const GRID_PAD = 10;
const NOW_RED = "oklch(0.6 0.21 27)";
const DAY_MS = 24 * 60 * 60 * 1000;
/** Shortest drawn block, so a one-minute run still shows its name. */
const MIN_RUN_PX = 22;
/** Below this height a block shows name and time on one line. */
const ONE_LINE_PX = 40;
/** The grid first draws at this width, before it is measured. */
const INITIAL_WIDTH_PX = 860;

type Segment = { start: number; end: number; folded: boolean; top: number; height: number };
type Placed = { task: CalendarTask; at: Date; day: number; lane: number; lanes: number };

const hoursOf = (date: Date) => date.getHours() + date.getMinutes() / 60;

/** Hours a run's block covers, tail included. Unmeasured tasks draw as one hour. */
function spanHours(task: CalendarTask): number {
  const length = task.runLength;
  return Math.max((length ? length.longestMinutes : 60) / 60, 0.5);
}

function rangeTitle(from: Date, days: number, format: CalendarFormat) {
  const to = addDays(from, days - 1);
  const month = (d: Date) => format.date(d, { month: "short" });
  const main =
    from.getMonth() === to.getMonth()
      ? `${month(from)} ${from.getDate()}–${to.getDate()}`
      : `${month(from)} ${from.getDate()} – ${month(to)} ${to.getDate()}`;
  return { main, year: String(to.getFullYear()) };
}

const hue = (color: TaskColor) => taskColorVar(color);
const mix = (color: TaskColor, percent: number, base = "var(--card)") =>
  `color-mix(in oklab, ${hue(color)} ${percent}%, ${base})`;
/** Hue-tinted text that still reads on its own tinted fill, light and dark. */
const ink = (color: TaskColor) => `color-mix(in oklab, ${hue(color)} 62%, var(--foreground))`;

function eventStyle(task: CalendarTask): CSSProperties {
  if (!task.enabled) {
    return {
      backgroundColor: "transparent",
      border: `1px dashed ${mix(task.color, 45)}`,
      color: "var(--muted-foreground)",
    };
  }
  return {
    backgroundColor: mix(task.color, 16),
    border: `1px solid ${mix(task.color, 30)}`,
    color: ink(task.color),
  };
}

/** Hours with a run stay open; runs of two or more empty hours fold into one thin band. */
function buildSegments(
  activeHours: ReadonlySet<number>,
  showAll: boolean,
  rowPx: number,
): Segment[] {
  const segments: Segment[] = [];
  let top = GRID_PAD;
  let hour = 0;
  while (hour < 24) {
    let end = hour + 1;
    if (!showAll && !activeHours.has(hour)) {
      while (end < 24 && !activeHours.has(end)) end += 1;
    }
    const folded = end - hour > 1;
    const height = folded ? FOLD_PX : rowPx;
    segments.push({ start: hour, end, folded, top, height });
    top += height;
    hour = end;
  }
  return segments;
}

function yFor(segments: readonly Segment[], hours: number): number {
  const seg =
    segments.find((s) => hours >= s.start && hours < s.end) ?? segments[segments.length - 1];
  if (!seg) return 0;
  return seg.top + ((hours - seg.start) / (seg.end - seg.start)) * seg.height;
}

/** Inverse of yFor: the hour (fractional) drawn at y. Inside a fold it spreads across the range. */
function hoursFor(segments: readonly Segment[], y: number): number {
  const first = segments[0];
  const last = segments[segments.length - 1];
  if (!first || !last) return 0;
  if (y <= first.top) return 0;
  const seg = segments.find((s) => y >= s.top && y < s.top + s.height) ?? last;
  const hours = seg.start + ((y - seg.top) / seg.height) * (seg.end - seg.start);
  return Math.min(Math.max(hours, 0), 23.75);
}

/** Where a dragged run lands: snapped to 15 minutes, kept inside the visible days. */
function dropTarget(
  p: Placed,
  segments: readonly Segment[],
  dx: number,
  dy: number,
  colWidth: number,
  days: number,
): Date {
  const raw = hoursFor(segments, yFor(segments, hoursOf(p.at)) + dy);
  const snapped = Math.min(Math.round(raw * 4) / 4, 23.75);
  const dayShift = Math.min(
    Math.max(colWidth > 0 ? Math.round(dx / colWidth) : 0, -p.day),
    days - 1 - p.day,
  );
  const to = startOfDay(p.at);
  to.setDate(to.getDate() + dayShift);
  to.setHours(Math.floor(snapped), Math.round((snapped % 1) * 60), 0, 0);
  return to;
}

/** Runs whose blocks (tail included) overlap share the column side by side, like Google Calendar. */
function placeRuns(timed: readonly CalendarTask[], fromMs: number, days: number): Placed[] {
  const raw = timed.flatMap((task) =>
    taskOccurrences(task, new Date(fromMs), new Date(fromMs + days * DAY_MS)).map((at) => ({
      task,
      at,
      day: Math.floor((startOfDay(at).getTime() - fromMs) / DAY_MS),
    })),
  );
  const out: Placed[] = [];
  for (let day = 0; day < days; day += 1) {
    const dayRuns = raw
      .filter((r) => r.day === day)
      .toSorted((a, b) => a.at.getTime() - b.at.getTime());
    let cluster: Omit<Placed, "lanes">[] = [];
    let laneEnds: number[] = [];
    let clusterEnd = -1;
    const flush = () => {
      for (const r of cluster) out.push({ ...r, lanes: laneEnds.length });
      cluster = [];
      laneEnds = [];
    };
    for (const run of dayRuns) {
      const start = hoursOf(run.at);
      const end = start + spanHours(run.task);
      if (cluster.length > 0 && start >= clusterEnd) flush();
      let lane = laneEnds.findIndex((laneEnd) => laneEnd <= start);
      if (lane === -1) lane = laneEnds.length;
      laneEnds[lane] = end;
      cluster.push({ ...run, lane });
      clusterEnd = Math.max(clusterEnd, end);
    }
    flush();
  }
  return out;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(INITIAL_WIDTH_PX);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The grid's day count follows its measured width.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    return observeResize(element, ([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
  }, []);
  return [ref, width] as const;
}

interface CalendarWeekProps {
  readonly tasks: readonly CalendarTask[];
  readonly now: Date;
  /** Opens on the week holding this day. */
  readonly initialDate: Date;
  readonly className?: string;
  readonly onZoomOut: () => void;
  /** Saves a dragged task's new schedule (viewer's clock). */
  readonly onReschedule: (taskKey: string, schedule: ScheduledTaskSchedule) => void;
  /** Absent: the bottom panel shows the selected task read-only. */
  readonly onQuickEdit?: ((taskKey: string, change: CalendarQuickEdit) => void) | undefined;
  readonly onRunNow?: ((taskKey: string) => void) | undefined;
  readonly onOpenEditor?: ((taskKey: string) => void) | undefined;
  /** Whether this viewer may change the task; drags and quick edits need it. */
  readonly canEdit?: (task: CalendarTask) => boolean;
}

export function CalendarWeek({
  tasks,
  now,
  initialDate,
  className,
  onZoomOut,
  onReschedule,
  onQuickEdit,
  onRunNow,
  onOpenEditor,
  canEdit = () => true,
}: CalendarWeekProps) {
  const gt = useGT();
  const format = useCalendarFormat();
  const [rootRef, width] = useWidth<HTMLElement>();
  const compact = width < 560;
  const days = compact ? 3 : 7;
  const rowPx = compact ? 66 : 56;
  const gutter = compact ? "3rem" : "3.5rem";
  const [cursor, setCursor] = useState(() => startOfDay(initialDate));
  const [showAll, setShowAll] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | undefined>();

  const today = startOfDay(now);
  const anchorOf = (day: Date) => (compact ? day : addDays(day, -day.getDay()));
  const from = anchorOf(cursor);
  const fromMs = from.getTime();
  const isCurrentRange = fromMs === anchorOf(today).getTime();

  const timed = tasks.filter((t) => isTimedSchedule(t.schedule));
  const untimed = tasks.filter((t) => !isTimedSchedule(t.schedule));
  const placed = placeRuns(timed, fromMs, days);

  const todayIndex = Math.floor((today.getTime() - fromMs) / DAY_MS);
  const todayVisible = todayIndex >= 0 && todayIndex < days;

  // Every hour a block covers stays open, so a long run never crosses a folded band.
  const activeHours = new Set<number>();
  for (const p of placed) {
    const start = hoursOf(p.at);
    const end = Math.min(start + spanHours(p.task), 24);
    for (let hour = Math.floor(start); hour < end; hour += 1) activeHours.add(hour);
  }
  if (todayVisible) activeHours.add(now.getHours());

  // Runs from the day before and after count too, so a late run spilling past midnight is caught.
  const nearbyRuns = timed.flatMap((task) =>
    taskOccurrences(task, new Date(fromMs - DAY_MS), new Date(fromMs + (days + 1) * DAY_MS)).map(
      (at) => ({ task, at }),
    ),
  );
  const segments = buildSegments(activeHours, showAll, rowPx);
  const last = segments[segments.length - 1];
  const gridHeight = (last ? last.top + last.height : 0) + GRID_PAD;
  const nowY = yFor(segments, hoursOf(now));

  // Owner 2026-12-20: "pls gimme ability to drag and drop in order to change the times". 6px
  // before a drag starts, so a plain click still selects the run.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const firstColumnRef = useRef<HTMLDivElement>(null);
  const [dragHint, setDragHint] = useState<{ id: string; label: string; clash: boolean } | null>(
    null,
  );
  const colWidth = () => firstColumnRef.current?.getBoundingClientRect().width ?? 0;
  const describeDrop = (p: Placed, to: Date) =>
    to.getDate() === p.at.getDate()
      ? format.time(to)
      : `${format.date(to, { weekday: "short" })} ${format.time(to)}`;
  const placedOf = (event: DragMoveEvent | DragEndEvent) =>
    event.active.data.current?.placed as Placed | undefined;
  const onDragMove = (event: DragMoveEvent) => {
    const p = placedOf(event);
    if (!p) return;
    const to = dropTarget(p, segments, event.delta.x, event.delta.y, colWidth(), days);
    const clash = heavyClash(p.task, to, nearbyRuns);
    const time = describeDrop(p, to);
    setDragHint({
      id: String(event.active.id),
      label: clash ? gt`${{ time }}, overlaps ${{ task: clash.title }}` : time,
      clash: clash !== undefined,
    });
  };
  const onDragEnd = (event: DragEndEvent) => {
    setDragHint(null);
    const p = placedOf(event);
    if (!p) return;
    const to = dropTarget(p, segments, event.delta.x, event.delta.y, colWidth(), days);
    if (to.getTime() === p.at.getTime()) return;
    onReschedule(p.task.key, movedSchedule(p.task.schedule, p.at, to));
  };

  const selected = tasks.find((t) => t.key === selectedKey);
  const title = rangeTitle(from, days, format);
  const colTemplate = { gridTemplateColumns: `${gutter} repeat(${days}, minmax(0, 1fr))` };

  return (
    <section
      ref={rootRef}
      aria-label={gt`Schedule`}
      className={cn(
        // Owner 2026-12-20: the top bar and the bottom panel stay put; only the hours scroll.
        "flex flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground",
        className,
      )}
    >
      <div className="flex items-center gap-1 py-3 pr-2 pl-4">
        <Button
          size={compact ? "icon-sm" : "sm"}
          variant="outline"
          className="mr-2"
          aria-label={gt`Back to overview`}
          onClick={onZoomOut}
        >
          <ChevronLeftIcon />
          {!compact && gt`Back to overview`}
        </Button>
        <h2 className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight tabular-nums sm:text-lg">
          {title.main}
          {!compact && (
            <span className="ml-1.5 font-normal text-muted-foreground">{title.year}</span>
          )}
        </h2>
        <Button
          size={compact ? "icon-sm" : "xs"}
          variant="ghost-muted"
          onClick={() => setShowAll((v) => !v)}
          aria-pressed={showAll}
          aria-label={showAll ? gt`Fold empty hours` : gt`Show all hours`}
        >
          {showAll ? <ChevronsDownUpIcon /> : <ChevronsUpDownIcon />}
          {!compact && (showAll ? gt`Fold empty hours` : gt`Show all hours`)}
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt({ context: "earlier days on the calendar" })`Previous`}
          onClick={() => setCursor((c) => addDays(c, -days))}
        >
          <ChevronLeftIcon />
        </Button>
        <Button
          size="xs"
          variant="outline"
          onClick={() => setCursor(today)}
          disabled={isCurrentRange}
        >
          <T context="jump to the current date">Today</T>
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt({ context: "later days on the calendar" })`Next`}
          onClick={() => setCursor((c) => addDays(c, days))}
        >
          <ChevronRightIcon />
        </Button>
      </div>

      <div className="grid" style={colTemplate}>
        <div />
        {Array.from({ length: days }, (_, i) => {
          const date = addDays(from, i);
          const isToday = i === todayIndex;
          return (
            <div key={date.toDateString()} className="flex flex-col items-center gap-1 pb-2.5">
              <span
                className={cn("text-xs", isToday ? "font-semibold" : "text-muted-foreground")}
                style={isToday ? { color: NOW_RED } : undefined}
              >
                {format.date(date, { weekday: "short" })}
              </span>
              <span
                className={cn(
                  "grid size-7 place-items-center rounded-full text-sm leading-none tabular-nums",
                  isToday ? "font-semibold text-white" : "text-foreground",
                )}
                style={isToday ? { backgroundColor: NOW_RED } : undefined}
              >
                {date.getDate()}
              </span>
            </div>
          );
        })}
      </div>

      {untimed.length > 0 && (
        <div className="flex flex-col gap-1 border-t border-border py-1.5">
          {untimed.map((task) => {
            const isInterval = task.schedule.type === "interval";
            const Icon = isInterval ? RepeatIcon : WebhookIcon;
            const style: CSSProperties = isInterval
              ? eventStyle(task)
              : { border: `1px dashed ${mix(task.color, 50)}`, color: ink(task.color) };
            return (
              <div key={task.key} className="grid items-center" style={colTemplate}>
                <Icon className="mx-auto size-3.5 text-muted-foreground/80" aria-hidden />
                <button
                  type="button"
                  onClick={() => setSelectedKey((key) => (key === task.key ? undefined : task.key))}
                  aria-pressed={selectedKey === task.key}
                  className={cn(
                    "mr-1.5 flex h-6 min-w-0 items-center gap-2 rounded-md px-2 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                    selectedKey === task.key && "ring-2 ring-ring/50",
                  )}
                  style={{ ...style, gridColumn: "2 / -1" }}
                >
                  <span className="shrink-0 font-medium">{task.title}</span>
                  {!compact && (
                    <span className="min-w-0 truncate text-muted-foreground">
                      {isInterval ? format.schedule(task.schedule) : gt`When a webhook arrives`}
                    </span>
                  )}
                  {task.lastRunStatus === "failed" && (
                    <span className="ml-auto shrink-0 text-destructive-foreground">
                      <T>Last run failed</T>
                    </span>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto border-t border-border">
        <DndContext
          sensors={sensors}
          onDragMove={onDragMove}
          onDragEnd={onDragEnd}
          onDragCancel={() => setDragHint(null)}
        >
          <div className="relative grid" style={{ ...colTemplate, height: gridHeight }}>
            <div className="relative">
              {segments.map((s) =>
                s.folded || Math.abs(s.top - nowY) < 10 ? null : (
                  <span
                    key={s.start}
                    className="absolute right-2 -translate-y-1/2 text-2xs leading-none whitespace-nowrap text-muted-foreground tabular-nums"
                    style={{ top: s.top }}
                  >
                    {format.hour(new Date(2000, 0, 1, s.start))}
                  </span>
                ),
              )}
              {todayVisible && (
                <span
                  className="absolute right-1.5 z-30 -translate-y-1/2 rounded-sm bg-card px-0.5 text-3xs leading-none font-semibold whitespace-nowrap tabular-nums"
                  style={{ top: nowY, color: NOW_RED }}
                >
                  {format.time(now).replace(/\s?[AP]M$/i, "")}
                </span>
              )}
            </div>

            <div
              aria-hidden
              className="pointer-events-none absolute inset-y-0 right-0"
              style={{ left: gutter }}
            >
              {segments.map((s) =>
                s.folded ? (
                  <div
                    key={s.start}
                    className="absolute inset-x-0 bg-muted"
                    style={{ top: s.top, height: s.height }}
                  />
                ) : (
                  <div
                    key={s.start}
                    className="absolute inset-x-0 h-px bg-border/70"
                    style={{ top: s.top }}
                  />
                ),
              )}
              {last && !last.folded && (
                <div
                  className="absolute inset-x-0 h-px bg-border/70"
                  style={{ top: last.top + last.height }}
                />
              )}
            </div>

            {Array.from({ length: days }, (_, day) => (
              <div
                key={addDays(from, day).toDateString()}
                ref={day === 0 ? firstColumnRef : undefined}
                data-testid="schedule-day-column"
                className="relative border-l border-border/70"
                onClick={(event) => {
                  if (event.target === event.currentTarget) setSelectedKey(undefined);
                }}
              >
                {placed
                  .filter((p) => p.day === day)
                  .map((p) => {
                    // Owner 2026-12-21 picked A: a solid block for the typical run, then a faded
                    // tail out to the longest run, like Google Calendar's travel time.
                    const start = hoursOf(p.at);
                    const length = p.task.runLength;
                    const typicalH = (length?.typicalMinutes ?? 60) / 60;
                    const y0 = yFor(segments, start) + 1;
                    const solidPx = Math.max(
                      yFor(segments, Math.min(start + typicalH, 24)) - y0 - 2,
                      length ? MIN_RUN_PX : rowPx - 6,
                    );
                    const tailPx = length
                      ? Math.max(
                          yFor(segments, Math.min(start + length.longestMinutes / 60, 24)) -
                            y0 -
                            2 -
                            solidPx,
                          0,
                        )
                      : 0;
                    const widthPct = 100 / p.lanes;
                    const inset = compact ? 2 : 3;
                    const runKey = `${p.task.key}-${p.at.getTime()}`;
                    const dragging = dragHint?.id === runKey;
                    const hint = dragging ? dragHint.label : undefined;
                    const clash = dragging
                      ? dragHint.clash
                      : heavyClash(p.task, p.at, nearbyRuns) !== undefined;
                    const oneLine = solidPx < ONE_LINE_PX;
                    const time = format.time(p.at);
                    const label = [
                      gt`${{ task: p.task.title }}, ${{ time }}`,
                      length && describeRunLength(length, format.m),
                      clash && !dragging && gt`Overlaps another heavy task on this machine`,
                    ]
                      .filter(Boolean)
                      .join(". ");
                    return (
                      <DraggableRun
                        key={runKey}
                        id={runKey}
                        placed={p}
                        draggable={
                          canEdit(p.task) &&
                          (p.task.schedule.type === "fixed_time" || p.task.schedule.type === "once")
                        }
                        selected={selectedKey === p.task.key}
                        onClick={() =>
                          setSelectedKey((key) => (key === p.task.key ? undefined : p.task.key))
                        }
                        label={label}
                        className={cn(
                          "absolute z-10 flex flex-col rounded-md text-left outline-none transition-[filter] hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset dark:hover:brightness-110",
                          selectedKey === p.task.key && "ring-2 ring-ring/50",
                          clash && "ring-2 ring-destructive",
                        )}
                        style={{
                          top: y0,
                          height: solidPx + tailPx,
                          left: `calc(${p.lane * widthPct}% + ${inset}px)`,
                          width: `calc(${widthPct}% - ${inset * 2}px)`,
                        }}
                      >
                        <span
                          className={cn(
                            "flex shrink-0 justify-start gap-0.5 overflow-hidden py-0.75",
                            oneLine ? "flex-row items-baseline gap-1.5" : "flex-col",
                            tailPx > 0 ? "rounded-t-md" : "rounded-md",
                          )}
                          style={{
                            ...eventStyle(p.task),
                            height: solidPx,
                            paddingInline: compact ? 4 : 6,
                          }}
                        >
                          <span className="flex min-w-0 items-start gap-1">
                            {clash && (
                              <TriangleAlertIcon
                                data-testid="schedule-run-overlap"
                                aria-hidden
                                className="mt-px size-3 shrink-0 text-destructive"
                              />
                            )}
                            <span
                              className={cn(
                                "min-w-0 text-2xs leading-tight font-semibold",
                                oneLine
                                  ? "truncate"
                                  : solidPx < 48
                                    ? "line-clamp-1"
                                    : compact && solidPx >= 62
                                      ? "line-clamp-3"
                                      : "line-clamp-2",
                              )}
                            >
                              {p.task.title}
                            </span>
                          </span>
                          <span
                            className={cn(
                              "text-3xs leading-tight opacity-75 tabular-nums",
                              hint && clash
                                ? "font-medium text-destructive opacity-100"
                                : "truncate",
                              oneLine && "shrink-0",
                            )}
                          >
                            {hint ?? (p.task.enabled ? time : gt`Paused`)}
                          </span>
                        </span>
                        {tailPx > 0 && (
                          <span
                            aria-hidden
                            data-testid="schedule-run-tail"
                            className="block shrink-0 rounded-b-md"
                            style={{
                              height: tailPx,
                              borderInline: `1px dashed ${mix(p.task.color, 30)}`,
                              borderBottom: `1px dashed ${mix(p.task.color, 30)}`,
                              backgroundImage: `repeating-linear-gradient(135deg, ${mix(p.task.color, 12)} 0 5px, transparent 5px 10px)`,
                            }}
                          />
                        )}
                      </DraggableRun>
                    );
                  })}
              </div>
            ))}

            {todayVisible && (
              <div
                aria-hidden
                className="pointer-events-none absolute right-0 z-20"
                style={{ left: gutter, top: nowY }}
              >
                <div
                  className="absolute inset-x-0 h-px -translate-y-1/2"
                  style={{ backgroundColor: NOW_RED, opacity: 0.35 }}
                />
                <div
                  className="absolute h-[2px] -translate-y-1/2"
                  style={{
                    backgroundColor: NOW_RED,
                    left: `${(todayIndex / days) * 100}%`,
                    width: `${100 / days}%`,
                  }}
                />
                <div
                  className="absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full"
                  style={{ backgroundColor: NOW_RED, left: `${(todayIndex / days) * 100}%` }}
                />
              </div>
            )}
          </div>
        </DndContext>
      </div>

      <div className="shrink-0 border-t border-border px-4 py-3 text-sm">
        {selected && onQuickEdit && canEdit(selected) ? (
          <QuickEdit
            // A save from anywhere (a drag, Undo, a rename, another machine) restarts the draft,
            // so Save can never write back the schedule the task had before.
            key={savedVersion(selected)}
            task={selected}
            now={now}
            onSave={(change) => onQuickEdit(selected.key, change)}
            onRunNow={onRunNow ? () => onRunNow(selected.key) : undefined}
            onOpenEditor={onOpenEditor ? () => onOpenEditor(selected.key) : undefined}
            onClose={() => setSelectedKey(undefined)}
          />
        ) : selected ? (
          <SelectedTask task={selected} now={now} onClose={() => setSelectedKey(undefined)} />
        ) : (
          <p className="text-muted-foreground">
            <T>Select a run to see its task.</T>
          </p>
        )}
      </div>
    </section>
  );
}

function SelectedTask({
  task,
  now,
  onClose,
}: {
  task: CalendarTask;
  now: Date;
  onClose: () => void;
}) {
  const gt = useGT();
  const format = useCalendarFormat();
  const next = nextRun(task, now);
  const status = {
    never: gt`Has not run yet`,
    running: gt`Running now`,
    succeeded: gt`Last run succeeded`,
    failed: gt`Last run failed`,
  }[task.lastRunStatus];
  return (
    <div className="flex flex-col gap-1">
      <span className="flex items-center gap-2 font-medium">
        <span
          aria-hidden
          className="size-2.5 shrink-0 rounded-full"
          style={{ backgroundColor: hue(task.color) }}
        />
        {task.title}
        <span className="font-normal text-muted-foreground">
          {gt`${{ project: task.projectLabel }} on ${{ machine: task.machineLabel }}`}
        </span>
        <CloseSelection onClose={onClose} />
      </span>
      <span className="flex flex-wrap gap-x-4 gap-y-0.5 pl-4.5 text-muted-foreground">
        <span>
          {task.schedule.type === "webhook"
            ? gt`When a webhook arrives`
            : format.schedule(task.schedule)}
        </span>
        {task.runLength && <span>{describeRunLength(task.runLength, format.m)}</span>}
        <span>
          {!task.enabled
            ? gt`Paused`
            : next
              ? gt`Next ${{ time: format.dateTime(next, { weekday: "short", hour: "numeric", minute: "2-digit" }) }}`
              : gt`No upcoming run`}
        </span>
        <span className={cn(task.lastRunStatus === "failed" && "text-destructive-foreground")}>
          {status}
        </span>
      </span>
    </div>
  );
}

/** One run on the grid. Draggable runs follow the pointer and show the time they would land on. */
function DraggableRun({
  id,
  placed,
  draggable,
  selected,
  onClick,
  label,
  className,
  style,
  children,
}: {
  id: string;
  placed: Placed;
  draggable: boolean;
  selected: boolean;
  onClick: () => void;
  label: string;
  className: string;
  style: CSSProperties;
  children: ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id,
    data: { placed },
    disabled: !draggable,
  });
  return (
    <button
      ref={setNodeRef}
      type="button"
      onClick={onClick}
      {...(draggable ? { ...attributes, ...listeners } : {})}
      aria-label={label}
      aria-pressed={selected}
      className={cn(
        className,
        draggable && "cursor-grab touch-none",
        isDragging && "z-30 cursor-grabbing shadow-lg ring-2 ring-ring/60",
      )}
      style={{ ...style, transform: CSS.Translate.toString(transform) }}
    >
      {children}
    </button>
  );
}

/** Changes whenever the fields the quick editor shows change on the server, not when a run starts. */
function savedVersion(task: CalendarTask): string {
  return JSON.stringify([task.key, task.title, task.enabled, task.schedule]);
}

const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;
const EVERY_DAY = WEEKDAYS.map(String);

/**
 * Owner 2026-12-20: "something that lets me change the simplest parts of the automation": name,
 * on/off, time and days (or the one-time date). Everything else stays in the full editor.
 * Changes wait for Save, like Apple Calendar's inspector, and an Undo follows.
 */
function QuickEdit({
  task,
  now,
  onSave,
  onRunNow,
  onOpenEditor,
  onClose,
}: {
  task: CalendarTask;
  now: Date;
  onSave: (change: CalendarQuickEdit) => void;
  onRunNow: (() => void) | undefined;
  onOpenEditor: (() => void) | undefined;
  onClose: () => void;
}) {
  const gt = useGT();
  const format = useCalendarFormat();
  const [title, setTitle] = useState(task.title);
  const [enabled, setEnabled] = useState(task.enabled);
  const [schedule, setSchedule] = useState<ScheduledTaskSchedule>(task.schedule);
  const editable = task.schedule.type !== "webhook";
  const scheduleChanged = JSON.stringify(schedule) !== JSON.stringify(task.schedule);
  const dirty = title.trim() !== task.title || enabled !== task.enabled || scheduleChanged;
  const save = () => {
    if (!dirty || !title.trim() || !editable) return;
    onSave({
      ...(title.trim() !== task.title ? { title: title.trim() } : {}),
      ...(enabled !== task.enabled ? { enabled } : {}),
      ...(scheduleChanged ? { schedule } : {}),
    });
  };
  const discard = () => {
    setTitle(task.title);
    setEnabled(task.enabled);
    setSchedule(task.schedule);
  };
  const selectedDays =
    schedule.type === "fixed_time" ? (schedule.weekdays ?? WEEKDAYS).map(String) : [];
  const setDays = (values: string[]) => {
    if (schedule.type !== "fixed_time" || values.length === 0) return;
    const { weekdays: _old, ...rest } = schedule;
    setSchedule(
      values.length === 7
        ? rest
        : { ...rest, weekdays: values.map(Number).toSorted((a, b) => a - b) },
    );
  };
  const next = nextRun(task, now);
  const place = gt`${{ project: task.projectLabel }} on ${{ machine: task.machineLabel }}`;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className="size-2.5 shrink-0 rounded-full"
          style={{ backgroundColor: hue(task.color) }}
        />
        <div className="min-w-0 flex-1">
          <Input
            aria-label={gt`Task name`}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") save();
            }}
          />
        </div>
        <label className="flex shrink-0 items-center gap-2 text-muted-foreground">
          <Switch checked={enabled} onCheckedChange={setEnabled} aria-label={gt`Task on`} />
          {enabled ? gt({ context: "scheduled task switched on" })`On` : gt`Paused`}
        </label>
        <CloseSelection onClose={onClose} />
      </div>
      {task.runLength && (
        <p className="-mt-1.5 pl-5.5 text-muted-foreground">
          {describeRunLength(task.runLength, format.m)}
        </p>
      )}

      {schedule.type === "fixed_time" && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pl-5.5">
          <label className="flex items-center gap-2 text-muted-foreground">
            <T context="before a clock time, as in At 9:00">At</T>
            <div className="w-32">
              <Input
                type="time"
                aria-label={gt`Time`}
                value={schedule.timeOfDay}
                onChange={(event) =>
                  event.target.value && setSchedule({ ...schedule, timeOfDay: event.target.value })
                }
              />
            </div>
          </label>
          <ToggleGroup
            multiple
            variant="filled"
            size="sm"
            aria-label={gt`Days to run`}
            value={selectedDays.length === 0 ? EVERY_DAY : selectedDays}
            onValueChange={setDays}
          >
            {WEEKDAYS.map((day) => (
              <Toggle
                key={day}
                value={String(day)}
                aria-label={format.date(new Date(2026, 0, 4 + day), { weekday: "long" })}
              >
                {weekdayShortLabel(day, format.locale)}
              </Toggle>
            ))}
          </ToggleGroup>
          {selectedDays.length === 7 ? (
            <span className="text-muted-foreground">
              <T>Every day</T>
            </span>
          ) : null}
        </div>
      )}
      {schedule.type === "once" && (
        <label className="flex items-center gap-2 pl-5.5 text-muted-foreground">
          <T context="before a date and time, as in Once, on Dec 24 3:00 PM">Once, on</T>
          <div className="w-60">
            <Input
              type="datetime-local"
              aria-label={gt`Date and time`}
              value={toDateTimeLocalValue(new Date(schedule.runAt))}
              onChange={(event) =>
                event.target.value &&
                setSchedule({ type: "once", runAt: new Date(event.target.value).toISOString() })
              }
            />
          </div>
        </label>
      )}
      {(schedule.type === "interval" || schedule.type === "webhook") && (
        <p className="pl-5.5 text-muted-foreground">
          {schedule.type === "webhook" ? gt`When a webhook arrives` : format.schedule(schedule)}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 pl-5.5">
        <span className="mr-auto text-xs text-muted-foreground">
          {next
            ? gt`${{ place }} · next ${{ time: format.dateTime(next, { weekday: "short", hour: "numeric", minute: "2-digit" }) }}`
            : place}
        </span>
        {onRunNow && editable && (
          <Button size="sm" variant="ghost" onClick={onRunNow}>
            <T>Run now</T>
          </Button>
        )}
        {onOpenEditor && (
          <Button size="sm" variant="ghost" onClick={onOpenEditor}>
            <T>All settings…</T>
          </Button>
        )}
        {dirty && (
          <Button size="sm" variant="outline" onClick={discard}>
            <T>Discard</T>
          </Button>
        )}
        <Button size="sm" onClick={save} disabled={!dirty || !title.trim() || !editable}>
          <T context="verb, save the quick edits">Save</T>
        </Button>
      </div>
    </div>
  );
}

/** Owner 2026-12-20: "dont know how to unselect?" Also: click the run again, or empty grid. */
function CloseSelection({ onClose }: { onClose: () => void }) {
  const gt = useGT();
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label={gt({ context: "close the selected task panel" })`Close`}
      className="ml-auto shrink-0"
      onClick={onClose}
    >
      <XIcon />
    </Button>
  );
}
