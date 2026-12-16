import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Routines } from "./components/Preferences.js";
import { TaskDetail } from "./components/TaskDetail.js";
import { TaskEditor } from "./components/TaskEditor.js";
import { demoData } from "./demo.js";
import { zonedInstant } from "./engine.js";
import type { AppData, AppTask } from "./model.js";
import { StoreProvider, useStore } from "./store.js";

afterEach(cleanup);

const MON = zonedInstant("America/Montevideo", "2026-11-02", 17 * 60 + 50);

let latest: AppData | undefined;
function Spy() {
  latest = useStore().data;
  return null;
}

describe("Rutinas", () => {
  const renderRoutines = () => {
    const view = render(
      <StoreProvider initial={demoData} persist={false} fixedNow={MON}>
        <Spy />
        <Routines />
      </StoreProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Crear rutina nueva" }));
    return view;
  };

  it("says every wrong field at once, not one by one", () => {
    renderRoutines();
    fireEvent.change(screen.getByLabelText("Veces por semana"), { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("Por vez (min)"), { target: { value: "999" } });
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual([
      expect.stringMatching(/1 a 14/),
      expect.stringMatching(/1 a 360/),
    ]);
    expect(screen.getByLabelText("Veces por semana").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByLabelText("Por vez (min)").getAttribute("aria-invalid")).toBe("true");
  });

  it("adds the routine with Enter from any of its fields", () => {
    renderRoutines();
    fireEvent.change(screen.getByLabelText("Rutina"), { target: { value: "Natación" } });
    fireEvent.keyDown(screen.getByLabelText("Por vez (min)"), { key: "Enter" });
    expect(latest?.activities.some((a) => a.name === "Natación")).toBe(true);
  });

  it("does not add with Enter while a field is wrong", () => {
    renderRoutines();
    fireEvent.change(screen.getByLabelText("Rutina"), { target: { value: "Natación" } });
    fireEvent.change(screen.getByLabelText("Veces por semana"), { target: { value: "0" } });
    fireEvent.keyDown(screen.getByLabelText("Veces por semana"), { key: "Enter" });
    expect(latest?.activities.some((a) => a.name === "Natación")).toBe(false);
    expect(document.activeElement).toBe(screen.getByLabelText("Veces por semana"));
  });
});

describe("hoja del silo: partes hechas", () => {
  it("a part marked done can be unmarked, and the left-over time goes back", () => {
    const base = demoData(MON).tasks.find((x) => x.kind === "deliverable") as AppTask;
    const withParts: AppTask = {
      ...base,
      estimateMinutes: 600,
      minMinutes: 120,
      units: [
        { id: "a", title: "Tema A", estimateMinutes: 300, doneAt: MON - 1000 },
        { id: "b", title: "Tema B", estimateMinutes: 300 },
      ],
    };
    render(
      <StoreProvider
        initial={(now) => ({ ...demoData(now), tasks: [withParts] })}
        persist={false}
        fixedNow={MON}
      >
        <Spy />
        <TaskDetail task={withParts} onEdit={() => {}} onClose={() => {}} />
      </StoreProvider>,
    );
    const a = screen.getByRole("checkbox", { name: "Tema A" }) as HTMLInputElement;
    expect(a.checked).toBe(true);
    fireEvent.click(a);
    expect(a.checked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Guardar avance" }));
    const saved = latest?.tasks.find((t) => t.id === withParts.id);
    expect(saved?.units.find((u) => u.id === "a")?.doneAt).toBeUndefined();
    expect(saved?.units.find((u) => u.id === "b")?.doneAt).toBeUndefined();
  });
});

describe("Editar entrega: horas estimadas y partes", () => {
  const task = (): AppTask => {
    const t = demoData(MON).tasks.find((x) => x.kind === "deliverable") as AppTask;
    return {
      ...t,
      estimateMinutes: 600,
      minMinutes: 120,
      units: [
        { id: "a", title: "Tema A", estimateMinutes: 300 },
        { id: "b", title: "Tema B", estimateMinutes: 300 },
      ],
    };
  };

  it("shows the parts' sum as the hours, which cannot be typed over (SPEC §18.18)", () => {
    render(
      <StoreProvider initial={demoData} persist={false} fixedNow={MON}>
        <Spy />
        <TaskEditor task={task()} onClose={() => {}} />
      </StoreProvider>,
    );
    const hours = screen.getByLabelText("Estimación (h)");
    expect(hours).toHaveProperty("disabled", true);
    expect(hours).toHaveProperty("value", "10h");
    expect(screen.getByText("Total 10h, la suma de las partes.")).toBeTruthy();
  });
});
