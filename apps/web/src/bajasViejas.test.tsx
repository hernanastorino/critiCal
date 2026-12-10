import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Inbox } from "./components/Inbox.js";
import { Silos } from "./components/Silos.js";
import { TaskDetail } from "./components/TaskDetail.js";
import { ToastProvider } from "./components/Toast.js";
import { TIMEZONE } from "./demo.js";
import { DEMO_KIND_KEY } from "./demoPruebas.js";
import { zonedInstant } from "./engine.js";
import { displacedText, noFit, siloWeekText } from "./friendly.js";
import type { AppData, AppTask } from "./model.js";
import {
  creationWeekCut,
  decisions,
  focusWeekAt,
  progress,
  refreshPlan,
  siloWeekFit,
  toEngineTasks,
  weekEnding,
} from "./planning.js";
import { loadDemo, reducer, StoreProvider } from "./store.js";
import { detectedProblem } from "./taskForm.js";
import { weekLeft } from "./week-review.js";

// SPEC §18 punto 26: las Bajas viejas de las vueltas 41.ª a 44.ª.
const real = new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE }).format(new Date());
const MOMENTS = [
  ["fecha fija (lunes 08:00)", "2026-11-23", 8 * 60],
  ["fecha real", real, 8 * 60],
] as const;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("critical.mode", "demo");
  localStorage.setItem(DEMO_KIND_KEY, "pruebas");
});
afterEach(() => {
  cleanup();
  localStorage.removeItem(DEMO_KIND_KEY);
});

const study = (id: string, activityId: string, total: number, createdAt?: number): AppTask => ({
  id,
  activityId,
  title: "Estudio Inglés",
  study: true,
  kind: "habit",
  estimateMinutes: total,
  minMinutes: total,
  sessionsPerWeek: Math.ceil(total / 60),
  sessionMinutes: 60,
  priority: 2,
  status: "active",
  units: [],
  ...(createdAt === undefined ? {} : { createdAt }),
});

function withStudy(now: number, total: number, createdAt?: number) {
  const d = loadDemo(now);
  const activityId = d.activities.find((a) => a.kind !== "rutina")?.id ?? "";
  const task = study("ingles", activityId, total, createdAt);
  return { data: { ...d, tasks: [...d.tasks, task] } as AppData, task };
}

describe.each(MOMENTS)("Silos: orden estable, %s", { timeout: 30_000 }, (_n, date, minute) => {
  const now = zonedInstant(TIMEZONE, date, minute);

  it("un Total grande no mueve la tarea al primer lugar de «falta / asignado»", () => {
    const d = loadDemo(now);
    const before = weekLeft(d, now).map((r) => r.taskId);
    expect(before.length).toBeGreaterThan(2);
    const last = before.at(-1);
    const big = d.tasks.map((t) =>
      t.id === last ? { ...t, estimateMinutes: 60_000, minMinutes: 60, units: [] } : t,
    );
    const after = weekLeft({ ...d, tasks: big }, now).map((r) => r.taskId);
    expect(after).toEqual(before);
  });

  it("el orden es fecha límite y después prioridad", () => {
    const d = loadDemo(now);
    const rows = weekLeft(d, now);
    const items = progress(d, now);
    const key = (id: string) => items.find((p) => p.task.id === id);
    for (const [a, b] of rows.slice(1).map((r, i) => [rows.at(i), r] as const)) {
      const pa = a && key(a.taskId);
      const pb = key(b.taskId);
      if (!pa || !pb) throw new Error("sin tarea");
      expect(pa.deadline <= pb.deadline).toBe(true);
      if (pa.deadline === pb.deadline) expect(pa.task.priority >= pb.task.priority).toBe(true);
    }
  });
});

describe("Horas por tipo de evento: el par", () => {
  it("un mínimo por encima de las horas marca los dos campos", () => {
    expect(detectedProblem("2", "5")?.fields).toEqual(["estimate", "min"]);
  });
  it("un mínimo que no es una cifra marca solo el mínimo; las horas malas, solo las horas", () => {
    expect(detectedProblem("2", "x")?.fields).toEqual(["min"]);
    expect(detectedProblem("0", "0")?.fields).toEqual(["estimate"]);
    expect(detectedProblem("2", "1")).toBeNull();
  });
});

