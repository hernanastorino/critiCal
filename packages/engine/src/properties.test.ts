import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { placeMeals } from "./availability.js";
import { overlaps } from "./intervals.js";
import { selfShort } from "./options.js";
import { type ScheduleInput, type ScheduleResult, schedule } from "./scheduler.js";
import { activity, at, day, settings, task } from "./testing.js";
import { type TravelOptions, travelBuffers } from "./travel.js";
import {
  type CalendarEvent,
  type DayOverride,
  type MealKind,
  MINUTE,
  type PlanBlock,
  type Settings,
  type Task,
} from "./types.js";

const HALF = 30 * MINUTE;
const HOUR = 60 * MINUTE;
/** Monday 08:00. */
const now = at("2026-11-02", "08:00");
const DATES = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05"];
const ACTIVITIES = [
  activity("mate"),
  activity("fisica"),
  activity("quimica"),
  activity("gym", { academic: false }),
];
const ACADEMIC = new Set(["mate", "fisica", "quimica"]);

const base = (over: Partial<ScheduleInput>): ScheduleInput => ({
  now,
  horizonEnd: now + 7 * 24 * HOUR,
  settings,
  activities: ACTIVITIES,
  tasks: [],
  events: [],
  ...over,
});

/** Montevideo is UTC-3 all year. */
const local = (t: number) => {
  const d = new Date(t - 3 * HOUR);
  return { date: d.toISOString().slice(0, 10), minute: d.getUTCHours() * 60 + d.getUTCMinutes() };
};

/** The day a half hour counts for: the one of the last wake-up before it. */
function wakeDay(t: number, wakes: ReadonlyMap<string, number>): string {
  const { date, minute } = local(t);
  return minute < (wakes.get(date) ?? day.wake) ? local(t - 24 * HOUR).date : date;
}

const halves = (b: { start: number; end: number }) =>
  Array.from({ length: (b.end - b.start) / HALF }, (_, i) => b.start + i * HALF);

const lengthOf = (b: { start: number; end: number }) => (b.end - b.start) / MINUTE;

const pin = (taskId: string, activityId: string, start: number, slots: number): PlanBlock => ({
  id: `pin-${taskId}-${start}`,
  taskId,
  activityId,
  start,
  end: start + slots * HALF,
});

/** Drops the blocks that overlap an earlier one: pins never sit on top of each other. */
const apart = (blocks: PlanBlock[]) =>
  blocks.filter((b, i) => !blocks.slice(0, i).some((o) => overlaps(o, b)));

// ── Daily caps ──────────────────────────────────────────────────────────────

const IDS = ["mate", "fisica", "quimica", "gym"];

const capTasks = fc.tuple(
  ...IDS.map((id) =>
    fc
      .record({
        hours: fc.integer({ min: 1, max: 8 }),
        perDay: fc.constantFrom(undefined, 60, 120, 180),
      })
      .map(({ hours, perDay }) =>
        task(id, id, at("2026-11-06", "08:00"), {
          remainingMinutes: hours * 60,
          minRemainingMinutes: hours * 30,
          ...(perDay === undefined ? {} : { maxPerDayMinutes: perDay }),
        }),
      ),
  ),
);

const capInput = fc
  .record({
    tasks: capTasks,
    wakes: fc.array(fc.constantFrom(undefined, 6 * 60, 7 * 60, 9 * 60 + 30, 11 * 60), {
      minLength: DATES.length,
      maxLength: DATES.length,
    }),
    pins: fc.array(
      fc.record({
        day: fc.integer({ min: 1, max: 3 }),
        // Half hours from that day's wake-up: some blocks cross it.
        offset: fc.integer({ min: -4, max: 20 }),
        slots: fc.integer({ min: 1, max: 6 }),
        who: fc.constantFrom(...IDS),
      }),
      { maxLength: 6 },
    ),
    max: fc.integer({ min: 1, max: 3 }),
  })
  .map(({ tasks, wakes, pins, max }) => {
    const overrides: DayOverride[] = wakes.flatMap((wake, i) =>
      wake === undefined ? [] : [{ date: DATES.at(i) as string, wake }],
    );
    const byDate = new Map(overrides.map((o) => [o.date, o.wake as number]));
    const frozen = apart(
      pins.map((p) => {
        const date = DATES.at(p.day) as string;
        const wake = at(date, "00:00") + (byDate.get(date) ?? day.wake) * MINUTE;
        return pin(p.who, p.who, wake + p.offset * HALF, p.slots);
      }),
    );
    const input = base({
      tasks,
      frozen,
      overrides,
      settings: { ...settings, maxActivitiesPerDay: max },
    });
    return { input, wakes: byDate, max };
  });

