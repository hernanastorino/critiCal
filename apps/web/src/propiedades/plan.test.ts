import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  addDays,
  type Interval,
  localParts,
  type MealKind,
  overlaps,
  type PlanBlock,
  zonedInstant,
} from "../engine.js";
import type { AppData, AppEvent } from "../model.js";
import {
  endOfDay,
  isPinned,
  mealOutOfOrder,
  mealOverPin,
  mealTimes,
  pinClashes,
  travelIntervals,
  weekStart,
} from "../planning.js";
import { loadDemo } from "../store.js";
import {
  accounts,
  act,
  anyEdit,
  anyNow,
  at,
  blockKey,
  type Chosen,
  DAY,
  HOUR,
  MIN,
  planKeys,
  refreshed,
  type Step,
  starts,
  stepOf,
  TZ,
  withClash,
} from "./kitB.js";

const dateOf = (instant: number) => localParts(TZ, instant).date;
const minuteOf = (instant: number) => localParts(TZ, instant).minuteOfDay;
const mondayOf = (instant: number) => zonedInstant(TZ, weekStart(TZ, instant), 0);
const byKey = (a: PlanBlock, b: PlanBlock) => a.start - b.start || (a.id < b.id ? -1 : 1);

/** The pairs of blocks that share a minute. */
function doubled(blocks: readonly PlanBlock[]): string[] {
  const sorted = [...blocks].sort(byKey);
  return sorted.flatMap((b, i) =>
    sorted.slice(i + 1).some((c) => overlaps(b, c)) ? [blockKey(b)] : [],
  );
}

// --- Any sequence of actions ---------------------------------------------------------------------

/** One thing done after some time: an edit, the ↶ or only opening the app again. */
interface Turn {
  wait: number;
  open: boolean;
  back: boolean;
  c: Chosen;
}
const turn: fc.Arbitrary<Turn> = fc.record({
  wait: fc.constantFrom(0, 0, 1, 45, 3 * 60, 26 * 60),
  open: fc.boolean(),
  back: fc.integer({ min: 0, max: 4 }).map((n) => n === 0),
  c: anyEdit,
});

const closed = (d: AppData) =>
  new Set(d.tasks.filter((t) => t.status !== "active").map((t) => t.id));

const keyOf = (b: PlanBlock) => [b.id, b.taskId, b.start, b.end].join("|");

/**
 * What happened stays: ended blocks are the same (while their task is) and none is new. Only the
 * ↶ of a deletion brings some back, and only ones that had begun when seen (`begun`).
 */
function pastStands(
  before: AppData,
  after: AppData,
  now: number,
  name: string,
  begun: ReadonlySet<string>,
): void {
  const alive = new Set(after.tasks.map((t) => t.id));
  const was = before.plan.filter((b) => b.end <= now && alive.has(b.taskId)).map(keyOf);
  const had = new Set(before.tasks.map((t) => t.id));
  const old = after.plan.filter((b) => b.end <= now || b.start < now);
  // With no task there is no block.
  expect([name, old.filter((b) => !alive.has(b.taskId))]).toEqual([name, []]);
  const back = old.filter((b) => name === "↶" && !had.has(b.taskId)).map(keyOf);
  expect([name, back.filter((k) => !begun.has(k))]).toEqual([name, []]);
  const is = old.filter((b) => b.end <= now && had.has(b.taskId)).map(keyOf);
  expect([name, is.sort()]).toEqual([name, was.sort()]);
  const known = new Set(before.plan.map((b) => b.id));
  const early = after.plan
    .filter((b) => b.start < now && had.has(b.taskId) && !known.has(b.id))
    .map(keyOf);
  expect([name, early]).toEqual([name, []]);
}

/** Today's blocks ahead on top of an event or a trip, that no question names. */
function unasked(d: AppData, now: number): string[] {
  const busy: Interval[] = [
    ...d.events.filter(
      (e) => e.busy && !e.allDay && !d.movedEvents?.some((m) => m.eventId === e.id),
    ),
    ...travelIntervals(d),
  ];
  const named = new Set(d.proposals.flatMap((p) => p.conflicts));
  return d.plan
    .filter((b) => b.start > now && !isPinned(b) && !named.has(b.id))
    .filter((b) => busy.some((e) => overlaps(e, b)))
    .map(blockKey);
}

