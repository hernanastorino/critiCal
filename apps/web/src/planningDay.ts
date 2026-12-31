import { normalize, visibleEvents } from "./calendars.js";
import {
  addDays,
  type CalendarEvent,
  type DaySettings,
  type Interval,
  localParts,
  type Meal,
  type MealChoice,
  type MealKind,
  type MinuteRange,
  overlaps,
  type Settings,
  travelBuffers,
  zonedInstant,
} from "./engine.js";
import { time } from "./format.js";
import { withHolidays } from "./holidays.js";
import { withLateNight } from "./lateNight.js";
import type { AppData, AppEvent } from "./model.js";
import { travelOptions, withPlaces } from "./places.js";

export const MEAL_NAMES: Record<MealKind, string> = {
  desayuno: "Desayuno",
  almuerzo: "Almuerzo",
  merienda: "Merienda",
  cena: "Cena",
};

/** Default breakfast for routines from before it was a meal: on waking, 30 min. */
const BREAKFAST_MINUTES = 30;

/**
 * A day's meals, each with its kind. Routines saved before breakfast was a meal list
 * lunch and dinner only (in that order, at least one): they get a breakfast on waking.
 */
export function mealsOf(day: DaySettings): Meal[] {
  // No meals at all is a choice (every duration at 0), not an old routine.
  if (day.meals.length === 0 || day.meals.some((m) => m.kind)) return day.meals;
  const kinds: MealKind[] = ["almuerzo", "cena"];
  return [
    { kind: "desayuno", start: day.wake, end: day.wake + BREAKFAST_MINUTES },
    ...day.meals.map((m, i) => ({ ...m, ...(kinds[i] ? { kind: kinds[i] } : {}) })),
  ];
}

/** The settings as the planner reads them: every day's meals with their kind. */
export const withMeals = (settings: Settings): Settings => ({
  ...settings,
  week: settings.week.map((d) => ({ ...d, meals: mealsOf(d) })),
});

const MEAL_WORDS: [MealKind, RegExp][] = [
  ["desayuno", /\bdesayun/],
  ["almuerzo", /\b(almuerz|almorz)/],
  ["merienda", /\b(merienda|merendar)/],
  ["cena", /\b(cena|cenar|cenamos)\b/],
];

/** Events whose title says they are a meal ("Almuerzo con la abuela"), marked as that meal. */
function withMealEvents<E extends CalendarEvent>(events: E[]): E[] {
  return events.map((e) => {
    const title = normalize(e.title);
    const meal = MEAL_WORDS.find(([, word]) => word.test(title))?.[0];
    return meal ? { ...e, meal } : e;
  });
}

/** How the question about a meal put on top of study begins (the Bandeja words its «no» by it). */
export const MEAL_OVER_STUDY = "Una comida quedó encima de";

/** The events the planner reads: visible ones, with their places and meals. */
export const plannerEvents = (data: AppData) =>
  withMealEvents(withPlaces(data, visibleEvents(data)));

/** The stretches the plan keeps for trips (before and after located events), as it reserves them. */
export function travelIntervals(data: AppData): { start: number; end: number }[] {
  const travel = travelOptions(data);
  if (!travel) return [];
  return travelBuffers(plannerEvents(data), travel).busy.filter((i) => i.end > i.start);
}

/**
 * Whether `span` lands on something fixed: a busy event that is not flexible, or the time
 * the plan keeps for a trip. A meal is never dropped there by hand.
 */
export function onFixedOrTrip(data: AppData, span: { start: number; end: number }): boolean {
  const fixed = plannerEvents(data).filter((e) => e.busy && !e.allDay && !e.flexible);
  return [...fixed, ...travelIntervals(data)].some((i) => overlaps(i, span));
}

/**
 * Another fixed event that `event` overlaps at a different place (two classes at once in
 * two sites): the plan cannot get you to both, so its card says so.
 */
export function placeClash(data: AppData, event: AppEvent): AppEvent | undefined {
  return placeClashes(data, event).at(0);
}

/** Every fixed event that `event` overlaps at a different place (a card names them all). */
export function placeClashes(data: AppData, event: AppEvent): AppEvent[] {
  if (!event.busy || event.allDay || event.flexible) return [];
  const events = plannerEvents(data);
  const place = events.find((e) => e.id === event.id)?.location;
  if (!place) return [];
  return visibleEvents(data).filter((o) => {
    if (o.id === event.id || !o.busy || o.allDay || o.flexible || !overlaps(o, event)) return false;
    const there = events.find((e) => e.id === o.id)?.location;
    return !!there && there !== place;
  });
}

/** The day overrides the planner uses: late nights and, unless turned off, holidays. */
export function overridesFor(data: AppData, now: number, from: number, to: number) {
  const base =
    data.preferences?.holidaysOff === false
      ? withLateNight(data, now)
      : withHolidays(withLateNight(data, now), data.settings.timezone, from, to);
  // Meals skipped or moved by hand ride along in that day's override, merged into the
  // one already there (a late night, a holiday): consumers keep one override per day.
  const byDate = new Map(base.map((o) => [o.date, o]));
  const busy = data.mealChoices?.some((c) => c.during) ? eventsOverMeals(data) : [];
  for (const { date, ...choice } of data.mealChoices ?? []) {
    const o = byDate.get(date);
    const meal = duringNow(data.settings.timezone, busy, date, choice);
    byDate.set(date, { ...o, date, meals: [...(o?.meals ?? []), meal] });
  }
  return [...byDate.values()];
}

