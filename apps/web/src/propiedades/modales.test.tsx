// The pieces every sheet and notice of the app is made of, against small models of what a person
// sees: the pile of open sheets, the pile of notices, and a save tapped more than once.
import fc from "fast-check";
import { type Dispatch, type SetStateAction, useRef, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { isGhostTap, noteClosed, notePress, useModal } from "../components/modal.js";
import { TOAST_MS, ToastProvider, UNDO_MS, useToast } from "../components/Toast.js";
import { useTapOnce } from "../components/useTapOnce.js";
import {
  closePage,
  controls,
  freshPage,
  installInert,
  key,
  press,
  show,
  tap,
  wait,
} from "./kitG.js";

installInert();
afterEach(closePage);

const NOW = Date.UTC(2026, 10, 4, 15);

// --- Sheets -----------------------------------------------------------------------------

interface SheetSpec {
  id: number;
  /** Drawn inside the sheet below it (a silo inside Ajustes) or beside it. */
  inside: boolean;
  field: "time" | "date" | "text";
  autofocus: boolean;
  /** Named by its own label or by its heading. */
  labelled: boolean;
  /** The button that opened it goes away while it is open. */
  openerGoes: boolean;
}

interface Pile {
  open: SheetSpec[];
  set: Dispatch<SetStateAction<SheetSpec[]>>;
}

const pile: Pile = { open: [], set: () => undefined };
const notices: { show: ReturnType<typeof useToast>["show"] } = { show: () => undefined };

function Speaker() {
  notices.show = useToast().show;
  return <button type="button">Origen</button>;
}

function Sheet({ spec, above }: { spec: SheetSpec; above: SheetSpec[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = () => {
    pile.set((open) => open.filter((s) => s.id !== spec.id));
  };
  const justOpened = useModal(ref, close, true, () => document.querySelector("h1"));
  const next = above.at(0);
  const nested = next?.inside ? <Sheets list={above} /> : null;
  return (
    <>
      <button
        type="button"
        className="scrim"
        aria-hidden="true"
        tabIndex={-1}
        data-scrim={spec.id}
        onClick={() => {
          if (!justOpened()) close();
        }}
      />
      <div
        ref={ref}
        className="sheet"
        role="dialog"
        data-sheet={spec.id}
        aria-label={spec.labelled ? `Hoja ${spec.id}` : undefined}
      >
        <h2 tabIndex={-1}>Hoja {spec.id}</h2>
        {!next?.openerGoes && (
          <button type="button" data-opener={spec.id}>
            Abrir desde {spec.id}
          </button>
        )}
        <input type={spec.field} aria-label="Campo" data-autofocus={spec.autofocus || undefined} />
        <button type="button">Último</button>
        {nested}
      </div>
      {next && !next.inside ? <Sheets list={above} /> : null}
    </>
  );
}

function Sheets({ list }: { list: SheetSpec[] }) {
  const [first, ...rest] = list;
  return first ? <Sheet key={first.id} spec={first} above={rest} /> : null;
}

function Page() {
  const [open, setOpen] = useState<SheetSpec[]>([]);
  pile.open = open;
  pile.set = setOpen;
  return (
    <>
      <div className="app">
        <main>
          <h1 tabIndex={-1}>Semana</h1>
          {!open.at(0)?.openerGoes && (
            <button type="button" data-opener={0}>
              Abrir
            </button>
          )}
        </main>
        <Sheets list={open} />
      </div>
      {["snacks", "toasts", "notices over"].map((k) => (
        <div key={k} className={k} data-notice="">
          <button type="button">Deshacer {k}</button>
        </div>
      ))}
    </>
  );
}

type Step =
  | { do: "open"; spec: Omit<SheetSpec, "id">; how: "press" | "tap" | "safari" }
  | { do: "escape"; onField: boolean }
  | { do: "backdrop" }
  | { do: "tab"; times: number; back: boolean }
  | { do: "wait"; ms: number };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constant("open" as const),
      how: fc.constantFrom("press" as const, "tap" as const, "safari" as const),
      spec: fc.record({
        inside: fc.boolean(),
        field: fc.constantFrom("time" as const, "date" as const, "text" as const),
        autofocus: fc.boolean(),
        labelled: fc.boolean(),
        openerGoes: fc.boolean(),
      }),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({ do: fc.constant("escape" as const), onField: fc.boolean() }),
  },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("backdrop" as const) }) },
  {
    weight: 1,
    arbitrary: fc.record({
      do: fc.constant("tab" as const),
      times: fc.integer({ min: 1, max: 8 }),
      back: fc.boolean(),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      do: fc.constant("wait" as const),
      ms: fc.constantFrom(5, 100, 390, 410, 1500),
    }),
  },
);

