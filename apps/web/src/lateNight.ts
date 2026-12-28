// Late nights: after an event that ends past bedtime, the next morning starts later.
import { visibleEvents } from "./calendars.js";
import { addDays, type DayOverride, localParts, zonedInstant } from "./engine.js";
import { withHolidays } from "./holidays.js";
import type { AppData, AppEvent } from "./model.js";

export interface LateNight {
  /** The morning after (local date) whose wake-up time is unknown. */
  date: string;
  event: AppEvent;
  /** Wake-up assumed until answered: the usual hours of sleep from when it ended. */
  assumedWake: number;
}

/** Wake-up and bedtime of a date, its override included. */
function routineOn(settings: AppData["settings"], overrides: DayOverride[], date: string) {
  const tz = settings.timezone;
  const o = overrides.find((x) => x.date === date);
  const base = settings.week[o?.asWeekday ?? localParts(tz, zonedInstant(tz, date, 720)).weekday];
  return base && { wake: o?.wake ?? base.wake, bed: o?.bed ?? base.bed };
}

/** Minute of the day of an instant; 1440 when it falls on another date. */
function minuteOn(tz: string, instant: number, date: string): number {
  const at = localParts(tz, instant);
  return at.date === date ? at.minuteOfDay : 1440;
}

/** The latest event that started before bedtime, ended after it and is over. */
function lastLateEvent(data: AppData, bedtime: number, now: number): AppEvent | undefined {
  // Busy, started before bedtime and ended after it (not an early start, a 5 a.m.
  // flight), and over: no asking how the night went while it goes on.
  return visibleEvents(data)
    .filter((e) => e.busy && !e.allDay && e.start < bedtime && e.end > bedtime && e.end <= now)
    .sort((a, b) => b.end - a.end)[0];
}

/**
 * This morning, if last night an event ended after that evening's bedtime and today's
 * wake-up time was not set by hand: the inbox asks, and meanwhile the plan assumes the
 * usual hours of sleep counted from the end of the event.
 */
export function lateNight(data: AppData, now: number): LateNight | null {
  const tz = data.settings.timezone;
  const today = localParts(tz, now).date;
  if (data.overrides.some((o) => o.date === today && o.wake !== undefined)) return null;
  const evening = addDays(today, -1);
  // Each day's routine as the planner sees it: holidays and saved overrides included.
  const overrides =
    data.preferences?.holidaysOff === false
      ? data.overrides
      : withHolidays(data.overrides, tz, zonedInstant(tz, evening, 720), now);
  const routine = (date: string) => routineOn(data.settings, overrides, date);
  const night = routine(evening);
  const morning = routine(today);
  if (!night || !morning) return null;
  // A bedtime at or before wake-up time is after midnight.
  const bedtime = zonedInstant(tz, evening, night.bed <= night.wake ? night.bed + 1440 : night.bed);
  const usualWake = zonedInstant(tz, today, morning.wake);
  const sleep = usualWake - bedtime;
  if (sleep <= 0) return null;
  const late = lastLateEvent(data, bedtime, now);
  if (!late) return null;
  const wake = late.end + sleep;
  // Clock time of that instant (not minutes since midnight, which a DST change skews).
  const minutes = minuteOn(tz, wake, today);
  // Not past the end of the day, and only while it still matters.
  if (minutes >= 1440 || now > zonedInstant(tz, today, 1440)) return null;
  return { date: today, event: late, assumedWake: Math.max(morning.wake, minutes) };
}

/** Overrides with this morning's assumed late wake-up, until the user answers. */
export function withLateNight(data: AppData, now: number): DayOverride[] {
  const late = lateNight(data, now);
  if (!late) return data.overrides;
  const own = data.overrides.find((o) => o.date === late.date);
  return [
    ...data.overrides.filter((o) => o.date !== late.date),
    { ...own, date: late.date, wake: late.assumedWake },
  ];
}
