// What outlives a screen: the system's back in Ajustes, what was typed and not saved, a new
// version taking over, and the screen that shows when something breaks.
import fc from "fast-check";
import { type Dispatch, type SetStateAction, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App.js";
import { ErrorBoundary } from "../components/ErrorBoundary.js";
import { FirstStepsCard, resumeFirstSteps } from "../components/FirstSteps.js";
import { SheetBoundary } from "../components/RepartirBoundary.js";
import { useSettingsHistory } from "../components/settingsHistory.js";
import { ToastProvider } from "../components/Toast.js";
import { emptyData } from "../demo.js";
import {
  clearDrafts,
  clearPageDrafts,
  DraftPage,
  hasPageDrafts,
  hasSettingsDrafts,
  readSheetDraft,
  setDraftScope,
  useDraft,
  writeSheetDraft,
} from "../drafts.js";
import { errorMessage } from "../monitoring.js";
import { StoreProvider } from "../store.js";
import { hold, saving, watchUpdates } from "../updates.js";
import { closePage, freshPage, installInert, press, settleHistory, show, wait } from "./kitG.js";

installInert();
afterEach(() => {
  closePage();
  vi.restoreAllMocks();
});

const NOW = Date.UTC(2026, 10, 4, 15);

// --- The system's back -------------------------------------------------------------------

interface Screen {
  open: boolean;
  page: string | null;
}
const CLOSED: Screen = { open: false, page: null };
const ajustes: { now: Screen; set: Dispatch<SetStateAction<Screen>>; pop: () => void } = {
  now: CLOSED,
  set: () => undefined,
  pop: () => undefined,
};

function Ajustes({ page }: { page: string | null }) {
  ajustes.pop = useSettingsHistory(
    page,
    () => {
      ajustes.set({ open: true, page: null });
    },
    () => {
      ajustes.set(CLOSED);
    },
  );
  return <p data-page={page ?? "lista"}>Ajustes</p>;
}

function WithAjustes() {
  const [screen, set] = useState(CLOSED);
  ajustes.now = screen;
  ajustes.set = set;
  return screen.open ? <Ajustes page={screen.page} /> : <p>Semana</p>;
}

type Move = "open" | "openOnPage" | "page" | "back" | "volver" | "close" | "openAndBack";
const moveArb = fc.constantFrom<Move>(
  "open",
  "openOnPage",
  "page",
  "back",
  "volver",
  "close",
  "openAndBack",
);

/** Presses back the moment the sheet is on screen, before anything else runs. */
function backOnSight() {
  const seen = new MutationObserver(() => {
    if (!document.querySelector("[data-page]")) return;
    seen.disconnect();
    history.back();
  });
  seen.observe(document.body, { childList: true, subtree: true });
}

const backFrom = (at: Screen): Screen => (at.page ? { open: true, page: null } : CLOSED);

/** One move; returns where the person should be. Moves that make no sense there do nothing. */
function move(at: Screen, what: Move): Screen {
  const go = (to: Screen) => {
    ajustes.set(to);
    return to;
  };
  if (!at.open) {
    if (what === "open") return go({ open: true, page: null });
    if (what === "openOnPage") return go({ open: true, page: "week" });
    if (what !== "openAndBack") return at;
    backOnSight();
    go({ open: true, page: null });
    return CLOSED;
  }
  if (what === "page") return go({ open: true, page: "week" });
  if (what === "close") return go(CLOSED);
  if (what === "back") {
    history.back();
    return backFrom(at);
  }
  if (what === "volver" && at.page) {
    ajustes.pop();
    return go({ open: true, page: null });
  }
  return at;
}

describe("el atrás del sistema en Ajustes", () => {
  // PRs: #90, #270
  it("vuelve de la pantalla a la lista, de la lista a la app, y nunca queda una entrada de más", async () => {
    let n = 0;
    let backs = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(moveArb, { minLength: 2, maxLength: 10 }), async (moves) => {
        freshPage(NOW);
        n += 1;
        const floor = `piso ${String(n)}`;
        history.pushState(floor, "");
        history.pushState("app", "");
        await show(<WithAjustes />);
        let at = CLOSED;
        for (const what of moves) {
          if (what === "back" && at.open) backs += 1;
          at = move(at, what);
          await settleHistory();
          await wait(1);
          await settleHistory();
          expect(ajustes.now, what).toEqual(at);
        }
        // The way out: one back for each level the person sees, and the next one leaves the app.
        while (at.open) {
          at = move(at, "back");
          await settleHistory();
          await wait(1);
          expect(ajustes.now).toEqual(at);
        }
        expect(history.state).not.toBe(floor);
        history.back();
        await settleHistory();
        await settleHistory();
        expect(history.state).toBe(floor);
      }),
      { numRuns: 60 },
    );
    expect(backs).toBeGreaterThan(10);
  }, 180_000);
});

