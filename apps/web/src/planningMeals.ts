import {
  addDays,
  type Interval,
  localParts,
  type MealKind,
  type MealTime,
  MINUTE,
  overlaps,
  type PlanBlock,
  placeMeal,
  placeMeals,
  travelBuffers,
  weekdayOf,
  zonedInstant,
} from "./engine.js";
import type { AppData, MealRun } from "./model.js";
import { travelOptions } from "./places.js";
import { pinBlock } from "./planning.js";
import { onFixedOrTrip, overridesFor, plannerEvents, wakingDay, withMeals } from "./planningDay.js";
import { isRunning } from "./planningProgress.js";

/**
 * Where each meal between `from` and `to` happens: at its time unless a fixed event,
 * its travel or a block pinned by hand is there, then at the closest free time.
 * A day already over is not worked out again (SPEC §5): its meals are where `mealRuns`
 * says they were; what the runs do not have (data from before them) is worked out as before.
 */
export function mealTimes(data: AppData, now: number, from: number, to: number): MealTime[] {
  const worked = workedMealTimes(data, now, from, to);
  const runs = data.mealRuns;
  if (!runs?.length) return worked;
  const tz = data.settings.timezone;
  const today = localParts(tz, now).date;
  const out: MealTime[] = [];
  const seen = new Set<string>();
  for (const m of worked) {
    const kept = pastOrSame(data, runs, today, m);
    if (m.kind && (m.date < today || todayRun(runs, m.kind, today, m.date))) {
      seen.add(`${m.kind}|${m.date}`);
    }
    if (kept) out.push(kept);
  }
  out.push(...droppedMeals(tz, runs, seen, { from, to, today }));
  return out.sort((a, b) => (a.at?.start ?? 0) - (b.at?.start ?? 0));
}

// A meal the settings no longer have (or have somewhere else) was still there that day.
function droppedMeals(
  tz: string,
  runs: readonly MealRun[],
  seen: ReadonlySet<string>,
  span: { from: number; to: number; today: string },
): MealTime[] {
  const out: MealTime[] = [];
  const startDay = localParts(tz, span.from).date;
  const endDay = localParts(tz, span.to).date;
  for (let date = startDay; date <= endDay && date <= span.today; date = addDays(date, 1)) {
    for (const run of runs) {
      if (seen.has(`${run.meal}|${date}`) || !ranOn(run, date, span.today)) continue;
      const meal = pastMeal(tz, date, run.meal, run, 0, undefined);
      if (meal.at && meal.at.end > span.from && meal.at.start < span.to) out.push(meal);
    }
  }
  return out;
}

/** Whether the run says there was a meal on that date. */
function ranOn(run: MealRun, date: string, today: string): boolean {
  if (run.weekday !== weekdayOf(date)) return false;
  if (!(run.from <= date && (!run.to || date <= run.to))) return false;
  // Today only has what was written down this very day (see `keepStartedMeals`).
  return date !== today || run.from === today;
}

/** Today's meal: as written this day when its week changed, else as worked. */
function todayMeal(
  data: AppData,
  runs: readonly MealRun[],
  today: string,
  m: MealTime,
  kind: NonNullable<MealTime["kind"]>,
): MealTime {
  const kept = todayRun(runs, kind, today, m.date);
  return kept ? pastMeal(data.settings.timezone, m.date, kind, kept, m.latest, m.chosen) : m;
}

/** One worked meal as it stands: today and later as worked; a day that is over as its run says. */
function pastOrSame(
  data: AppData,
  runs: readonly MealRun[],
  today: string,
  m: MealTime,
): MealTime | null {
  if (!m.kind || !m.at) return m;
  if (m.date === today) return todayMeal(data, runs, today, m, m.kind);
  if (m.date > today) return m;
  const run = runAt(runs, m.kind, m.date) ?? firstRun(runs, m.kind, m.date);
  if (run) return pastMeal(data.settings.timezone, m.date, m.kind, run, m.latest, m.chosen);
  // A meal added after that day was written down: the past does not get it.
  const firstFrozen = runs.map((r) => r.from).sort()[0] ?? today;
  const written = m.date >= firstFrozen && data.mealsFrozenThrough !== undefined;
  return written ? null : m;
}

