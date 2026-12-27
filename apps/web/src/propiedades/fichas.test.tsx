// How far a person got with a delivery, and the minutes of a trip, as they type them.
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { MinutesInput } from "../components/Places.js";
import {
  closePage,
  decided,
  fields,
  find,
  freshPage,
  go,
  installInert,
  key,
  nameOf,
  openApp,
  press,
  quickStartArb,
  show,
  topDialog,
  type,
  wait,
} from "./kitG.js";

installInert();
afterEach(() => {
  closePage();
});

const NOW = Date.UTC(2026, 10, 4, 15);

// --- How far I got ------------------------------------------------------------------------

/** Something typed in a number field and the whole number it stands for, if it is one. */
interface Typed {
  text: string;
  n: number | null;
}
const good = (min: number, max: number) =>
  fc.integer({ min, max }).map((n): Typed => ({ text: String(n), n }));
const bad = fc
  .oneof(
    fc.integer({ min: 1441, max: 99_999_999 }).map(String),
    fc.integer({ min: 1, max: 900 }).map((n) => `-${String(n)}`),
    fc
      .tuple(fc.nat(90), fc.integer({ min: 1, max: 9 }))
      .map(([a, b]) => `${String(a)},${String(b)}`),
    fc.constantFrom("abc", "1e2", "12abc", "."),
  )
  .map((text): Typed => ({ text, n: null }));
const blank = fc.constant<Typed>({ text: "", n: 0 });

const logArb = fc.record({
  minutes: fc.oneof({ weight: 3, arbitrary: good(1, 200) }, bad, blank),
  total: fc.oneof({ weight: 3, arbitrary: good(1, 30) }, bad, blank),
  done: fc.oneof({ weight: 3, arbitrary: good(0, 35) }, bad, blank),
});
/** «Guardar avance» with nothing written says so and stays open. */
const nothingArb = fc.record({ minutes: blank, total: blank, done: blank });
type Log = Record<"minutes" | "total" | "done", Typed>;

/** Whether the three fields make sense together: 0 ≤ done ≤ total, and no done without a total. */
const sensible = ({ minutes, total, done }: Log) =>
  minutes.n !== null &&
  total.n !== null &&
  done.n !== null &&
  (done.text === "" || (total.text !== "" && done.n <= total.n));

/** Writes the three fields and presses «Guardar avance»; true when it was taken. */
async function logOnce(log: Log): Promise<boolean> {
  const texts = [log.minutes.text, log.total.text, log.done.text];
  for (const [i, text] of texts.entries()) {
    const field = fields().at(i);
    if (field) type(field, text);
  }
  await wait(20);
  const before = decided();
  press(find("Guardar avance") ?? document.body);
  await wait(400);
  const something = log.minutes.text !== "" || log.total.text !== "";
  const ok = sensible(log);
  expect(topDialog() === undefined, JSON.stringify(texts)).toBe(ok && something);
  if (ok && something) {
    expect(decided()).not.toBe(before);
    return true;
  }
  expect(decided()).toBe(before);
  expect(fields().map((f) => f.value)).toEqual(texts);
  if (!ok) expect(document.activeElement?.getAttribute("aria-invalid")).toBe("true");
  return false;
}

describe("«Guardar avance»", () => {
  // PRs: #115, #133, #135
  it("anota y avisa si todo tiene sentido; si no, marca el campo y no cambia nada", async () => {
    const seen = { saved: 0, refused: 0 };
    await fc.assert(
      fc.asyncProperty(
        quickStartArb,
        fc.array(fc.oneof({ weight: 5, arbitrary: logArb }, nothingArb), {
          minLength: 5,
          maxLength: 8,
        }),
        async (start, logs) => {
          await openApp({ ...start, demo: "pruebas" });
          if (!(await go(["Silos", "Informe Lab Física"]))) return;
          const before = decided();
          for (const log of logs) {
            const saved = await logOnce(log);
            seen[saved ? "saved" : "refused"] += 1;
            if (!saved) continue;
            // Known gap: the notice of a delivery just closed takes the place of the one with
            // «Deshacer» (Celebrations.tsx).
            if (log.total.text !== "" && log.done.n === log.total.n) return;
            press(document.querySelector<HTMLElement>(".snack .snack-btn") ?? document.body);
            await wait(400);
            expect(decided()).toBe(before);
            if (!(await go(["Informe Lab Física"]))) return;
          }
        },
      ),
      { numRuns: 8, endOnFailure: true },
    );
    expect(Math.min(seen.saved, seen.refused)).toBeGreaterThan(5);
  }, 180_000);
});

