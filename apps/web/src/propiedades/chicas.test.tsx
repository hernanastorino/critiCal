// The small problems that came up while fixing the ones the properties found.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { exportJson, parseBackup } from "../backup.js";
import { jsonbBytes, STATE_BYTES_MAX, stateFits } from "../backupSize.js";
import { Inbox } from "../components/Inbox.js";
import { isGhostTap, notePress } from "../components/modal.js";
import { ToastProvider } from "../components/Toast.js";
import { demoData, emptyData, TIMEZONE } from "../demo.js";
import { zonedInstant } from "../engine.js";
import { ALIASES_FIELD_MAX, ALIASES_MAX, BACKUP_TEXT_MAX, SYNC_KEY_MAX } from "../limits.js";
import type { AppData, AppEvent, MealRun, Place } from "../model.js";
import { aliasRoom, placeFor } from "../places.js";
import { reducer, StoreProvider } from "../store.js";
import {
  closePage,
  controls,
  find,
  installInert,
  nameOf,
  openApp,
  tap,
  topDialog,
  wait,
} from "./kitG.js";

installInert();
afterEach(() => {
  closePage();
  cleanup();
});

const NOW = zonedInstant(TIMEZONE, "2026-11-04", 11 * 60);
const act1 = (d: AppData, a: Record<string, unknown>) =>
  reducer(d, { ...a, now: NOW } as unknown as Parameters<typeof reducer>[1]);
const place = (extra: Partial<Place> = {}): Place => ({
  id: "p",
  name: "Facu",
  aliases: [],
  ...extra,
});

describe("Primeros pasos en la Demo de pruebas", () => {
  it("«Conectar Google» da el paso por hecho y no abre una hoja vacía", async () => {
    await openApp({ demo: "pruebas", at: NOW });
    const connect = find("Conectar Google");
    if (!connect) throw new Error("no «Conectar Google» in the guide");
    tap(connect);
    await wait(50);
    expect(topDialog()).toBeUndefined();
    const names = controls().map(nameOf);
    expect(names).not.toContain("Conectar Google");
    // The guide moved on: it shows the next step, or closes with everything done.
    expect(document.querySelector("#first-steps-title")?.textContent).toMatch(/([23] de 3|Listo)$/);
  });
});

const party: AppEvent = {
  id: "g:1",
  title: "Cumple de Sofi",
  start: zonedInstant(TIMEZONE, "2026-11-03", 21 * 60),
  end: zonedInstant(TIMEZONE, "2026-11-04", 90),
  busy: true,
  source: "google",
};

describe("¿A qué hora te levantaste?", () => {
  const TODAY = "2026-11-04";
  function open(overrides: AppData["overrides"]) {
    const d = emptyData();
    const week = d.settings.week.map((w) => ({ ...w, wake: 420, bed: 1380 }));
    const initial = { ...d, settings: { ...d.settings, week }, events: [party], overrides };
    const seen = { data: initial as AppData };
    render(
      <StoreProvider
        initial={() => initial}
        persist={false}
        fixedNow={NOW}
        onChange={(_, next) => {
          seen.data = next;
        }}
      >
        <ToastProvider>
          <Inbox />
        </ToastProvider>
      </StoreProvider>,
    );
    return seen;
  }
  const click = (name: string | RegExp) =>
    act(async () => {
      fireEvent.click(screen.getByRole("button", { name }));
      await Promise.resolve();
    });

  it("avisa con la hora anotada, y «Deshacer» deja el día como estaba", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 60, max: 660 }),
        fc.option(fc.constantFrom({ bed: 1410 }, { asWeekday: 0 }), { nil: undefined }),
        async (woke, other) => {
          const before = [
            { date: "2026-11-20", wake: 500 },
            ...(other ? [{ date: TODAY, ...other }] : []),
          ];
          const seen = open(before);
          const typed = `${String(Math.floor(woke / 60)).padStart(2, "0")}:${String(woke % 60).padStart(2, "0")}`;
          fireEvent.change(screen.getByLabelText("Me levanté a las"), { target: { value: typed } });
          await click("Guardar hora");
          expect(screen.getByText(new RegExp(`te levantaste a las ${typed}`))).toBeTruthy();
          expect(seen.data.overrides).toContainEqual({ date: TODAY, ...other, wake: woke });
          await click(/^Deshacer/);
          expect(seen.data.overrides).toHaveLength(before.length);
          expect(seen.data.overrides).toEqual(expect.arrayContaining(before));
          expect(screen.getByText("¿A qué hora te levantaste?")).toBeTruthy();
          cleanup();
        },
      ),
      { numRuns: 15 },
    );
  });
});

