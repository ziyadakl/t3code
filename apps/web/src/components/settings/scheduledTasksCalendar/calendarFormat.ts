import type { ScheduledTaskSchedule } from "@t3tools/contracts/scheduledTask";
import { msg, plural, part, useLocale, useMessages } from "gt-react";

import { useNowMinute } from "../../../hooks/useNowMinute";
import { useClientSettings } from "../../../hooks/useSettings";
import type { MessageResolver } from "../../../i18n/messages";
import { resolveHour12 } from "../../../timestampFormat";
import { scheduleLabel } from "../scheduledTasksSettings.logic";

/** The current minute, re-rendering when it changes. */
export function useNow(): Date {
  return new Date(`${useNowMinute()}:00.000Z`);
}

export function startOfDay(date: Date): Date {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

export function sameDay(a: Date, b: Date): boolean {
  return a.toDateString() === b.toDateString();
}

/** Compact countdown: "42 min", "6 h 11 min", "3 days". */
export function formatCountdown(ms: number, resolve: MessageResolver): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return resolve(msg`${{ minutes }} min`);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return minutes % 60 === 0
      ? resolve(msg`${{ hours }} h`)
      : resolve(msg`${{ hours }} h ${{ minutes: minutes % 60 }} min`);
  }
  const count = Math.round(hours / 24);
  return resolve(
    msg`${plural({ count }, { one: part`${{ count }} day`, other: part`${{ count }} days` })}`,
  );
}

/** Locale, the user's 12/24-hour choice and the resolver, shared by the calendar's labels. */
export function useCalendarFormat() {
  const m = useMessages();
  const locale = useLocale();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const hour12 = resolveHour12(timestampFormat);
  return {
    m,
    locale,
    time: (date: Date) =>
      date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit", hour12 }),
    hour: (date: Date) => date.toLocaleTimeString(locale, { hour: "numeric", hour12 }),
    date: (date: Date, options: Intl.DateTimeFormatOptions) =>
      date.toLocaleDateString(locale, options),
    dateTime: (date: Date, options: Intl.DateTimeFormatOptions) =>
      date.toLocaleString(locale, { ...options, hour12 }),
    schedule: (schedule: ScheduledTaskSchedule) =>
      scheduleLabel(schedule, timestampFormat, undefined, null, m, locale),
  };
}

export type CalendarFormat = ReturnType<typeof useCalendarFormat>;