/** The run written today for `meal` (a meal that had begun when the week changed), if any. */
function todayRun(
  runs: readonly MealRun[],
  meal: MealKind,
  today: string,
  date: string,
): MealRun | undefined {
  if (date !== today) return undefined;
  const weekday = weekdayOf(today);
  return runs.find((r) => r.meal === meal && r.weekday === weekday && r.from === today);
}

/** A meal of a day that is over, as its run says: it is what it was, never moved or on top. */
function pastMeal(
  tz: string,
  date: string,
  kind: MealKind,
  run: MealRun,
  latest: number,
  chosen: boolean | undefined,
): MealTime {
  const midnight = zonedInstant(tz, date, 0);
  const at = { start: midnight + run.start * MINUTE, end: midnight + run.end * MINUTE };
  return {
    date,
    kind,
    preferred: at,
    at,
    ...(chosen ? { chosen } : {}),
    latest: latest || at.start,
  };
}

/** The run that says where `meal` was on `date` (its weekday's series). */
export function runAt(runs: readonly MealRun[], meal: MealKind, date: string): MealRun | undefined {
  const weekday = weekdayOf(date);
  return runs.find(
    (r) => r.meal === meal && r.weekday === weekday && r.from <= date && (!r.to || date <= r.to),
  );
}

/**
 * A day before the first run of its series (older than the longest catch-up): the first
 * run is the best record of what was shown, so the past still does not move with settings.
 */
function firstRun(runs: readonly MealRun[], meal: MealKind, date: string): MealRun | undefined {
  const weekday = weekdayOf(date);
  const series = runs.filter((r) => r.meal === meal && r.weekday === weekday);
  const first = series.reduce<MealRun | undefined>(
    (a, r) => (!a || r.from < a.from ? r : a),
    undefined,
  );
  return first && date < first.from ? first : undefined;
}

/**
 * Today's blocks that already started: they stay where they were (the plan is not worked
 * out again under them), so a meal never lands on top of one.
 */
function startedToday(data: AppData, now: number): PlanBlock[] {
  const tz = data.settings.timezone;
  const dayStart = zonedInstant(tz, localParts(tz, now).date, 0);
  return data.plan.filter((b) => b.start >= dayStart && b.start <= now);
}

/** What a meal goes around: busy events, their trips, running pins and blocks already started. */
function mealBusy(data: AppData, now: number, events: ReturnType<typeof plannerEvents>) {
  const travel = travelOptions(data);
  return [
    ...events.filter((e) => e.busy && !e.allDay),
    ...(travel ? travelBuffers(events, travel).busy : []),
    ...(data.pins ?? []).filter((p) =>
      data.tasks.some((t) => t.id === p.taskId && isRunning(t, now)),
    ),
    ...startedToday(data, now),
  ];
}

function workedMealTimes(data: AppData, now: number, from: number, to: number): MealTime[] {
  const events = plannerEvents(data);
  const busy = mealBusy(data, now, events);
  return placeMeals(
    withMeals(data.settings),
    overridesFor(data, now, from, to),
    from,
    to,
    busy,
    events,
  );
}

/**
 * The longest catch-up. It is also how far back the very first one goes (a new account,
 * a demo just created, the first time this version opens): every day before today shows
 * what the settings in force say, never what a later change would make of it.
 */
const FREEZE_MAX_DAYS = 60;

/**
 * Writes down the meals of every day that is over and not yet written (from the last
 * frozen day to yesterday): for each meal, if its time matches the run standing for its
 * meal and weekday nothing changes; if not, that run closes the day before this date and
 * a new one opens on it. Meant to run on opening the app, before any change of settings
 * applies, so a gap of several days is written with the settings that were in force.
 */
export function freezeMeals(data: AppData, now: number): AppData {
  const tz = data.settings.timezone;
  const today = localParts(tz, now).date;
  const yesterday = addDays(today, -1);
  const last = data.mealsFrozenThrough;
  if (last !== undefined && last >= yesterday) return data;
  const earliest = addDays(today, -FREEZE_MAX_DAYS);
  const first = last === undefined || addDays(last, 1) < earliest ? earliest : addDays(last, 1);
  // One pass over the whole stretch, then written day by day in order.
  const worked = workedMealTimes(data, now, zonedInstant(tz, first, 0), zonedInstant(tz, today, 0));
  let runs = [...(data.mealRuns ?? [])];
  for (let date = first; date <= yesterday; date = addDays(date, 1)) {
    runs = freezeDay(zonedInstant(tz, date, 0), date, worked, runs);
  }
  return { ...data, mealRuns: runs, mealsFrozenThrough: yesterday };
}

