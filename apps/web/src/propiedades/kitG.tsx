// Shared pieces of the property tests that drive the rendered screens: a clock of its own,
// what a person can reach on the page, how they press it, and what must hold after each press.
import { cleanup, render } from "@testing-library/react";
import * as fc from "fast-check";
import type { ReactNode } from "react";
import { vi } from "vitest";
import { App } from "../App.js";
import { TIMEZONE } from "../demo.js";
import { type DemoKind, setDemoKind } from "../demoPruebas.js";
import { clearDrafts } from "../drafts.js";
import { localParts, zonedInstant } from "../engine.js";
import type { AppData } from "../model.js";

/** The real clock, kept before any test replaces it (jsdom's history answers in real time). */
const realTimeout = globalThis.setTimeout;

/**
 * jsdom knows nothing of `inert`: here it is reflected as in a browser, and what is inert does
 * not take the focus (it loses the one it had at the next frame: see `wait`).
 */
export function installInert(): void {
  const proto = HTMLElement.prototype;
  // jsdom knows no active pointer to capture; the drags here send every event themselves.
  proto.setPointerCapture = () => undefined;
  if (Reflect.has(proto, "inert")) return;
  Object.defineProperty(proto, "inert", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("inert");
    },
    set(this: HTMLElement, on: boolean) {
      this.toggleAttribute("inert", on);
    },
  });
  const focus = proto.focus;
  proto.focus = function (this: HTMLElement, opts?: FocusOptions) {
    if (!this.closest("[inert], [hidden]")) focus.call(this, opts);
  };
}

export const CLOCK = [
  "Date",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "requestAnimationFrame",
  "cancelAnimationFrame",
] as const;

/** What React left for later in the real event loop (its scheduler), done. */
async function idle(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await new Promise((done) => {
      setImmediate(done);
    });
  }
}

/** Lets `ms` go by on the fake clock, with what React does before and because of it. */
export async function wait(ms: number): Promise<void> {
  await idle();
  // The browser takes the focus away from what became inert or hidden, at its next frame.
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.closest("[inert], [hidden]")) active.blur();
  await vi.advanceTimersByTimeAsync(ms);
  await idle();
}

/** Waits for what jsdom does in real time: `history.back()` and its `popstate`. */
export async function settleHistory(): Promise<void> {
  await new Promise((done) => {
    realTimeout(done, 3);
  });
  await idle();
}

export interface Start {
  demo: DemoKind;
  /** The fake now. */
  at: number;
}

/** Any quarter of an hour of a few weeks: every weekday, awake or not, term time. */
export const startArb: fc.Arbitrary<Start> = fc
  .record({
    demo: fc.constantFrom<DemoKind>("ejemplo", "pruebas"),
    day: fc.integer({ min: 0, max: 20 }),
    quarter: fc.integer({ min: 0, max: 95 }),
  })
  .map(({ demo, day, quarter }) => ({
    demo,
    at: zonedInstant(TIMEZONE, `2026-11-${String(day + 2).padStart(2, "0")}`, quarter * 15),
  }));

/** The same but for a Monday of the test demo, whose options take some 6 s to work out. */
export const quickStartArb = startArb.filter(
  ({ demo, at }) => demo === "ejemplo" || localParts(TIMEZONE, at).weekday !== 1,
);

const actEnvironment = (on: boolean) => Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", on);

/** The page emptied, with the fake clock at `at`. */
export function freshPage(at: number): void {
  actEnvironment(true);
  cleanup();
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: [...CLOCK], now: at });
}

/**
 * Draws `node`; from then on React runs as in the browser: `act` would join what the page does
 * in steps (and hide a focus lost between them).
 */
export async function show(node: ReactNode): Promise<void> {
  actEnvironment(true);
  render(node);
  actEnvironment(false);
  await wait(1);
}

/** After each test: nothing drawn and the real clock back. */
export function closePage(): void {
  actEnvironment(true);
  cleanup();
  vi.useRealTimers();
}

export async function openApp({ demo, at }: Start): Promise<void> {
  freshPage(at);
  localStorage.clear();
  // What an earlier case left typed is kept in memory too.
  clearDrafts();
  localStorage.setItem("critical.mode", "demo");
  setDemoKind(demo);
  await show(<App />);
}

/** The demo's data as the app keeps it. */
export function stored(): AppData {
  return JSON.parse(localStorage.getItem("critical.demo.v2") ?? "null") as AppData;
}

