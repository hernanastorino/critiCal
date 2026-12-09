import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TaskEditor } from "./components/TaskEditor.js";
import { ToastProvider } from "./components/Toast.js";
import { demoData, TIMEZONE } from "./demo.js";
import { zonedInstant } from "./engine.js";
import { awakeUntil } from "./planning.js";
import { StoreProvider } from "./store.js";

// Vuelta 54 (bajas 4 y 5): el aviso de Silos al guardar un silo que vence pronto.
// Miércoles 15:20, la Demo normal.
const NOW = zonedInstant(TIMEZONE, "2026-11-04", 15 * 60 + 20);

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const save = (due: string, hoursAsked: string) => {
  render(
    <ToastProvider>
      <StoreProvider initial={() => demoData(NOW)} persist={false} fixedNow={NOW}>
        <TaskEditor origin="silos" onClose={vi.fn()} />
      </StoreProvider>
    </ToastProvider>,
  );
  fireEvent.change(screen.getByLabelText("Materia o actividad"), { target: { value: "new" } });
  fireEvent.change(screen.getByLabelText("Nombre de la materia"), { target: { value: "Nueva" } });
  fireEvent.change(screen.getByPlaceholderText("Parcial Física I"), {
    target: { value: "Silo X" },
  });
  fireEvent.change(screen.getByLabelText("Fecha límite"), { target: { value: due } });
  fireEvent.change(screen.getByLabelText("Horas estimadas"), { target: { value: hoursAsked } });
  fireEvent.click(screen.getByRole("button", { name: /^Guardar/ }));
};

describe("Silos: el aviso de un silo que vence pronto", () => {
  it("cuenta las horas despierto de verdad: 45 min de margen son 45 min", () => {
    const data = demoData(NOW);
    expect(awakeUntil(data, NOW, NOW + 45 * 60_000)).toBe(45);
  });

  it("no cuenta las horas de dormir", () => {
    const data = demoData(NOW);
    const next = zonedInstant(TIMEZONE, "2026-11-05", 12 * 60);
    expect(awakeUntil(data, NOW, next)).toBeLessThan((next - NOW) / 60_000 - 5 * 60);
  });

  it("sin horas suficientes lo dice en castellano, sin «despierto» ni la «m» suelta", () => {
    save("2026-11-04T16:05", "2");
    const said = screen.getByText(/«Silo X» pide 2 h y hasta esa fecha quedan unas 45 min del día/);
    expect(said.textContent).not.toMatch(/despierto|\dm\b/);
  });

  it("con horas de sobra pero otra entrega ocupándolas, nombra a esa entrega", () => {
    save("2026-11-04T18:20", "2");
    expect(
      screen.getByText(/«Silo X»: entran .* de 2 h, porque «.+» ocupa esas horas\./),
    ).toBeTruthy();
  });
});