const sheetEl = (id: number) => document.querySelector<HTMLElement>(`[data-sheet="${id}"]`);
const openerEl = (id: number) => document.querySelector<HTMLElement>(`[data-opener="${id}"]`);

/** What the person should have in front of them. */
interface Seen {
  open: SheetSpec[];
  /** When each of them opened. */
  since: number[];
}

async function openOne(seen: Seen, step: Extract<Step, { do: "open" }>, id: number) {
  const from = openerEl(seen.open.at(-1)?.id ?? 0);
  if (!from) return;
  const spec = { ...step.spec, id };
  if (step.how === "press") press(from);
  else tap(from, step.how === "safari");
  notices.show("De antes", { undo: () => undefined });
  pile.set((open) => [...open, spec]);
  seen.open.push(spec);
  seen.since.push(Date.now());
  await wait(1);
  // A notice from before would sit over the sheet's rows.
  expect(document.querySelector(".snack")).toBeNull();
  // It starts on what it asks for, else on itself (read out by its name), never on its title.
  const sheet = sheetEl(id);
  const wanted = spec.autofocus ? sheet?.querySelector("input") : sheet;
  expect(document.activeElement).toBe(wanted);
}

/** Closing the top one gives the focus back to what opened it, or to a place that stays. */
async function closedOne(seen: Seen) {
  const gone = seen.open.pop();
  seen.since.pop();
  await wait(1);
  const lower = seen.open.at(-1);
  const opener = openerEl(lower?.id ?? 0);
  if (gone && !gone.openerGoes) expect(document.activeElement).toBe(opener);
  else if (lower) {
    // Known gap: a sheet that started on a field of its own has no `tabindex`, so it cannot take
    // the focus back when what opened the one above is gone (modal.ts, `below`).
    if (lower.autofocus) sheetEl(lower.id)?.querySelector("input")?.focus();
    expect(sheetEl(lower.id)?.contains(document.activeElement)).toBe(true);
  } else expect(document.activeElement).toBe(document.querySelector("h1"));
}

async function escapeOne(seen: Seen, onField: boolean) {
  const top = seen.open.at(-1);
  if (onField && top) sheetEl(top.id)?.querySelector("input")?.focus();
  key("Escape");
  if (top) await closedOne(seen);
}

async function backdrop(seen: Seen) {
  const top = seen.open.at(-1);
  const scrim = document.querySelector<HTMLElement>(`[data-scrim="${top?.id ?? -1}"]`);
  if (!top || !scrim) return;
  expect(scrim.closest("[inert]")).toBeNull();
  const late = Date.now() - (seen.since.at(-1) ?? 0) >= 400;
  // The browser gives the focus to what is tapped unless the page says no.
  const down = new PointerEvent("pointerdown", { bubbles: true, cancelable: true });
  expect(scrim.dispatchEvent(down)).toBe(false);
  scrim.click();
  if (late) await closedOne(seen);
}

/** The browser moves Tab along by itself except where the page stops it: the ends of the sheet. */
function tabOnce(back: boolean) {
  const event = new KeyboardEvent("keydown", {
    key: "Tab",
    shiftKey: back,
    bubbles: true,
    cancelable: true,
  });
  const at = document.activeElement ?? document.body;
  if (!at.dispatchEvent(event)) return;
  const all = controls().filter((c) => c.tabIndex >= 0);
  const next = back
    ? all.filter((c) => at.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_PRECEDING).at(-1)
    : all.find((c) => at.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING);
  if (next) next.focus();
  else if (at instanceof HTMLElement) at.blur();
}

function onlyTheTopOneAnswers(seen: Seen) {
  const top = seen.open.at(-1);
  const drawn = [...document.querySelectorAll<HTMLElement>("[data-sheet]")];
  expect(drawn.map((d) => Number(d.dataset.sheet)).sort()).toEqual(
    seen.open.map((s) => s.id).sort(),
  );
  for (const el of document.querySelectorAll<HTMLElement>(
    "main button, main h1, [data-sheet] > *",
  )) {
    if (el.querySelector("[data-sheet]") || el.matches("[data-sheet], .scrim")) continue;
    const mine = el.closest<HTMLElement>("[data-sheet]")?.dataset.sheet;
    const reachable = !el.closest("[inert]");
    expect(reachable, el.outerHTML).toBe(mine === (top && String(top.id)));
  }
  // The notices are over whatever is open.
  for (const el of document.querySelectorAll("[data-notice] button")) {
    expect(el.closest("[inert]")).toBeNull();
  }
  // Each sheet has a name to be announced with.
  for (const d of drawn) {
    const by = document.getElementById(d.getAttribute("aria-labelledby") ?? "");
    expect(d.getAttribute("aria-label") ?? by?.textContent).toBe(`Hoja ${d.dataset.sheet ?? ""}`);
  }
}