function planStands(d: AppData, now: number, name: string): void {
  const off = closed(d);
  const ids = new Set(d.tasks.map((t) => t.id));
  const ahead = [...d.plan, ...(d.pins ?? [])].filter((b) => b.start > now);
  expect([name, ahead.filter((b) => off.has(b.taskId) || !ids.has(b.taskId))]).toEqual([name, []]);
  const free = d.plan.filter((b) => b.end > now && !isPinned(b));
  expect([name, doubled(free)]).toEqual([name, []]);
  for (const a of d.applied ?? []) {
    if (a.before.length > 0) expect(a.before.some((t) => ids.has(t.id))).toBe(true);
  }
}

describe("cualquier secuencia de acciones", () => {
  // PRs: #35, #54, #115, #286, #317, #378, #441
  it("lo pasado no cambia, nada por delante es de algo cerrado o borrado y ningún bloque queda sobre otro", async () => {
    let done = 0;
    let late = 0;
    await fc.assert(
      fc.property(starts, fc.array(turn, { minLength: 1, maxLength: 6 }), (s, turns) => {
        let now = s.now;
        let d = withClash(s.data, now, "choque");
        const begun = new Set<string>();
        for (const t of turns) {
          now += t.wait * MIN;
          if (t.open) d = refreshed(d, now);
          const step: Step | undefined = t.back ? { type: "undoPlan" } : stepOf(d, now, t.c);
          if (!step) continue;
          const name = t.back ? "↶" : t.c.name;
          for (const b of d.plan) if (b.start <= now) begun.add(keyOf(b));
          const next = act(d, step, now);
          pastStands(d, next, now, name, begun);
          planStands(refreshed(next, now), now, name);
          expect([name, unasked(refreshed(next, now), now)]).toEqual([name, []]);
          if (!t.open && t.wait > 0) late += 1;
          done += 1;
          d = next;
        }
      }),
      { numRuns: 56 },
    );
    expect(done).toBeGreaterThan(26);
    expect(late).toBeGreaterThan(5);
  }, 180_000);
});