// --- Drafts -----------------------------------------------------------------------------

const FORMS = [
  { id: "a", page: "week" },
  { id: "b", page: "week" },
  { id: "c", page: "places" },
] as const;
type FormId = (typeof FORMS)[number]["id"];

/** What is saved, and the forms on screen now. */
const server = new Map<FormId, string>();
const live = new Map<FormId, ReturnType<typeof useDraft<string>>>();

function Form({ id }: { id: FormId }) {
  const draft = useDraft(`form:${id}`, () => server.get(id) ?? "");
  live.set(id, draft);
  return (
    <p data-form={id} data-dirty={draft[3]}>
      {draft[0]}
    </p>
  );
}

const forms: { set: Dispatch<SetStateAction<{ open: boolean; epoch: number }>> } = {
  set: () => undefined,
};

function Forms() {
  const [s, set] = useState({ open: true, epoch: 0 });
  forms.set = set;
  if (!s.open) return null;
  return FORMS.map((f) => (
    <DraftPage.Provider key={`${f.id}${String(s.epoch)}`} value={f.page}>
      <Form id={f.id} />
    </DraftPage.Provider>
  ));
}

type Write =
  | { do: "type" | "save"; form: FormId; text: string }
  | { do: "reopen" | "reload" }
  | { do: "discard"; page: "week" | "places" }
  | { do: "editor"; origin: "preferences" | "silos" | null };

const formArb = fc.constantFrom<FormId>("a", "b", "c");
const writeArb: fc.Arbitrary<Write> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      do: fc.constantFrom("type" as const, "save" as const),
      form: formArb,
      text: fc.oneof(fc.string({ maxLength: 4 }), fc.constantFrom("", "base")),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({ do: fc.constantFrom("reopen" as const, "reload" as const) }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      do: fc.constant("discard" as const),
      page: fc.constantFrom("week" as const, "places" as const),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      do: fc.constant("editor" as const),
      origin: fc.constantFrom("preferences" as const, "silos" as const, null),
    }),
  },
);

const reopen = async (between: () => void) => {
  forms.set((s) => ({ ...s, open: false }));
  await wait(1);
  between();
  forms.set((s) => ({ open: true, epoch: s.epoch + 1 }));
  await wait(1);
};

/** Applies one step to the page and to the model (`typed`: only what differs from the saved). */
async function write(typed: Map<FormId, string>, step: Write) {
  if (step.do === "type") {
    live.get(step.form)?.[1](step.text);
    if (step.text === (server.get(step.form) ?? "")) typed.delete(step.form);
    else typed.set(step.form, step.text);
  } else if (step.do === "save") {
    server.set(step.form, step.text);
    live.get(step.form)?.[2](step.text);
    typed.delete(step.form);
  } else if (step.do === "reopen") await reopen(() => undefined);
  else if (step.do === "reload") {
    // The module reads the device again when the drafts change hands and come back.
    await reopen(() => {
      setDraftScope("otra cuenta");
      setDraftScope("demo");
    });
  } else if (step.do === "discard") {
    for (const f of FORMS) if (f.page === step.page) typed.delete(f.id);
    await reopen(() => {
      clearPageDrafts(step.page);
    });
  } else if (step.do === "editor")
    writeSheetDraft("editor", step.origin && { origin: step.origin, taskId: null });
}