/** `runs` with the meals of `date` written in (see `freezeMeals`). */
function freezeDay(midnight: number, date: string, worked: MealTime[], runs: MealRun[]): MealRun[] {
  const weekday = weekdayOf(date);
  let out = runs;
  const written = (meal: MealKind) =>
    runs.some((r) => r.meal === meal && r.weekday === weekday && r.from === date);
  for (const m of worked) {
    if (!m.at || !m.kind || m.date !== date) continue;
    // A meal kept as it was when the week changed that day is already written down.
    if (written(m.kind)) continue;
    const start = Math.round((m.at.start - midnight) / MINUTE);
    const end = Math.round((m.at.end - midnight) / MINUTE);
    out = withRun(out, { meal: m.kind, weekday, from: date, start, end });
  }
  // A meal this day does not have (taken out of the settings) closes its standing run.
  const had = new Set(worked.filter((m) => m.date === date && m.at).map((m) => m.kind));
  return out.map((r) =>
    r.weekday === weekday && !r.to && r.from < date && !had.has(r.meal)
      ? { ...r, to: addDays(date, -1) }
      : r,
  );
}

/**
 * Changing Mi semana does not rewrite what already happened today: the meals of today that
 * had begun by `now` stay as `prev` had them (written as runs that stand from today, like a
 * day that is over); the ones still to come take the new settings. `prev` is the data
 * before the change, already frozen through yesterday.
 */
export function keepStartedMeals(prev: AppData, next: AppData, now: number): AppData {
  const tz = prev.settings.timezone;
  const today = localParts(tz, now).date;
  const midnight = zonedInstant(tz, today, 0);
  const end = zonedInstant(tz, addDays(today, 1), 0);
  const started = mealTimes(prev, now, midnight, end).filter(
    (m) => m.date === today && m.kind && m.at && m.at.start <= now,
  );
  const after = mealTimes(next, now, midnight, end);
  const weekday = weekdayOf(today);
  const old = next.mealRuns ?? [];
  let runs = old;
  for (const m of started) {
    const { kind, at } = m;
    if (!kind || !at) continue;
    const written = runs.some((r) => r.meal === kind && r.weekday === weekday && r.from === today);
    const same = after.some(
      (a) => a.kind === kind && a.at?.start === at.start && a.at.end === at.end,
    );
    if (written || same) continue;
    const run = {
      meal: kind,
      weekday,
      from: today,
      start: Math.round((at.start - midnight) / MINUTE),
      end: Math.round((at.end - midnight) / MINUTE),
    };
    runs = openFromToday(runs, run);
  }
  if (runs === old) return next;
  return {
    ...next,
    mealRuns: runs,
    mealsFrozenThrough: next.mealsFrozenThrough ?? addDays(today, -1),
  };
}

/** `runs` with `run` standing from today, even when the standing one says the same time. */
function openFromToday(runs: MealRun[], run: MealRun): MealRun[] {
  const standing = runs.find((r) => r.meal === run.meal && r.weekday === run.weekday && !r.to);
  return [...runs.map((r) => (r === standing ? { ...r, to: addDays(run.from, -1) } : r)), run];
}

/** `runs` with `run` standing from its date: the open run of its series closes the day before. */
function withRun(runs: MealRun[], run: MealRun): MealRun[] {
  const standing = runs.find((r) => r.meal === run.meal && r.weekday === run.weekday && !r.to);
  if (standing?.start === run.start && standing.end === run.end) return runs;
  return [...runs.map((r) => (r === standing ? { ...r, to: addDays(run.from, -1) } : r)), run];
}

/**
 * Whether pinning `block` at `start` leaves a meal on top of it: meals go around a pin,
 * but one with no room near its time (or put there by hand) stays where it is (§5.1).
 */