describe("Aviso de la semana que termina", () => {
  const sunday = zonedInstant(TIMEZONE, "2026-11-29", 22 * 60 + 30);
  const wednesday = zonedInstant(TIMEZONE, "2026-11-25", 12 * 60);

  it("el domingo a la noche no aconseja bajar horas: dice solo el dato", () => {
    expect(weekEnding(TIMEZONE, sunday)).toBe(true);
    expect(weekEnding(TIMEZONE, wednesday)).toBe(false);
    const text = noFit("Inglés", "study", true);
    expect(text).toMatch(/^«Inglés» no entra esta semana/);
    expect(text).not.toMatch(/Bajá|Ajustes|No hacer/);
    expect(noFit("Inglés", "study", false)).toMatch(/Bajá sus horas en Ajustes › Materias/);
  });

  it("una entrega con fecha conserva su consejo siempre", () => {
    expect(noFit("Parcial", "dated", true)).toMatch(/Cambiá la fecha/);
  });

  it("la Bandeja del domingo a las 22:30 no aconseja nada de lo que no entra", () => {
    const { data } = withStudy(sunday, 1200);
    render(
      <ToastProvider>
        <StoreProvider initial={() => data} persist={false} fixedNow={sunday}>
          <Inbox />
        </StoreProvider>
      </ToastProvider>,
    );
    expect(screen.queryByText(/Bajá sus horas en Ajustes › Materias/)).toBeNull();
  });
});

describe("Silo hecho el sábado: el aviso cuenta solo los días que quedan", () => {
  const saturday = zonedInstant(TIMEZONE, "2026-11-28", 12 * 60);
  const nextWeek = zonedInstant(TIMEZONE, "2026-12-02", 12 * 60);

  it("pide la parte de la semana, pero lo asignado se ve entero", () => {
    const { data, task } = withStudy(saturday, 600, saturday);
    expect(creationWeekCut(task, 600, TIMEZONE, saturday)).toBeGreaterThan(300);
    const p = progress(data, saturday).find((x) => x.task.id === task.id);
    expect(p?.totalMinutes).toBe(600);
    expect(p?.remainingMinutes).toBe(600);
    const asked = toEngineTasks(data, saturday).find((t) => t.id === task.id);
    // Sábado y domingo: 2 de 7 días.
    expect(asked?.remainingMinutes).toBe(Math.ceil((600 * 2) / 7));
  });

  it("no avisa «no entra» apenas nace si lo que pide entra", () => {
    const { data, task } = withStudy(saturday, 600, saturday);
    const plan = refreshPlan(data, saturday).result;
    const p = progress(data, saturday, focusWeekAt(data, saturday)).find(
      (x) => x.task.id === task.id,
    );
    if (!p) throw new Error("sin silo");
    const fit = siloWeekFit(data, saturday, p, plan);
    // Lo que avisa es la parte de los días que quedan, nunca las 10 h enteras.
    if (fit) expect(fit.of).toBeLessThan(600);
  });

  it("la semana siguiente pide todo y avisa con el total", () => {
    const { data, task } = withStudy(nextWeek, 600, saturday);
    expect(creationWeekCut(task, 600, TIMEZONE, nextWeek)).toBe(0);
    expect(toEngineTasks(data, nextWeek).find((t) => t.id === task.id)?.remainingMinutes).toBe(600);
  });

  it("un silo viejo (sin fecha de creación) pide la semana entera", () => {
    const { task } = withStudy(saturday, 600);
    expect(creationWeekCut(task, 600, TIMEZONE, saturday)).toBe(0);
  });
});

