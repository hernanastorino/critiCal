import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { addDays, localParts, zonedInstant } from "../engine.js";
import type { AppData, AppEvent, AppTask } from "../model.js";
import {
  awakeUntil,
  earlyTrips,
  isRunning,
  progress,
  refreshPlan,
  routineWeek,
  splitPastSilos,
  toEngineTasks,
  weekStart,
} from "../planning.js";
import { accounts, act, DAY, HOUR, MIN, refreshed, TZ, tight } from "./kitB.js";

const dateOf = (instant: number) => localParts(TZ, instant).date;
const minuteOf = (instant: number) => localParts(TZ, instant).minuteOfDay;
const mondayOf = (instant: number) => zonedInstant(TZ, weekStart(TZ, instant), 0);

// --- Routines ------------------------------------------------------------------------------------

const routinesOf = (d: AppData, now: number) =>
  d.tasks.filter(
    (t) =>
      isRunning(t, now) &&
      t.kind === "habit" &&
      d.activities.some((a) => a.id === t.activityId && a.kind === "rutina"),
  );
const inWeek = (d: AppData, task: AppTask, monday: number) =>
  d.plan.filter((b) => b.taskId === task.id && b.start >= monday && b.start < monday + 7 * DAY);
/** The days of the week from today on; past midnight, the night before is still under way. */
const daysLeft = (now: number) =>
  7 - ((localParts(TZ, now).weekday + 6) % 7) + (minuteOf(now) < 60 ? 1 : 0);

/** Some blocks behind answered, whole or not done, and others left without an answer. */
function answered(d: AppData, now: number, how: readonly number[]): AppData {
  const over = d.plan.filter((b) => b.end <= now);
  return how.reduce((x, n, i) => {
    const block = over.at(i);
    if (!block || n === 0) return x;
    const [status, minutesDone] =
      n === 1 ? (["done", (block.end - block.start) / MIN] as const) : (["missed", 0] as const);
    const { id: blockId, taskId } = block;
    return act(
      x,
      { type: "checkIn", checkIn: { blockId, taskId, status, minutesDone, unitIds: [] } },
      now,
    );
  }, d);
}