describe("reacomodos", () => {
  // PRs: #441
  it("después de «Dejar como está», hoy no gana bloques nuevos en todo el día", async () => {
    let turned = 0;
    await fc.assert(
      fc.property(
        starts,
        fc.array(fc.integer({ min: 1, max: 240 }), { maxLength: 4 }),
        (s, waits) => {
          const asked = withClash(s.data, s.now, "choque");
          const proposal = asked.proposals.at(0);
          if (!proposal) return;
          turned += 1;
          const today = (d: AppData, now: number) =>
            d.plan.filter((b) => b.end > now && b.start < endOfDay(TZ, s.now)).map(blockKey);
          let d = act(asked, { type: "rejectProposal", id: proposal.id }, s.now);
          // What it leaves is settled: planning again moves nothing, today or later.
          expect(planKeys(refreshed(d, s.now))).toEqual(planKeys(d));
          const kept = new Set(today(d, s.now));
          for (const id of proposal.conflicts) expect(d.plan.some((b) => b.id === id)).toBe(false);
          let now = s.now;
          for (const wait of waits) {
            now += wait * MIN;
            if (now >= endOfDay(TZ, s.now)) return;
            d = refreshed(d, now);
            expect(today(d, now).filter((k) => !kept.has(k))).toEqual([]);
          }
        },
      ),
      { numRuns: 48 },
    );
    expect(turned).toBeGreaterThan(6);
  }, 180_000);

  // PRs: #317
  it("un bloque de hoy que un traslado más largo pisa se propone mover, y no se deja sin decir", async () => {
    let hit = 0;
    const longer = fc.integer({ min: 2, max: 10 }).map((n) => n * 15);
    await fc.assert(
      fc.property(accounts, fc.nat(99), longer, fc.nat(4), (s, n, minutes, gap) => {
        const today = endOfDay(TZ, s.now);
        const block = at(
          s.data.plan.filter((b) => b.start > s.now && b.start < today),
          n,
        );
        if (!block) return;
        const start = block.end + (2 + gap) * 15 * MIN;
        const event = { id: "clase", title: "Taller", start, end: start + HOUR };
        const there: AppEvent = { ...event, location: "Facultad", busy: true, source: "demo" };
        const d = refreshed({ ...s.data, events: [...s.data.events, there] }, s.now);
        const step = { type: "travelTime" as const, from: "casa", to: "facu", minutes };
        const next = act(d, step, s.now);
        if (next.proposals.length > d.proposals.length) hit += 1;
        expect(unasked(next, s.now)).toEqual([]);
      }),
      { numRuns: 48 },
    );
    expect(hit).toBeGreaterThan(1);
  }, 180_000);

  // PRs: #441
  it("los planes que hicieron dos dispositivos a la vez se juntan sin bloques encimados, y en los dos queda lo mismo", async () => {
    let mixed = 0;
    await fc.assert(
      fc.property(accounts, anyEdit, anyEdit, fc.nat(30), (s, a, b, apart) => {
        const other = s.now + apart * MIN;
        const plan = (c: Chosen, now: number) => {
          const step = stepOf(s.data, now, c);
          return step ? act(s.data, step, now) : s.data;
        };
        // One of them also starts the day over.
        const over = act(plan(b, other), { type: "replanWeek" }, other);
        const rows = [...plan(a, s.now).plan, ...over.plan];
        const mine = rows.filter((x, i) => rows.findIndex((y) => y.id === x.id) === i);
        const ids = new Set(s.data.tasks.map((t) => t.id));
        const known = mine.filter((x) => ids.has(x.taskId) && !isPinned(x));
        const today = known.filter((x) => x.end > other && x.start < endOfDay(TZ, other));
        if (doubled(today).length > 0) mixed += 1;
        const one = refreshed({ ...s.data, plan: known }, other);
        const two = refreshed({ ...s.data, plan: known.toReversed() }, other);
        expect(doubled(one.plan.filter((x) => x.end > other))).toEqual([]);
        expect(planKeys(two)).toEqual(planKeys(one));
      }),
      { numRuns: 48 },
    );
    expect(mixed).toBeGreaterThan(1);
  }, 180_000);

  // PRs: #328
  it("replanificar dos veces es lo mismo que una, y la demo recién cargada ya está planificada", async () => {
    await fc.assert(
      fc.property(starts, anyEdit, (s, c) => {
        const step = stepOf(s.data, s.now, c);
        const once = refreshed(step ? act(s.data, step, s.now) : s.data, s.now);
        expect(refreshed(once, s.now)).toEqual(once);
      }),
      { numRuns: 40 },
    );
    await fc.assert(
      fc.property(anyNow, (now) => {
        const loaded = loadDemo(now);
        // Before the first block of the week there is no history yet: it is planned on opening.
        if (loaded.plan.length === 0) return;
        expect(planKeys(refreshed(loaded, now))).toEqual(planKeys(loaded));
      }),
      { numRuns: 12 },
    );
  }, 180_000);

  // PRs: #27, #54, #59
  it("lo fijado de un silo pausado, salteado o terminado no choca con nada, y al terminarlo no le queda nada fijado por delante", async () => {
    let clashed = 0;
    const off = fc.constantFrom("skipWeek", "pause", "endFromToday", "done", "dropped");
    await fc.assert(
      fc.property(accounts, fc.nat(99), off, (s, n, how) => {
        const ahead = s.data.plan.filter((b) => b.start > s.now);
        const blockIds = ahead.map((b) => b.id);
        const pinned = act(s.data, { type: "pinAll", blockIds }, s.now);
        const pin = at(pinned.pins ?? [], n);
        const task = pinned.tasks.find((t) => t.id === pin?.taskId);
        if (!pin || !task) return;
        const over = { id: "encima", title: "Médico", start: pin.start, end: pin.end };
        const event: AppEvent = { ...over, busy: true, source: "demo" };
        const d = refreshed({ ...pinned, events: [...pinned.events, event] }, s.now);
        const of = (x: AppData) =>
          pinClashes(x, s.now).filter((c) => c.pin.taskId === task.id).length;
        expect(of(d)).toBeGreaterThan(0);
        clashed += 1;
        const status = how === "done" || how === "dropped" ? how : undefined;
        const step: Step = status
          ? { type: "saveTask", task: { ...task, status } }
          : { type: "recurrence", taskId: task.id, change: how as "pause" };
        const next = act(d, step, s.now);
        expect(of(next)).toBe(0);
        const until = how === "skipWeek" ? mondayOf(s.now + 7 * DAY) : Number.POSITIVE_INFINITY;
        const mine = (b: PlanBlock) => b.taskId === task.id && b.start > s.now && b.start < until;
        expect(next.plan.filter(mine)).toEqual([]);
        const ends = status !== undefined || how === "endFromToday";
        if (ends) expect((next.pins ?? []).filter(mine)).toEqual([]);
      }),
      { numRuns: 48 },
    );
    expect(clashed).toBeGreaterThan(6);
  }, 180_000);

  // PRs: #441
  it("una evaluación recuperada queda activa aunque su evento ya no esté", async () => {
    let recovered = 0;
    await fc.assert(
      fc.property(accounts, fc.nat(9), fc.nat(3), (s, n, days) => {
        const task = at(
          s.data.tasks.filter((t) => t.sourceEventId && (t.deadline ?? 0) > s.now + 4 * DAY),
          n,
        );
        if (!task) return;
        const events = s.data.events.filter((e) => e.id !== task.sourceEventId);
        const gone = refreshed({ ...s.data, events }, s.now);
        const saved = gone.tasks.find((t) => t.id === task.id);
        if (!saved) return;
        const off = act(gone, { type: "saveTask", task: { ...saved, status: "dropped" } }, s.now);
        let d = act(off, { type: "unarchive", taskId: task.id, status: "active" }, s.now);
        d = refreshed(d, s.now + days * DAY);
        expect(d.tasks.find((t) => t.id === task.id)?.status).toBe("active");
        recovered += 1;
      }),
      { numRuns: 64 },
    );
    expect(recovered).toBeGreaterThan(3);
  }, 180_000);
});

