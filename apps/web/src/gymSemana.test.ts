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

/** Gym en la Demo de pruebas (3 de 90 min; 9–17, miércoles, jueves y domingo 17–20, sin sábado) en un momento. */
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

  it("lunes temprano: entra 2 de 3 (el viernes y el domingo a la noche)", () => {
    const { week, still } = gymAt("2026-12-07", 8 * 60);
    expect(routineWeekText(week)).toBe("Esta semana entra 2 de 3");
    expect(still).toHaveLength(2);
  });

  it("martes 16:00: entra 2 de 3 (el jueves y el domingo a la noche), aunque hoy ya no cabe", () => {
    const { week, inWeek, input, gym, now } = gymAt("2026-12-08", 16 * 60);
    expect(routineWeekText(week)).toBe("Esta semana entra 2 de 3");
    expect(week.done).toBe(0);
    // Hoy ya no cabe (9–17, y una sesión son 90 min): quedan el jueves y el domingo, 17–20.
    expect(inWeek).toHaveLength(2);
    expect(week.placed).toBe(2);
    // Solo, el Gym cabría las 3 veces (miércoles y jueves a la noche, viernes): los estudios
    // de la semana toman el miércoles y el viernes, y quedan el jueves y el domingo a la noche.
    const alone = scheduleAlone(input, gym.id).blocks.filter(
      (b) => b.taskId === gym.id && b.end > now,
    );
    expect(alone).toHaveLength(3);
    expect(week.reason).toBe("others");
  });

  it("jueves: el del miércoles cuenta como hecho a confirmar y el de la noche entra", () => {
    const { week, still } = gymAt("2026-12-10", 12 * 60);
    expect(week.done).toBe(1);
    expect(still).toHaveLength(2);
    expect(routineWeekText(week)).toBe("Esta semana entra 3 de 3");
  });

  it("sábado: lo hecho (lunes y miércoles) sigue contando y el domingo a la noche completa las 3", () => {
    const { week, still } = gymAt("2026-12-12", 10 * 60);
    expect(week.done).toBe(2);
    expect(still).toHaveLength(1);
    expect(routineWeekText(week)).toBe("Esta semana entra 3 de 3");
  });
});