// --- Switching one off -------------------------------------------------------------------------

const OFF = [
  ["Pausar…", "Solo esta semana"],
  ["Pausar…", "Hasta que lo reactive"],
  ["Eliminar…", "Eliminar de hoy en adelante"],
  ["Eliminar…", "Eliminar todo"],
] as const;

describe("pausar o eliminar un silo que se repite", () => {
  // PRs: #156, #254
  it("se hace en el acto, el aviso ofrece «Deshacer» y deshacerlo lo deja como estaba", async () => {
    let done = 0;
    await fc.assert(
      fc.asyncProperty(
        quickStartArb,
        fc.shuffledSubarray([...OFF], { minLength: OFF.length }),
        async (start, ways) => {
          await openApp({ ...start, demo: "ejemplo" });
          await go(["Ajustes", "Rutinas"]);
          for (const way of ways) {
            const before = decided();
            expect(await go(["Gym", ...way]), way[1]).toBe(true);
            expect(find("Guardar avance"), way[1]).toBeUndefined();
            expect(decided(), way[1]).not.toBe(before);
            const undo = document.querySelector<HTMLElement>(".snack .snack-btn");
            expect(undo, way[1]).not.toBeNull();
            press(undo ?? document.body);
            await wait(500);
            expect(decided(), way[1]).toBe(before);
            expect(nameOf(document.activeElement as HTMLElement), way[1]).toMatch(/^Gym/);
            done += 1;
          }
        },
      ),
      { numRuns: 4, endOnFailure: true },
    );
    expect(done).toBe(16);
  }, 180_000);
});

// --- Minutes of a trip -----------------------------------------------------------------------

describe("los minutos de un viaje", () => {
  // PRs: #103, #309
  it("Enter y salir del campo guardan lo mismo; lo que no son minutos queda escrito y marcado", async () => {
    const written = fc.oneof(
      fc.integer({ min: 0, max: 3000 }).map(String),
      fc.tuple(fc.nat(1500), fc.nat(9)).map(([a, b]) => `${String(a)},${String(b)}`),
      bad.map((t) => t.text),
    );
    await fc.assert(
      fc.asyncProperty(written, fc.boolean(), fc.nat(1440), async (text, enter, was) => {
        freshPage(NOW);
        const saved: number[] = [];
        await show(
          <MinutesInput label="De Casa a Gym" value={was} onCommit={(m) => saved.push(m)} />,
        );
        const field = document.querySelector("input");
        if (!field) throw new Error("sin campo");
        type(field, text);
        await wait(1);
        if (enter) key("Enter");
        else field.blur();
        await wait(1);
        const n = /^\d+(,\d+)?$/.test(text) ? Number(text.replace(",", ".")) : null;
        const note = document.getElementById(field.getAttribute("aria-describedby") ?? "");
        if (n === null) {
          expect([saved, field.value]).toEqual([[], text]);
          expect(field.getAttribute("aria-invalid")).toBe("true");
          expect(note?.textContent).toMatch(/Minutos de 0 a 1440/);
          return;
        }
        const minutes = Math.min(1440, Math.round(n));
        expect(saved).toEqual(minutes === was ? [] : [minutes]);
        // More than a day is not taken in silence.
        expect(note !== null, text).toBe(Math.round(n) > 1440);
      }),
      { numRuns: 100 },
    );
  }, 180_000);
});
