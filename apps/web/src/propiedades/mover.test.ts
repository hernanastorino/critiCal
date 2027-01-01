// Moving blocks by hand: where a drag or a key can land, what refuses it and what is drawn.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { demoData, TIMEZONE } from "../demo.js";
import { DEMO_KIND_KEY, pruebasData } from "../demoPruebas.js";
import { dropTarget, keyboardLanding, nearestFree } from "../drag.js";
import { addDays, localParts, type PlanBlock, weekdayOf, zonedInstant } from "../engine.js";
import { lanes } from "../lanes.js";
import type { AppData, AppTask } from "../model.js";
import { moveBounds, moveRefusal, pinRefusal } from "../moveBounds.js";
import { isPinned, isRoutine, wakingDay } from "../planning.js";
import { loadDemo, reducer } from "../store.js";
import { NOW } from "./kitE.js";

const SLOW = 60_000;
const TODAY = localParts(TIMEZONE, NOW).date;

interface Busy {
  start: number;
  end: number;
}
const spanArb: fc.Arbitrary<Busy> = fc
  .record({ start: fc.integer({ min: 0, max: 1400 }), long: fc.integer({ min: 1, max: 300 }) })
  .map((s) => ({ start: s.start, end: s.start + s.long }));
const overlap = (a: Busy, b: Busy) => a.start < b.end && b.start < a.end;

describe("carriles de la semana", () => {
  // PRs: #78
  it("lo que se pisa nunca comparte columna, y no se usan más columnas que las necesarias", async () => {
    await fc.assert(
      fc.property(fc.array(spanArb, { maxLength: 12 }), (spans) => {
        const keyed = spans.map((s, i) => ({ ...s, key: `k${i}` }));
        const out = lanes(keyed);
        for (const a of keyed) {
          const mine = out.get(a.key);
          expect(mine && mine.col < mine.cols).toBe(true);
          for (const b of keyed.filter((o) => o !== a && overlap(o, a))) {
            expect(out.get(b.key)?.col).not.toBe(mine?.col);
          }
        }
        // The most that ever run at once, counted at each start.
        const depth = Math.max(
          0,
          ...spans.map((s) => spans.filter((o) => o.start <= s.start && s.start < o.end).length),
        );
        expect(Math.max(0, ...[...out.values()].map((v) => v.cols))).toBe(depth);
      }),
    );
  });
});

const caseArb = fc.record({
  minute: fc.integer({ min: -60, max: 1500 }),
  duration: fc.integer({ min: 15, max: 240 }),
  busy: fc.array(spanArb, { maxLength: 8 }),
  slot: fc.constantFrom(15, 30),
  min: fc.integer({ min: 0, max: 700 }),
  room: fc.integer({ min: 0, max: 900 }),
});
type Landing = typeof caseArb extends fc.Arbitrary<infer T> ? T : never;

const fitsAt = (c: Landing, s: number) =>
  s >= c.min &&
  s + c.duration <= c.min + c.room &&
  !c.busy.some((b) => overlap(b, { start: s, end: s + c.duration }));

/** Every start a whole number of slots away from the one asked for that fits. */
const allFits = (c: Landing) =>
  Array.from({ length: 401 }, (_, i) => c.minute + (i - 200) * c.slot).filter((s) => fitsAt(c, s));