interface Tally {
  materias: Set<string>;
  minutes: Map<string, number>;
}

/** Per wake-up day: the materias on it and each task's minutes. */
function tally(blocks: readonly PlanBlock[], wakes: ReadonlyMap<string, number>) {
  const days = new Map<string, Tally>();
  for (const b of blocks) {
    for (const t of halves(b)) {
      const date = wakeDay(t, wakes);
      const d = days.get(date) ?? { materias: new Set<string>(), minutes: new Map() };
      if (ACADEMIC.has(b.activityId)) d.materias.add(b.activityId);
      d.minutes.set(b.taskId, (d.minutes.get(b.taskId) ?? 0) + 30);
      days.set(date, d);
    }
  }
  return days;
}

/** What the plan added to a day stays within both caps, counting what was already pinned. */
function checkDay(added: Tally, pinned: Tally | undefined, max: number, tasks: readonly Task[]) {
  const all = new Set([...added.materias, ...(pinned?.materias ?? [])]);
  const grew = all.size > (pinned?.materias.size ?? 0);
  if (grew) expect(all.size).toBeLessThanOrEqual(max);
  for (const t of tasks) {
    const mine = added.minutes.get(t.id) ?? 0;
    if (mine === 0 || t.maxPerDayMinutes === undefined) continue;
    expect(mine + (pinned?.minutes.get(t.id) ?? 0)).toBeLessThanOrEqual(t.maxPerDayMinutes);
  }
}

// ── Excused tasks ───────────────────────────────────────────────────────────

const plainTask = (id: string) =>
  fc
    .record({
      activity: fc.constantFrom("mate", "fisica", "gym"),
      due: fc.integer({ min: 4, max: 96 }),
      min: fc.integer({ min: 1, max: 12 }),
      extra: fc.integer({ min: 0, max: 4 }),
    })
    .map((t) =>
      task(id, t.activity, now + t.due * HOUR, {
        minRemainingMinutes: t.min * 30,
        remainingMinutes: (t.min + t.extra) * 30,
      }),
    );

/** More minutes than the whole horizon has, or a routine that is allowed to fall behind. */
const excusedTask = fc.oneof(
  fc.integer({ min: 4, max: 150 }).map((due) =>
    task("x", "quimica", now + due * HOUR, {
      minRemainingMinutes: 12_000,
      remainingMinutes: 12_000,
    }),
  ),
  fc
    .record({ due: fc.integer({ min: 4, max: 150 }), times: fc.integer({ min: 1, max: 12 }) })
    .map(({ due, times }) =>
      task("x", "gym", now + due * HOUR, {
        minRemainingMinutes: times * 60,
        remainingMinutes: times * 60,
        sessionMinutes: 60,
        maxPerDayMinutes: 60,
        forgiving: true,
      }),
    ),
);

const slacks = (r: ScheduleResult) =>
  new Map(r.status.filter((s) => s.taskId !== "x").map((s) => [s.taskId, s.slack]));

/** What the tasks other than `x` lack of their minimums. */
const lackOfOthers = (r: ScheduleResult) =>
  r.status.filter((s) => s.taskId !== "x").reduce((sum, s) => sum + s.minDeficit, 0);

// ── Critical blocks ─────────────────────────────────────────────────────────

const restriction: fc.Arbitrary<Partial<Task>> = fc.oneof(
  { weight: 2, arbitrary: fc.constant({}) },
  fc.integer({ min: 0, max: 2 }).map((d) => ({
    avoid: [{ start: now + d * 24 * HOUR, end: now + (d + 1) * 24 * HOUR }],
  })),
  fc.integer({ min: 8, max: 15 }).map((h) => ({
    validHours: { all: { start: h * 60, end: (h + 5) * 60 } },
  })),
  fc.integer({ min: 2, max: 30 }).map((h) => ({ earliestStart: now + h * HOUR })),
  fc.constantFrom(60, 120).map((m) => ({ maxPerDayMinutes: m })),
);

