import { describe, expect, it } from "vitest";
import { infeasibilityOptions, OPTION_TASKS_MAX } from "./options.js";
import { type ScheduleInput, schedule } from "./scheduler.js";
import { activity, at, settings, task } from "./testing.js";

// SPEC §18 punto 8 (50.ª vuelta): el motor crece casi lineal con las tareas activas.
// Con el anterior, 1000 entregas y 2500 eventos tardaban ~20 s; hoy ~0,2 s. Los topes son
// holgados para CI con coverage (el motor viejo tardaba ~36 s con 2000 tareas): separan lo lineal de lo cuadrático, no miden milisegundos.

const DAY = 24 * 3_600_000;

function big(tasks: number, events: number, days = 90): ScheduleInput {
  const now = at("2026-11-02", "08:00");
  const acts = Array.from({ length: 30 }, (_, i) => activity(`a${i}`, { academic: i % 4 !== 3 }));
  return {
    now,
    horizonEnd: now + days * DAY,
    settings,
    activities: acts,
    tasks: Array.from({ length: tasks }, (_, i) =>
      task(`t${i}`, `a${i % 30}`, now + (((i * 7) % days) + 1) * DAY, {
        remainingMinutes: 60 + (i % 5) * 60,
        minRemainingMinutes: 60,
        priority: 1 + (i % 3),
      }),
    ),
    events: Array.from({ length: events }, (_, i) => {
      const start = now + (i % (days * 12)) * 2 * 3_600_000 + 15 * 60_000;
      return { id: `e${i}`, title: `e${i}`, start, end: start + 3_600_000, busy: i % 5 !== 0 };
    }),
  };
}

const timed = <T>(run: () => T): [T, number] => {
  const t0 = Date.now();
  const out = run();
  return [out, Date.now() - t0];
};

describe("escala del motor", () => {
  it("1000 entregas activas y 2500 eventos", () => {
    const [r, ms] = timed(() => schedule(big(1000, 2500)));
    expect(r.blocks.length).toBeGreaterThan(0);
    expect(ms).toBeLessThan(15_000);
  }, 60_000);

  it("2000 entregas activas sin eventos (donde el mínimo ajustado pesaba)", () => {
    const [r, ms] = timed(() => schedule(big(2000, 0)));
    expect(r.blocks.length).toBeGreaterThan(0);
    expect(ms).toBeLessThan(20_000);
  }, 60_000);

  it("las opciones de un plan que no entra, con 400 tareas", () => {
    const input = big(400, 2500);
    const result = schedule(input);
    expect(result.feasible).toBe(false);
    const [options, ms] = timed(() => infeasibilityOptions(input, result, []));
    expect(options.length).toBeGreaterThan(0);
    // «No hacer» se ofrece para las primeras, no para las 400 (cada una cuesta un plan).
    const drops = options.filter((o) => o.kind === "drop").length;
    expect(drops).toBeGreaterThan(0);
    expect(drops).toBeLessThanOrEqual(OPTION_TASKS_MAX);
    expect(ms).toBeLessThan(25_000);
  }, 60_000);
});