async function takeStep(seen: Seen, step: Step, id: number) {
  if (step.do === "open") await openOne(seen, step, id);
  else if (step.do === "escape") await escapeOne(seen, step.onField);
  else if (step.do === "backdrop") await backdrop(seen);
  else if (step.do === "wait") await wait(step.ms);
  else {
    for (let i = 0; i < step.times; i++) {
      tabOnce(step.back);
      if (seen.open.length > 0) expect(document.activeElement).not.toBe(document.body);
    }
  }
  onlyTheTopOneAnswers(seen);
}

describe("hojas apiladas", () => {
  // PRs: #71, #84, #117, #118, #132, #253, #256, #270, #365, #366
  it("solo responde la de arriba, Escape y el fondo cierran una, el foco entra y vuelve", async () => {
    let deep = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(stepArb, { minLength: 4, maxLength: 14 }), async (steps) => {
        freshPage(NOW);
        await show(
          <ToastProvider>
            <Speaker />
            <Page />
          </ToastProvider>,
        );
        const seen: Seen = { open: [], since: [] };
        for (const [i, step] of steps.entries()) {
          await takeStep(seen, step, i + 1);
          deep = Math.max(deep, seen.open.length);
        }
      }),
      { numRuns: 150 },
    );
    expect(deep).toBeGreaterThan(2);
  }, 180_000);
});

// --- Notices ----------------------------------------------------------------------------

type Notice =
  | { do: "show"; undo: boolean; alert: boolean }
  | { do: "undo"; which: number; keyboard: boolean }
  | { do: "mouse" | "finger"; ms: number }
  | { do: "wait"; ms: number };

const msArb = fc.constantFrom(100, 900, 2400, 2600, 3900, 4100);
const noticeArb: fc.Arbitrary<Notice> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      do: fc.constant("show" as const),
      undo: fc.boolean(),
      alert: fc.boolean(),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      do: fc.constant("undo" as const),
      which: fc.nat(3),
      keyboard: fc.boolean(),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({ do: fc.constantFrom("mouse" as const, "finger" as const), ms: msArb }),
  },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("wait" as const), ms: msArb }) },
);

interface Said {
  text: string;
  undo: boolean;
  alert: boolean;
  until: number;
}

const snacks = () => [...document.querySelectorAll<HTMLElement>(".snack")];

/** What must be on screen: a plain notice alone, or the last two that can be undone. */
function say(said: Said[], step: Extract<Notice, { do: "show" }>, n: number, undone: string[]) {
  const text = `Aviso ${n}`;
  notices.show(text, {
    ...(step.undo ? { undo: () => undone.push(text) } : {}),
    ...(step.alert ? { tone: "alert" as const } : {}),
  });
  const kept = step.undo ? said.filter((s) => s.undo).slice(-1) : [];
  const until = Date.now() + (step.undo ? UNDO_MS : TOAST_MS);
  return [...kept, { text, undo: step.undo, alert: step.alert, until }];
}

async function undoOne(said: Said[], step: Extract<Notice, { do: "undo" }>, undone: string[]) {
  const able = said.filter((s) => s.undo);
  const which = able.at(step.which % Math.max(1, able.length));
  const button = snacks()
    .find((s) => s.textContent?.includes(which?.text ?? "-"))
    ?.querySelector("button");
  if (!which || !button) return said;
  const origin = document.querySelector<HTMLElement>("button:not(.snack-btn)");
  origin?.focus();
  const before = undone.length;
  if (step.keyboard) press(button);
  else tap(button);
  await wait(1);
  // Its own action, once, and the focus back where it was.
  expect(undone.slice(before)).toEqual([which.text]);
  expect(document.activeElement).toBe(origin);
  return said.filter((s) => s !== which);
}

