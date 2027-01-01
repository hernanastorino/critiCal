// Opening a screen over the demo and reading how its form answered.

import type { RenderResult } from "@testing-library/react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as fc from "fast-check";
import { expect } from "vitest";
import { ToastProvider } from "../components/Toast.js";
import { demoData, TIMEZONE } from "../demo.js";
import { clearDrafts } from "../drafts.js";
import { localParts } from "../engine.js";
import { minutesToHhmm } from "../format.js";
import { NAME_MAX } from "../limits.js";
import type { AppData } from "../model.js";
import { StoreProvider, useStore } from "../store.js";
import { sameName } from "../subjects.js";
import { INVISIBLES, looksBlank, NOW } from "./kitE.js";

export const SLOW = 60_000;
export const TODAY = localParts(TIMEZONE, NOW).date;

let latest: AppData | null = null;
function Probe() {
  latest = useStore().data;
  return null;
}
export const data = (): AppData => {
  if (!latest) throw new Error("nothing rendered");
  return latest;
};

/** A fresh screen over the demo, with nothing left over from the previous case. */
export function open(ui: React.ReactNode, initial: AppData = demoData(NOW)): RenderResult {
  cleanup();
  clearDrafts();
  localStorage.clear();
  return render(
    <ToastProvider>
      <StoreProvider initial={() => initial} persist={false} fixedNow={NOW}>
        <Probe />
        {ui}
      </StoreProvider>
    </ToastProvider>,
  );
}

export const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
export const type = (label: string, value: string) => {
  fireEvent.change(field(label), { target: { value } });
};
export const press = (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
};
export const enter = (label: string) => {
  fireEvent.keyDown(field(label), { key: "Enter" });
};
export const alerts = () => screen.queryAllByRole("alert").map((a) => a.textContent ?? "");
export const invalid = () => [...document.querySelectorAll<HTMLElement>('[aria-invalid="true"]')];

/** The text a field is described by (its error). */
export const describes = (el: Element) =>
  (el.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join("");

/**
 * What a refused save looks like: every bad field marked and tied to a message, the focus on
 * the first one, something said as an alert, and the data untouched.
 */
export function refused(labels: string[], before: AppData) {
  for (const label of labels) {
    const el = field(label);
    expect(el.getAttribute("aria-invalid"), label).toBe("true");
    expect(describes(el), label).not.toBe("");
  }
  expect(document.activeElement).toBe(invalid().at(0));
  expect(alerts().join("")).not.toBe("");
  expect(data()).toBe(before);
}

export const notWhole = fc.constantFrom(
  "",
  "abc",
  "2,5",
  "0.5",
  "1e2",
  "-3",
  "-5abc",
  "1e308",
  " . ",
);
export const beyond = (max: number) => fc.integer({ min: max + 1, max: 1e9 }).map(String);
export const badHours = fc.constantFrom(
  "abc",
  "-3",
  "1e2",
  "1h75",
  "3:60",
  "1001",
  "1e308",
  "-5abc",
);

export const openRow = () => {
  fireEvent.click(screen.getByRole("button", { name: /^Cálculo II/ }));
};
export const newRoutine = () => {
  press("Crear rutina nueva");
  type("Rutina", "Natación");
};
export const newTask = () => {
  fireEvent.change(field("Materia o actividad"), { target: { value: "new" } });
  type("Nombre de la materia", "Química");
  type("Nombre", "Entrega 1");
};

/** The hours as the two time fields of a window take them. */
const timeArb = fc.integer({ min: 0, max: 1439 }).map(minutesToHhmm);
export const sideArb = fc.oneof(
  { weight: 1, arbitrary: fc.constant("") },
  { weight: 4, arbitrary: timeArb },
);

export const hasHidden = (s: string) => INVISIBLES.some((c) => s.includes(c));

/** Every name kept: visible, short enough, and no two materias or rutinas alike. */
export function checkNames(d: AppData) {
  const names = d.activities.map((a) => a.name);
  expect(names.filter((n) => looksBlank(n) || hasHidden(n) || n.length > NAME_MAX)).toEqual([]);
  const twice = names.filter((n, i) => names.findIndex((o) => sameName(o, n)) !== i);
  expect(twice).toEqual([]);
}
