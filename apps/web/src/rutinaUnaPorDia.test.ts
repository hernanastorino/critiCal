import { describe, expect, it } from "vitest";
import { emptyData, TIMEZONE } from "./demo.js";
import { localParts, zonedInstant } from "./engine.js";
import type { AppData, CheckIn } from "./model.js";
import { progress } from "./planning.js";
import { refresh } from "./refresh.js";

/**
 * Una rutina va una vez por día (SPEC §5.8). Antes, cada vez que terminaba un bloque sin
 * marcar, el plan ponía otra sesión ese mismo día: el 22/12 el gym quedó a las 8, 10, 13,
 * 15 y 17. Ahora otra sesión el mismo día solo entra si la anterior se marcó como no hecha
 * y todavía queda lugar hoy.
 */
const DAY = "2026-12-22";
const at = (minute: number, date = DAY) => zonedInstant(TIMEZONE, date, minute);
const dateOf = (t: number) => localParts(TIMEZONE, t).date;

/** Gym 5 veces por semana, 90 min, entre las 8 y las 19 todos los días, sin nada más. */
function gymData(): AppData {
  return {
    ...emptyData(),
    owner: "u1",
    activities: [
      {
        id: "a-gym",
        name: "Gym",
        color: "#22aa55",
        academic: false,
        maxSessionMinutes: 90,
        minBlockMinutes: 30,
        kind: "rutina",
        validHours: { all: { start: 8 * 60, end: 19 * 60 } },
      },
    ],
    tasks: [
      {
        id: "t-gym",
        activityId: "a-gym",
        title: "gym",
        kind: "habit",
        estimateMinutes: 0,
        minMinutes: 0,
        sessionsPerWeek: 5,
        sessionMinutes: 90,
        priority: 1,
        status: "active",
        units: [],
      },
    ],
  };
}

const gymOn = (data: AppData, date = DAY) =>
  data.plan.filter((b) => b.taskId === "t-gym" && dateOf(b.start) === date);

const answer = (data: AppData, blockId: string, status: CheckIn["status"], now: number) => ({
  ...data,
  checkIns: [
    ...data.checkIns,
    {
      id: `c-${blockId}`,
      blockId,
      taskId: "t-gym",
      status,
      minutesDone: status === "done" ? 90 : 0,
      unitIds: [],
      createdAt: now,
    },
  ],
});

/** Planifica de nuevo cada 15 minutos, como el servidor cada pocos minutos, de `from` a `to`. */
function runDay(data: AppData, from: number, to: number) {
  let d = data;
  for (let now = from; now <= to; now += 15 * 60_000) d = refresh(d, now);
  return d;
}

describe("una rutina va una vez por día", () => {
  it("un bloque que termina sin marcar no trae otro el mismo día", () => {
    const data = runDay(gymData(), at(7 * 60 + 45), at(20 * 60));
    expect(gymOn(data)).toHaveLength(1);
  });

  it("el bloque sin marcar cuenta como hecho a confirmar: la semana no lo pide de nuevo", () => {
    const morning = refresh(gymData(), at(7 * 60 + 45));
    const now = at(10 * 60);
    const later = refresh(morning, now);
    const left = progress(later, now).find((p) => p.task.id === "t-gym");
    const week = later.plan.filter(
      (b) => b.taskId === "t-gym" && b.start >= at(0) && b.start < at(0, "2026-12-28"),
    );
    // 5 sesiones: la de hoy (a confirmar) y 4 más hasta el domingo, una por día.
    expect(week).toHaveLength(5);
    expect(new Set(week.map((b) => dateOf(b.start))).size).toBe(5);
    expect(left?.remainingMinutes).toBe(4 * 90);
  });

  it("marcada como no hecha, vuelve hoy si todavía entra", () => {
    const morning = refresh(gymData(), at(7 * 60 + 45));
    const first = gymOn(morning).at(0);
    if (!first) throw new Error("sin gym a la mañana");
    const now = at(10 * 60);
    const after = refresh(answer(refresh(morning, now), first.id, "missed", now), now);
    const today = gymOn(after);
    expect(today).toHaveLength(2);
    expect(today.some((b) => b.start >= now)).toBe(true);
  });

  it("marcada como no hecha cuando ya no entra hoy, no vuelve hoy", () => {
    const morning = refresh(gymData(), at(7 * 60 + 45));
    const first = gymOn(morning).at(0);
    if (!first) throw new Error("sin gym a la mañana");
    // A las 18:00 una sesión de 90 min ya no entra antes de las 19.
    const now = at(18 * 60);
    const after = refresh(answer(refresh(morning, now), first.id, "missed", now), now);
    expect(gymOn(after)).toHaveLength(1);
  });

  it("marcada como hecha, no trae otra el mismo día", () => {
    const morning = refresh(gymData(), at(7 * 60 + 45));
    const first = gymOn(morning).at(0);
    if (!first) throw new Error("sin gym a la mañana");
    const now = at(10 * 60);
    const after = runDay(answer(refresh(morning, now), first.id, "done", now), now, at(20 * 60));
    expect(gymOn(after)).toHaveLength(1);
  });

  it("la semana siguiente sigue teniendo sus 5 sesiones", () => {
    const data = refresh(gymData(), at(7 * 60 + 45));
    const next = data.plan.filter(
      (b) =>
        b.taskId === "t-gym" && b.start >= at(0, "2026-12-28") && b.start < at(0, "2027-01-04"),
    );
    expect(next).toHaveLength(5);
  });
});
