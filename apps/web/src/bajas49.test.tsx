import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "./App.js";
import { exportJson, parseBackup } from "./backup.js";
import { importCandidate } from "./components/Backup.js";
import { demoData, emptyData, TIMEZONE } from "./demo.js";
import { DEMO_KIND_KEY } from "./demoPruebas.js";
import { zonedInstant } from "./engine.js";
import { BACKUP_TASKS_MAX } from "./limits.js";
import type { AppData } from "./model.js";
import { refresh } from "./refresh.js";
import { loadDemo } from "./store.js";

// 49.ª vuelta (SPEC §18 punto 20): cargar una demo en la otra, mensajes y rangos del respaldo,
// y el campo «Avisar cuando el margen baja de» vacío.

const FIXED = zonedInstant(TIMEZONE, "2026-11-25", 12 * 60);
const DAY = 86_400_000;

afterEach(() => {
  cleanup();
  localStorage.removeItem(DEMO_KIND_KEY);
});

function demo(kind: "pruebas" | "demo", now: number): AppData {
  if (kind === "pruebas") localStorage.setItem(DEMO_KIND_KEY, "pruebas");
  else localStorage.removeItem(DEMO_KIND_KEY);
  return loadDemo(now);
}

/**
 * El lunes antes de las 07:00 la demo todavía no tiene registros: le agrego uno de una tarea
 * que comparte con la Demo de pruebas, así la prueba de que nada se mezcla no queda vacía.
 */
function withSharedRecord(normal: AppData, pruebas: AppData, now: number): AppData {
  const isShared = (taskId: string) => pruebas.tasks.some((t) => t.id === taskId);
  if (normal.checkIns.some((c) => isShared(c.taskId))) return normal;
  const task = normal.tasks.filter((t) => isShared(t.id)).at(0);
  if (!task) throw new Error("las demos no comparten tareas");
  const record = {
    id: "seed-lunes",
    blockId: `${task.id}@${now - DAY}`,
    taskId: task.id,
    status: "done" as const,
    minutesDone: 60,
    unitIds: [],
    createdAt: now - DAY,
  };
  return { ...normal, checkIns: [...normal.checkIns, record] };
}

/** What the Silos, the Bandeja and the Semana are made of. */
const screensOf = (d: AppData) => ({
  silos: d.tasks,
  records: d.checkIns,
  bandeja: d.proposals,
  semana: d.plan,
});

describe.each([
  ["fecha fija", FIXED],
  ["lunes 06:30, sin registros todavía", zonedInstant(TIMEZONE, "2026-12-07", 6 * 60 + 30)],
  ["fecha real", Date.now()],
])("1. Cargar el respaldo de una demo en la otra (%s)", (_name, now) => {
  it("la Demo de pruebas cargada en la demo normal queda igual a la Demo de pruebas", () => {
    const pruebas = demo("pruebas", now);
    const normal = withSharedRecord(demo("demo", now), pruebas, now);
    // Las dos demos comparten ids de tareas, y la normal tiene registros de ellas.
    const shared = normal.checkIns.filter((c) => pruebas.tasks.some((t) => t.id === c.taskId));
    expect(shared.length).toBeGreaterThan(0);

    const file = parseBackup(exportJson(pruebas, now));
    if ("error" in file) throw new Error(file.error);
    const loaded = refresh(importCandidate(file.data, normal, now), now);
    // Lo mismo que cargarlo en una demo vacía: nada de la demo normal se mezcla.
    const alone = refresh(importCandidate(file.data, emptyData(), now), now);
    expect(screensOf(loaded)).toEqual(screensOf(alone));
    expect(loaded.checkIns.map((c) => c.id).sort()).toEqual(
      file.data.checkIns.map((c) => c.id).sort(),
    );
    // Y las pantallas dicen lo mismo que la Demo de pruebas.
    const names = (d: AppData) => d.tasks.map((t) => `${t.title}:${t.status}:${t.units.length}`);
    expect(names(loaded)).toEqual(names(pruebas));
    expect(loaded.plan).toHaveLength(refresh(pruebas, now).plan.length);
  });

  it("cargar el respaldo propio sigue conservando los registros posteriores", () => {
    const now2 = now + DAY;
    const current = demo("demo", now2);
    const task = current.tasks.find((t) => t.kind === "deliverable");
    if (!task) throw new Error("falta una entrega");
    const file = parseBackup(exportJson(current, now2));
    if ("error" in file) throw new Error(file.error);
    // Un registro hecho después del respaldo se queda (el archivo es de esta misma demo).
    const later = {
      id: "later",
      blockId: `${task.id}@${now2}`,
      taskId: task.id,
      status: "done" as const,
      minutesDone: 30,
      unitIds: [],
      createdAt: now2 + 1,
    };
    const mixed = { ...current, checkIns: [...current.checkIns, later] };
    const out = importCandidate(file.data, mixed, now2);
    expect(out.checkIns.some((c) => c.id === "later")).toBe(true);
  });
});

/** La demo con un cambio en el evento (o en el archivo), como texto de respaldo. */
function withEvent(event: { start: unknown; end: unknown }, version = 3): string {
  const d = JSON.parse(exportJson(demoData(FIXED), FIXED));
  d.version = version;
  d.data.events = [{ ...d.data.events.at(0), title: "Charla", ...event }];
  return JSON.stringify(d);
}
const errorOf = (text: string) => {
  const r = parseBackup(text);
  return "error" in r ? r.error : "";
};
const AT = zonedInstant(TIMEZONE, "2026-11-25", 10 * 60);

