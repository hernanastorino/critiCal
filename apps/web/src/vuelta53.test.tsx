import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { demoData, TIMEZONE } from "./demo.js";
import { pruebasData } from "./demoPruebas.js";
import { zonedInstant } from "./engine.js";
import type { AppData } from "./model.js";
import { refresh } from "./refresh.js";
import { reducer } from "./store.js";

// Vuelta 53 (bajas 2, 3 y 4), Modo edición: lo que ya pasó o está en curso no se mueve, ni
// con flechas ni con el dedo, y el aviso dice siempre «Eso ya pasó.».
const PAST = "Eso ya pasó.";
// Each case renders the whole App on the demo's week (some twice): 0.2-0.6 s here, but over 5 s
// in CI under coverage instrumentation, where the default timeout cut the first one short.
const SLOW = { timeout: 20_000 };
const NOON = zonedInstant(TIMEZONE, "2026-11-04", 12 * 60);
const KINDS = [
  ["Demo de pruebas", pruebasData],
  ["Demo normal", demoData],
] as const;

const wed = (selector: string) =>
  [...document.querySelectorAll<HTMLElement>(selector)].filter((p) =>
    (p.getAttribute("aria-label") ?? "").includes("mié"),
  );
const labelOf = (selector: string, at: number) =>
  document.querySelector(`${selector}[data-at="${at}"]`)?.getAttribute("aria-label");