describe.each(MOMENTS)("Silos y Bandeja, un solo plan: %s", { timeout: 30_000 }, (_n, date) => {
  const now = zonedInstant(TIMEZONE, date, 22 * 60);

  it("el aviso sale mientras la Bandeja ofrece algo, y se va con ella", () => {
    const { data } = withStudy(now, 330);
    const plan = refreshPlan(data, now);
    const asked = decisions(plan.input, plan.result, { data, now });
    const text = (d: AppData) => {
      cleanup();
      render(
        <ToastProvider>
          <StoreProvider initial={() => d} persist={false} fixedNow={now}>
            <Silos />
          </StoreProvider>
        </ToastProvider>,
      );
      return document.querySelector("[data-task='ingles'] .fit")?.textContent ?? null;
    };
    const p = progress(data, now, focusWeekAt(data, now)).find((x) => x.task.id === "ingles");
    const fit = p && siloWeekFit(data, now, p, plan.result);
    if (asked.hasOptions || asked.impossible.length > 0) {
      expect(text(data)).toBe(fit ? siloWeekText(fit.placed, fit.of) : null);
    }
    const free = asked.options.find((o) => o.kind === "use-free-time");
    if (!free) return;
    const after = reducer(data, { type: "applyOption", optionId: free.id, now });
    const next = refreshPlan(after, now);
    const left = decisions(next.input, next.result, { data: after, now });
    if (!left.hasOptions && left.impossible.length === 0) expect(text(after)).toBeNull();
  });
});

describe.each(MOMENTS)(
  "Rutina nueva que le saca tiempo: %s",
  { timeout: 30_000 },
  (_n, date, minute) => {
    const now = zonedInstant(TIMEZONE, date, minute);

    it("la Bandeja nombra la entrega que pierde tiempo", () => {
      let data = loadDemo(now);
      for (let i = 0; i < 7; i++)
        data = reducer(data, {
          type: "saveRoutine",
          name: `Rutina ${i}`,
          sessionsPerWeek: 3,
          sessionMinutes: 60,
          now,
        });
      const plan = refreshPlan(data, now);
      const asked = decisions(plan.input, plan.result, { data, now });
      for (const d of asked.displaced) {
        expect(d.was).toBeGreaterThan(d.planned);
        expect(d.routines).toHaveLength(7);
      }
      render(
        <ToastProvider>
          <StoreProvider initial={() => data} persist={false} fixedNow={now}>
            <Inbox />
          </StoreProvider>
        </ToastProvider>,
      );
      const shown = screen.queryAllByText(/^Con 7 rutinas nuevas pasa de /);
      expect(shown).toHaveLength(asked.displaced.length);
    });

    it("sin rutinas nuevas no dice nada", () => {
      const data = loadDemo(now);
      const plan = refreshPlan(data, now);
      expect(decisions(plan.input, plan.result, { data, now }).displaced).toEqual([]);
    });

    it("dice de cuánto a cuánto, y si ni llega al mínimo", () => {
      expect(
        displacedText({ was: 375, planned: 250, belowMinimum: false, routines: ["Gym"] }),
      ).toBe("Con «Gym» pasa de 6h15 a 4h10 planificadas.");
      expect(
        displacedText({ was: 375, planned: 250, belowMinimum: true, routines: ["A", "B", "C"] }),
      ).toBe("Con 3 rutinas nuevas pasa de 6h15 a 4h10 planificadas, menos que su mínimo.");
    });
  },
);

describe("Hoja abierta: el foco cae en la hoja, que el lector anuncia por su título", () => {
  it("TaskDetail", () => {
    const now = zonedInstant(TIMEZONE, "2026-11-25", 12 * 60);
    const data = loadDemo(now);
    const task = data.tasks.find((t) => t.kind === "deliverable");
    if (!task) throw new Error("sin entrega");
    render(
      <ToastProvider>
        <StoreProvider initial={() => data} persist={false} fixedNow={now}>
          <TaskDetail task={task} onEdit={() => undefined} onClose={() => undefined} />
        </StoreProvider>
      </ToastProvider>,
    );
    const dialog = screen.getByRole("dialog", { name: task.title });
    expect(document.activeElement).toBe(dialog);
    expect(document.activeElement?.tagName).not.toBe("H2");
  });
});