const shortish = (id: string, activityId: string) =>
  fc
    .record({
      due: fc.integer({ min: 6, max: 72 }),
      min: fc.integer({ min: 4, max: 36 }),
      over: restriction,
    })
    .map(({ due, min, over }) =>
      task(id, activityId, now + due * HOUR, {
        minRemainingMinutes: min * 30,
        remainingMinutes: min * 30,
        ...over,
      }),
    );

/** `fill` has no minimum: nothing of its own ever makes its blocks critical. */
const fill = fc.integer({ min: 2, max: 20 }).map((h) =>
  task("fill", "gym", now + 100 * HOUR, {
    minRemainingMinutes: 0,
    remainingMinutes: h * 60,
  }),
);

/** Blocks already fixed of any of the tasks, early on: they take the room of the others. */
const criticalPins = fc
  .array(
    fc.record({
      who: fc.constantFrom(["a", "mate"], ["b", "fisica"], ["c", "gym"], ["fill", "gym"]),
      offset: fc.integer({ min: 0, max: 60 }),
      slots: fc.integer({ min: 1, max: 12 }),
    }),
    { maxLength: 4 },
  )
  .map((pins) =>
    apart(
      pins.map((p) =>
        pin(p.who.at(0) as string, p.who.at(1) as string, now + p.offset * HALF, p.slots),
      ),
    ),
  );

const criticalInput = fc
  .record({
    short: fc.tuple(shortish("a", "mate"), shortish("b", "fisica"), shortish("c", "gym")),
    fill,
    allowFreeTime: fc.boolean(),
    frozen: criticalPins,
  })
  .map((r) =>
    base({ tasks: [...r.short, r.fill], allowFreeTime: r.allowFreeTime, frozen: r.frozen }),
  );

/** Whether a task's own rules let it take that half hour. */
function allowed(t: Task, from: number, input: ScheduleInput): boolean {
  const { minute } = local(from);
  const hours = t.validHours?.all;
  return (
    from >= Math.max(input.now, t.earliestStart ?? input.now) &&
    from + HALF <= t.deadline &&
    !(t.avoid ?? []).some((a) => from < a.end && from + HALF > a.start) &&
    (!hours || (minute >= hours.start && minute + 30 <= hours.end)) &&
    (!ACADEMIC.has(t.activityId) || minute < day.freeFrom || !!input.allowFreeTime)
  );
}

function couldTake(t: Task, b: PlanBlock, input: ScheduleInput, r: ScheduleResult): boolean {
  return halves(b).some((h) => {
    const today = r.blocks
      .filter((x) => x.taskId === t.id && local(x.start).date === local(h).date)
      .reduce((sum, x) => sum + lengthOf(x), 0);
    return allowed(t, h, input) && today + 30 <= (t.maxPerDayMinutes ?? Number.POSITIVE_INFINITY);
  });
}

/** Critical exactly when a minimum that is missing (and could fit alone) could use the block. */
function checkCritical(input: ScheduleInput): number {
  const r = schedule(input);
  const excused = new Set(selfShort(input, r));
  const missing = new Set(
    r.status.filter((s) => s.minDeficit > 0 && !excused.has(s.taskId)).map((s) => s.taskId),
  );
  const short = input.tasks.filter((t) => missing.has(t.id));
  // What is fixed gives its time to nobody.
  for (const b of r.blocks.filter((x) => !x.frozen)) {
    const wanted = short.some((t) => couldTake(t, b, input, r));
    if (wanted) expect(b.level).toBe("critical");
    if (b.taskId === "fill") expect(b.level === "critical").toBe(wanted);
  }
  return short.length;
}

// ── Cost ────────────────────────────────────────────────────────────────────

/** The activities of an input, counting the plan runs: each one reads them once. */
function countingRuns() {
  const activities = [...ACTIVITIES];
  const count = { runs: 0 };
  Object.defineProperty(activities, "map", {
    value: (...args: Parameters<typeof activities.map>) => {
      count.runs += 1;
      return Array.prototype.map.apply(activities, args);
    },
  });
  return { activities, count };
}

