import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildSlots, placeMeals } from "./availability.js";
import { legacyBuildSlots, legacyPlaceMeals } from "./legacy/availability.js";
import { legacyInfeasibilityOptions, legacyRecommendations } from "./legacy/options.js";
import { schedule as legacySchedule } from "./legacy/scheduler.js";
import { infeasibilityOptions, recommendations } from "./options.js";
import { type ScheduleInput, schedule } from "./scheduler.js";
import { activity, at, settings, task } from "./testing.js";
import type { CalendarEvent, PlanBlock, Task } from "./types.js";

// El motor rápido (SPEC §18.8, 50.ª vuelta) tiene que dar exactamente lo mismo que el
// anterior, que queda en `legacy/` solo para esta comparación.

const now = at("2026-11-02", "08:00");
const DAY = 24 * 60 * 60_000;
const HOUR = 60 * 60_000;

const activities = [
  activity("mate"),
  activity("fisica", { maxSessionMinutes: 90, preferred: { start: 9 * 60, end: 13 * 60 } }),
  activity("gym", { academic: false, minBlockMinutes: 45 }),
  activity("lectura", { academic: false, maxSessionMinutes: 60 }),
];

const range = fc
  .tuple(fc.integer({ min: 6, max: 18 }), fc.integer({ min: 1, max: 6 }))
  .map(([from, length]) => ({ start: from * 60, end: (from + length) * 60 }));

const taskArb: fc.Arbitrary<(i: number) => Task> = fc
  .record({
    n: fc.integer({ min: 0, max: 5 }),
    activity: fc.constantFrom("mate", "fisica", "gym", "lectura"),
    deadlineHours: fc.integer({ min: 2, max: 24 * 12 }),
    minimum: fc.integer({ min: 0, max: 8 }),
    extra: fc.integer({ min: 0, max: 8 }),
    priority: fc.integer({ min: 1, max: 3 }),
    startHours: fc.option(fc.integer({ min: 0, max: 24 * 6 }), { nil: undefined }),
    session: fc.option(fc.constantFrom(30, 45, 60, 90), { nil: undefined }),
    exact: fc.boolean(),
    perDay: fc.option(fc.constantFrom(30, 60, 120), { nil: undefined }),
    avoidFrom: fc.option(fc.integer({ min: 0, max: 24 * 6 }), { nil: undefined }),
    hours: fc.option(range, { nil: undefined }),
    forgiving: fc.boolean(),
    review: fc.boolean(),
  })
  .map(
    (r) => (i: number) =>
      task(`t${i}`, r.activity, now + r.deadlineHours * HOUR, {
        minRemainingMinutes: r.minimum * 30,
        remainingMinutes: (r.minimum + r.extra) * 30,
        priority: r.priority,
        // Mostly plain deliverables: the avoid / valid-hours paths are the rare ones.
        ...(r.startHours !== undefined && r.n === 0
          ? { earliestStart: now + r.startHours * HOUR }
          : {}),
        ...(r.session !== undefined && r.n === 1 ? { sessionMinutes: r.session } : {}),
        ...(r.exact && r.n === 2 ? { exactMinutes: true } : {}),
        ...(r.perDay !== undefined && r.n === 3 ? { maxPerDayMinutes: r.perDay } : {}),
        ...(r.avoidFrom !== undefined && r.n === 4
          ? { avoid: [{ start: now + r.avoidFrom * HOUR, end: now + (r.avoidFrom + 30) * HOUR }] }
          : {}),
        ...(r.hours && r.n === 5 ? { validHours: { all: r.hours } } : {}),
        ...(r.forgiving && r.n === 3 ? { forgiving: true } : {}),
        ...(r.review ? { reviewDates: ["2026-11-04", "2026-11-05"] } : {}),
      }),
  );

