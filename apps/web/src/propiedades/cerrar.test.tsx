// What a person typed and did not save: closing asks first, and only then.
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import {
  closePage,
  decided,
  type Field,
  fields,
  find,
  go,
  installInert,
  key,
  nameOf,
  openApp,
  press,
  quickStartArb,
  settleHistory,
  tap,
  topDialog,
  type,
  wait,
} from "./kitG.js";

installInert();
afterEach(() => {
  closePage();
});

const FORMS = [
  ["Silos", "Informe Lab Física"],
  ["Silos", "Parcial Cálculo II"],
  ["Silos", "Nueva actividad"],
  ["Silos", "Informe Lab Física", "Editar"],
  ["Bandeja", "Ajustar"],
  ["Bandeja", "Hice una parte: Parcial"],
  ["Bandeja", "Hice una parte"],
  ["Ajustes"],
  ["Ajustes", "Mi semana"],
  ["Ajustes", "Reglas"],
  ["Ajustes", "Lugares y traslados", "Agregar lugar"],
  ["Ajustes", "Lugares y traslados", "Editar "],
  ["Ajustes", "Rutinas", "Crear rutina nueva"],
  ["Ajustes", "Rutinas", "Gym", "Editar"],
  ["Ajustes", "Materias", "Cálculo II"],
] as const;

const written = () => fields().map((f) => (f.type === "checkbox" ? f.checked : f.value));

function change(field: Field, n: number): void {
  if (field.type === "checkbox") press(field);
  else if (field.type === "time") type(field, `0${String(n % 10)}:15`);
  else if (field.type === "range") type(field, String(Number(field.min) + (n % 9) * 5));
  else type(field, String(n));
}

const closers = {
  escape: () => {
    key("Escape");
    return true;
  },
  cross: () => pressed(find("Cerrar")),
  backdrop: () => {
    const under = topDialog()?.previousElementSibling;
    if (!(under instanceof HTMLElement) || !under.matches(".scrim")) return false;
    tap(under);
    return true;
  },
  back: () => pressed(find("Volver a Ajustes")),
  cancel: () => pressed(find("Cancelar")),
};

function pressed(el: HTMLElement | undefined): boolean {
  if (el) press(el);
  return el !== undefined;
}

/** What to do in each form, in order: every one of them is visited in every run. */
const visitsArb = fc.array(
  fc.record({
    start: quickStartArb,
    /** What is written, in which field; nothing for a form just looked at. */
    text: fc.option(fc.record({ field: fc.nat(99), n: fc.integer({ min: 1, max: 99 }) }), {
      freq: 2,
    }),
    close: fc.constantFrom(...Object.values(closers)),
    discard: fc.boolean(),
  }),
  { minLength: FORMS.length, maxLength: FORMS.length },
);
type Visit = typeof visitsArb extends fc.Arbitrary<(infer V)[]> ? V : never;

const asking = () => nameOf(topDialog() ?? document.body).startsWith("¿Descartar");

/** Writes in the form (or not) and closes it: whether it asked first, or null if it was not there. */
async function visit(path: readonly string[], v: Visit): Promise<boolean | null> {
  // Only the test demo has something to adjust in the Bandeja (and is slower to open).
  await openApp({ ...v.start, demo: path[0] === "Bandeja" ? "pruebas" : "ejemplo" });
  if (!(await go(path))) return null;
  const before = decided();
  const was = written();
  const field = fields().at((v.text?.field ?? 0) % Math.max(1, fields().length));
  if (v.text && field) change(field, v.text.n);
  await wait(500);
  const now = written();
  const changed = JSON.stringify(now) !== JSON.stringify(was);
  if (!v.close()) closers.cross();
  await wait(500);
  await settleHistory();
  expect(asking(), `${path.join(" > ")}: ${nameOf(field ?? document.body)}`).toBe(changed);
  if (changed) {
    press(find(v.discard ? "Descartar" : "Seguir editando") ?? document.body);
    await wait(500);
    expect(asking()).toBe(false);
    if (!v.discard) expect(written()).toEqual(now);
  }
  expect(decided()).toBe(before);
  return changed;
}

describe("cerrar un formulario", () => {
  // PRs: #16, #213, #225, #257, #261
  it("con algo escrito pregunta, sin cambios no, y sin guardar nunca cambia los datos", async () => {
    const seen: (boolean | null)[] = [];
    await fc.assert(
      fc.asyncProperty(visitsArb, async (visits) => {
        for (const [i, v] of visits.entries()) seen.push(await visit(FORMS[i] ?? [], v));
      }),
      { numRuns: 3, endOnFailure: true },
    );
    expect(seen.filter((s) => s === true).length).toBeGreaterThan(8);
    expect(seen.filter((s) => s === false).length).toBeGreaterThan(4);
  }, 180_000);
});

describe("un lugar abierto sin tocar", () => {
  it("se cierra sin preguntar y al volver está la lista, no el formulario", async () => {
    for (const open of ["Agregar lugar", "Editar "]) {
      // Only the test demo has places to edit.
      await openApp({ demo: "pruebas", at: Date.UTC(2026, 10, 4, 15) });
      expect(await go(["Ajustes", "Lugares y traslados", open]), open).toBe(true);
      press(find("Cerrar") ?? document.body);
      await wait(500);
      await settleHistory();
      expect(topDialog()).toBeUndefined();
      expect(await go(["Ajustes", "Lugares y traslados"])).toBe(true);
      expect([find("Nombre"), find("Agregar lugar") !== undefined]).toEqual([undefined, true]);
      closePage();
    }
  }, 180_000);
});

describe("el buscador de Ajustes", () => {
  // PRs: #231, #257
  it("nunca muestra letras invisibles, y con texto el primer Escape lo limpia y el segundo cierra", async () => {
    const text = fc.string({
      unit: fc.constantFrom("a", "z", "é", " ", "\u202e", "\u200b", "\u2066"),
      minLength: 1,
      maxLength: 8,
    });
    await openApp({ demo: "ejemplo", at: Date.UTC(2026, 10, 4, 15) });
    await fc.assert(
      fc.asyncProperty(text, async (typed) => {
        if (!(await go(["Ajustes"]))) throw new Error("no hay Ajustes");
        const search = document.querySelector<HTMLInputElement>('[role="search"] input');
        if (!search) throw new Error("no hay buscador");
        type(search, typed);
        await wait(20);
        expect(topDialog()?.textContent).not.toMatch(/[\u200b\u202a-\u202e\u2066-\u2069]/);
        key("Escape");
        await wait(500);
        expect([topDialog() === undefined, search.value]).toEqual([false, ""]);
        key("Escape");
        await wait(500);
        await settleHistory();
        expect(topDialog()).toBeUndefined();
      }),
      { numRuns: 15, endOnFailure: true },
    );
  }, 180_000);
});