/** The events a meal can be eaten during: busy ones at a time of day (not all-day). */
function eventsOverMeals(data: AppData) {
  return plannerEvents(data).filter((e) => e.busy && !e.allDay);
}

/** Where a meal eaten during events was, as an instant (`during` is in minutes of `date`). */
function duringSpan(tz: string, date: string, during: MinuteRange): Interval {
  return { start: zonedInstant(tz, date, during.start), end: zonedInstant(tz, date, during.end) };
}

/**
 * A meal eaten during events, as the planner reads it: not there while any busy event
 * still overlaps where it was; once that time is free, the choice it had before (its
 * time moved by hand, or none) and the usual rules again.
 */
function duringNow(
  tz: string,
  busy: readonly Interval[],
  date: string,
  choice: MealChoice,
): MealChoice {
  const { during, ...rest } = choice;
  if (!during) return choice;
  const span = duringSpan(tz, date, during);
  return busy.some((e) => overlaps(e, span)) ? { ...rest, skip: true } : rest;
}

/** The busy events (not all-day) at the time of `at`: those a meal there can be eaten during. */
export function eventsUnder(data: AppData, at: Interval): AppEvent[] {
  return visibleEvents(data).filter((e) => e.busy && !e.allDay && overlaps(e, at));
}

/** A meal eaten during `event` that is not shown because of it (or of another event then). */
export interface MealDuring {
  date: string;
  kind: MealKind;
  /** Where it was moved by hand before, to come back to. */
  start?: number;
  /** Where it was when it was set to be eaten during the event. */
  at: Interval;
}

/** The meals eaten during `event` (where they were overlaps it), still hidden by an event. */
export function mealsDuring(data: AppData, event: { start: number; end: number }): MealDuring[] {
  const tz = data.settings.timezone;
  const busy = eventsOverMeals(data);
  return (data.mealChoices ?? []).flatMap(({ date, kind, during, start }) => {
    if (!during) return [];
    const span = duringSpan(tz, date, during);
    if (!overlaps(span, event) || !busy.some((e) => overlaps(e, span))) return [];
    return [{ date, kind, at: span, ...(start !== undefined ? { start } : {}) }];
  });
}

/**
 * That day's waking hours as the planner sees them (minutes since its midnight; bed may
 * pass 1440): its routine, or the one a holiday borrows, with a late night's wake-up.
 */
export function wakingDay(data: AppData, now: number, date: string) {
  const tz = data.settings.timezone;
  const noon = zonedInstant(tz, date, 720);
  const o = overridesFor(data, now, noon, noon).find((x) => x.date === date);
  const routine = data.settings.week[o?.asWeekday ?? localParts(tz, noon).weekday];
  const wake = o?.wake ?? routine?.wake ?? 0;
  const rawBed = o?.bed ?? routine?.bed ?? 1440;
  return { wake, bed: rawBed <= wake ? rawBed + 1440 : rawBed };
}

/**
 * Minutes awake between `now` and `due`, day by day as the planner sees them (what a
 * silo's date really leaves). Past two weeks out, the plain average of the week's days.
 */
export function awakeUntil(data: AppData, now: number, due: number): number {
  const tz = data.settings.timezone;
  const days = (due - now) / 86_400_000;
  if (days > 14) {
    const week = data.settings.week;
    const awake =
      week.reduce((n, d) => n + ((d.bed - d.wake + 1440) % 1440 || 1440), 0) / week.length;
    return Math.round(days * awake);
  }
  let total = 0;
  // From the day before: its late night may run past midnight into today.
  for (let date = addDays(localParts(tz, now).date, -1); date <= localParts(tz, due).date; ) {
    const { wake, bed } = wakingDay(data, now, date);
    const midnight = zonedInstant(tz, date, 0);
    const from = Math.max(now, midnight + wake * 60_000);
    const to = Math.min(due, midnight + bed * 60_000);
    if (to > from) total += (to - from) / 60_000;
    date = addDays(date, 1);
  }
  return Math.round(total);
}

/** An upcoming event whose trip starts before the person gets up that day. */
export interface EarlyTrip {
  event: AppEvent;
  /** When the plan reserves the trip to begin. */
  start: number;
}

/**
 * The upcoming events whose trip (as the plan reserves it) begins before that day's wake-up
 * time (SPEC §15). The wake-up time is not changed: the card and the Bandeja say it.
 */
export function earlyTrips(data: AppData, now: number): EarlyTrip[] {
  const tz = data.settings.timezone;
  const trips = travelIntervals(data);
  if (trips.length === 0) return [];
  return visibleEvents(data).flatMap((event) => {
    if (!event.busy || event.allDay || event.end <= now) return [];
    const trip = trips.find((i) => i.end === event.start);
    if (!trip) return [];
    const date = localParts(tz, event.start).date;
    const wakeAt = zonedInstant(tz, date, wakingDay(data, now, date).wake);
    // An event before the wake-up itself (a night shift) is not what this says.
    return trip.start < wakeAt && event.start >= wakeAt ? [{ event, start: trip.start }] : [];
  });
}

/** «Para llegar tenés que salir 07:08, antes de levantarte». */
export const earlyTripText = (tz: string, trip: EarlyTrip): string =>
  `Para llegar tenés que salir ${time(tz, trip.start)}, antes de levantarte`;
