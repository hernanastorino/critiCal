import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildSlots, placeMeals } from "./availability.js";
import { infeasibilityOptions, recommendations } from "./options.js";
import { type ScheduleInput, schedule } from "./scheduler.js";
import { activity, at, settings, task } from "./testing.js";
import type { CalendarEvent, PlanBlock, Task } from "./types.js";

// Fixtures dorados (SPEC §18 punto 24): el plan del motor, con casos al azar de semilla fija,
// tiene que dar lo mismo que dio el motor anterior al escalarlo (50.ª vuelta). El fixture
// guarda un hash por caso; si un cambio del plan es a propósito, se regenera con
//   npx vitest run packages/engine/src/golden.test.ts -u
// y se revisa el diff como los snapshots `__plan__`.

const SEED = 20261128;
const now = at("2026-11-02", "08:00");
const DAY = 24 * 60 * 60_000;
const HOUR = 60 * 60_000;
const HALF = 30 * 60_000;

const activities = [
  activity("mate"),
  activity("fisica", { maxSessionMinutes: 90, preferred: { start: 9 * 60, end: 13 * 60 } }),
  activity("gym", { academic: false, minBlockMinutes: 45 }),
  activity("lectura", { academic: false, maxSessionMinutes: 60 }),
];

const hours = fc
  .tuple(fc.integer({ min: 6, max: 18 }), fc.integer({ min: 1, max: 6 }))
  .map(([from, length]) => ({ start: from * 60, end: (from + length) * 60 }));
const hoursAfter = fc.integer({ min: 0, max: 24 * 6 });

/** What makes a task special: nothing, a start date, sessions, exact minutes, a daily cap... */
const extras: fc.Arbitrary<Partial<Task>> = fc.oneof(
  { weight: 4, arbitrary: fc.constant({}) },
  hoursAfter.map((h) => ({ earliestStart: now + h * HOUR })),
  fc.constantFrom(30, 45, 60, 90).map((m) => ({ sessionMinutes: m })),
  fc.constant({ exactMinutes: true }),
  fc.constantFrom(30, 60, 120).map((m) => ({ maxPerDayMinutes: m, forgiving: true })),
  hoursAfter.map((h) => ({ avoid: [{ start: now + h * HOUR, end: now + (h + 30) * HOUR }] })),
  hours.map((range) => ({ validHours: { all: range } })),
);

const taskMaker: fc.Arbitrary<Task> = fc
  .record({
    activity: fc.constantFrom("mate", "fisica", "gym", "lectura"),
    deadlineHours: fc.integer({ min: 2, max: 24 * 12 }),
    minimum: fc.integer({ min: 0, max: 8 }),
    extra: fc.integer({ min: 0, max: 8 }),
    priority: fc.integer({ min: 1, max: 3 }),
    review: fc.boolean(),
    special: extras,
  })
  .map((r) =>
    task("t", r.activity, now + r.deadlineHours * HOUR, {
      minRemainingMinutes: r.minimum * 30,
      remainingMinutes: (r.minimum + r.extra) * 30,
      priority: r.priority,
      ...r.special,
      ...(r.review ? { reviewDates: ["2026-11-04", "2026-11-05"] } : {}),
    }),
  );

const eventMaker: fc.Arbitrary<CalendarEvent> = fc
  .record({
    start: fc.integer({ min: 0, max: 24 * 12 * 2 }),
    length: fc.integer({ min: 0, max: 8 }),
    busy: fc.boolean(),
    meal: fc.constantFrom(undefined, "almuerzo" as const, "cena" as const),
  })
  .map((r) => {
    const start = now + r.start * HALF - 8 * HOUR;
    return {
      id: "e",
      title: "e",
      start,
      end: start + r.length * HALF,
      busy: r.busy || r.length > 0,
      ...(r.length === 7 ? { allDay: true } : {}),
      ...(r.meal && r.length === 2 ? { meal: r.meal } : {}),
    };
  });