export function mealOverPin(data: AppData, now: number, block: PlanBlock, start: number): boolean {
  const pin = pinBlock(block, start);
  const next = { ...data, pins: [...(data.pins ?? []).filter((p) => p.id !== block.id), pin] };
  return mealTimes(next, now, pin.start - 1440 * MINUTE, pin.end + 1440 * MINUTE).some(
    (m) => m.at && overlaps(m.at, pin),
  );
}

/** The meals of a day in the order they are eaten (those that exist). */
const MEAL_ORDER: MealKind[] = ["desayuno", "almuerzo", "merienda", "cena"];

/**
 * Whether a meal of `length` minutes starting at `minute` of `date` would sit before the
 * day's previous meal ends or after its next one starts: breakfast, lunch, snack and
 * dinner keep their order (the ones that exist that day).
 */
export function mealOutOfOrder(
  data: AppData,
  now: number,
  date: string,
  kind: MealKind,
  minute: number,
  length: number,
): boolean {
  const tz = data.settings.timezone;
  const midnight = zonedInstant(tz, date, 0);
  const start = midnight + minute * MINUTE;
  const end = start + length * MINUTE;
  const rank = MEAL_ORDER.indexOf(kind);
  return mealTimes(data, now, midnight, zonedInstant(tz, addDays(date, 1), 0)).some((m) => {
    if (m.date !== date || !m.kind || !m.at || m.kind === kind) return false;
    return MEAL_ORDER.indexOf(m.kind) < rank ? start < m.at.end : end > m.at.start;
  });
}

/** A meal put by hand on top of something fixed that has free room in its range: «¿Movés …?». */
export interface MealOffer {
  date: string;
  kind: MealKind;
  /** Where it is now. */
  at: Interval;
  /** Minutes since that day's midnight of the free time it could go to. */
  minute: number;
  /** That free time as an instant. */
  to: number;
}

/**
 * Meals put by hand on an event or a trip (they stay: one can eat during it) that have a
 * free gap within reach of their time: asked once per meal and day (`asked`), whatever the
 * answer. A meal the plan put is moved by the plan instead.
 */
export function mealOffers(data: AppData, now: number): MealOffer[] {
  const meals = mealTimes(data, now, now, now + 7 * 1440 * MINUTE);
  const busy = mealBusy(data, now, plannerEvents(data));
  return meals.flatMap((m) => {
    const offer = offerFor(data, now, m, meals, busy);
    return offer ? [offer] : [];
  });
}

/** A meal put by hand on something fixed, still to come, whose move was never asked. */
function askable(data: AppData, now: number, m: MealTime, kind: string, at: Interval): boolean {
  if (!m.chosen || at.end <= now || !onFixedOrTrip(data, at)) return false;
  return !data.mealChoices?.some((c) => c.date === m.date && c.kind === kind && c.asked);
}

/** The offer for one meal, if it is one put by hand on something fixed with a free gap near. */
function offerFor(
  data: AppData,
  now: number,
  m: MealTime,
  meals: readonly MealTime[],
  busy: readonly Interval[],
): MealOffer | null {
  const tz = data.settings.timezone;
  const { kind, at } = m;
  if (!kind || !at || !askable(data, now, m, kind, at)) return null;
  const others = meals.flatMap((o) => (o.date === m.date && o.kind !== kind && o.at ? [o.at] : []));
  const { wake, bed } = wakingDay(data, now, m.date);
  const free = placeMeal(
    at,
    [...busy, ...others],
    zonedInstant(tz, m.date, bed),
    Math.max(zonedInstant(tz, m.date, wake), now),
    kind === "desayuno",
  );
  if (!free || free.start === at.start || free.start < now) return null;
  const minute = Math.round((free.start - zonedInstant(tz, m.date, 0)) / MINUTE);
  if (mealOutOfOrder(data, now, m.date, kind, minute, (at.end - at.start) / MINUTE)) return null;
  return { date: m.date, kind, at, minute, to: free.start };
}

/**
 * Meals within the next week with no room near their time (they sit on top of something
 * fixed), until their last possible start.
 */
export function missedMeals(data: AppData, now: number): MealTime[] {
  return mealTimes(data, now, now, now + 7 * 1440 * MINUTE).filter(
    // As placeMeals keeps it: until the later of its last possible start and its end.
    (m) => m.overlapping && Math.max(m.latest, m.at?.end ?? 0) > now,
  );
}
