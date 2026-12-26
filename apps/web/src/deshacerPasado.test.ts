import { describe, expect, it } from "vitest";
import { demoData, TIMEZONE } from "./demo.js";
import { zonedInstant } from "./engine.js";
import type { AppData, AppTask } from "./model.js";
import { decisions, refreshPlan, standingCheckIns } from "./planning.js";
import { type Action, type DistributiveOmit, reducer, seedHistory } from "./store.js";
import { isPastSubject } from "./subjectTerm.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
// Wednesday 2026-11-04, 15:20.
const NOW = zonedInstant(TIMEZONE, "2026-11-04", 15 * 60 + 20);

type Step = DistributiveOmit<Action, "now">;
const act = (d: AppData, step: Step, now = NOW) => reducer(d, { ...step, now } as Action);
const undo = (d: AppData, now = NOW) => act(d, { type: "undoPlan" }, now);
const demo = () => act(seedHistory(demoData(NOW), NOW), { type: "refresh" });
const keys = (d: AppData, from = 0, to = Number.POSITIVE_INFINITY) =>
  d.plan
    .filter((b) => b.start >= from && b.start < to)
    .map((b) => `${b.id}|${b.activityId}|${b.end}`)
    .sort();

/** The demo with a block of `taskId` that began twenty minutes ago. */
function running(d: AppData, task: AppTask): AppData {
  const start = NOW - 20 * MIN;
  const id = `${task.id}@${start}`;
  const block = {
    id,
    taskId: task.id,
    activityId: task.activityId,
    start,
    end: start + HOUR,
    level: "ok" as const,
    soft: false,
  };
  const plan = d.plan.filter((b) => b.end <= start || b.start > start + HOUR);
  return act({ ...d, plan: [...plan, block] }, { type: "refresh" });
}
const withPast = (d: AppData): AppTask => {
  const id = d.plan.find((b) => b.end <= NOW)?.taskId;
  const task = d.tasks.find((t) => t.id === id);
  if (!task) throw new Error("nothing behind in the demo");
  return task;
};

describe("↶ y lo que ya había empezado", () => {
  it("contestar, corregir y dos ↶ dejan el bloque sin contestar", () => {
    const d = { ...demo(), checkIns: [] };
    const block = d.plan.find((b) => b.end <= NOW);
    if (!block) throw new Error("nothing behind in the demo");
    const checkIn = { blockId: block.id, taskId: block.taskId, minutesDone: 60, unitIds: [] };
    const one = act(d, { type: "checkIn", checkIn: { ...checkIn, status: "done" } });
    const two = act(one, { type: "checkIn", checkIn: { ...checkIn, status: "partial" } });
    const back = undo(two);
    expect(standingCheckIns(back).map((c) => c.status)).toEqual(["done"]);
    expect(standingCheckIns(undo(back))).toEqual([]);
  });

  it("borrar una materia y ↶ devuelve sus bloques pasados", () => {
    const d = demo();
    const gone = act(d, { type: "deleteActivity", activityId: withPast(d).activityId });
    expect(keys(gone, 0, NOW)).not.toEqual(keys(d, 0, NOW));
    expect(keys(undo(gone), 0, NOW)).toEqual(keys(d, 0, NOW));
  });

  it("borrar una materia y ↶ horas después no trae lo que nunca llegó a empezar", () => {
    const d = demo();
    const next = d.plan.find((b) => b.start > NOW);
    if (!next) throw new Error("nothing ahead in the demo");
    const gone = act(d, { type: "deleteActivity", activityId: next.activityId });
    const back = undo(gone, next.end + MIN);
    expect(back.tasks.some((t) => t.id === next.taskId)).toBe(true);
    expect(back.plan.some((b) => b.id === next.id && b.taskId === next.taskId)).toBe(false);
  });

  it.each([
    ["archivar", (task: AppTask) => ({ type: "saveTask", task: { ...task, status: "dropped" } })],
    ["cerrar", (task: AppTask) => ({ type: "saveTask", task: { ...task, status: "done" } })],
    ["pausar", (task: AppTask) => ({ type: "recurrence", taskId: task.id, change: "pause" })],
    ["terminar", (t: AppTask) => ({ type: "recurrence", taskId: t.id, change: "endFromToday" })],
  ])("%s un silo no pierde su bloque en curso ni pone otro encima", (_name, step) => {
    const task = withPast(demo());
    const d = running(demo(), task);
    const mine = (x: AppData) => x.plan.filter((b) => b.start < NOW && b.end > NOW);
    expect(mine(d)).toHaveLength(1);
    const next = act(d, step(task) as Step);
    expect(mine(next).map((b) => b.taskId)).toEqual([task.id]);
    const until = NOW + 40 * MIN;
    expect(next.plan.filter((b) => b.start >= NOW && b.start < until)).toEqual([]);
    expect(keys(undo(next))).toEqual(keys(d));
  });

  it("«Juntar» y ↶ devuelve los bloques pasados a su materia", () => {
    const d = demo();
    const from = withPast(d).activityId;
    const into = d.activities.find((a) => a.id !== from && a.kind !== "rutina")?.id ?? "";
    const next = act(d, { type: "mergeActivity", activityId: from, into });
    expect(next.plan.some((b) => b.activityId === from)).toBe(false);
    expect(keys(undo(next), 0, NOW)).toEqual(keys(d, 0, NOW));
  });

  it("crear una rutina y ↶ cuando ya pasó una sesión no deja bloques ni registros sin silo", () => {
    const d = demo();
    const made = act(d, {
      type: "saveRoutine",
      name: "Yoga",
      sessionsPerWeek: 7,
      sessionMinutes: 60,
    });
    const task = made.tasks.find((t) => t.title === "Yoga");
    const session = made.plan.find((b) => b.taskId === task?.id && b.start > NOW);
    if (!task || !session) throw new Error("no session of Yoga ahead");
    const later = session.end + MIN;
    const checkIn = { blockId: session.id, taskId: task.id, minutesDone: 60, unitIds: [] };
    const passed = act(made, { type: "refresh" }, later);
    expect(passed.plan.some((b) => b.id === session.id)).toBe(true);
    const answered = act(
      passed,
      { type: "checkIn", checkIn: { ...checkIn, status: "done" } },
      later,
    );
    for (const back of [undo(passed, later), undo(undo(answered, later), later)]) {
      const ids = new Set(back.tasks.map((t) => t.id));
      expect([...back.plan, ...back.checkIns].filter((x) => !ids.has(x.taskId))).toEqual([]);
    }
  });
});

