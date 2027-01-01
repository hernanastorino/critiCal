import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  infeasibilityOptions,
  type OptionKind,
  type PlanOption,
  selfShort,
  targetOptions,
} from "./options.js";
import { type ScheduleInput, schedule } from "./scheduler.js";
import { activity, at, settings, task } from "./testing.js";
import { MINUTE, type PlanBlock, type Task } from "./types.js";

const HOUR = 60 * MINUTE;
/** Monday 08:00. */
const now = at("2026-11-02", "08:00");

const base = (over: Partial<ScheduleInput>): ScheduleInput => ({
  now,
  horizonEnd: now + 7 * 24 * HOUR,
  settings,
  activities: [activity("mate"), activity("fisica"), activity("gym", { academic: false })],
  tasks: [],
  events: [],
  ...over,
});

/**
 * A task that fits with the time to itself: at most 4 h of minimum and at least 10 h
 * (from 08:00) to do it. Several of them together often do not fit.
 */
const fitting = (id: string) =>
  fc
    .record({
      activity: fc.constantFrom("mate", "fisica", "gym"),
      due: fc.integer({ min: 10, max: 34 }),
      min: fc.integer({ min: 3, max: 48 }),
      // Sometimes far more hours than fit, so the targets alone are short.
      extra: fc.oneof(fc.integer({ min: 0, max: 40 }), fc.integer({ min: 100, max: 400 })),
      priority: fc.integer({ min: 1, max: 3 }),
      mvp: fc.option(fc.integer({ min: 1, max: 8 }), { nil: undefined }),
      units: fc.array(fc.integer({ min: 1, max: 6 }), { maxLength: 3 }),
    })
    .map((t) =>
      task(id, t.activity, now + t.due * HOUR, {
        minRemainingMinutes: t.min * 5,
        remainingMinutes: (t.min + t.extra) * 5,
        priority: t.priority,
        ...(t.mvp === undefined ? {} : { mvpMinutes: t.mvp * 15 }),
        units: t.units.map((m, i) => ({
          id: `u${i}`,
          title: `u${i}`,
          minutes: m * 15,
          weight: i + 1,
        })),
      }),
    );

/** More one-a-day sessions than there are days before the deadline: short by a little. */
const tooOften = fc
  .record({ days: fc.integer({ min: 1, max: 3 }), more: fc.integer({ min: 1, max: 3 }) })
  .map(({ days, more }) =>
    task("x", "gym", now + days * 24 * HOUR, {
      minRemainingMinutes: (days + more) * 60,
      remainingMinutes: (days + more) * 60,
      sessionMinutes: 60,
      maxPerDayMinutes: 60,
    }),
  );

/** More minimum than there are hours before its deadline: short by a lot. */
const tooLong = fc
  .integer({ min: 10, max: 34 })
  .map((due) =>
    task("x", "mate", now + due * HOUR, { minRemainingMinutes: 6000, remainingMinutes: 6000 }),
  );

/** A task that fits in no way, or none. */
const hopeless = fc.option(fc.oneof(tooOften, tooLong), { nil: undefined });

/** Many tasks of a few minutes for one morning: the share of each is less than a minute. */
const swarm = fc
  .record({
    count: fc.integer({ min: 20, max: 60 }),
    minutes: fc.integer({ min: 1, max: 12 }),
    due: fc.integer({ min: 1, max: 4 }),
  })
  .map(({ count, minutes, due }) =>
    base({
      tasks: Array.from({ length: count }, (_, i) =>
        task(`s${i}`, "mate", now + due * HOUR, {
          minRemainingMinutes: minutes,
          remainingMinutes: minutes,
        }),
      ),
    }),
  );

const crowded = fc
  .record({
    tasks: fc.tuple(fitting("a"), fitting("b"), fitting("c"), fitting("d")),
    count: fc.integer({ min: 1, max: 4 }),
    x: hopeless,
    allowFreeTime: fc.boolean(),
  })
  .map((r) => {
    const tasks = r.tasks.slice(0, r.count);
    return base({ tasks: r.x ? [...tasks, r.x] : tasks, allowFreeTime: r.allowFreeTime });
  });