// ── Routines ────────────────────────────────────────────────────────────────

const routine = (
  from: number,
  id: string,
  session: number,
  total: number,
  over: Partial<Task> = {},
) =>
  base({
    now: from,
    horizonEnd: from + 16 * 24 * HOUR,
    activities: [
      // As Settings creates one: the session cap is the session itself.
      activity(id, {
        academic: false,
        maxSessionMinutes: Math.max(session, 30),
        minBlockMinutes: Math.min(session, 60),
      }),
    ],
    tasks: [
      task(id, id, from + 15 * 24 * HOUR, {
        remainingMinutes: total,
        minRemainingMinutes: total,
        sessionMinutes: session,
        maxPerDayMinutes: session,
        fixedTarget: true,
        ...over,
      }),
    ],
  });

const anyNow = fc.integer({ min: 0, max: 7 * 48 }).map((h) => now + h * HALF);
const session = fc.integer({ min: 1, max: 8 }).map((x) => x * 15);

const placedMinutes = (r: ScheduleResult) => r.blocks.reduce((s, b) => s + lengthOf(b), 0);

/** A plan, then another one later with what was already done or is under way. */
function refreshed(input: ScheduleInput, later: number) {
  const first = schedule(input);
  const pastWork = first.blocks.filter((b) => b.end <= later);
  const frozen = first.blocks.filter((b) => b.start < later && b.end > later);
  const second = schedule({ ...input, now: later, pastWork, frozen });
  return { done: pastWork.length, blocks: [...pastWork, ...second.blocks] };
}

// ── Meals ───────────────────────────────────────────────────────────────────

const KINDS: MealKind[] = ["desayuno", "almuerzo", "cena"];
const THREE_MEALS = [
  { kind: "desayuno" as const, start: 8 * 60 + 30, end: 9 * 60 },
  { kind: "almuerzo" as const, start: 13 * 60, end: 14 * 60 },
  { kind: "cena" as const, start: 21 * 60, end: 21 * 60 + 30 },
];
const mealSettings: Settings = {
  ...settings,
  week: settings.week.map((d) => ({ ...d, meals: THREE_MEALS })),
};

const fixedEvents = fc
  .array(
    fc.record({
      start: fc.integer({ min: 0, max: 4 * 48 }),
      slots: fc.integer({ min: 1, max: 14 }),
    }),
    { maxLength: 14 },
  )
  .map((list) =>
    list.map((e) => ({ start: now + e.start * HALF, end: now + (e.start + e.slots) * HALF })),
  );

const wakeUps = (max: number) =>
  fc.array(fc.option(fc.integer({ min: 12, max }), { nil: undefined }), {
    minLength: DATES.length,
    maxLength: DATES.length,
  });

const wakeOverrides = (halfHours: (number | undefined)[]): DayOverride[] =>
  halfHours.flatMap((w, i) =>
    w === undefined ? [] : [{ date: DATES.at(i) as string, wake: w * 30 }],
  );

const mealsFor = (overrides: DayOverride[], busy: { start: number; end: number }[]) =>
  placeMeals(mealSettings, overrides, at("2026-11-02", "00:00"), at("2026-11-06", "00:00"), busy);

const wakeAt = (overrides: DayOverride[], date: string) =>
  at(date, "00:00") + (overrides.find((o) => o.date === date)?.wake ?? day.wake) * MINUTE;

const piece: fc.Arbitrary<Partial<DayOverride>> = fc.oneof(
  fc.integer({ min: 12, max: 22 }).map((w) => ({ wake: w * 30 })),
  fc.integer({ min: 40, max: 48 }).map((b) => ({ bed: b * 30 })),
  fc.constant({ asWeekday: 0 }),
  fc.constantFrom(...KINDS).map((kind) => ({ meals: [{ kind, skip: true }] })),
  fc
    .record({ kind: fc.constantFrom(...KINDS), start: fc.integer({ min: 14, max: 44 }) })
    .map((c) => ({ meals: [{ kind: c.kind, start: c.start * 30 }] })),
);