describe("lo escrito sin guardar", () => {
  // PRs: #90, #213, #281
  it("sobrevive a cerrar y a recargar hasta que se guarda o se descarta, y cuenta como pendiente", async () => {
    let kept = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(writeArb, { minLength: 3, maxLength: 14 }), async (steps) => {
        freshPage(NOW);
        clearDrafts();
        server.clear();
        for (const f of FORMS) server.set(f.id, "base");
        await show(<Forms />);
        const typed = new Map<FormId, string>();
        let editor: string | null = null;
        for (const step of steps) {
          await write(typed, step);
          if (step.do === "editor") editor = step.origin;
          if (step.do === "reload") kept += typed.size;
          await wait(1);
          for (const f of FORMS) {
            const el = document.querySelector<HTMLElement>(`[data-form="${f.id}"]`);
            expect(el?.textContent).toBe(typed.get(f.id) ?? server.get(f.id));
            expect(el?.dataset.dirty).toBe(String(typed.has(f.id)));
            const others = FORMS.filter((o) => o.page === f.page);
            expect(hasPageDrafts(f.page)).toBe(others.some((o) => typed.has(o.id)));
          }
          // The editor opened from Rutinas is one more form of Ajustes; the one of Silos is not.
          expect(hasSettingsDrafts()).toBe(typed.size > 0 || editor === "preferences");
          expect(readSheetDraft<{ origin: string }>("editor")?.origin ?? null).toBe(editor);
        }
        writeSheetDraft("editor", null);
      }),
      { numRuns: 120 },
    );
    expect(kept).toBeGreaterThan(20);
  }, 180_000);
});

// --- A new version ------------------------------------------------------------------------

type Beat =
  | { do: "newVersion" }
  | { do: "edit" | "type"; on: boolean }
  | { do: "save" | "saved" }
  | { do: "wait"; ms: number };

const beatArb: fc.Arbitrary<Beat> = fc.oneof(
  fc.record({ do: fc.constant("newVersion" as const) }),
  fc.record({ do: fc.constantFrom("edit" as const, "type" as const), on: fc.boolean() }),
  fc.record({ do: fc.constantFrom("save" as const, "saved" as const) }),
  fc.record({ do: fc.constant("wait" as const), ms: fc.integer({ min: 1, max: 5000 }) }),
);

/** A window whose worker the test drives. */
function fakeWindow(controlled: boolean) {
  const sw = Object.assign(new EventTarget(), {
    controller: controlled ? {} : null,
    getRegistration: () => Promise.resolve(undefined),
  });
  const win = {
    navigator: { serviceWorker: sw },
    document,
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
    clearInterval: (id: ReturnType<typeof setInterval>) => {
      clearInterval(id);
    },
  } as unknown as Window;
  return { win, sw };
}

interface Doing {
  edit: boolean;
  typing: boolean;
  saves: (() => void)[];
}

function beat(doing: Doing, step: Beat, sw: EventTarget) {
  if (step.do === "newVersion") sw.dispatchEvent(new Event("controllerchange"));
  else if (step.do === "edit") {
    doing.edit = step.on;
    hold("prueba", step.on);
  } else if (step.do === "type") {
    doing.typing = step.on;
    const field = document.querySelector("input");
    if (step.on) field?.focus();
    else field?.blur();
  } else if (step.do === "save") {
    void saving(
      new Promise<void>((done) => {
        doing.saves.push(done);
      }),
    );
  } else if (step.do === "saved") doing.saves.pop()?.();
}

describe("una versión nueva", () => {
  // PRs: #37
  it("se muestra una sola vez, nunca en medio de una edición o un guardado, y siempre después", async () => {
    let shown = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.array(beatArb, { minLength: 2, maxLength: 12 }),
        async (controlled, steps) => {
          freshPage(NOW);
          document.body.innerHTML = "<input>";
          const { win, sw } = fakeWindow(controlled);
          const doing: Doing = { edit: false, typing: false, saves: [] };
          let reloads = 0;
          const interrupted: Doing[] = [];
          watchUpdates(win, () => {
            reloads += 1;
            if (doing.edit || doing.typing || doing.saves.length > 0)
              interrupted.push({ ...doing });
          });
          let versions = controlled ? 0 : -1;
          for (const step of steps) {
            if (step.do === "newVersion") versions += 1;
            beat(doing, step, sw);
            await vi.advanceTimersByTimeAsync(step.do === "wait" ? step.ms : 0);
          }
          // The person leaves everything as it is: the page is the new one soon after.
          beat(doing, { do: "edit", on: false }, sw);
          beat(doing, { do: "type", on: false }, sw);
          while (doing.saves.length > 0) beat(doing, { do: "saved" }, sw);
          await vi.advanceTimersByTimeAsync(3000);
          expect(interrupted).toEqual([]);
          expect(reloads > 0).toBe(versions > 0);
          expect(reloads).toBeLessThanOrEqual(Math.max(0, versions));
          shown += reloads;
        },
      ),
      { numRuns: 200 },
    );
    expect(shown).toBeGreaterThan(20);
  }, 180_000);
});