const CONTROLS = "button, a[href], input, select, textarea, summary";

/** Every control a person can use now: shown, enabled and not behind a sheet. */
export function controls(root: ParentNode = document): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(CONTROLS)].filter(
    (el) =>
      !el.matches(":disabled, .placeholder") &&
      !el.closest('[inert], [hidden], [aria-hidden="true"]') &&
      !el.closest("details:not([open]) > :not(summary)"),
  );
}

const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

function textOf(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"], svg')) hidden.remove();
  return clean(copy.textContent);
}

/** What a screen reader calls it: label, visible text or, last, its title. */
export function nameOf(el: HTMLElement): string {
  const by = (el.getAttribute("aria-labelledby") ?? "")
    .split(" ")
    .map((id) => clean(document.getElementById(id)?.textContent))
    .join(" ");
  const labels = "labels" in el ? [...((el.labels as NodeListOf<HTMLElement> | null) ?? [])] : [];
  const label = clean(labels.map((l) => textOf(l)).join(" "));
  const own = el.matches("input, select, textarea") ? "" : textOf(el);
  return clean(by) || clean(el.getAttribute("aria-label")) || label || own || clean(el.title);
}

const mouse = { bubbles: true, cancelable: true };

/** Focus, then the click a keyboard makes. */
export function press(el: HTMLElement): void {
  el.focus();
  el.dispatchEvent(new MouseEvent("click", { ...mouse, detail: 0 }));
}

/** A finger: down, up and click. Safari does not focus the button that was tapped. */
export function tap(el: HTMLElement, safari = false): void {
  el.dispatchEvent(new PointerEvent("pointerdown", { ...mouse, pointerId: 1 }));
  if (!safari) el.focus();
  else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  el.dispatchEvent(new PointerEvent("pointerup", { ...mouse, pointerId: 1 }));
  if (el.isConnected) el.dispatchEvent(new MouseEvent("click", { ...mouse, detail: 1 }));
}

/** Types `value` in place of what the field had. */
export function type(el: HTMLElement, value: string): void {
  el.focus();
  const proto = Object.getPrototypeOf(el) as object;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", mouse));
}

export function key(name: string, opts: KeyboardEventInit = {}): void {
  const at = document.activeElement ?? document.body;
  at.dispatchEvent(new KeyboardEvent("keydown", { ...mouse, ...opts, key: name }));
}

/** The answer that stands for each block: the log only grows, so undoing is one more record. */
function standing(data: AppData): string[] {
  const last = new Map<string, string>();
  for (const c of data.checkIns) {
    if (c.status === "retired") last.delete(c.blockId);
    else last.set(c.blockId, `${c.blockId} ${c.status} ${c.minutesDone} ${c.unitIds.join()}`);
  }
  return [...last.values()].sort((a, b) => (a < b ? -1 : 1));
}

/** What «Deshacer» must give back: everything saved but the header's own history. */
export function kept(data: AppData): Record<string, unknown> {
  const { planHistory: _history, proposals: _proposals, checkIns: _log, ...rest } = data;
  return Object.fromEntries(
    Object.entries({ ...rest, answers: standing(data) }).filter(
      ([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0),
    ),
  );
}

/** What the person decided: the plan and the trips are worked out, also on their own. */
export function decided(): string {
  const { plan: _plan, tripMinutes: _trips, ...rest } = kept(stored());
  return JSON.stringify(rest);
}

/** The sheet on top, if any. */
export const topDialog = () =>
  [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')].at(-1);

/** The control with this name, or whose name starts so, in the sheet on top. */
export function find(name: string): HTMLElement | undefined {
  const all = controls(topDialog() ?? document);
  return all.find((el) => nameOf(el) === name) ?? all.find((el) => nameOf(el).startsWith(name));
}

/** Presses each of these names in turn; false when one is not there today. */
export async function go(path: readonly string[]): Promise<boolean> {
  for (const name of path) {
    const el = find(name);
    if (!el) return false;
    press(el);
    await wait(500);
    await settleHistory();
  }
  return true;
}

export type Field = HTMLInputElement;
/** What can be written, ticked or slid in the sheet on top. */
export const fields = () =>
  controls(topDialog()).filter(
    (el): el is Field =>
      el instanceof HTMLInputElement &&
      !el.closest('[role="search"]') &&
      ["text", "time", "range", "checkbox"].includes(el.type),
  );