/** One override with everything the pieces say (the later one wins; meal choices add up). */
function combined(date: string, pieces: Partial<DayOverride>[]): DayOverride {
  const meals = pieces.flatMap((p) => p.meals ?? []);
  return Object.assign({ date }, ...pieces, { meals }) as DayOverride;
}

// ── Travel ──────────────────────────────────────────────────────────────────

const PLACES = ["home", "a", "b", "c"];
const located = (id: string, start: number, slots: number, location: string): CalendarEvent => ({
  id,
  title: id,
  start,
  end: start + slots * HALF,
  busy: true,
  location,
});

const trip = fc.option(fc.constantFrom(0, 10, 25, 60), { nil: undefined });

const travel = (there: number | undefined, margin: number, unknown?: string): TravelOptions => ({
  home: "home",
  resolvePlace: (l) => (l === unknown ? undefined : l),
  travelMinutes: () => there,
  marginMinutes: margin,
  returnHomeAfterMinutes: 120,
});

const nonEmpty = (events: CalendarEvent[], opts: TravelOptions) =>
  travelBuffers(events, opts).busy.filter((i) => i.end > i.start);

const dayEvents = fc
  .array(
    fc.record({
      start: fc.integer({ min: 0, max: 24 }),
      slots: fc.integer({ min: 1, max: 6 }),
      place: fc.constantFrom(...PLACES),
    }),
    { minLength: 1, maxLength: 6 },
  )
  .map((list) =>
    list.map((e, i) => located(`e${i}`, now + e.start * HALF, e.slots, e.place as string)),
  );

/** Two events where the second starts during the first, and ends inside it or after it. */
const clash = fc
  .record({
    slots: fc.integer({ min: 2, max: 8 }),
    into: fc.integer({ min: 0, max: 7 }),
    after: fc.integer({ min: -6, max: 4 }),
    from: fc.constantFrom(...PLACES),
    to: fc.constantFrom(...PLACES),
  })
  .map((c) => {
    const into = c.into % c.slots;
    return [
      located("first", now + 4 * HOUR, c.slots, c.from),
      located("second", now + 4 * HOUR + into * HALF, Math.max(1, c.slots - into + c.after), c.to),
    ];
  });