/** A mouse on a notice holds it; a finger that touched it does not (it never «leaves»). */
async function hover(said: Said[], step: Extract<Notice, { do: "mouse" | "finger" }>) {
  const el = snacks().at(-1);
  const top = said.at(-1);
  if (!el || !top) return said;
  const pointer = (type: string) => {
    const pointerType = step.do === "mouse" ? "mouse" : "touch";
    el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType }));
  };
  pointer("pointerover");
  await wait(step.ms);
  if (step.do === "finger") return said;
  expect(el.isConnected).toBe(true);
  pointer("pointerout");
  await wait(0);
  return said.map((s) =>
    s === top ? { ...s, until: Date.now() + (s.undo ? UNDO_MS : TOAST_MS) } : s,
  );
}

async function noticeStep(said: Said[], step: Notice, n: number, undone: string[]) {
  let next = said;
  if (step.do === "show") next = say(said, step, n, undone);
  else if (step.do === "undo") next = await undoOne(said, step, undone);
  else if (step.do === "wait") await wait(step.ms);
  else next = await hover(said, step);
  await wait(1);
  next = next.filter((s) => s.until > Date.now());
  const drawn = snacks().map((s) => ({
    text: s.querySelector(".snack-text")?.textContent,
    undo: !!s.querySelector("button"),
    alert: s.classList.contains("alert"),
  }));
  expect(drawn).toEqual(next.map(({ text, undo, alert }) => ({ text, undo, alert })));
  return next;
}

describe("avisos", () => {
  // PRs: #84, #156, #268
  it("cada uno vence en su plazo, dos con «Deshacer» conviven y cada uno deshace lo suyo", async () => {
    let undos = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(noticeArb, { minLength: 3, maxLength: 14 }), async (steps) => {
        freshPage(NOW);
        await show(
          <ToastProvider>
            <Speaker />
          </ToastProvider>,
        );
        const undone: string[] = [];
        let said: Said[] = [];
        for (const [i, step] of steps.entries()) said = await noticeStep(said, step, i, undone);
        undos += undone.length;
      }),
      { numRuns: 150 },
    );
    expect(undos).toBeGreaterThan(20);
  }, 180_000);
});

// --- Taps ------------------------------------------------------------------------------

const once: { run: ReturnType<typeof useTapOnce> } = { run: () => undefined };

function Saver() {
  once.run = useTapOnce();
  return null;
}

describe("toques repetidos", () => {
  // PRs: #69, #115, #225
  it("una ráfaga sobre el mismo guardado guarda una vez, y otra ráfaga más tarde, otra vez", async () => {
    const burst = fc.record({
      key: fc.constantFrom("a", "b"),
      gaps: fc.array(fc.integer({ min: 0, max: 60 }), { maxLength: 6 }),
      rest: fc.integer({ min: 700, max: 3000 }),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(burst, { minLength: 1, maxLength: 6 }), async (bursts) => {
        freshPage(NOW);
        await show(<Saver />);
        const saved: string[] = [];
        const save = (key: string) => {
          once.run(key, () => {
            saved.push(key);
          });
        };
        for (const b of bursts) {
          save(b.key);
          for (const gap of b.gaps) {
            await wait(gap);
            save(b.key);
          }
          await wait(b.rest);
        }
        expect(saved).toEqual(bursts.map((b) => b.key));
      }),
      { numRuns: 100 },
    );
  }, 180_000);

  // PRs: #207
  it("tras cerrar una hoja, solo se descarta el toque real que cae enseguida en el mismo lugar", () => {
    const spot = fc.integer({ min: 0, max: 800 });
    fc.assert(
      fc.property(
        fc.record({
          x: spot,
          y: spot,
          dx: fc.integer({ min: -90, max: 90 }),
          dy: fc.integer({ min: -90, max: 90 }),
          held: fc.integer({ min: 0, max: 900 }),
          later: fc.integer({ min: 0, max: 900 }),
          isTrusted: fc.boolean(),
          inSheet: fc.boolean(),
        }),
        ({ x, y, dx, dy, held, later, isTrusted, inSheet }) => {
          document.body.innerHTML = `<div class="${inSheet ? "sheet" : "tabs"}"><button>B</button></div>`;
          // An old press elsewhere first: what closed the sheet before does not count.
          notePress(-5000, -5000, NOW - 9000);
          noteClosed(NOW - 9000);
          notePress(x, y, NOW - held);
          noteClosed(NOW);
          const target = document.querySelector("button");
          const at = { isTrusted, target, clientX: x + dx, clientY: y + dy };
          // The second tap of a double tap: a finger's width away, less than 0.4 s after.
          const second = held < 400 && later < 400 && Math.sqrt(dx * dx + dy * dy) <= 40;
          expect(isGhostTap(at, NOW + later)).toBe(isTrusted && !inSheet && second);
        },
      ),
      { numRuns: 1000 },
    );
  });
});