describe("rutinas", () => {
  const some = accounts.filter((s) => routinesOf(s.data, s.now).length > 0);
  const busy = fc.oneof(
    some,
    tight.filter((s) => routinesOf(s.data, s.now).length > 0),
  );
  const replies = fc.array(fc.nat(2), { maxLength: 6 });

  // PRs: #300, #302, #308, #312, #434
  it("«Entra N de M»: N son las sesiones de la semana que no se perdieron, hechas, pasadas o por venir, y nunca son más que las pedidas", () => {
    let behind = 0;
    fc.assert(
      fc.property(some, replies, fc.constantFrom(0, 1, 3), (s, how, days) => {
        const now = s.now + days * DAY;
        const d = answered(refreshed(s.data, now), now, how);
        const missed = new Set(
          d.checkIns.filter((c) => c.status === "missed").map((c) => c.blockId),
        );
        for (const task of routinesOf(d, now)) {
          const blocks = inWeek(d, task, mondayOf(now)).filter((b) => !missed.has(b.id));
          const week = routineWeek(d, now, d.plan, task);
          // Sessions of a whole number of half hours: a block is a session.
          if ((task.sessionMinutes ?? 0) % 30 !== 0) continue;
          behind += blocks.filter((b) => b.end <= now).length;
          const asks = task.sessionsPerWeek ?? 0;
          expect(week?.placed).toBe(Math.min(week?.wanted ?? 0, blocks.length));
          expect(week?.wanted).toBeLessThanOrEqual(asks);
          expect(blocks.length).toBeLessThanOrEqual(asks);
        }
      }),
      { numRuns: 80 },
    );
    expect(behind).toBeGreaterThan(13);
  }, 180_000);

  // PRs: #147, #308
  it("la semana en que se crea, una rutina no pide más sesiones que los días que quedan, y la siguiente las pide todas", () => {
    fc.assert(
      fc.property(
        accounts,
        fc.integer({ min: 1, max: 7 }),
        fc.constantFrom(30, 60),
        (s, times, m) => {
          const step = { type: "saveRoutine" as const, name: "Yoga", sessionMinutes: m };
          const d = act(s.data, { ...step, sessionsPerWeek: times }, s.now);
          const task = d.tasks.find((t) => t.title === "Yoga");
          if (!task) throw new Error("no routine");
          const week = routineWeek(d, s.now, d.plan, task);
          expect(week?.wanted).toBeLessThanOrEqual(Math.min(times, daysLeft(s.now)));
          expect(inWeek(d, task, mondayOf(s.now)).length).toBeLessThanOrEqual(daysLeft(s.now));
          const next = mondayOf(s.now) + 7 * DAY;
          const later = routineWeek(d, s.now, d.plan, task, undefined, next + 12 * HOUR);
          expect(later?.wanted).toBe(times);
        },
      ),
      { numRuns: 60 },
    );
  }, 180_000);

  // PRs: #366
  it("la semana en que se crea, el estudio semanal pide la parte de los días que quedan, y la siguiente entero", () => {
    fc.assert(
      fc.property(accounts, fc.integer({ min: 2, max: 40 }), (s, quarters) => {
        const minutes = quarters * 15;
        const study: AppTask = {
          id: "nuevo",
          activityId: "geo",
          title: "Estudio Geografía",
          study: true,
          kind: "habit",
          estimateMinutes: minutes,
          minMinutes: minutes,
          sessionsPerWeek: Math.ceil(minutes / 60),
          sessionMinutes: 60,
          priority: 2,
          status: "active",
          units: [],
        };
        const d = act(s.data, { type: "saveTask", task: study }, s.now);
        const asks = (now: number) =>
          toEngineTasks(d, now).find((t) => t.id === "nuevo")?.remainingMinutes ?? 0;
        const share = (minutes * (7 - ((localParts(TZ, s.now).weekday + 6) % 7))) / 7;
        expect(Math.abs(asks(s.now) - share)).toBeLessThanOrEqual(1);
        expect(asks(mondayOf(s.now) + 7 * DAY + 12 * HOUR)).toBe(minutes);
      }),
      { numRuns: 50 },
    );
  }, 180_000);

  // PRs: #284, #366
  it("sin nada más que hacer, entran todas las sesiones que caben en los días que quedan, también si se atrasó", () => {
    let whole = 0;
    fc.assert(
      fc.property(some, fc.integer({ min: 1, max: 7 }), (s, times) => {
        const base = routinesOf(s.data, s.now).at(0);
        const own = s.data.activities.find((a) => a.id === base?.activityId);
        if (!base || !own) return;
        const task = {
          ...base,
          sessionsPerWeek: times,
          minMinutes: times * (base.sessionMinutes ?? 0),
        };
        const { validHours: _any, ...activity } = own;
        const alone = { ...s.data, tasks: [task], activities: [activity], events: [], plan: [] };
        const d = refreshed(alone, s.now);
        const placed = inWeek(d, task, mondayOf(s.now)).length;
        const days = daysLeft(s.now);
        // Whether today still holds one depends on the hour.
        expect(placed).toBeGreaterThanOrEqual(Math.min(times, days - 1));
        expect(placed).toBeLessThanOrEqual(Math.min(times, days));
        if (placed === times) whole += 1;
      }),
      { numRuns: 60 },
    );
    expect(whole).toBeGreaterThan(3);
  }, 180_000);

  // PRs: #218, #222, #434
  it("la semana próxima tiene todas sus sesiones, o dice cuánto falta, y el estudio no se las saca", () => {
    let sessions = 0;
    fc.assert(
      fc.property(busy, replies, (s, how) => {
        const d = answered(s.data, s.now, how);
        const next = mondayOf(s.now) + 7 * DAY;
        const routines = routinesOf(d, s.now);
        const ids = new Set(routines.map((t) => t.id));
        const plan = d.plan.filter((b) => ids.has(b.taskId));
        const only = refreshed({ ...d, tasks: routines, plan }, s.now);
        const status = new Map(refreshPlan(d, s.now).result.status.map((x) => [x.taskId, x]));
        for (const task of routines) {
          const mine = inWeek(d, task, next).length;
          sessions += mine;
          const lack = (task.sessionsPerWeek ?? 0) - mine;
          expect(lack).toBeGreaterThanOrEqual(0);
          // Known gap: a routine that asks nothing more of this week has no row where to say what the
          // next one lacks (planning.ts, `withMissing`). See docs/PROPIEDADES.md.
          const row = status.get(task.id);
          if (lack > 0 && row) expect(row.targetDeficit).toBeGreaterThan(0);
          expect(mine).toBe(inWeek(only, task, next).length);
        }
      }),
      { numRuns: 60 },
    );
    expect(sessions).toBeGreaterThan(20);
  }, 180_000);
});