describe("engine properties: the plan", () => {
  // PRs: #10, #13, #119
  it("never adds past the daily caps, counting each pinned half hour on its wake-up day", async () => {
    await fc.assert(
      fc.property(capInput, ({ input, wakes, max }) => {
        const r = schedule(input);
        const pinned = tally(input.frozen ?? [], wakes);
        const planned = tally(
          r.blocks.filter((b) => !b.frozen),
          wakes,
        );
        for (const [date, added] of planned) {
          checkDay(added, pinned.get(date), max, input.tasks);
        }
      }),
      { numRuns: 400 },
    );
  }, 180_000);

  // PRs: #119
  it("routines never take one of the day's places for materias", async () => {
    const routinePins = fc.array(fc.integer({ min: 0, max: 20 }), { minLength: 3, maxLength: 3 });
    await fc.assert(
      fc.property(routinePins, fc.integer({ min: 1, max: 6 }), (offsets, hours) => {
        const frozen = offsets.map((o, i) =>
          pin("gym", "gym", at(DATES.at(i) as string, "08:00") + o * HALF, 2),
        );
        const materia = task("m", "mate", at("2026-11-04", "19:00"), {
          remainingMinutes: hours * 60,
          minRemainingMinutes: hours * 60,
        });
        const r = schedule(
          base({
            tasks: [materia, task("gym", "gym", at("2026-11-08", "08:00"))],
            frozen,
            settings: { ...settings, maxActivitiesPerDay: 1 },
          }),
        );
        expect(r.status.find((s) => s.taskId === "m")?.targetDeficit).toBe(0);
      }),
      { numRuns: 40 },
    );
  }, 180_000);

  // PRs: #150, #283
  it("a task that fits nowhere, or a forgiven routine, leaves everyone else's slack alone", async () => {
    const others = fc.tuple(plainTask("a"), plainTask("b"), plainTask("c"));
    await fc.assert(
      fc.property(others, excusedTask, (tasks, x) => {
        const without = schedule(base({ tasks }));
        const withX = schedule(base({ tasks: [...tasks, x] }));
        expect(slacks(withX)).toEqual(slacks(without));
      }),
      { numRuns: 150 },
    );
  }, 180_000);

  it("a task that fits nowhere makes no other minimum fall short", async () => {
    let reached = 0;
    const others = fc.tuple(plainTask("a"), plainTask("b"), plainTask("c"));
    await fc.assert(
      fc.property(others, excusedTask, (tasks, x) => {
        const without = schedule(base({ tasks }));
        const input = base({ tasks: [...tasks, x] });
        const withX = schedule(input);
        // One at a time: with another that fits nowhere, what is lacking has two causes.
        if (selfShort(input, withX).join() !== "x") return;
        reached += 1;
        expect(lackOfOthers(withX)).toBeLessThanOrEqual(lackOfOthers(without));
      }),
      { numRuns: 300 },
    );
    expect(reached).toBeGreaterThan(0);
  }, 180_000);

  // PRs: #22, #119
  it("a block is critical when a missing minimum could use it, and only then", async () => {
    let reached = 0;
    await fc.assert(
      fc.property(criticalInput, (input) => {
        reached += checkCritical(input);
      }),
      { numRuns: 200 },
    );
    expect(reached).toBeGreaterThan(0);
  }, 180_000);

  // PRs: #120
  it("a pinned block's level comes from today's plan, not from the one it was saved with", async () => {
    const levels = fc.constantFrom("ok" as const, "warn" as const, "critical" as const);
    await fc.assert(
      fc.property(plainTask("a"), fc.integer({ min: 0, max: 8 }), levels, (t, offset, level) => {
        const block = pin("a", t.activityId, now + offset * HALF, 1);
        const run = (saved: "ok" | "critical") =>
          schedule(base({ tasks: [t], frozen: [{ ...block, level: saved }] })).blocks.find(
            (b) => b.frozen,
          )?.level;
        expect(run(level === "critical" ? "critical" : "ok")).toBe(run("ok"));
        expect(run("critical")).toBe(run("ok"));
      }),
      { numRuns: 60 },
    );
  }, 180_000);

  // PRs: #151
  it("checks once per input whether a short task fits alone, however many plans are made", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 4 }),
        fc.integer({ min: 2, max: 6 }),
        (short, plans) => {
          const { activities, count } = countingRuns();
          const tasks = Array.from({ length: short }, (_, i) =>
            task(`s${i}`, "mate", now + 10 * HOUR, { minRemainingMinutes: 6000 }),
          );
          const input = base({ tasks, activities });
          for (let i = 0; i < plans; i++) schedule({ ...input, tasks: [...tasks] });
          expect(count.runs).toBe(plans + short);
        },
      ),
      { numRuns: 20 },
    );
  }, 180_000);

  // PRs: #312
  it("plans every session of a routine whole, one a day, whatever it lasts", async () => {
    await fc.assert(
      fc.property(anyNow, session, fc.integer({ min: 1, max: 6 }), (from, length, times) => {
        const input = routine(from, "bici", length, times * length);
        const r = schedule(input);
        expect(r.status[0]?.minDeficit).toBe(0);
        expect(new Set(r.blocks.map((b) => local(b.start).date)).size).toBe(times);
        for (const b of r.blocks) expect(lengthOf(b)).toBeGreaterThanOrEqual(length);
      }),
      { numRuns: 100 },
    );
  }, 180_000);

  // PRs: #330
  it("reserves exactly a weekly total, rounded up to the grid and never more", async () => {
    const total = fc.integer({ min: 3, max: 72 }).map((x) => x * 5);
    const length = fc.constantFrom(30, 45, 60, 90);
    await fc.assert(
      fc.property(anyNow, length, total, (from, sessionMinutes, minutes) => {
        const input = routine(from, "silo", sessionMinutes, minutes, { exactMinutes: true });
        const r = schedule(input);
        expect(placedMinutes(r)).toBe(Math.ceil(minutes / 30) * 30);
      }),
      { numRuns: 100 },
    );
  }, 180_000);

  // PRs: #434
  it("never plans a second session of a routine on a day that already had one", async () => {
    let reached = 0;
    const elapsed = fc.integer({ min: 1, max: 6 * 48 });
    await fc.assert(
      fc.property(anyNow, fc.integer({ min: 2, max: 8 }), elapsed, (from, times, later) => {
        const input = routine(from, "gym", 60, times * 60);
        const { done, blocks } = refreshed(input, from + later * HALF);
        const days = blocks.map((b) => local(b.start).date);
        expect(new Set(days).size).toBe(days.length);
        reached += done;
      }),
      { numRuns: 100 },
    );
    expect(reached).toBeGreaterThan(0);
  }, 180_000);
});