describe("dónde cae un bloque", () => {
  // PRs: #114, #317
  it("con el dedo o en otro día cae libre y lo más cerca posible, o en ningún lado", async () => {
    let landed = 0;
    await fc.assert(
      fc.property(caseArb, (c) => {
        const got = nearestFree(c.minute, c.duration, c.busy, c.slot, c.min, c.min + c.room);
        const other = keyboardLanding(
          c.minute,
          c.duration,
          c.busy,
          c.slot,
          c.min,
          c.min + c.room,
          false,
        );
        expect(other).toBe(got);
        const fits = allFits(c);
        if (got === null) {
          expect(fits).toEqual([]);
          return;
        }
        landed += 1;
        expect(fits).toContain(got);
        expect(Math.abs(got - c.minute)).toBe(Math.min(...fits.map((s) => Math.abs(s - c.minute))));
      }),
    );
    expect(landed).toBeGreaterThan(20);
  });

  // PRs: #114, #317
  it("un paso de flecha en el mismo día cae justo ahí o no se mueve", async () => {
    await fc.assert(
      fc.property(caseArb, (c) => {
        const got = keyboardLanding(
          c.minute,
          c.duration,
          c.busy,
          c.slot,
          c.min,
          c.min + c.room,
          true,
        );
        expect(got).toBe(fitsAt(c, c.minute) ? c.minute : null);
      }),
    );
  });

  // PRs: #121
  it("al soltar en la grilla queda en una columna, en hora de grilla y dentro de lo visible", async () => {
    const arb = fc.record({
      x: fc.integer({ min: -200, max: 900 }),
      y: fc.integer({ min: -200, max: 900 }),
      from: fc.integer({ min: 0, max: 720 }),
      span: fc.integer({ min: 300, max: 700 }),
      duration: fc.integer({ min: 15, max: 240 }),
    });
    await fc.assert(
      fc.property(arb, ({ x, y, from, span, duration }) => {
        const columns = [0, 1, 2].map((i) => ({
          date: `d${i}`,
          left: i * 100,
          right: i * 100 + 100,
          top: 0,
          bottom: 600,
        }));
        const got = dropTarget(columns, x, y, from, from + span, duration);
        const nearest = Math.min(2, Math.max(0, Math.floor(x / 100)));
        expect(got?.date).toBe(`d${nearest}`);
        const minute = got?.minute ?? -1;
        expect(minute % 30).toBe(0);
        expect(minute >= from && minute + duration <= from + span).toBe(true);
      }),
    );
  });
});

const dayArb = fc.record({
  wake: fc.integer({ min: 300, max: 660 }),
  bed: fc.integer({ min: 1200, max: 1439 }),
  morningMinutes: fc.integer({ min: 0, max: 90 }),
  freeFrom: fc.integer({ min: 0, max: 1439 }),
});

const task = (deadline: number | undefined): AppTask => ({
  id: "t",
  activityId: "a",
  title: "Informe",
  kind: "deliverable",
  deadline,
  estimateMinutes: 120,
  minMinutes: 60,
  priority: 2,
  status: "active",
  units: [],
});

describe("límites de un movimiento a mano", () => {
  // PRs: #121, #153
  it("se rechaza solo lo que rompe un límite, y el motivo nombra el que se rompe", async () => {
    const arb = fc.record({
      day: dayArb,
      academic: fc.boolean(),
      ahead: fc.integer({ min: 1, max: 20 }),
      due: fc.option(fc.integer({ min: -1440, max: 2880 }), { nil: undefined }),
      minute: fc.integer({ min: 0, max: 1440 }),
      // Starts set right at a limit: waking, «nada de estudio desde» or bedtime.
      edge: fc.option(fc.record({ which: fc.nat(2), by: fc.integer({ min: -30, max: 30 }) })),
      minutes: fc.integer({ min: 15, max: 180 }),
    });
    await fc.assert(
      fc.property(arb, (c) => {
        const base = demoData(NOW);
        const date = addDays(TODAY, c.ahead);
        const data: AppData = {
          ...base,
          overrides: [],
          settings: {
            ...base.settings,
            week: base.settings.week.map(() => ({ ...c.day, meals: [] })),
          },
          activities: base.activities
            .slice(0, 1)
            .map((a) => ({ ...a, id: "a", academic: c.academic })),
        };
        const midnight = zonedInstant(TIMEZONE, date, 0);
        const deadline = c.due === undefined ? undefined : midnight + c.due * 60_000;
        const bounds = moveBounds(data, NOW, date, task(deadline));
        const from = c.day.wake + c.day.morningMinutes;
        const limit = [from, c.day.freeFrom - c.minutes, c.day.bed - c.minutes].at(
          c.edge?.which ?? 0,
        );
        const minute = c.edge ? (limit ?? 0) + c.edge.by : c.minute;
        const why = moveRefusal(bounds, minute, c.minutes);
        const end = minute + c.minutes;
        const late = c.due !== undefined && end > c.due;
        const cut = c.academic && c.day.freeFrom > from ? c.day.freeFrom : c.day.bed;
        const outside = minute < from || end > Math.min(c.day.bed, cut);
        expect(why === null).toBe(!late && !outside);
        if (late) expect(why).toContain("Después de la entrega de Informe");
        else if (outside) expect(why).toContain("horario de estudio");
      }),
    );
  });
});