describe.each(KINDS)("Modo edición: lo que ya pasó avisa igual (%s)", (_name, make) => {
  let startMin = 0;
  let endMin = 0;
  const yOf = (minute: number) => ((minute - startMin) / (endMin - startMin)) * 1000;
  const dataAt = (now: number): AppData => refresh(make(NOON - 3_600_000), now);

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("critical.mode", "demo");
    // Columnas de 50px (lunes = 2 de noviembre): el miércoles va de 100 a 150.
    HTMLElement.prototype.setPointerCapture = vi.fn();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const open = (d: AppData, now: number) => {
    const week = d.settings.week;
    startMin = Math.min(...week.map((w) => w.wake));
    endMin = Math.max(...week.map((w) => (w.bed <= w.wake ? w.bed + 1440 : w.bed)));
    render(<App fixedNow={now} initial={() => d} />);
    fireEvent.click(screen.getByLabelText("Modo edición"));
    // Columnas de 50px (lunes = 2 de noviembre): el miércoles va de 100 a 150.
    for (const col of document.querySelectorAll<HTMLElement>("[data-date]")) {
      const i = Number((col.dataset.date ?? "").slice(8)) - 2;
      const rect = { left: i * 50, right: i * 50 + 50, top: 0, bottom: 1000 };
      col.getBoundingClientRect = () => ({
        ...rect,
        width: 50,
        height: 1000,
        x: rect.left,
        y: 0,
        toJSON: vi.fn(),
      });
    }
  };
  const drag = (pill: HTMLElement, minute: number) => {
    fireEvent.pointerDown(pill, { clientX: 125, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(pill, { clientX: 125, clientY: yOf(minute) + 100, pointerId: 1 });
    fireEvent.pointerUp(pill, { clientX: 125, clientY: yOf(minute) + 100, pointerId: 1 });
  };
  const meal = (name: string, state: ":not(.movable)" | ".movable") => {
    const pill = wed(`.pill.meal${state}`).find((p) =>
      (p.getAttribute("aria-label") ?? "").startsWith(name),
    );
    if (!pill) throw new Error(`sin ${name}`);
    return pill;
  };
  /** A block under way on Wednesday afternoon, with another one after it, in the plan at `now`. */
  const underway = () => {
    const base = dataAt(NOON);
    const day = zonedInstant(TIMEZONE, "2026-11-04", 15 * 60);
    for (const b of base.plan.filter((x) => x.start >= day && x.end - x.start >= 30 * 60_000)) {
      // The plan as it was a minute before it began: it is under way by the time it is looked at.
      const before = dataAt(b.start - 60_000);
      const going = before.plan.find((x) => x.id === b.id && x.start === b.start);
      if (going && before.plan.some((o) => o.id !== going.id && o.start >= going.end))
        return { going, before, now: going.start + 10 * 60_000 };
    }
    throw new Error("sin bloque en curso");
  };
  /** The start of a meal of Wednesday (read from the plain plan). */
  const mealStart = (name: string) => {
    render(<App fixedNow={NOON} initial={() => dataAt(NOON)} />);
    const pill = wed(".pill.meal").find((p) =>
      (p.getAttribute("aria-label") ?? "").startsWith(name),
    );
    const at = Number(pill?.dataset.at);
    cleanup();
    return at;
  };

  it("comida ya pasada: flechas y arrastre no la mueven y avisan", SLOW, () => {
    const now = mealStart("Almuerzo") + 3 * 3_600_000;
    open(dataAt(now), now);
    const pill = meal("Almuerzo", ":not(.movable)");
    const label = pill.getAttribute("aria-label");
    fireEvent.keyDown(pill, { key: "ArrowDown" });
    expect(screen.getAllByText(PAST).length).toBeGreaterThan(0);
    cleanup();
    open(dataAt(now), now);
    drag(meal("Almuerzo", ":not(.movable)"), 18 * 60);
    expect(screen.getAllByText(PAST).length).toBeGreaterThan(0);
    expect(meal("Almuerzo", ":not(.movable)").getAttribute("aria-label")).toBe(label);
  });

  it("comida en curso cuenta como pasada: ↑ y ↓ avisan y no la mueven", SLOW, () => {
    const now = mealStart("Almuerzo") + 10 * 60_000;
    open(dataAt(now), now);
    const pill = meal("Almuerzo", ":not(.movable)");
    const label = pill.getAttribute("aria-label");
    for (const key of ["ArrowDown", "ArrowUp"]) {
      fireEvent.keyDown(pill, { key });
      expect(screen.getAllByText(PAST).length).toBeGreaterThan(0);
    }
    expect(meal("Almuerzo", ":not(.movable)").getAttribute("aria-label")).toBe(label);
  });

  it("comida futura soltada a una hora pasada: no se mueve y avisa", SLOW, () => {
    const now = mealStart("Almuerzo") + 3 * 3_600_000;
    open(dataAt(now), now);
    const pill = meal("Cena", ".movable");
    const label = pill.getAttribute("aria-label");
    drag(pill, 12 * 60);
    expect(screen.getByText(PAST)).toBeTruthy();
    expect(meal("Cena", ".movable").getAttribute("aria-label")).toBe(label);
  });

  it("bloque ya pasado: arrastrarlo no lo mueve y avisa", SLOW, () => {
    const now = NOON + 5 * 3_600_000;
    open(dataAt(now), now);
    const pill = wed(".pill.planned:not(.movable)").at(0);
    if (!pill) throw new Error("sin bloque pasado");
    const label = pill.getAttribute("aria-label");
    drag(pill, 20 * 60);
    expect(screen.getByText(PAST)).toBeTruthy();
    expect(wed(".pill.planned:not(.movable)").at(0)?.getAttribute("aria-label")).toBe(label);
  });

  it("bloque en curso: arrastrarlo no lo mueve y avisa", SLOW, () => {
    const { going, before, now } = underway();
    open(before, now);
    const pill = wed(".pill.planned:not(.movable)").find(
      (p) => Number(p.dataset.at) === going.start,
    );
    if (!pill) throw new Error("sin pill en curso");
    const label = pill.getAttribute("aria-label");
    drag(pill, 21 * 60);
    expect(screen.getByText(PAST)).toBeTruthy();
    expect(labelOf(".pill.planned", going.start)).toBe(label);
  });

  it("bloque futuro soltado a una hora pasada: no salta, avisa", SLOW, () => {
    const now = NOON + 5 * 3_600_000;
    const d = dataAt(now);
    open(d, now);
    const pill = wed(".pill.planned.movable").at(0);
    if (!pill) throw new Error("sin bloque futuro");
    const label = pill.getAttribute("aria-label");
    drag(pill, 9 * 60);
    expect(screen.getByText(PAST)).toBeTruthy();
    expect(wed(".pill.planned.movable").at(0)?.getAttribute("aria-label")).toBe(label);
  });

  it("empujar un bloque contra el que está en curso dice que es la hora", SLOW, () => {
    const { going, before, now } = underway();
    const base = before;
    const next = base.plan.find((b) => b.start >= going.end && b.id !== going.id);
    if (!next) throw new Error("sin bloque siguiente");
    const d = reducer(base, { type: "pin", blockId: next.id, start: going.end, now });
    open(d, now);
    const pill = document.querySelector<HTMLElement>(".pill.pinned");
    if (!pill) throw new Error("sin bloque fijado");
    pill.focus();
    fireEvent.keyDown(pill, { key: "ArrowUp" });
    // El hueco es futuro: no «ya pasó», lo ocupa lo que se está haciendo.
    expect(screen.getByText("Ahí está lo que estás haciendo ahora.")).toBeTruthy();
    expect(screen.queryByText(PAST)).toBeNull();
    expect(screen.queryByText(/algo fijo o una comida/)).toBeNull();
  });

  it("bloque en curso: agarrado por abajo, el puntero queda en el bloque y avisa", SLOW, () => {
    const { going, before, now } = underway();
    open(before, now);
    const pill = wed(".pill.planned:not(.movable)").find(
      (p) => Number(p.dataset.at) === going.start,
    );
    if (!pill) throw new Error("sin pill en curso");
    const capture = vi.fn();
    pill.setPointerCapture = capture;
    // Agarrado abajo y llevado lejos de una: sin captura el puntero salía del bloque sin avisar.
    fireEvent.pointerDown(pill, { clientX: 125, clientY: 900, pointerId: 1 });
    expect(capture).toHaveBeenCalledWith(1);
    fireEvent.pointerMove(pill, { clientX: 125, clientY: 100, pointerId: 1 });
    expect(screen.getByText(PAST)).toBeTruthy();
  });
});