describe("un doble toque en la Bandeja", () => {
  it("con cualquier botón, el segundo toque no cae en el que sube a su lugar", async () => {
    await openApp({ demo: "pruebas", at: zonedInstant(TIMEZONE, "2026-11-22", 12 * 60) });
    const tab = find("Bandeja");
    if (!tab) throw new Error("no Bandeja tab");
    tap(tab);
    await wait(50);
    const list = document.querySelector<HTMLElement>(".scroll .card")?.closest(".scroll");
    const names = controls(list ?? undefined)
      .filter((el) => el.matches("button"))
      .map(nameOf);
    expect(names.length).toBeGreaterThan(3);
    const again = { isTrusted: true, target: document.body, clientX: 100, clientY: 300 };
    for (const [i, name] of names.entries()) {
      const el = controls(document.querySelector(".scroll") ?? document).find(
        (c) => c.matches("button") && nameOf(c) === name,
      );
      // An earlier answer may have taken its card.
      if (!el || topDialog()) continue;
      vi.setSystemTime(Date.now() + 5000 + i);
      notePress(100, 300);
      el.click();
      expect(isGhostTap(again), name).toBe(true);
      expect(isGhostTap({ ...again, clientX: 200 }), name).toBe(false);
    }
  });
});

describe("los nombres que se aprenden", () => {
  const texts = fc.array(
    fc
      .tuple(fc.integer({ min: 1, max: 500 }), fc.nat(9999))
      .map(([n, i]) => `x${i} `.padEnd(n, "a")),
    { minLength: 1, maxLength: 70 },
  );

  it("un lugar nunca pasa los topes de la base, y un texto que entró lo nombra", async () => {
    await fc.assert(
      fc.property(texts, (list) => {
        let d: AppData = { ...emptyData(), places: [place()] };
        for (const text of list) {
          const was = d.places?.[0] as Place;
          const room = aliasRoom(was, text);
          d = act1(d, { type: "locate", text, placeId: "p" });
          const p = d.places?.[0] as Place;
          expect(p.aliases.length).toBeLessThanOrEqual(ALIASES_MAX);
          expect(p.aliases.join(", ").length).toBeLessThanOrEqual(ALIASES_FIELD_MAX);
          expect(p.aliases.every((a) => a.length <= BACKUP_TEXT_MAX)).toBe(true);
          // What the person wrote is never taken out to make room.
          expect(p.aliases.slice(0, was.aliases.length)).toEqual(was.aliases);
          if (room) expect(placeFor(d.places ?? [], text)?.id).toBe("p");
        }
      }),
      { numRuns: 40 },
    );
  });

  it("una materia tampoco, y el último que aprendió queda", async () => {
    const base = demoData(NOW);
    const id = base.activities.find((a) => a.kind !== "rutina")?.id ?? "";
    await fc.assert(
      fc.property(texts, (list) => {
        let d = base;
        for (const text of list) {
          const title = text.slice(0, BACKUP_TEXT_MAX);
          d = act1(d, { type: "classOf", title, activityId: id });
          const aliases = d.activities.find((a) => a.id === id)?.aliases ?? [];
          expect(aliases.length).toBeLessThanOrEqual(ALIASES_MAX);
          expect(aliases.join(",").length).toBeLessThanOrEqual(ALIASES_FIELD_MAX);
          expect(aliases).toContain(title.trim());
        }
      }),
      { numRuns: 6 },
    );
  });
});

