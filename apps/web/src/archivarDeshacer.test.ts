import { describe, expect, it } from "vitest";
import { demoData, TIMEZONE } from "./demo.js";
import { pruebasData } from "./demoPruebas.js";
import { zonedInstant } from "./engine.js";
import type { AppData } from "./model.js";
import { type Action, reducer } from "./store.js";

// Wednesday 2026-11-04, 15:20.
const NOW = zonedInstant(TIMEZONE, "2026-11-04", 15 * 60 + 20);

const run = (d: AppData, a: Action) => reducer(d, a);
const ahead = (d: AppData, now: number) =>
  d.plan
    .filter((b) => b.start > now)
    .map((b) => `${b.id}|${b.taskId}|${b.start}|${b.end}`)
    .sort();

const minutes = (d: AppData, taskId: string, now: number) =>
  d.plan
    .filter((b) => b.taskId === taskId && b.start > now)
    .reduce((s, b) => s + (b.end - b.start) / 60_000, 0);
const MIDNIGHT = zonedInstant(TIMEZONE, "2026-11-05", 0);
const isToday = (b: { start: number }) => b.start < MIDNIGHT;

function archiveAndBack(make: typeof pruebasData, title: string) {
  const now = NOW;
  const d = run(make(now), { type: "refresh", now });
  const task = d.tasks.find((t) => t.title === title);
  if (!task) throw new Error(`no ${title} in the demo`);
  const archived = run(d, { type: "saveTask", task: { ...task, status: "dropped" }, now });
  return { d, task, archived };
}

describe.each([
  ["Demo de pruebas", pruebasData],
  ["Demo normal", demoData],
])("%s: archivar y recuperar devuelve el plan", (_name, make) => {
  for (const title of ["Gym", "Parcial Cálculo II"]) {
    it(`«${title}»: Deshacer del aviso`, () => {
      const { d, task, archived } = archiveAndBack(make, title);
      expect(archived.tasks.find((t) => t.id === task.id)?.status).toBe("dropped");
      const back = run(archived, {
        type: "unarchive",
        taskId: task.id,
        status: "active",
        now: NOW,
      });
      expect(ahead(back, NOW)).toEqual(ahead(d, NOW));
      // Stays put on the next refresh and on «Reacomodar semana».
      expect(ahead(run(back, { type: "refresh", now: NOW }), NOW)).toEqual(ahead(d, NOW));
    });

    it(`«${title}»: Recuperar tras recargar y un rato después`, () => {
      const { d, task, archived } = archiveAndBack(make, title);
      const later = NOW + 20 * 60_000;
      const reloaded = run(JSON.parse(JSON.stringify(archived)), { type: "refresh", now: later });
      const back = run(reloaded, {
        type: "unarchive",
        taskId: task.id,
        status: "active",
        now: later,
      });
      const want = run(d, { type: "refresh", now: later });
      const today = (x: AppData) => ahead({ ...x, plan: x.plan.filter(isToday) }, later);
      // What was left of today is as it was; the block it missed while archived is placed
      // again now, not by the next refresh.
      expect(today(back)).toEqual(expect.arrayContaining(today(want)));
      expect(minutes(back, task.id, later)).toBeGreaterThanOrEqual(minutes(want, task.id, later));
      expect(ahead(run(back, { type: "refresh", now: later }), later)).toEqual(ahead(back, later));
    });
  }
});

describe("fuera de ese caso", () => {
  it("«Deshacer» del encabezado también devuelve el plan", () => {
    const { d, archived } = archiveAndBack(pruebasData, "Gym");
    const back = run(archived, { type: "undoPlan", now: NOW });
    expect(ahead(back, NOW)).toEqual(ahead(d, NOW));
  });

  it("si el plan cambió desde que se archivó, se recalcula con ella y «Reacomodar semana» le da su lugar", () => {
    const { d, task, archived } = archiveAndBack(pruebasData, "Parcial Cálculo II");
    const moved = run(archived, { type: "refresh", now: NOW });
    const other = moved.plan.find((b) => b.start > NOW && b.taskId !== task.id);
    if (!other) throw new Error("no other block");
    // Something else moved the plan: a block of another silo is no longer where it was.
    const changed = {
      ...moved,
      plan: moved.plan.filter((b) => b.id !== other.id),
    };
    const back = run(changed, { type: "unarchive", taskId: task.id, status: "active", now: NOW });
    expect(ahead(back, NOW)).not.toEqual(ahead(d, NOW));
    expect(back.tasks.find((t) => t.id === task.id)?.status).toBe("active");
    const replanned = run(back, { type: "replanWeek", now: NOW });
    expect(minutes(replanned, task.id, NOW)).toBeGreaterThanOrEqual(minutes(d, task.id, NOW));
  });

  it("recuperar mucho después (ya pasó parte del plan) recalcula sin mover lo pasado", () => {
    const { task, archived } = archiveAndBack(pruebasData, "Gym");
    const later = NOW + 3 * 24 * 3_600_000;
    const stale = run(archived, { type: "refresh", now: later });
    const back = run(stale, { type: "unarchive", taskId: task.id, status: "active", now: later });
    expect(back.plan.filter((b) => b.end <= later)).toEqual(
      stale.plan.filter((b) => b.end <= later),
    );
    expect(minutes(back, task.id, later)).toBeGreaterThan(0);
  });
});