// --- What is counted by the calendar -------------------------------------------------------------

describe("lo que se cuenta por fecha", () => {
  // PRs: #395
  it("las horas despierto hasta una fecha son la suma de las de cada día", () => {
    const quarter = 15 * MIN;
    fc.assert(
      fc.property(accounts, fc.integer({ min: 1, max: 13 * 96 }), fc.nat(5), (s, span, day) => {
        const date = addDays(dateOf(s.now), day);
        const overrides = [{ date, wake: 10 * 60, bed: 23 * 60 }];
        // With no events: a late night in the calendar moves the wake-up.
        const d = { ...s.data, events: [], overrides };
        const hours = d.settings.week.at(0);
        const [wake, bed] = [hours?.wake ?? 0, (hours?.bed ?? 0) || 1440];
        const awake = (at: number): boolean => {
          const own = dateOf(at) === date;
          const minute = minuteOf(at);
          const until = bed < wake ? 1440 : bed;
          if (minute >= (own ? 600 : wake) && minute < (own ? 1380 : until)) return true;
          // Bed after midnight: the first minutes of a day are the night of the one before.
          return bed < wake && minute < bed && dateOf(at - DAY) !== date;
        };
        let total = 0;
        for (let i = 0; i < span; i++) if (awake(s.now + i * quarter)) total += 15;
        expect(awakeUntil(d, s.now, s.now + span * quarter)).toBe(total);
      }),
      { numRuns: 60 },
    );
  }, 180_000);

  // PRs: #353
  it("si para llegar a algo hay que salir antes de levantarse, se avisa, y si no, no", () => {
    let warned = 0;
    let quiet = 0;
    const lead = fc.integer({ min: 0, max: 16 });
    fc.assert(
      fc.property(accounts, fc.integer({ min: 1, max: 6 }), lead, (s, day, quarters) => {
        const date = addDays(dateOf(s.now), day);
        const wake = s.data.settings.week.at(0)?.wake ?? 0;
        const start = zonedInstant(TZ, date, wake + quarters * 15);
        const event = {
          id: "clase",
          title: "Taller",
          start,
          end: start + HOUR,
          location: "Facultad",
        };
        const events: AppEvent[] = [{ ...event, busy: true, source: "demo" }];
        const said = earlyTrips({ ...s.data, events }, s.now).some((t) => t.event.id === "clase");
        // Twenty minutes in car and the margin.
        const early = quarters * 15 < 20 + s.data.settings.travelMarginMinutes;
        if (early) warned += 1;
        else quiet += 1;
        expect(said).toBe(early);
      }),
      { numRuns: 80 },
    );
    expect(Math.min(warned, quiet)).toBeGreaterThan(1);
  }, 180_000);

  // PRs: #238
  it("lo que vence desde el lunes de esta semana no está entre lo anterior", () => {
    fc.assert(
      fc.property(accounts, fc.array(fc.integer({ min: -400, max: 400 })), (s, hours) => {
        const task = s.data.tasks.find((t) => t.kind === "deliverable");
        if (!task) return;
        const tasks = hours.map((h, i) => ({ ...task, id: `v${i}`, deadline: s.now + h * HOUR }));
        const items = progress({ ...s.data, tasks }, s.now);
        const { current, past } = splitPastSilos(items, TZ, s.now);
        const days = (localParts(TZ, s.now).weekday + 6) % 7;
        const monday = addDays(dateOf(s.now), -days);
        const before = tasks.filter((t) => dateOf(t.deadline) < monday).map((t) => t.id);
        expect(past.map((p) => p.task.id).sort()).toEqual(before.sort());
        expect(current.length + past.length).toBe(items.length);
      }),
      { numRuns: 60 },
    );
  }, 180_000);
});
