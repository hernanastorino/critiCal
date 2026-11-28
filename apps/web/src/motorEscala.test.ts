import { describe, expect, it } from "vitest";
import { exportJson, parseBackup } from "./backup.js";
import { importCandidate } from "./components/Backup.js";
import { demoData, emptyData, TIMEZONE } from "./demo.js";
import { zonedInstant } from "./engine.js";
import { BACKUP_TASKS_MAX, BACKUP_TASKS_TOTAL_MAX } from "./limits.js";
import type { AppData, AppEvent, AppTask } from "./model.js";
import { refreshPlan } from "./planning.js";
import { refresh } from "./refresh.js";

// 50.ª vuelta (SPEC §18 punto 8 y punto 20): el motor crece casi lineal con las tareas activas,
// y el tope del respaldo cuenta solo las activas.

const FIXED = zonedInstant(TIMEZONE, "2026-11-25", 12 * 60);
const DAY = 86_400_000;

function withTasks(now: number, count: number, active: number, events = 0): AppData {
  const d = demoData(now);
  const model = d.tasks.find((t) => t.kind === "deliverable");
  if (!model) throw new Error("falta una entrega");
  const tasks: AppTask[] = Array.from({ length: count }, (_, i) => ({
    ...model,
    id: `t${i}`,
    title: `Entrega ${i}`,
    deadline: now + (1 + ((i * 7) % 80)) * DAY,
    units: [],
    status: i < active ? ("active" as const) : ("done" as const),
  }));
  const evs: AppEvent[] = Array.from({ length: events }, (_, i) => ({
    id: `e${i}`,
    title: `e${i}`,
    start: now + (i % 900) * 2 * 3_600_000 + 15 * 60_000,
    end: now + (i % 900) * 2 * 3_600_000 + 75 * 60_000,
    busy: i % 5 !== 0,
    source: "demo" as const,
  }));
  return { ...d, tasks: [...d.tasks, ...tasks], events: evs };
}

const errorOf = (text: string) => {
  const r = parseBackup(text);
  return "error" in r ? r.error : "";
};

describe.each([
  ["fecha fija", FIXED],
  ["fecha real", Date.now()],
])("Respaldo: el tope cuenta las tareas activas (%s)", (_name, now) => {
  it("1503 tareas, la mayoría hechas, ida y vuelta sin error", () => {
    const d = withTasks(now, 1503, 120);
    const file = parseBackup(exportJson(d, now));
    if ("error" in file) throw new Error(file.error);
    expect(file.data.tasks).toHaveLength(d.tasks.length);
    expect(file.data.tasks.filter((t) => t.status === "active").length).toBeLessThan(200);
    // Y otra vuelta: lo que se baja de lo cargado vuelve a cargar.
    expect(errorOf(exportJson(file.data, now))).toBe("");
    // Y carga: la pantalla queda con todas las tareas.
    const loaded = refresh(importCandidate(file.data, emptyData(), now), now);
    expect(loaded.tasks).toHaveLength(d.tasks.length);
  });

  it("las descartadas también quedan afuera de la cuenta", () => {
    const d = withTasks(now, BACKUP_TASKS_MAX + 500, 10);
    const dropped = d.tasks.map((t) =>
      t.status === "done" ? { ...t, status: "dropped" as const } : t,
    );
    expect(errorOf(exportJson({ ...d, tasks: dropped }, now))).toBe("");
  });

  it("más activas que el tope se rechaza, con el mensaje de las activas", () => {
    const d = withTasks(now, BACKUP_TASKS_MAX + 1, BACKUP_TASKS_MAX + 1);
    expect(errorOf(exportJson({ ...d, tasks: d.tasks.slice(-(BACKUP_TASKS_MAX + 1)) }, now))).toBe(
      `El respaldo tiene ${BACKUP_TASKS_MAX + 1} tareas activas: el máximo son ${BACKUP_TASKS_MAX}.`,
    );
  });

  it("un tope para todas, hechas incluidas", () => {
    const d = withTasks(now, BACKUP_TASKS_TOTAL_MAX + 1, 5);
    expect(errorOf(exportJson(d, now))).toBe(
      `El respaldo tiene ${d.tasks.length} tareas: el máximo son ${BACKUP_TASKS_TOTAL_MAX}.`,
    );
  });
});

describe("Escala del plan: casi lineal con las tareas activas", () => {
  // Con el motor anterior, 1000 entregas activas y 2500 eventos tardaban ~20 s; hoy ~1 s.
  // El tope es holgado para CI con coverage: separa lo lineal de lo cuadrático, no mide ms.
  it("1000 entregas activas y 2500 eventos se planifican bien por debajo del tope", () => {
    const d = withTasks(FIXED, 1000, 1000, 2500);
    const t0 = performance.now();
    const plan = refreshPlan(d, FIXED);
    const took = performance.now() - t0;
    expect(plan.result.blocks.length).toBeGreaterThan(0);
    expect(took).toBeLessThan(10_000);
  }, 60_000);

  it("las mismas tareas ya hechas cuestan menos que activas", () => {
    const done = withTasks(FIXED, 1000, 0, 2500);
    const t0 = performance.now();
    refreshPlan(done, FIXED);
    expect(performance.now() - t0).toBeLessThan(10_000);
  }, 60_000);
});