/** The plan as the app makes it: any change of settings plans again. */
const replanned = (d: AppData, now = NOW) =>
  reducer(d, { type: "settings", settings: d.settings, now });
const planned = replanned(demoData(NOW));
const clash = (a: PlanBlock, b: PlanBlock) => a.start < b.end && b.start < a.end;
const ahead = (d: AppData) => d.plan.filter((b) => b.start > NOW);

/** A day ahead and a half hour of it. */
const whenArb = fc.record({
  day: fc.integer({ min: 1, max: 6 }),
  slot: fc.integer({ min: 16, max: 43 }),
});
const instant = (w: { day: number; slot: number }) =>
  zonedInstant(TIMEZONE, addDays(TODAY, w.day), w.slot * 30);

/** Moves the `n`-th block still ahead, as a drag does. */
function pin(data: AppData, n: number, start: number) {
  const list = ahead(data);
  const block = list.at(n % list.length);
  if (!block) throw new Error("nothing to move");
  return { block, next: reducer(data, { type: "pin", blockId: block.id, start, now: NOW }) };
}

describe("fijar un bloque", () => {
  // PRs: #59
  it(
    "queda exacto donde se soltó y nada fijado queda debajo; lo desplazado vuelve al plan",
    async () => {
      let onTop = 0;
      await fc.assert(
        fc.property(fc.nat(40), fc.nat(40), whenArb, (a, b, when) => {
          const first = pin(planned, a, instant(when)).next;
          const others = ahead(first).filter((x) => !isPinned(x));
          const second = others.at(b % others.length);
          if (!second) return;
          const start = instant(when);
          const next = reducer(first, { type: "pin", blockId: second.id, start, now: NOW });
          if (next === first) return;
          onTop += 1;
          const mine = next.plan.find((x) => x.taskId === second.taskId && x.start === start);
          expect(mine && isPinned(mine)).toBe(true);
          if (!mine) return;
          expect(next.plan.filter((x) => x.id !== mine.id && clash(x, mine))).toEqual([]);
        }),
        { numRuns: 25 },
      );
      expect(onTop).toBeGreaterThan(5);
    },
    SLOW,
  );

  // PRs: #335
  it(
    "una rutina soltada donde se deja queda en el plan; donde no puede, se dice por qué",
    async () => {
      let kept = 0;
      let refused = 0;
      const days = fc.array(fc.boolean(), { minLength: 7, maxLength: 7 });
      await fc.assert(
        fc.property(days, whenArb, (off, when) => {
          const gym: AppData = {
            ...demoData(NOW),
            activities: demoData(NOW).activities.map((a) =>
              a.kind === "rutina"
                ? {
                    ...a,
                    validHours: {
                      days: off.map((no) => (no ? null : { start: 360, end: 1380 })),
                    },
                  }
                : a,
            ),
          };
          const data = replanned(gym);
          const block = ahead(data).find((b) => {
            const owner = data.tasks.find((t) => t.id === b.taskId);
            return !!owner && isRoutine(data, owner);
          });
          if (!block) return;
          const start = instant(when);
          const why = pinRefusal(data, NOW, block, start);
          const closed = off.at(weekdayOf(localParts(TIMEZONE, start).date)) === true;
          if (closed) expect(why).toContain("no va los");
          if (why !== null) {
            refused += 1;
            return;
          }
          kept += 1;
          const next = reducer(data, { type: "pin", blockId: block.id, start, now: NOW });
          expect(next.plan.some((b) => b.taskId === block.taskId && b.start === start)).toBe(true);
        }),
        { numRuns: 30 },
      );
      expect(kept).toBeGreaterThan(3);
      expect(refused).toBeGreaterThan(3);
    },
    SLOW,
  );
});

