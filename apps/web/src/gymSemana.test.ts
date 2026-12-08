import { afterEach, describe, expect, it } from "vitest";
import { TIMEZONE } from "./demo.js";
import { DEMO_KIND_KEY } from "./demoPruebas.js";
import { scheduleAlone, zonedInstant } from "./engine.js";
import { routineWeekText } from "./friendly.js";
import type { AppTask } from "./model.js";
import { endOfWeek, refreshPlan, routineWeek, weekStart } from "./planning.js";
import { loadDemo } from "./store.js";

afterEach(() => {
  localStorage.removeItem(DEMO_KIND_KEY);
});

/** Gym en la Demo de pruebas (3 de 90 min; 9–17, miércoles 17–20, sin fin de semana) en un momento. */
function gymAt(date: string, minute: number) {
  localStorage.setItem(DEMO_KIND_KEY, "pruebas");
  const now = zonedInstant(TIMEZONE, date, minute);
  const data = loadDemo(now);
  const gym = data.tasks.find((t): t is AppTask => t.title === "Gym");
  if (!gym) throw new Error("no Gym");
  const input = refreshPlan(data, now).input;
  const monday = zonedInstant(TIMEZONE, weekStart(TIMEZONE, now), 0);
  const end = endOfWeek(TIMEZONE, now);
  const inWeek = data.plan.filter((b) => b.taskId === gym.id && b.start >= monday && b.start < end);
  const week = routineWeek(data, now, data.plan, gym, input);
  if (!week) throw new Error("Gym no es rutina");
  return { data, now, gym, input, week, inWeek, still: inWeek.filter((b) => b.end > now) };
}

describe("Gym de la Demo de pruebas: el texto de la Bandeja dice lo que hay en el plan", () => {
  it.each([
    ["lunes 08:00", "2026-12-07", 8 * 60],
    ["martes 16:00", "2026-12-08", 16 * 60],
    ["jueves 12:00", "2026-12-10", 12 * 60],
    ["sábado 10:00", "2026-12-12", 10 * 60],
  ])("%s: «entra N de 3» es done + los bloques que quedan en data.plan", (_label, date, minute) => {
    const { week, still } = gymAt(date, minute);
    expect(week.planned).toBe(still.length);
    expect(week.placed).toBe(Math.min(3, week.done + still.length));
    expect(routineWeekText(week)).toBe(`Esta semana entra ${week.placed} de 3`);
  });

  it("lunes temprano: entra 1 de 3 (el viernes)", () => {
    const { week, still } = gymAt("2026-12-07", 8 * 60);
    expect(routineWeekText(week)).toBe("Esta semana entra 1 de 3");
    expect(still).toHaveLength(1);
  });

  it("martes 16:00: no entra ninguno, y no miente — la Semana no tiene Gym", () => {
    const { week, inWeek, input, gym, now, data } = gymAt("2026-12-08", 16 * 60);
    expect(routineWeekText(week)).toBe("Esta semana entra 0 de 3");
    expect(inWeek).toHaveLength(0);
    // Hoy ya no cabe (9–17, y una sesión son 90 min); miércoles, jueves y viernes sí por días...
    expect(week.done).toBe(0);
    // ...pero el jueves lo llenan las clases y el taller, y solo caben 2 aun sin nada más:
    const alone = scheduleAlone(input, gym.id).blocks.filter(
      (b) => b.taskId === gym.id && b.end > now,
    );
    expect(alone).toHaveLength(2);
    expect(week.reason).toBe("own");
    // y el miércoles a la noche y el viernes los toman los estudios de la semana.
    const others = new Set(
      data.plan
        .filter((b) => b.end > now && b.start < endOfWeek(TIMEZONE, now) && b.taskId !== gym.id)
        .map((b) => b.taskId),
    );
    expect(others.has("informe-fis")).toBe(true);
    expect(others.has("entrega-corta")).toBe(true);
  });

  it("jueves: el del miércoles cuenta como hecho a confirmar y el resto no entra", () => {
    const { week, still } = gymAt("2026-12-10", 12 * 60);
    expect(week.done).toBe(1);
    expect(still).toHaveLength(0);
    expect(routineWeekText(week)).toBe("Esta semana entra 1 de 3");
  });

  it("sábado: lo hecho (lunes y miércoles) sigue contando y el texto dice 2 de 3", () => {
    const { week, still } = gymAt("2026-12-12", 10 * 60);
    expect(week.done).toBe(2);
    expect(still).toHaveLength(0);
    expect(routineWeekText(week)).toBe("Esta semana entra 2 de 3");
  });
});
