import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "./App.js";
import { Settings } from "./components/Settings.js";
import { Silos } from "./components/Silos.js";
import { ToastProvider } from "./components/Toast.js";
import { TIMEZONE } from "./demo.js";
import { demoSinRutina as demoData } from "./demoSinRutina.js";
import { zonedInstant } from "./engine.js";
import { decisions, refreshPlan } from "./planning.js";
import { reducer, StoreProvider, useStore } from "./store.js";

const NOW = Date.UTC(2026, 10, 2, 20);
const noop = () => undefined;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("critical.mode", "demo");
});
afterEach(cleanup);

function Probe() {
  const { data } = useStore();
  return (
    <output data-testid="status">{data.tasks.map((t) => `${t.title}:${t.status}`).join()}</output>
  );
}

describe("Ajustes → Archivadas: lo archivado se ve y se recupera", () => {
  it("la subpantalla lista las archivadas con «Recuperar» y Silos ya no las muestra", () => {
    const d = reducer(demoData(NOW), { type: "refresh", now: NOW });
    const gym = d.tasks.find((t) => t.title === "Gym");
    if (!gym) throw new Error("no Gym in the demo");
    const archived = reducer(d, {
      type: "saveTask",
      task: { ...gym, status: "dropped" },
      now: NOW,
    });
    render(
      <ToastProvider>
        <StoreProvider initial={() => archived} fixedNow={NOW}>
          <Silos />
          <Settings initialPage="archived" onClose={noop} />
          <Probe />
        </StoreProvider>
      </ToastProvider>,
    );
    expect(screen.queryByRole("button", { name: /Ver archivadas/ })).toBeNull();
    const list = screen.getByRole("region", { name: "Archivadas" });
    expect(list.textContent).toContain("Gym");
    fireEvent.click(screen.getByRole("button", { name: "Recuperar Gym" }));
    expect(screen.getByTestId("status").textContent).toContain("Gym:active");
    expect(screen.queryByRole("region", { name: "Archivadas" })).toBeNull();
    expect(screen.getByText(/No archivaste ninguna actividad/)).toBeTruthy();
  });

  it("la fila de Ajustes cuenta las archivadas", () => {
    render(
      <StoreProvider initial={demoData} persist={false} fixedNow={NOW}>
        <Settings onClose={noop} />
      </StoreProvider>,
    );
    expect(screen.getByRole("button", { name: "Archivadas, 0" })).toBeTruthy();
  });

  it("archivar desde la hoja, verla en Ajustes, recuperarla y que vuelva a Silos", () => {
    render(<App fixedNow={NOW} initial={demoData} />);
    fireEvent.click(screen.getByRole("button", { name: /Silos/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Parcial Cálculo II: / }));
    fireEvent.click(screen.getByRole("button", { name: "Editar" }));
    fireEvent.click(screen.getByRole("button", { name: "Archivar" }));
    expect(screen.queryByRole("button", { name: /^Parcial Cálculo II: / })).toBeNull();
    expect(screen.queryByRole("button", { name: /Ver archivadas/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Semana/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ajustes" }));
    fireEvent.click(screen.getByRole("button", { name: "Archivadas, 1" }));
    expect(screen.getByRole("region", { name: "Archivadas" }).textContent).toContain(
      "Parcial Cálculo II",
    );
    fireEvent.click(screen.getByRole("button", { name: "Recuperar Parcial Cálculo II" }));
    fireEvent.click(screen.getByRole("button", { name: "Cerrar" }));
    fireEvent.click(screen.getByRole("button", { name: /Silos/ }));
    expect(screen.getByRole("button", { name: /^Parcial Cálculo II: / })).toBeTruthy();
  });
});

describe("marcar un bloque como «Hecho»", () => {
  it("no hace aparecer «No llegás a todo» donde el plan alcanzaba", () => {
    const morning = zonedInstant(TIMEZONE, "2026-11-03", 8 * 60);
    const now = zonedInstant(TIMEZONE, "2026-11-03", 15 * 60);
    const d = reducer(reducer(demoData(morning), { type: "refresh", now: morning }), {
      type: "refresh",
      now,
    });
    const options = (x: typeof d) => {
      const r = refreshPlan(x, now);
      return decisions(r.input, r.result, { data: x, now }).options.length;
    };
    expect(options(d)).toBe(0);
    const past = d.plan.filter((b) => b.end <= now);
    expect(past.length).toBeGreaterThan(0);
    for (const b of past) {
      const minutes = Math.round((b.end - b.start) / 60_000);
      const done = reducer(d, {
        type: "checkIn",
        checkIn: {
          blockId: b.id,
          taskId: b.taskId,
          status: "done",
          minutesDone: minutes,
          unitIds: [],
        },
        now,
      });
      expect(options(done)).toBe(0);
    }
  });
});

describe("la hoja de un silo", () => {
  const open = (name: RegExp) => {
    render(
      <ToastProvider>
        <StoreProvider initial={() => demoData(NOW)} fixedNow={NOW}>
          <Silos />
        </StoreProvider>
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name }));
  };

  it("la de un hábito no pide «Temas en total»", () => {
    open(/^Gym:/);
    expect(screen.queryByLabelText("En total (temas)")).toBeNull();
  });

  it("no explica descuentos por descanso: un bloque cuenta lo que dura (SPEC §18.17)", () => {
    open(/^Parcial Cálculo II:/);
    expect(document.body.textContent).not.toMatch(/descuentan/);
    expect(document.body.textContent).not.toMatch(/de estudio/);
  });
});