// --- Meals ---------------------------------------------------------------------------------------

/** The meals already begun, as the week shows them (whole days: from the one after `since`). */
function begunMeals(d: AppData, now: number, since: number) {
  return mealTimes(d, now, since, now)
    .filter((m) => m.at && m.at.start <= now && m.date > dateOf(since))
    .map((m) => [m.date, m.kind, m.at?.start, m.at?.end].join("|"))
    .sort();
}

/** The person's week with other hours: every time moved, one meal taken out or made longer. */
interface Hours {
  wake: number;
  by: number;
  kind: MealKind;
  length: number;
}
const hoursOf: fc.Arbitrary<Hours> = fc.record({
  wake: fc.integer({ min: 10, max: 20 }).map((n) => n * 30),
  by: fc.integer({ min: -4, max: 4 }).map((n) => n * 30),
  kind: fc.constantFrom("desayuno" as const, "almuerzo" as const, "merienda" as const),
  length: fc.constantFrom(0, 15, 60, 90),
});
function newWeek(d: AppData, h: Hours): Step {
  const week = d.settings.week.map((day) => ({
    ...day,
    wake: h.wake,
    meals: day.meals
      .map((m) => ({ ...m, start: m.start + h.by, end: m.end + h.by }))
      .map((m) => (m.kind === h.kind ? { ...m, end: m.start + h.length } : m))
      .filter((m) => m.end > m.start),
  }));
  return { type: "settings", settings: { ...d.settings, week } };
}