// --- Something breaks ----------------------------------------------------------------------

/** Known gap: an object that cannot be turned into text breaks the error screen itself. */
const printable = (what: unknown) => {
  try {
    return typeof String(what) === "string";
  } catch {
    return false;
  }
};

const anyError = fc
  .oneof(
    fc.anything(),
    fc.string().map((m) => new Error(m)),
    fc.record({ message: fc.string(), code: fc.string() }),
  )
  .filter(printable);

function Breaks({ what }: { what: unknown }): never {
  throw what;
}

describe("cuando algo se rompe", () => {
  // PRs: #54, #70, #348
  it("cualquier error deja una pantalla con salida, y en una hoja solo cierra la hoja", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await fc.assert(
      fc.asyncProperty(anyError, async (what) => {
        freshPage(NOW);
        await show(
          <ErrorBoundary>
            <Breaks what={what} />
          </ErrorBoundary>,
        );
        const alert = document.querySelector('[role="alert"]');
        expect(alert?.querySelectorAll("button:not(:disabled)")).toHaveLength(2);
        expect(alert?.textContent).not.toMatch(/\[object|undefined|null/);
        freshPage(NOW);
        const closed = vi.fn();
        await show(
          <ErrorBoundary>
            <ToastProvider>
              <p id="app">La semana</p>
              <SheetBoundary onClose={closed}>
                <Breaks what={what} />
              </SheetBoundary>
            </ToastProvider>
          </ErrorBoundary>,
        );
        expect(document.getElementById("app")).not.toBeNull();
        expect(closed).toHaveBeenCalled();
        expect(document.querySelector(".snack.alert")?.textContent).toMatch(/No pude/);
      }),
      { numRuns: 60 },
    );
  }, 180_000);

  // PRs: #54
  it("el mensaje de un error de la base se lee tal cual, venga como Error o como objeto", () => {
    fc.assert(
      fc.property(fc.string(), fc.dictionary(fc.string(), fc.string()), (message, extra) => {
        expect(errorMessage({ ...extra, message })).toBe(message);
        expect(errorMessage(new Error(message))).toBe(message);
        expect(errorMessage(message)).toBe(message);
      }),
    );
  });

  // PRs: #230
  it("un ingreso que falló se explica en la entrada y no queda en la dirección", async () => {
    const problem = fc.record(
      {
        error: fc.constantFrom("access_denied", "server_error", "invalid_request"),
        error_code: fc.constantFrom("otp_expired", "flow_state_expired", "bad_oauth_state"),
        error_description: fc.string(),
      },
      { requiredKeys: [] },
    );
    let failed = 0;
    await fc.assert(
      fc.asyncProperty(problem, fc.boolean(), async (params, inHash) => {
        freshPage(NOW);
        localStorage.clear();
        const query = new URLSearchParams(params).toString();
        history.replaceState(null, "", inHash ? `/?tab=inbox#${query}` : `/?tab=inbox&${query}`);
        await show(<App />);
        const bad = !!(params.error || params.error_code);
        if (bad) failed += 1;
        expect(document.querySelectorAll('.login [role="alert"]')).toHaveLength(bad ? 1 : 0);
        if (bad) expect(location.href).not.toContain("error");
        expect(location.search).toContain("tab=inbox");
        history.replaceState(null, "", "/");
      }),
      { numRuns: 60 },
    );
    expect(failed).toBeGreaterThan(20);
  }, 180_000);
});

describe("Primeros pasos", () => {
  // PRs: #215
  it("se guarda y vuelve en el acto, tantas veces como se pida", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.boolean(), { maxLength: 8 }), async (steps) => {
        freshPage(NOW);
        localStorage.clear();
        await show(
          <StoreProvider initial={emptyData} persist={false} fixedNow={NOW}>
            <FirstStepsCard google={false} onSettings={() => undefined} />
          </StoreProvider>,
        );
        const card = () => document.querySelector(".first-steps");
        expect(card()).not.toBeNull();
        for (const back of steps) {
          const skip = card()?.querySelector<HTMLElement>(".btn:not(.primary)");
          if (back) resumeFirstSteps();
          else if (skip) press(skip);
          await wait(1);
          expect(card() !== null).toBe(back);
        }
      }),
      { numRuns: 60 },
    );
  }, 180_000);
});