describe("engine properties: meals", () => {
  // PRs: #62, #80
  it("every meal of every day is there, at its time when nothing fixed is on it", async () => {
    await fc.assert(
      fc.property(wakeUps(20), fixedEvents, (halfHours, busy) => {
        const overrides = wakeOverrides(halfHours);
        const meals = mealsFor(overrides, busy);
        for (const date of DATES) {
          const kinds = meals.filter((m) => m.date === date).map((m) => m.kind);
          expect(kinds).toEqual(KINDS);
        }
        for (const m of meals) {
          const free = !busy.some((b) => overlaps(b, m.preferred));
          const awake = m.preferred.start >= wakeAt(overrides, m.date);
          if (free && awake) expect(m.at).toEqual(m.preferred);
        }
      }),
      { numRuns: 200 },
    );
  }, 180_000);

  // PRs: #142
  it("no meal falls while asleep, however late the wake-up", async () => {
    let late = 0;
    await fc.assert(
      fc.property(wakeUps(44), fixedEvents, (halfHours, busy) => {
        const overrides = wakeOverrides(halfHours);
        for (const m of mealsFor(overrides, busy)) {
          const up = wakeAt(overrides, m.date);
          expect(m.at?.start).toBeGreaterThanOrEqual(up);
          expect(m.at?.end).toBeLessThanOrEqual(at(m.date, "00:00") + 24 * HOUR);
          if (m.kind === "desayuno") expect(up).toBeLessThan(at(m.date, "13:00"));
          if (up >= at(m.date, "13:00")) late += 1;
        }
      }),
      { numRuns: 200 },
    );
    expect(late).toBeGreaterThan(0);
  }, 180_000);

  // PRs: #80
  it("several overrides of one day add up to the one that says it all", async () => {
    const pieces = fc.array(piece, { minLength: 2, maxLength: 4 });
    await fc.assert(
      fc.property(pieces, fc.integer({ min: 0, max: 3 }), fixedEvents, (list, index, busy) => {
        const date = DATES.at(index) as string;
        const apartOnes = list.map((p) => ({ date, ...p }));
        expect(mealsFor(apartOnes, busy)).toEqual(mealsFor([combined(date, list)], busy));
      }),
      { numRuns: 100 },
    );
  }, 180_000);
});

describe("engine properties: travel", () => {
  // PRs: #317
  it("reserves no trip inside either of two events that overlap", async () => {
    await fc.assert(
      fc.property(clash, trip, fc.integer({ min: 0, max: 15 }), (events, there, margin) => {
        for (const b of nonEmpty(events, travel(there, margin))) {
          for (const e of events) expect(overlaps(b, e)).toBe(false);
        }
      }),
      { numRuns: 200 },
    );
  });

  // PRs: #336
  it("reserves nothing for trips known to take 0 minutes, margin included", async () => {
    await fc.assert(
      fc.property(dayEvents, fc.integer({ min: 1, max: 15 }), (events, margin) => {
        expect(nonEmpty(events, travel(0, margin))).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });

  // PRs: #336
  it("an unknown trip is not a 0-minute one: the margin is still reserved on the way there", async () => {
    await fc.assert(
      fc.property(fc.constantFrom("a", "b"), trip, fc.integer({ min: 1, max: 15 }), (p, t, m) => {
        const event = located("e", now + 4 * HOUR, 2, p);
        const there = nonEmpty([event], travel(t, m)).filter((b) => b.end === event.start);
        const expected = t === 0 ? [] : [event.start - ((t ?? 0) + m) * MINUTE];
        expect(there.map((b) => b.start)).toEqual(expected);
      }),
      { numRuns: 60 },
    );
  });
});
