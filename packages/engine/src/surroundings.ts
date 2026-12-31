import { buildSlots, placeMeals, type Slot } from "./availability.js";
import type { ScheduleInput } from "./scheduler.js";
import { travelBuffers } from "./travel.js";
import type { CalendarEvent, Interval, MealTime, PlanBlock } from "./types.js";

const NOTHING_FROZEN: readonly PlanBlock[] = [];

/** The frozen blocks of one task (the same list for every task with none: it is a cache key). */
export function ownFrozen(input: ScheduleInput, taskId: string): readonly PlanBlock[] {
  const own = (input.frozen ?? []).filter((b) => b.taskId === taskId);
  return own.length > 0 ? own : NOTHING_FROZEN;
}

/** What the events, travel and frozen blocks leave free: it does not depend on the tasks. */
interface Surroundings {
  input: ScheduleInput;
  busy: Interval[];
  unresolved: string[];
  slots: Slot[];
  meals?: MealTime[];
}

/** The meals of an input, worked out once for its surroundings (a copy of the list each time). */
export function mealsOf(around: Surroundings, input: ScheduleInput): MealTime[] {
  if (!around.meals) {
    around.meals = placeMeals(
      input.settings,
      input.overrides ?? [],
      input.now,
      input.horizonEnd,
      around.busy,
      input.events,
    );
  }
  return around.meals.slice();
}

/** Whether two inputs leave the same time free (the tasks and caps do not matter). */
function sameSurroundings(a: ScheduleInput, b: ScheduleInput): boolean {
  return (
    a.settings === b.settings &&
    a.overrides === b.overrides &&
    a.frozen === b.frozen &&
    a.travel === b.travel &&
    a.now === b.now &&
    a.horizonEnd === b.horizonEnd &&
    a.events === b.events
  );
}

const surroundingsCache = new WeakMap<readonly CalendarEvent[], Surroundings[]>();

/**
 * The fixed times, free slots and meals of an input. The options run `schedule` many times
 * over inputs that differ in their tasks only, so they are kept while the rest of the
 * input is made of the same objects.
 */
export function surroundingsOf(input: ScheduleInput): Surroundings {
  const kept = surroundingsCache.get(input.events) ?? [];
  const hit = kept.find((k) => sameSurroundings(k.input, input));
  if (hit) return hit;
  const travel = input.travel
    ? travelBuffers(input.events, input.travel)
    : { busy: [], unresolved: [] };
  const busy: Interval[] = [
    ...input.events.filter((e) => e.busy && !e.allDay),
    ...travel.busy,
    ...(input.frozen ?? []),
  ];
  const slots = buildSlots(
    input.settings,
    input.overrides ?? [],
    input.now,
    input.horizonEnd,
    busy,
    input.events,
  );
  const made = { input, busy, unresolved: travel.unresolved, slots };
  kept.push(made);
  if (kept.length > 8) kept.shift();
  surroundingsCache.set(input.events, kept);
  return made;
}

/**
 * Time a forgiven routine holds frozen is still free for the minimums of the others, as
 * when it is placed: the studies go first and the routine takes what is left.
 * Only for the tasks that could use those slots (hours, dates and days they allow).
 */
export function heldSlots(
  input: ScheduleInput,
  busy: readonly Interval[],
  excused: ReadonlySet<string>,
): Slot[] {
  const held = (input.frozen ?? []).filter((b) => excused.has(b.taskId));
  if (held.length === 0) return [];
  return buildSlots(
    input.settings,
    input.overrides ?? [],
    input.now,
    input.horizonEnd,
    busy.filter((b) => !held.some((h) => h === b)),
    input.events,
  ).filter((s) => held.some((b) => s.start >= b.start && s.end <= b.end));
}