describe("4 y 5. Eventos y versiones del respaldo", () => {
  it("un inicio de 1e20 dice que la fecha es imposible", () => {
    expect(errorOf(withEvent({ start: 1e20, end: 1e20 + 1 }))).toBe(
      'El evento "Charla" tiene una fecha imposible.',
    );
    expect(errorOf(withEvent({ start: AT, end: 1e20 }))).toBe(
      'El evento "Charla" tiene una fecha imposible.',
    );
  });

  it("rechaza años fuera de 2000–2100", () => {
    const imposible = 'El evento "Charla" tiene una fecha imposible.';
    expect(errorOf(withEvent({ start: Date.UTC(1969, 5, 1), end: Date.UTC(1969, 5, 1, 1) }))).toBe(
      imposible,
    );
    expect(errorOf(withEvent({ start: Date.UTC(2100, 5, 1), end: Date.UTC(2100, 5, 1, 1) }))).toBe(
      imposible,
    );
    expect(errorOf(withEvent({ start: Date.UTC(2000, 0, 1), end: Date.UTC(2000, 0, 1, 1) }))).toBe(
      "",
    );
  });

  it("un evento que termina antes de empezar lo dice como antes", () => {
    expect(errorOf(withEvent({ start: AT, end: AT - 3_600_000 }))).toBe(
      'El evento "Charla" termina antes de empezar.',
    );
  });

  it("la duración va de 1 min a 366 días", () => {
    const largo = 'El evento "Charla" tiene que durar de 1 min a 366 días.';
    expect(errorOf(withEvent({ start: AT, end: AT }))).toBe(largo);
    expect(errorOf(withEvent({ start: AT, end: AT + 59_000 }))).toBe(largo);
    expect(errorOf(withEvent({ start: AT, end: AT + 367 * DAY }))).toBe(largo);
    expect(errorOf(withEvent({ start: AT, end: AT + 366 * DAY + 1 }))).toBe(largo);
    expect(errorOf(withEvent({ start: AT, end: AT + 60_000 }))).toBe("");
    expect(errorOf(withEvent({ start: AT, end: AT + 366 * DAY }))).toBe("");
  });

  it.each([0, -1, 4, 1.5, 99])("la versión %s no es un respaldo de la app", (version) => {
    const text = JSON.stringify({
      ...JSON.parse(withEvent({ start: AT, end: AT + 3_600_000 })),
      version,
    });
    expect(errorOf(text)).toMatch(/versión más nueva|No es un respaldo de critiCal/);
    expect(parseBackup(text)).toHaveProperty("error");
  });

  it.each([1, 2, 3])("la versión %s se sigue leyendo", (version) => {
    expect(errorOf(withEvent({ start: AT, end: AT + 3_600_000 }, version))).toBe("");
  });
});

describe("3. El tope de tareas", () => {
  it("son 2000 activas: 2000 tareas congelaban la página unos 36 s con el motor anterior", () => {
    expect(BACKUP_TASKS_MAX).toBe(2000);
    const d = demoData(FIXED);
    const task = d.tasks.at(0);
    if (!task) throw new Error("falta una tarea");
    const tasks = Array.from({ length: BACKUP_TASKS_MAX + 1 }, (_, i) => ({
      ...task,
      id: `t${i}`,
      units: [],
    }));
    expect(errorOf(exportJson({ ...d, tasks }, FIXED))).toBe(
      "El respaldo tiene 2001 tareas activas: el máximo son 2000.",
    );
  });
});

describe("6. «Avisar cuando el margen baja de» vacío", () => {
  const NOW = Date.UTC(2026, 10, 2, 20);
  const stored = () => JSON.parse(localStorage.getItem("critical.demo.v2") ?? "{}");
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("critical.mode", "demo");
    render(<App fixedNow={NOW} initial={demoData} />);
    fireEvent.click(screen.getByLabelText("Ajustes"));
    fireEvent.click(screen.getByRole("button", { name: /^Reglas/ }));
  });

  it("vacío se guarda como «sin aviso» (0 h), igual que «Estudio semanal»", () => {
    const field = screen.getByLabelText("Avisar cuando el margen baja de (h)");
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.click(screen.getByText("Guardar reglas"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(stored().settings.warnSlackMinutes).toBe(0);
    expect(screen.getByText("Reglas guardadas")).toBeTruthy();
  });

  it("lo que no son horas sigue con el mismo mensaje de los otros campos", () => {
    fireEvent.change(screen.getByLabelText("Avisar cuando el margen baja de (h)"), {
      target: { value: "abc" },
    });
    fireEvent.click(screen.getByText("Guardar reglas"));
    expect(screen.getByRole("alert").textContent).toBe(
      "Poné horas de 0 a 168 (3, 3,5, 3h15 o 3:15).",
    );
  });
});

describe("un evento de día entero largo", () => {
  it("de 14 días se descarga y se vuelve a cargar sin error", () => {
    const d = demoData(FIXED);
    const long = {
      id: "google:vacaciones",
      title: "Vacaciones",
      start: AT,
      end: AT + 14 * DAY,
      busy: false,
      allDay: true,
      source: "google" as const,
    };
    const back = parseBackup(exportJson({ ...d, events: [...d.events, long] }, FIXED));
    if ("error" in back) throw new Error(back.error);
    expect(back.data.events.find((e) => e.id === long.id)?.end).toBe(long.end);
  });
});
