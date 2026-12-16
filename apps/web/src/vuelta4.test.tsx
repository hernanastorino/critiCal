import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "./App.js";
import { type SyncApi, SyncContext } from "./Connected.js";
import { BlockSheet } from "./components/BlockSheet.js";
import { Notifications } from "./components/Notifications.js";
import { DetectedDefaults, Routines } from "./components/Preferences.js";
import { TaskDetail } from "./components/TaskDetail.js";
import { TaskEditor } from "./components/TaskEditor.js";
import { ToastProvider } from "./components/Toast.js";
import { demoData, TIMEZONE } from "./demo.js";
import { localParts, MINUTE, zonedInstant } from "./engine.js";
import { time, weekdayShort } from "./format.js";
import { noFit } from "./friendly.js";
import type { AppData, AppTask } from "./model.js";
import { reducer, StoreProvider, seedHistory } from "./store.js";

const NOW = Date.UTC(2026, 10, 2, 20);

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("critical.mode", "demo");
});
afterEach(cleanup);

/** Keyboard moves: the first upcoming block, its pill focused in edit mode. */
function setup(tweak: (d: AppData, block: AppData["plan"][number]) => AppData) {
  const base = reducer(demoData(NOW), { type: "refresh", now: NOW });
  const block = base.plan
    .filter((b) => b.start > NOW && base.activities.find((a) => a.id === b.activityId)?.academic)
    .sort((a, b) => a.start - b.start)[0] as AppData["plan"][number];
  const data = tweak(base, block);
  render(<App fixedNow={NOW} initial={() => data} />);
  fireEvent.click(screen.getByLabelText("Modo edición"));
  const tz = data.settings.timezone;
  const label = `${data.tasks.find((t) => t.id === block.taskId)?.title}, ${weekdayShort(tz, block.start)} ${time(tz, block.start)}`;
  const pill = [...document.querySelectorAll<HTMLElement>(".pill.planned.movable")].find((p) =>
    (p.getAttribute("aria-label") ?? "").startsWith(label),
  ) as HTMLElement;
  pill.focus();
  return { pill, block };
}
const pins = () =>
  (JSON.parse(localStorage.getItem("critical.demo.v2") ?? "{}") as AppData).pins ?? [];

describe("keyboard moves keep the limits of a drop", () => {
  it("does not go past the task's deadline", () => {
    const { pill } = setup((d, b) => ({
      ...d,
      tasks: d.tasks.map((t) => (t.id === b.taskId ? { ...t, deadline: b.end + 15 * MINUTE } : t)),
    }));
    fireEvent.keyDown(pill, { key: "ArrowDown" });
    expect(pins()).toHaveLength(0);
    expect(screen.getAllByText(/^Después de la entrega de .+ no$/).length).toBeGreaterThan(0);
    // A refusal is the one kind of notice drawn in red.
    expect(document.querySelector(".snack.alert")).toBeTruthy();
  });

  it("does not go past «Nada de estudio desde»", () => {
    const { pill } = setup((d, b) => {
      const date = localParts(d.settings.timezone, b.start).date;
      const endMin = (b.end - zonedInstant(d.settings.timezone, date, 0)) / MINUTE;
      return {
        ...d,
        settings: {
          ...d.settings,
          week: d.settings.week.map((w) => ({ ...w, freeFrom: endMin + 10 })),
        },
      };
    });
    fireEvent.keyDown(pill, { key: "ArrowDown" });
    expect(pins()).toHaveLength(0);
    expect(screen.getAllByText("Fuera de tu horario de estudio").length).toBeGreaterThan(0);
  });

  it("does not leave the week on screen, and keeps the focus on a block it moves", () => {
    const { pill } = setup((d) => d);
    for (let i = 0; i < 8; i++)
      fireEvent.keyDown(document.activeElement ?? pill, { key: "ArrowRight" });
    for (const p of pins()) expect(localParts(TIMEZONE, p.start).date <= "2026-11-08").toBe(true);
    expect(document.activeElement).not.toBe(document.body);
  });
});

const wrap = (ui: React.ReactNode, at = NOW) =>
  render(
    <ToastProvider>
      <StoreProvider initial={demoData} persist={false} fixedNow={at}>
        {ui}
      </StoreProvider>
    </ToastProvider>,
  );