const frozenMaker: fc.Arbitrary<PlanBlock> = fc
  .record({
    task: fc.integer({ min: 0, max: 5 }),
    start: fc.integer({ min: 0, max: 24 * 4 }),
    length: fc.integer({ min: 1, max: 4 }),
  })
  .map((r) => ({
    id: "f",
    taskId: `t${r.task}`,
    activityId: "mate",
    start: now + r.start * HOUR,
    end: now + r.start * HOUR + r.length * HALF,
  }));

/** Each one with its own id (the generators make them all alike). */
const numbered = <T extends { id: string }>(items: T[]): T[] =>
  items.map((item, k) => ({ ...item, id: `${item.id}${k}` }));
const titled = (tasks: Task[]): Task[] => numbered(tasks).map((t) => ({ ...t, title: t.id }));
const eventsOf = (events: CalendarEvent[]): CalendarEvent[] =>
  numbered(events).map((e) => ({ ...e, title: e.id }));

const inputArb: fc.Arbitrary<ScheduleInput> = fc
  .record({
    tasks: fc.array(taskMaker, { minLength: 1, maxLength: 14 }),
    events: fc.array(eventMaker, { maxLength: 25 }),
    frozen: fc.array(frozenMaker, { maxLength: 3 }),
    days: fc.integer({ min: 4, max: 14 }),
    allowFreeTime: fc.boolean(),
    withFrozen: fc.boolean(),
    repeat: fc.integer({ min: 0, max: 14 }),
  })
  .map((r): ScheduleInput => {
    const tasks = titled(r.tasks);
    const again = tasks.at(r.repeat);
    return {
      now,
      horizonEnd: now + r.days * DAY,
      settings,
      activities,
      // A task id twice (the plan treats both as one) now and then.
      tasks: again ? [...tasks, { ...again }] : tasks,
      events: eventsOf(r.events),
      allowFreeTime: r.allowFreeTime,
      ...(r.withFrozen ? { frozen: numbered(r.frozen) } : {}),
    };
  });

/** The same text for the same value, whatever the order its keys were made in. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : `"${value}"`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
}

/** A 53-bit hash of a text (cyrb53): short in the fixture, and a mismatch is not by chance. */
function hash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

const digest = (value: unknown) => hash(canonical(value));

const PLANS = 150;
const OPTIONS = 40;
const MEALS = 150;

const inputs = await fc.sample(inputArb, { seed: SEED, numRuns: PLANS });
const eventSets = await fc.sample(fc.array(eventMaker, { maxLength: 60 }), {
  seed: SEED,
  numRuns: MEALS,
});

/** The plans of the sampled cases, worked out once for every test. */
let planned: ReturnType<typeof schedule>[] | undefined;
function plans() {
  if (!planned) planned = inputs.map((input) => schedule(input));
  return planned;
}

function current() {
  return {
    plans: plans().map(digest),
    options: inputs.slice(0, OPTIONS).map((input) => {
      const small = { ...input, tasks: input.tasks.slice(0, 6) };
      const result = schedule(small);
      return digest([infeasibilityOptions(small, result, []), recommendations(small, result)]);
    }),
    meals: eventSets.map((makers, n) => {
      const events = eventsOf(makers);
      const busy = events.filter((e) => e.busy && !e.allDay);
      const to = now + (1 + (n % 20)) * DAY;
      return digest([
        buildSlots(settings, [], now, to, busy, events),
        placeMeals(settings, [], now, to, busy, events),
      ]);
    }),
  };
}

describe("fixtures dorados del motor", { timeout: 30_000 }, () => {
  it("el plan, las comidas, las opciones y las recomendaciones dan lo de siempre", async () => {
    await expect(`${JSON.stringify(current(), null, 2)}\n`).toMatchFileSnapshot(
      "./golden.fixture.json",
    );
  }, 60_000);

  it("los casos tienen de todo: planes que entran y que no", () => {
    const results = plans();
    expect(results.some((r) => r.feasible)).toBe(true);
    expect(results.some((r) => !r.feasible)).toBe(true);
    expect(new Set(results.map(digest)).size).toBeGreaterThan(PLANS / 2);
  });
});