describe("deshacer desde el aviso", () => {
  it("«Deshacer» de «Elegir» deja hoy como el ↶: con los bloques que tenía", () => {
    // More to do than what is left to its date: the Bandeja offers to drop or lower.
    const base = demo();
    const tasks = base.tasks.map((t) =>
      t.kind === "deliverable" ? { ...t, units: [], estimateMinutes: 3000, minMinutes: 1500 } : t,
    );
    const d = act({ ...base, tasks }, { type: "refresh" });
    const r = refreshPlan(d, NOW);
    const drops = decisions(r.input, r.result, { data: d, now: NOW }).options.filter(
      (o) => o.kind === "drop",
    );
    expect(drops.length).toBeGreaterThan(0);
    let moved = 0;
    for (const option of drops) {
      const next = act(d, { type: "applyOption", optionId: option.id });
      if (keys(next).join() !== keys(d).join()) moved += 1;
      const back = act(next, { type: "undoDecision", id: next.applied?.at(-1)?.id ?? "" });
      expect(keys(back)).toEqual(keys(d));
      expect(back.planHistory ?? []).toEqual(d.planHistory ?? []);
    }
    expect(moved).toBeGreaterThan(0);
  });

  it("un registro deshecho no cuenta como uso de una materia de «Anteriores»", () => {
    const base = demo();
    const task: AppTask = {
      id: "viejo",
      activityId: "vieja",
      title: "Estudio Vieja",
      kind: "habit",
      study: true,
      estimateMinutes: 60,
      minMinutes: 60,
      sessionsPerWeek: 1,
      sessionMinutes: 60,
      priority: 2,
      status: "active",
      units: [],
    };
    const old = {
      id: "parcial-viejo",
      activityId: "vieja",
      title: "Parcial viejo",
      kind: "deliverable" as const,
      deadline: NOW - 200 * 24 * HOUR,
      estimateMinutes: 60,
      minMinutes: 0,
      priority: 2,
      status: "done" as const,
      units: [],
    };
    const first = base.activities.at(0);
    if (!first) throw new Error("no activity in the demo");
    const vieja = { ...first, id: "vieja", name: "Vieja", kind: "materia" as const, aliases: [] };
    const d = act(
      { ...base, activities: [...base.activities, vieja], tasks: [...base.tasks, task, old] },
      { type: "refresh" },
    );
    expect(isPastSubject(d, "vieja", NOW)).toBe(true);
    const used = act(d, { type: "logProgress", taskId: "viejo", minutes: 30 });
    expect(isPastSubject(used, "vieja", NOW)).toBe(false);
    expect(isPastSubject(undo(used), "vieja", NOW)).toBe(true);
  });
});