const eventArb: fc.Arbitrary<(i: number) => CalendarEvent> = fc
  .record({
    start: fc.integer({ min: 0, max: 24 * 12 * 2 }),
    length: fc.integer({ min: 0, max: 8 }),
    busy: fc.boolean(),
    allDay: fc.boolean(),
    meal: fc.option(fc.constantFrom("almuerzo" as const, "cena" as const), { nil: undefined }),
  })
  .map((r) => (i: number) => {
    const start = now + r.start * 30 * 60_000 - 8 * HOUR;
    return {
      id: `e${i}`,
      title: `e${i}`,
      start,
      end: start + r.length * 30 * 60_000,
      busy: r.busy || r.length > 0,
      ...(r.allDay && r.length === 7 ? { allDay: true } : {}),
      ...(r.meal && r.length === 2 ? { meal: r.meal } : {}),
    };
  });

const frozenArb = (ids: number): fc.Arbitrary<((i: number) => PlanBlock)[]> =>
  fc.array(
    fc
      .record({
        task: fc.integer({ min: 0, max: Math.max(0, ids - 1) }),
        start: fc.integer({ min: 0, max: 24 * 4 }),
        length: fc.integer({ min: 1, max: 4 }),
      })
      .map((r) => (i: number) => ({
        id: `f${i}`,
        taskId: `t${r.task}`,
        activityId: "mate",
        start: now + r.start * HOUR,
        end: now + r.start * HOUR + r.length * 30 * 60_000,
      })),
    { maxLength: 3 },
  );

const inputArb: fc.Arbitrary<ScheduleInput> = fc
  .tuple(
    fc.array(taskArb, { minLength: 1, maxLength: 14 }),
    fc.array(eventArb, { maxLength: 25 }),
    fc.integer({ min: 4, max: 14 }),
    fc.boolean(),
    fc.boolean(),
    fc.integer({ min: 0, max: 14 }),
  )
  .chain(([taskMakers, eventMakers, days, allowFreeTime, withFrozen, dup]) => {
    const tasks = taskMakers.map((make, i) => make(i));
    const events = eventMakers.map((make, i) => make(i));
    return frozenArb(tasks.length).map(
      (frozenMakers): ScheduleInput => ({
        now,
        horizonEnd: now + days * DAY,
        settings,
        activities,
        // A task id twice (the plan must treat both as one) now and then.
        tasks: dup < tasks.length ? [...tasks, { ...(tasks[dup] as Task) }] : tasks,
        events,
        allowFreeTime,
        ...(withFrozen ? { frozen: frozenMakers.map((make, i) => make(i)) } : {}),
      }),
    );
  });

describe("el motor rápido da lo mismo que el anterior", () => {
  it("schedule: bloques, estados, comidas y no cabe", () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        expect(schedule(input)).toEqual(legacySchedule(input));
      }),
      { numRuns: 120 },
    );
  }, 30_000);

  it("buildSlots y placeMeals con muchos eventos, algunos sin largo", () => {
    fc.assert(
      fc.property(
        fc.array(eventArb, { maxLength: 60 }),
        fc.integer({ min: 1, max: 20 }),
        (eventMakers, days) => {
          const events = eventMakers.map((make, i) => make(i));
          const busy = events.filter((e) => e.busy && !e.allDay);
          const to = now + days * DAY;
          expect(buildSlots(settings, [], now, to, busy, events)).toEqual(
            legacyBuildSlots(settings, [], now, to, busy, events),
          );
          expect(placeMeals(settings, [], now, to, busy, events)).toEqual(
            legacyPlaceMeals(settings, [], now, to, busy, events),
          );
        },
      ),
      { numRuns: 150 },
    );
  }, 30_000);

  it("las opciones y las recomendaciones", () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        const small = { ...input, tasks: input.tasks.slice(0, 6) };
        const result = schedule(small);
        const old = legacySchedule(small);
        expect(infeasibilityOptions(small, result, [])).toEqual(
          legacyInfeasibilityOptions(small, old, []),
        );
        expect(recommendations(small, result)).toEqual(legacyRecommendations(small, old));
      }),
      { numRuns: 40 },
    );
  }, 30_000);
});