describe("comidas", () => {
  // PRs: #210, #218, #223, #229
  it("cambiar, sacar o agregar comidas en Mi semana no toca las que ya empezaron, ni hoy ni ningún día anterior", async () => {
    let compared = 0;
    const change = fc.record({ h: hoursOf, days: fc.constantFrom(0, 0, 0.2, 1, 3, 8) });
    await fc.assert(
      fc.property(accounts, fc.array(change, { minLength: 1, maxLength: 3 }), (s, list) => {
        let d = s.data;
        let now = s.now;
        const since = s.now - 20 * DAY;
        for (const { h, days } of list) {
          now += days * DAY;
          d = refreshed(d, now);
          const before = begunMeals(d, now, since);
          d = act(d, newWeek(d, h), now);
          const today = dateOf(now);
          const after = begunMeals(d, now, since);
          const over = (list: string[]) => list.filter((m) => !m.startsWith(today));
          expect(over(after)).toEqual(over(before));
          expect(before.filter((m) => !after.includes(m))).toEqual([]);
          compared += before.length;
          const past = mealTimes(d, now, since, now).filter((m) => m.date < today);
          // What is over is said as it was: not «moved» nor «on top of» by the hours of now.
          expect(past.filter((m) => m.overlapping || m.at?.start !== m.preferred.start)).toEqual(
            [],
          );
        }
      }),
      { numRuns: 48 },
    );
    expect(compared).toBeGreaterThan(166);
  }, 180_000);

  // PRs: #27
  it("con cualquier Mi semana, ni lo que se planifica ni las comidas van antes de levantarse", async () => {
    let blocks = 0;
    const morning = fc.constantFrom(-90, -30, 0, 30);
    await fc.assert(
      fc.property(accounts, hoursOf, morning, (s, h, morningMinutes) => {
        const step = newWeek(s.data, h);
        if (step.type !== "settings") return;
        const week = step.settings.week.map((day) => ({ ...day, morningMinutes }));
        const now = endOfDay(TZ, s.now);
        const d = act(s.data, { type: "settings", settings: { ...step.settings, week } }, now);
        const from = h.wake + Math.max(0, morningMinutes);
        const tomorrow = endOfDay(TZ, now);
        const early = d.plan.filter((b) => b.start >= tomorrow && inNight(b.start, from));
        blocks += d.plan.filter((b) => b.start >= tomorrow).length;
        expect(early.map(blockKey)).toEqual([]);
        const meals = mealTimes(d, now, tomorrow, tomorrow + 5 * DAY);
        expect(meals.filter((m) => m.at && inNight(m.at.start, h.wake))).toEqual([]);
      }),
      { numRuns: 48 },
    );
    expect(blocks).toBeGreaterThan(33);
  }, 180_000);

  // Past midnight is the night before (nobody here goes to bed later than one).
  const inNight = (instant: number, from: number) => {
    const minute = minuteOf(instant);
    return minute >= 60 && minute < from;
  };

  // PRs: #314
  it("una comida que no eligió la persona no queda sobre un bloque de hoy ya empezado, si tiene dónde ir", async () => {
    let met = 0;
    await fc.assert(
      fc.property(accounts, fc.nat(99), fc.integer({ min: 1, max: 5 }), (s, n, quarters) => {
        const block = at(
          s.data.plan.filter((b) => b.start > s.now && b.start < s.now + DAY),
          n,
        );
        if (!block) return;
        const now = block.start + 15 * MIN;
        const lunch = minuteOf(block.start) + quarters * 15;
        const week = s.data.settings.week.map((day) => ({
          ...day,
          meals: day.meals.map((m) =>
            m.kind === "almuerzo" ? { ...m, start: lunch, end: lunch + 45 } : m,
          ),
        }));
        const settings = { ...s.data.settings, week };
        const d = act(refreshed(s.data, now), { type: "settings", settings }, now);
        const begun = d.plan.filter((b) => b.start <= now && b.end > now);
        for (const { at: span, overlapping } of mealTimes(d, now, now, endOfDay(TZ, now))) {
          if (!span || overlapping || span.start <= now) continue;
          met += begun.length;
          expect(begun.filter((b) => overlaps(b, span)).map(blockKey)).toEqual([]);
        }
      }),
      { numRuns: 48 },
    );
    expect(met).toBeGreaterThan(6);
  }, 180_000);

  const RANK = new Map(["desayuno", "almuerzo", "merienda", "cena"].map((k, i) => [k, i]));
  // PRs: #322
  it("una comida que la app deja mover queda en su orden del día", async () => {
    let moved = 0;
    let refused = 0;
    const kinds = fc.constantFrom("desayuno" as const, "almuerzo" as const, "cena" as const);
    await fc.assert(
      fc.property(accounts, kinds, fc.integer({ min: 28, max: 92 }), (s, kind, quarter) => {
        const date = addDays(dateOf(s.now), 1);
        const from = zonedInstant(TZ, date, 0);
        const all = (d: AppData) =>
          mealTimes(d, s.now, from, from + DAY).filter((m) => m.date === date && m.at);
        const own = all(s.data).find((m) => m.kind === kind)?.at;
        if (!own) return;
        const [start, length] = [quarter * 15, (own.end - own.start) / MIN];
        if (mealOutOfOrder(s.data, s.now, date, kind, start, length)) {
          refused += 1;
          return;
        }
        moved += 1;
        const d = act(s.data, { type: "mealChoice", date, kind, start }, s.now);
        const order = all(d)
          .sort((a, b) => (a.at?.start ?? 0) - (b.at?.start ?? 0))
          .map((m) => RANK.get(m.kind ?? "") ?? -1);
        expect(order).toEqual([...order].sort((a, b) => a - b));
      }),
      { numRuns: 80 },
    );
    expect(moved).toBeGreaterThan(6);
    expect(refused).toBeGreaterThan(6);
  }, 180_000);

  // PRs: #130
  it("un lugar que la app acepta para un bloque movido no deja ninguna comida encima", async () => {
    let moved = 0;
    await fc.assert(
      fc.property(accounts, fc.nat(99), fc.integer({ min: 28, max: 88 }), (s, n, quarter) => {
        const block = at(
          s.data.plan.filter((b) => b.start > s.now),
          n,
        );
        if (!block) return;
        // Half of the times, right on one of that day's meals.
        const meal = at(
          mealTimes(s.data, s.now, block.start - HOUR * 8, block.start + HOUR * 8),
          n,
        );
        const hour = zonedInstant(TZ, dateOf(block.start), quarter * 15);
        const start = (quarter % 2 && meal?.at?.start) || hour;
        if (start <= s.now) return;
        if (mealOverPin(s.data, s.now, block, start)) return;
        moved += 1;
        const d = act(s.data, { type: "pin", blockId: block.id, start }, s.now);
        const pin = { start, end: start + block.end - block.start };
        const meals = mealTimes(d, s.now, start - DAY, start + DAY);
        expect(meals.filter((m) => m.at && overlaps(m.at, pin))).toEqual([]);
      }),
      { numRuns: 80 },
    );
    expect(moved).toBeGreaterThan(6);
  }, 180_000);
});