describe("Tiempo por evaluación", () => {
  it("refuses a minimum above the hours instead of saving it clamped", () => {
    wrap(<DetectedDefaults />);
    const hoursField = screen.getAllByLabelText(/^Horas de /)[0] as HTMLElement;
    const minField = screen.getAllByLabelText(/^Mínimo de /)[0] as HTMLElement;
    fireEvent.change(minField, { target: { value: "50" } });
    fireEvent.change(hoursField, { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar horas" }));
    // The minimum above the hours is a problem of the pair: both fields say so (SPEC §18.26).
    expect(minField.getAttribute("aria-invalid")).toBe("true");
    expect(hoursField.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(hoursField);
    expect(screen.queryByText("Horas guardadas")).toBeNull();
  });

  it("answers «Aplicar a las evaluaciones que ya tengo»", () => {
    wrap(<DetectedDefaults />);
    fireEvent.click(
      screen.getByRole("button", { name: "Aplicar a las evaluaciones que ya tengo" }),
    );
    expect(
      screen.getAllByText(/No hay nada detectado para cambiar|vuelven? a estas horas/).length,
    ).toBeGreaterThan(0);
  });
});

describe("names, labels and small fixes", () => {
  it("keeps the break note next to the error of «Le dediqué»", () => {
    const task = demoData(NOW).tasks.find((t) => t.id === "parcial-calc") as AppTask;
    wrap(<TaskDetail task={task} onClose={() => {}} onEdit={() => {}} />);
    const field = screen.getByPlaceholderText("40");
    fireEvent.change(field, { target: { value: "-5" } });
    const ids = (field.getAttribute("aria-describedby") ?? "").split(" ");
    expect(ids).toContain("minutes-error");
    expect(document.getElementById("break-note") ? ids.includes("break-note") : true).toBe(true);
  });

  it("says a free event does not take time, not that the plan works around it", () => {
    const event = {
      id: "p",
      title: "Escuchar podcast",
      start: NOW + 3_600_000,
      end: NOW + 7_200_000,
      busy: false,
      source: "demo" as const,
    };
    wrap(
      <BlockSheet
        item={{ kind: "event", id: "p", start: event.start, end: event.end, event }}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("No ocupa tiempo: el plan puede poner estudio encima.")).toBeTruthy();
    expect(screen.queryByText(/planifica alrededor/)).toBeNull();
  });

  it("reads the critical-block checkbox alone and greys the Sunday hour with it off", () => {
    const account = { client: {} } as unknown as SyncApi;
    wrap(
      <SyncContext.Provider value={account}>
        <Notifications />
      </SyncContext.Provider>,
    );
    expect(screen.getByRole("checkbox", { name: "Antes de cada bloque crítico" })).toBeTruthy();
    const hour = screen.getByLabelText("Hora del recordatorio") as HTMLInputElement;
    expect(hour.disabled).toBe(false);
    fireEvent.click(screen.getByRole("checkbox", { name: "Planificación semanal del domingo" }));
    expect(hour.disabled).toBe(true);
  });

  it("gives each «¿Cómo te fue?» row and each decision a name of its own", () => {
    const monday = zonedInstant(TIMEZONE, "2026-11-02", 17 * 60 + 50);
    render(
      <App
        fixedNow={monday}
        initial={(now) =>
          seedHistory({ ...demoData(now), preferences: { holidaysOff: false } }, now)
        }
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Bandeja/ }));
    const done = screen.getAllByLabelText(/^Hecho: /).map((e) => e.getAttribute("aria-label"));
    expect(done.length).toBeGreaterThan(1);
    expect(new Set(done).size).toBe(done.length);
    expect(done[0]).toMatch(/\d{1,2}\/\d{1,2} \d{2}:\d{2}$/);
  });

  it("goes back to the defaults after «Agregar rutina»", () => {
    wrap(<Routines />);
    fireEvent.click(screen.getByRole("button", { name: "Crear rutina nueva" }));
    fireEvent.change(screen.getByPlaceholderText("Gimnasio"), { target: { value: "Yoga" } });
    fireEvent.change(screen.getByLabelText("Veces por semana"), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("Por vez (min)"), { target: { value: "45" } });
    fireEvent.click(screen.getByRole("button", { name: "Agregar rutina" }));
    fireEvent.click(screen.getByRole("button", { name: "Crear rutina nueva" }));
    expect((screen.getByLabelText("Veces por semana") as HTMLInputElement).value).toBe("3");
    expect((screen.getByLabelText("Por vez (min)") as HTMLInputElement).value).toBe("60");
  });

  it("tells where a habit made in Silos is edited", () => {
    expect(noFit("Correr", "habit")).toContain("Silos");
    expect(noFit("Correr", "habit")).not.toContain("Ajustes › Rutinas");
  });
});

describe("the silo form: all errors at once, impossible habits, no rutinas", () => {
  const editor = () =>
    render(
      <ToastProvider>
        <StoreProvider initial={demoData} persist={false} fixedNow={NOW}>
          <TaskEditor onClose={() => {}} />
        </StoreProvider>
      </ToastProvider>,
    );
  const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
  const save = () => fireEvent.click(screen.getByRole("button", { name: "Guardar" }));

  it("refuses 14 × 1440 min a week, beside the field, with the focus on it", () => {
    editor();
    fireEvent.click(screen.getByText("Hábito semanal"));
    type(screen.getByPlaceholderText("Gimnasio"), "Maratón");
    type(screen.getByLabelText("Veces por semana"), "14");
    const minutes = screen.getByLabelText("Por vez (min)");
    type(minutes, "1440");
    fireEvent.click(screen.getByText("Agregar rutina"));
    expect(screen.getByText(/Los minutos por sesión van de 1 a 360/)).toBeTruthy();
    expect(minutes.getAttribute("aria-invalid")).toBe("true");
    // The first wrong field gets the focus.
    expect(document.activeElement).toBe(screen.getByLabelText("Veces por semana"));
  });

  it("says an empty name and a minimum above the hours together", () => {
    editor();
    type(screen.getByLabelText("Estimación (h)"), "10");
    type(screen.getByLabelText("Mínimo (h)"), "50");
    save();
    expect(screen.getByText("Poné un nombre")).toBeTruthy();
    expect(screen.getByText(/mínimo no puede ser mayor/)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByPlaceholderText("Parcial Física I"));
  });

  it("does not offer rutinas for an entrega, and starts with no parcial ticked", () => {
    editor();
    const optionNames = () =>
      [...screen.getByLabelText("Materia o actividad").querySelectorAll("option")].map(
        (o) => o.textContent,
      );
    const rutinas = demoData(NOW).activities.filter((a) => a.kind === "rutina");
    expect(rutinas.length).toBeGreaterThan(0);
    for (const r of rutinas) expect(optionNames()).not.toContain(r.name);
    expect((screen.getByLabelText(/Es un parcial/) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByText("Hábito semanal"));
    // A new habit is a routine: there is no materia to pick.
    expect(screen.queryByLabelText("Materia o actividad")).toBeNull();
    expect(screen.getByPlaceholderText("Gimnasio")).toBeTruthy();
  });
});