const optionsOf = (input: ScheduleInput): PlanOption[] => {
  const r = schedule(input);
  return r.feasible ? targetOptions(input, r) : infeasibilityOptions(input, r);
};

/** The tasks an option changed, as they were and as it leaves them. */
function changes(input: ScheduleInput, o: PlanOption): [Task, Task][] {
  const after = new Map(o.input.tasks.map((t) => [t.id, t]));
  return input.tasks.flatMap((t): [Task, Task][] => {
    const next = after.get(t.id);
    return next && next !== t ? [[t, next]] : [];
  });
}

/** An hour figure an option wrote is a quarter hour; a minimum under one stays as it was. */
function quarter(was: number, is: number): void {
  if (is !== was && is >= 15) expect(is % 15).toBe(0);
}

const WRITES_FIGURES = new Set<OptionKind>(["lower-minimum", "proportional", "minimum-only"]);

function checkFigures(input: ScheduleInput, o: PlanOption): void {
  expect(o.label).not.toMatch(/(^|[ (])0 ?(%|m\b|h\b)/);
  // «Priorizar» only leaves parts out (SPEC §5): the minimum they cover can reach 0.
  if (o.kind === "prioritize") return;
  for (const [was, is] of changes(input, o)) {
    if (was.minRemainingMinutes > 0) expect(is.minRemainingMinutes).toBeGreaterThan(0);
    expect(is.remainingMinutes).toBeGreaterThan(0);
    expect(is.minRemainingMinutes).toBeLessThanOrEqual(was.minRemainingMinutes);
    if (!WRITES_FIGURES.has(o.kind)) continue;
    quarter(was.minRemainingMinutes, is.minRemainingMinutes);
    quarter(was.remainingMinutes, is.remainingMinutes);
  }
}

/** How much the minimums that could be met are short. */
function fixableDeficit(input: ScheduleInput): number {
  return schedule(input)
    .status.filter((s) => s.taskId !== "x")
    .reduce((sum, s) => sum + s.minDeficit, 0);
}

/** A cut to a task that fits alone never exceeds what those tasks lack (to a quarter hour). */
function checkCuts(input: ScheduleInput, o: PlanOption, missing: number): void {
  for (const [was, is] of changes(input, o)) {
    if (was.id === "x" || o.kind === "use-free-time") continue;
    expect(missing).toBeGreaterThan(0);
    // A smaller version or whole units left out have their own size.
    if (o.kind !== "lower-minimum" && o.kind !== "proportional") continue;
    expect(was.minRemainingMinutes - is.minRemainingMinutes).toBeLessThanOrEqual(missing + 15);
  }
}

describe("engine properties: options", () => {
  // PRs: #16, #343
  it("no option offers zero, and the figures it writes are quarter hours", async () => {
    let reached = 0;
    await fc.assert(
      fc.property(crowded, (input) => {
        for (const o of optionsOf(input)) {
          checkFigures(input, o);
          reached += changes(input, o).length;
        }
      }),
      { numRuns: 120 },
    );
    expect(reached).toBeGreaterThan(0);
  }, 180_000);

  it("«Un poco de todo» leaves no minimum at zero, however many short tasks there are", async () => {
    let shared = 0;
    await fc.assert(
      fc.property(swarm, (input) => {
        for (const o of optionsOf(input)) {
          if (o.kind === "proportional") shared += 1;
          checkFigures(input, o);
        }
      }),
      { numRuns: 25 },
    );
    expect(shared).toBeGreaterThan(0);
  }, 180_000);

  // PRs: #119, #120
  it("a task that fits nowhere gets its own way out and costs the others nothing", async () => {
    let mixed = 0;
    await fc.assert(
      fc.property(crowded, (input) => {
        fc.pre(input.tasks.some((t) => t.id === "x"));
        const options = optionsOf(input);
        expect(options.map((o) => o.id)).toContain("drop:x");
        const missing = fixableDeficit(input);
        for (const o of options) checkCuts(input, o, missing);
        if (missing > 0) mixed += 1;
      }),
      { numRuns: 80 },
    );
    expect(mixed).toBeGreaterThan(0);
  }, 180_000);

  // PRs: #364
  it("previews a bounded number of options per kind, however many tasks there are", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 25, max: 45 }), fc.integer({ min: 1, max: 4 }), (n, hours) => {
        const tasks = Array.from({ length: n }, (_, i) =>
          task(`t${i}`, "mate", now + 10 * HOUR, {
            minRemainingMinutes: hours * 60,
            remainingMinutes: hours * 60,
            mvpMinutes: 15,
          }),
        );
        const counts = new Map<OptionKind, number>();
        for (const o of optionsOf(base({ tasks }))) {
          counts.set(o.kind, (counts.get(o.kind) ?? 0) + 1);
        }
        expect(counts.get("drop")).toBeGreaterThan(0);
        // SPEC §18.8: the first 20 tasks.
        for (const count of counts.values()) expect(count).toBeLessThanOrEqual(20);
      }),
      { numRuns: 4 },
    );
  }, 180_000);

  // PRs: #308
  it("what other tasks hold pinned never makes a routine «not fit even alone»", async () => {
    let reached = 0;
    const times = fc.integer({ min: 1, max: 4 });
    const held = fc.integer({ min: 1, max: 96 }).map((slots): PlanBlock => {
      const start = now;
      return { id: "p", taskId: "a", activityId: "mate", start, end: start + slots * 30 * MINUTE };
    });
    await fc.assert(
      fc.property(times, held, (n, pinned) => {
        // One session a day with more days than sessions: alone, it always fits.
        const gym = task("g", "gym", now + (n + 1) * 24 * HOUR, {
          minRemainingMinutes: n * 60,
          remainingMinutes: n * 60,
          sessionMinutes: 60,
          maxPerDayMinutes: 60,
        });
        const input = base({ tasks: [gym, task("a", "mate", now + 150 * HOUR)], frozen: [pinned] });
        const r = schedule(input);
        expect(selfShort(input, r)).not.toContain("g");
        if (r.status.some((s) => s.taskId === "g" && s.minDeficit > 0)) reached += 1;
      }),
      { numRuns: 150 },
    );
    expect(reached).toBeGreaterThan(0);
  }, 180_000);

  // PRs: #323
  it("a forgiven routine that is short never takes «Empezar antes» away", async () => {
    let reached = 0;
    const study = fc.record({
      day: fc.integer({ min: 2, max: 4 }),
      hours: fc.integer({ min: 4, max: 12 }),
    });
    await fc.assert(
      fc.property(study, fc.integer({ min: 8, max: 12 }), ({ day, hours }, times) => {
        const held = task("m", "mate", now + day * 24 * HOUR, {
          minRemainingMinutes: hours * 60,
          remainingMinutes: hours * 60,
          earliestStart: now + day * 24 * HOUR - 2 * HOUR,
        });
        // More sessions than there are days: always short.
        const gym = task("g", "gym", now + 6 * 24 * HOUR, {
          minRemainingMinutes: times * 60,
          remainingMinutes: times * 60,
          sessionMinutes: 60,
          maxPerDayMinutes: 60,
          forgiving: true,
        });
        const offered = (tasks: Task[]) =>
          optionsOf(base({ tasks })).find((o) => o.id === "start-earlier:m")?.startAt;
        const alone = offered([held]);
        expect(offered([held, gym])).toBe(alone);
        if (alone !== undefined) reached += 1;
      }),
      { numRuns: 25 },
    );
    expect(reached).toBeGreaterThan(0);
  }, 180_000);
});