describe("el plan de hoy y el de la demo", () => {
  // PRs: #307
  it(
    "con una hora de acostarse para hoy, aun ya pasada, ningún bloque de hoy termina después",
    async () => {
      let passed = 0;
      const arb = fc.record({
        hour: fc.integer({ min: 9, max: 21 }),
        half: fc.integer({ min: 25, max: 46 }),
      });
      await fc.assert(
        fc.property(arb, ({ hour, half }) => {
          const now = zonedInstant(TIMEZONE, TODAY, hour * 60);
          const bed = half * 30;
          const today = replanned(demoData(now), now);
          const next = reducer(today, { type: "override", override: { date: TODAY, bed }, now });
          const limit = zonedInstant(TIMEZONE, TODAY, wakingDay(next, now, TODAY).bed);
          const dayEnd = zonedInstant(TIMEZONE, addDays(TODAY, 1), 240);
          const late = next.plan.filter((b) => b.start > now && b.start < dayEnd && b.end > limit);
          expect(late).toEqual([]);
          if (bed < hour * 60) passed += 1;
        }),
        { numRuns: 20 },
      );
      expect(passed).toBeGreaterThan(0);
    },
    SLOW,
  );

  // Not on a Thursday: this plans the bare data, without the history the app seeds when it loads
  // the demo, and that history is where Wednesday's Gym is (the next property loads it that way).
  // Sunday from 18:00 has no room left, which is expected.
  const loadArb = fc
    .integer({ min: 0, max: 6 * 48 + 35 })
    .filter((halves) => halves < 3 * 48 || halves >= 4 * 48);

  // PRs: #386
  it(
    "la Demo de pruebas planifica al menos un Gym en la semana, se cargue cuando se cargue",
    async () => {
      await fc.assert(
        fc.property(loadArb, (halves) => {
          const now = zonedInstant(TIMEZONE, "2026-11-16", 0) + halves * 30 * 60_000;
          const data = replanned(pruebasData(now), now);
          const gym = data.activities.find((a) => a.name === "Gym")?.id;
          const sunday = zonedInstant(TIMEZONE, "2026-11-23", 0);
          const mine = data.plan.filter((b) => b.activityId === gym && b.start < sunday);
          expect(mine.length).toBeGreaterThan(0);
        }),
        { numRuns: 20 },
      );
    },
    SLOW,
  );

  it(
    "la Demo de pruebas abierta como la abre la app tiene un Gym en la semana, también un jueves",
    async () => {
      localStorage.setItem(DEMO_KIND_KEY, "pruebas");
      const anyTime = fc.integer({ min: 0, max: 7 * 48 - 1 });
      const thursday = fc.integer({ min: 3 * 48, max: 4 * 48 - 1 });
      await fc.assert(
        fc.property(fc.oneof(anyTime, thursday), (halves) => {
          const monday = zonedInstant(TIMEZONE, "2026-11-16", 0);
          const now = monday + halves * 30 * 60_000;
          const data = replanned(loadDemo(now), now);
          const gym = data.activities.find((a) => a.name === "Gym")?.id;
          const sunday = zonedInstant(TIMEZONE, "2026-11-23", 0);
          const mine = data.plan.filter(
            (b) => b.activityId === gym && b.start >= monday && b.start < sunday,
          );
          expect(mine.length).toBeGreaterThan(0);
        }),
        { numRuns: 20 },
      );
      localStorage.removeItem(DEMO_KIND_KEY);
    },
    SLOW,
  );
});
