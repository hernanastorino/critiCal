import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { demoData, TIMEZONE } from "./demo.js";
import type { PlanBlock } from "./engine.js";
import { zonedInstant } from "./engine.js";
import type { AppData } from "./model.js";
import { refresh } from "./refresh.js";
import { reducer } from "./store.js";

// Modo edición, hoy: lo que ya pasó no se mueve, y el aviso dice el motivo.
const NOW = zonedInstant(TIMEZONE, "2026-11-04", 17 * 60);
const EARLIER = NOW - 3 * 3_600_000;
const titleOf = (d: AppData, b: PlanBlock) => d.tasks.find((t) => t.id === b.taskId)?.title ?? "";
const PAST = "Eso ya pasó.";

const pinsOf = () =>
  (JSON.parse(localStorage.getItem("critical.demo.v2") ?? "{}") as AppData).pins ?? [];

describe("Semana: lo que ya pasó avisa el motivo", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("critical.mode", "demo");
    // Columnas de 50px (lunes = 2 de noviembre).
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      const date = this instanceof HTMLElement ? this.dataset.date : undefined;
      const i = date ? Number(date.slice(8)) - 2 : -1;
      const own =
        i >= 0
          ? { left: i * 50, right: i * 50 + 50, top: 0, bottom: 1000 }
          : { left: 0, right: 30, top: 100, bottom: 160 };
      return {
        ...own,
        width: own.right - own.left,
        height: own.bottom - own.top,
        x: 0,
        y: 0,
        toJSON: vi.fn(),
      };
    });
    HTMLElement.prototype.setPointerCapture = vi.fn();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const todayPills = (selector: string) =>
    [...document.querySelectorAll<HTMLElement>(selector)].filter((p) =>
      (p.getAttribute("aria-label") ?? "").includes("mié"),
    );

  it("arrastrar un bloque de hoy a una hora que ya pasó lo deja y avisa", () => {
    const d = demoData(EARLIER);
    render(<App fixedNow={NOW} initial={() => d} />);
    fireEvent.click(screen.getByLabelText("Modo edición"));
    const pill = todayPills(".pill.planned.movable").at(0);
    if (!pill) throw new Error("sin bloque de hoy");
    const startMin = Math.min(...d.settings.week.map((w) => w.wake));
    const endMin = Math.max(
      ...d.settings.week.map((w) => (w.bed <= w.wake ? w.bed + 1440 : w.bed)),
    );
    const y = ((9 * 60 - startMin) / (endMin - startMin)) * 1000;
    fireEvent.pointerDown(pill, { clientX: 125, clientY: 500, pointerId: 1 });
    fireEvent.pointerMove(pill, { clientX: 125, clientY: y, pointerId: 1 });
    fireEvent.pointerUp(pill, { clientX: 125, clientY: y, pointerId: 1 });
    expect(screen.getByText(PAST)).toBeTruthy();
    expect(pinsOf()).toEqual([]);
  });

  it("con las flechas, a una hora que ya pasó, avisa que ya pasó", () => {
    const now = NOW + 20 * 60_000;
    const base = refresh(demoData(EARLIER), now);
    const gym = base.plan.find((b) => b.start > now && titleOf(base, b).includes("Gym"));
    if (!gym) throw new Error("sin Gym");
    // Fuera de la grilla: un paso hacia arriba cae después de ahora pero antes del próximo hueco.
    const d = reducer(base, {
      type: "pin",
      blockId: gym.id,
      start: zonedInstant(TIMEZONE, "2026-11-04", 17 * 60 + 55),
      now,
    });
    render(<App fixedNow={now} initial={() => d} />);
    fireEvent.click(screen.getByLabelText("Modo edición"));
    const pill = document.querySelector<HTMLElement>(".pill.pinned");
    if (!pill) throw new Error("sin bloque fijado");
    pill.focus();
    fireEvent.keyDown(pill, { key: "ArrowUp" });
    expect(screen.getByText(PAST)).toBeTruthy();
    expect(screen.queryByText(/no queda un hueco libre/)).toBeNull();
    expect(document.querySelector(".pill.pinned")?.getAttribute("aria-label")).toMatch(/17:55/);
  });

  it("en un bloque que ya pasó las flechas avisan y no lo mueven", () => {
    const d = demoData(EARLIER);
    render(<App fixedNow={NOW} initial={() => d} />);
    fireEvent.click(screen.getByLabelText("Modo edición"));
    const pill = todayPills(".pill.planned:not(.movable)").at(0);
    if (!pill) throw new Error("sin bloque pasado de hoy");
    const label = pill.getAttribute("aria-label");
    fireEvent.keyDown(pill, { key: "ArrowDown" });
    expect(screen.getByText(PAST)).toBeTruthy();
    expect(pinsOf()).toEqual([]);
    expect(pill.getAttribute("aria-label")).toBe(label);
  });
});
