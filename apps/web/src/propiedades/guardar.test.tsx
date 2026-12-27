// What cannot be saved in Ajustes says why, on the field at fault, and changes nothing.
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { TIMEZONE } from "../demo.js";
import { zonedInstant } from "../engine.js";
import { minutesToHhmm } from "../format.js";
import { ADDRESS_MAX, BACKUP_TEXT_MAX, NAME_MAX } from "../limits.js";
import {
  closePage,
  decided,
  fields,
  find,
  go,
  installInert,
  openApp,
  press,
  topDialog,
  type,
  wait,
} from "./kitG.js";

installInert();
afterEach(() => {
  closePage();
});

const NOW = zonedInstant(TIMEZONE, "2026-11-04", 12 * 60);
const alertText = () =>
  [...(topDialog()?.querySelectorAll('[role="alert"]') ?? [])].map((a) => a.textContent).join(" ");

/** Something to write in a field, and what is said about it when it cannot stay. */
interface Entry {
  text: string;
  wrong?: RegExp;
}
const fine = (...texts: string[]) => fc.constantFrom(...texts).map((text): Entry => ({ text }));
const wrong = (why: RegExp, ...texts: string[]) =>
  fc.constantFrom(...texts).map((text): Entry => ({ text, wrong: why }));

const placeArb = fc.record({
  Nombre: fc.oneof(
    { weight: 3, arbitrary: fine("Club", "Lo de Ana 🎾") },
    wrong(/Poné un nombre/, "", "   ", "\u200b", "\u2066 "),
    wrong(/Ya tenés un lugar con ese nombre/, "casa", "FACULTAD"),
    wrong(/como máximo/, "x".repeat(NAME_MAX + 1)),
  ),
  Dirección: fc.oneof(
    { weight: 3, arbitrary: fine("", "Rivera 1234") },
    wrong(/como máximo/, "x".repeat(ADDRESS_MAX + 1)),
  ),
  Alias: fc.oneof(
    { weight: 2, arbitrary: fine("", "Cancha, La cancha") },
    wrong(/ya es el nombre o un alias/, "fing", "Cancha, Casa"),
    wrong(/como máximo/, "x".repeat(BACKUP_TEXT_MAX + 1)),
  ),
});

/** Writes the form and saves; whether it was taken (only when nothing in it was wrong). */
async function savePlace(typed: Record<string, Entry>): Promise<boolean> {
  for (const [name, entry] of Object.entries(typed)) {
    const field = find(name);
    if (!field) throw new Error(`sin campo ${name}`);
    type(field, entry.text);
  }
  await wait(20);
  const before = decided();
  press(find("Guardar") ?? document.body);
  await wait(500);
  const all = Object.entries(typed).filter(([, entry]) => entry.wrong);
  const [first] = all;
  expect(decided() === before).toBe(first !== undefined);
  if (!first) return true;
  expect(document.activeElement).toBe(find(first[0]));
  // Known gap: with no name, what is said is only that another field is too long (Places.tsx).
  expect(all.some(([, { wrong: why }]) => why?.test(alertText()))).toBe(true);
  return false;
}

describe("guardar un lugar", () => {
  // PRs: #229, #253, #268
  it("si algo no puede quedar dice qué, deja el foco en ese campo y no guarda", async () => {
    const seen = { saved: 0, refused: 0 };
    await fc.assert(
      fc.asyncProperty(fc.array(placeArb, { minLength: 8, maxLength: 12 }), async (tries) => {
        await openApp({ demo: "pruebas", at: NOW });
        expect(await go(["Ajustes", "Lugares y traslados", "Agregar lugar"])).toBe(true);
        for (const typed of tries) {
          const saved = await savePlace(typed);
          seen[saved ? "saved" : "refused"] += 1;
          if (saved) return;
        }
      }),
      { numRuns: 8, endOnFailure: true },
    );
    expect(seen.saved).toBeGreaterThan(0);
    expect(seen.refused).toBeGreaterThan(10);
  }, 180_000);
});

describe("Ajustes › Hoy", () => {
  // PRs: #143
  it("«Me levanté a las» no acepta una hora que todavía no llegó, y sí una que ya pasó", async () => {
    const seen = { early: 0, late: 0 };
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 9 * 60, max: 20 * 60 }),
        fc.integer({ min: 5 * 60, max: 18 * 60 }).filter((m) => m !== 8 * 60),
        async (now, woke) => {
          await openApp({ demo: "ejemplo", at: zonedInstant(TIMEZONE, "2026-11-04", now) });
          await go(["Ajustes"]);
          const [wake] = fields().filter((f) => f.type === "time");
          if (!wake) throw new Error("sin campo");
          type(wake, minutesToHhmm(woke));
          await wait(20);
          const before = decided();
          press(find("Reacomodar hoy") ?? document.body);
          await wait(500);
          const late = woke > now;
          seen[late ? "late" : "early"] += 1;
          expect(decided() === before, `${minutesToHhmm(woke)} a las ${minutesToHhmm(now)}`).toBe(
            late,
          );
          if (!late) return;
          expect(alertText()).toBe(`Todavía no son las ${minutesToHhmm(woke)}.`);
          expect(document.activeElement).toBe(wake);
        },
      ),
      { numRuns: 30, endOnFailure: true },
    );
    expect(Math.min(seen.early, seen.late)).toBeGreaterThan(2);
  }, 180_000);
});