describe("borrar un lugar", () => {
  it("lo saca de las comidas pasadas, que quedan; deshacerlo lo devuelve", async () => {
    const run = fc.record({
      meal: fc.constantFrom("almuerzo", "cena", "merienda"),
      weekday: fc.nat(6),
      from: fc.constantFrom("2026-10-01", "2026-10-08"),
      start: fc.constant(780),
      end: fc.constant(840),
      placeId: fc.constantFrom("p", "q", undefined),
    });
    await fc.assert(
      fc.property(fc.array(run, { maxLength: 6 }), (list) => {
        const mealRuns = list as MealRun[];
        const start: AppData = {
          ...emptyData(),
          places: [place(), place({ id: "q", name: "Club" })],
          mealRuns,
          mealsFrozenThrough: "2026-11-03",
        };
        const d = act1(start, { type: "deletePlace", placeId: "p" });
        const without = mealRuns.map((r) => ({
          ...r,
          ...(r.placeId === "p" && { placeId: undefined }),
        }));
        expect(d.mealRuns).toEqual(without);
        const back = act1(d, { type: "undoPlan" });
        expect(back.places?.map((p) => p.id).sort()).toEqual(["p", "q"]);
      }),
      { numRuns: 40 },
    );
  });
});

describe("el respaldo y los topes de la base", () => {
  const read = (d: AppData) => parseBackup(exportJson(d, NOW));

  it("un id de evento o de calendario más largo que el tope no entra; uno justo, sí", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: -3, max: 3 }),
        fc.constantFrom("id", "calendarId"),
        (n, key) => {
          const event = {
            ...party,
            id: "google:1",
            [key]: `google:${"x".repeat(SYNC_KEY_MAX + n)}`,
          };
          const got = read({ ...emptyData(), events: [event] });
          expect("error" in got).toBe(n > 0);
          if ("error" in got) expect(got.error).toContain("Cumple de Sofi");
        },
      ),
      { numRuns: 20 },
    );
    const externalId = "x".repeat(SYNC_KEY_MAX + 1);
    const calendar = { id: `google:${externalId}`, source: "google", externalId, name: "Facu" };
    const got = read({ ...emptyData(), calendars: [calendar as never] });
    expect(got).toMatchObject({ dropped: ["calendarios (1)"], data: { calendars: [] } });
  });

  it("propuestas que la base no tomaría no entran; el historial solo se deja afuera", async () => {
    const proposals = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `p${i}`,
        message: "á".repeat(5000),
        plan: [],
        conflicts: [],
        createdAt: NOW,
      }));
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 160 }), (n) => {
        const d = { ...emptyData(), proposals: proposals(n) };
        const got = read(d);
        expect("error" in got).toBe(!stateFits(d));
        // Neither too strict nor too lax: the text itself is nearly all it weighs.
        if (n * 10_000 > STATE_BYTES_MAX) expect(got).toHaveProperty("error");
        if (n * 10_300 < STATE_BYTES_MAX - 10_000) expect(got).not.toHaveProperty("error");
      }),
      { numRuns: 20 },
    );
  });

  it("lo que ocupa nunca se cuenta de menos que su texto sin comillas ni separadores", async () => {
    await fc.assert(
      fc.property(fc.jsonValue(), (v) => {
        const text = JSON.stringify(v).replace(
          /true|false|null|\\u[0-9a-f]{4}|[\\"[\]{},:\d.e+-]/g,
          "",
        );
        expect(jsonbBytes(v)).toBeGreaterThanOrEqual(new TextEncoder().encode(text).length - 0);
      }),
      { numRuns: 200 },
    );
  });
});
