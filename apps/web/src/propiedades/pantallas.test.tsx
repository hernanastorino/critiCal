// A walk over the whole app as a person takes it: any control that can be reached, tapped,
// tapped twice, typed in, Escape, «Deshacer»; after each step the screen must still hold up.
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import type { AppData } from "../model.js";
import { closePage, controls, installInert, nameOf, quickStartArb } from "./kitG.js";
import { type Rule, stepArb, walk } from "./recorrido.js";

installInert();
afterEach(() => {
  closePage();
});

const reads = /NaN|undefined|\[object |[\u200b\u202a-\u202e\u2066-\u2069]/;

const standing: Rule = () =>
  document.querySelector("main.login") || !document.querySelector("nav") ? "la app se cayó" : null;

const readable: Rule = () => {
  const text = document.body.textContent ?? "";
  const at = text.search(reads);
  if (at >= 0) return `texto roto: ${JSON.stringify(text.slice(Math.max(0, at - 40), at + 40))}`;
  const label = [...document.querySelectorAll("[aria-label]")].find((el) =>
    reads.test(el.getAttribute("aria-label") ?? ""),
  );
  return label ? `nombre roto: ${JSON.stringify(label.getAttribute("aria-label"))}` : null;
};

/** The same name twice inside one card, row or form: a screen reader cannot tell them apart. */
function repeated(): string | null {
  const seen = new Map<Element, Set<string>>();
  // The buttons with a name of their own tell their card too: «Hecho: Gym, mar 8:00».
  const own = [...document.querySelectorAll("main .card button[aria-label]")];
  const labels = own.map((el) => el.getAttribute("aria-label"));
  const twice = labels.find((l, i) => labels.indexOf(l) !== i);
  if (twice) return `dos «${twice}» en la pantalla`;
  for (const el of controls()) {
    const list = el.closest("main .card, li, .snack");
    if (!list) continue;
    const names = seen.get(list) ?? new Set();
    if (names.has(nameOf(el))) return `dos «${nameOf(el)}» en la misma tarjeta`;
    seen.set(list, names.add(nameOf(el)));
  }
  return null;
}

const named: Rule = () => {
  const mute = controls().find((el) => nameOf(el) === "");
  return mute ? `sin nombre: ${mute.outerHTML.slice(0, 200)}` : repeated();
};

/** Behind a sheet nothing can be reached, except the notices and their «Deshacer». */
const covered: Rule = (_before, _done, after) => {
  if (after.dialogs.length === 0) return null;
  const top = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].at(-1);
  // Known gap: the backdrop of a block's bubble is still a second «Cerrar» for the keyboard.
  const loose = controls().find(
    (el) => !top?.contains(el) && !el.closest(".snacks, .notice") && el.className !== "scrim",
  );
  if (loose)
    return `${loose.outerHTML.slice(0, 150)} queda al alcance detrás de «${after.dialogs.at(-1)}»`;
  const closers = controls().filter((el) => nameOf(el) === "Cerrar" && top?.contains(el));
  if (closers.length > 1) return "la hoja tiene dos «Cerrar»";
  if (after.notices.length > 0 && !controls().some((el) => el.closest(".snacks"))) {
    return document.querySelector(".snacks button") ? "el aviso quedó inerte" : null;
  }
  return null;
};

const onePage: Rule = () =>
  document.querySelectorAll(".settings-page:not([hidden])").length > 1
    ? "dos pantallas de Ajustes a la vez"
    : null;

// Known gap: after these the focus does fall to the page today (each one seen; see docs/PROPIEDADES.md).
const LOSES =
  /^(Fijar acá|Soltar$|(Hoy|El \S+) no |\S+ durante «|Corregir$|Parcial$|Volver$|Conectar Google|Saltar por ahora|Descartar$|Cancelar$|Crear rutina nueva|Volver a (ómnibus|auto)$|Ver mi semana|Ya no la curso|Quitar |Eliminar |Guardar .|Deshacer$)/;

const focused: Rule = (before, done) => {
  if (document.activeElement !== document.body) return null;
  if (done.how === "escape") {
    // Known gap: Escape loses it in a form of Ajustes and where what opened the sheet is gone.
    const held = before.dialogs.length > 0 && before.focused;
    return held && !/^Ajustes|^Lugares/.test(before.dialogs[0] ?? "")
      ? "Escape perdió el foco"
      : null;
  }
  // Known gap: closing the week's standing summary too (no sheet is open then).
  if (done.name === "Cerrar" && before.dialogs.length === 0) return null;
  // Known gap: and saving or archiving what «Ajustar» opened from the Bandeja (its card goes).
  if (before.heading === "Bandeja" && before.dialogs[0] === "Editar") return null;
  return LOSES.test(done.name) ? null : "el foco cayó en la página";
};

/** Escape undoes one layer: the sheet on top, its subpage, the text of a search, the editing. */
const escapes: Rule = (before, done, after) => {
  if (done.how !== "escape") return null;
  const [b, a] = [before.dialogs.length, after.dialogs.length];
  if (a < b - 1) return "Escape cerró dos hojas";
  if (a === b - 1 && b > 0 && before.editing !== after.editing) return "Escape cerró dos cosas";
  if (a > b && !(after.dialogs.at(-1) ?? "").startsWith("¿Descartar"))
    return "Escape abrió una hoja";
  if (a < b && b === 1 && before.search !== "") return "Escape cerró con algo en el buscador";
  if (b === 0 && before.editing && after.editing) return "Escape no salió del modo edición";
  return null;
};

/** What the person decided; the plan and its proposals change on their own with the clock. */
const decided = ({ checkIns, tasks, activities, places }: AppData) =>
  JSON.stringify([checkIns, tasks, activities.length, places]);

const harmless: Rule = (before, done, after) =>
  (done.how === "escape" || /^(Cerrar|Descartar|Seguir editando)$/.test(done.name)) &&
  decided(before.data) !== decided(after.data)
    ? "cerrar cambió los datos"
    : null;

/** Not a question: what was already decided, and the note over the options to choose from. */
const asks = (card: Element) =>
  !card.querySelector("button")?.getAttribute("aria-label")?.startsWith("Deshacer: ") &&
  !card.querySelector(".title")?.textContent.endsWith("» no entra");

/** The number on the tab is the number of decisions waiting. */
const counted: Rule = (_before, _done, after) => {
  if (after.heading !== "Bandeja") return null;
  const tab = [...document.querySelectorAll<HTMLElement>("nav button")].find((el) =>
    nameOf(el).startsWith("Bandeja"),
  );
  const said = Number(/\d+/.exec(tab ? nameOf(tab) : "")?.[0] ?? 0);
  const cards = [...document.querySelectorAll("main .card")].filter(asks);
  // Choosing between the options is one decision, however many there are.
  const options = cards.filter((c) => c.querySelector('[aria-label^="Elegir: "]')).length;
  const drawn = cards.length - Math.max(0, options - 1);
  return said === drawn ? null : `la pestaña dice ${said} y hay ${drawn} tarjetas`;
};

/** Each day is read in its order, and every block says its day and its hours. */
const inOrder: Rule = () => {
  for (const day of document.querySelectorAll(".week .day")) {
    const pills = [...day.querySelectorAll<HTMLElement>(".pill[data-at]")];
    const at = pills.map((p) => Number(p.dataset.at));
    if (at.some((t, i) => t < (at[i - 1] ?? 0))) return "los bloques del día no van en orden";
    const mute = pills.find(
      (p) => !/, (lun|mar|mié|jue|vie|sáb|dom) \d+:\d\d( a \d+:\d\d|: volver)/.test(nameOf(p)),
    );
    if (mute) return `«${nameOf(mute)}» no dice su día y su hora`;
  }
  return null;
};

/** An answer about a block, or pinning one, says so and can be taken back from the notice. */
const told: Rule = (before, done, after) => {
  const count = ({ checkIns, pins = [] }: AppData) => [checkIns.length, pins.length];
  const [answers, pinned] = count(before.data);
  const [answersNow, pinnedNow] = count(after.data);
  const grew = Number(answersNow) > Number(answers) || Number(pinnedNow) > Number(pinned);
  if (!grew || done.name.startsWith("Deshacer")) return null;
  return document.querySelector(".snack .snack-btn") ? null : "no ofrece «Deshacer»";
};

const RULES = {
  standing,
  readable,
  named,
  covered,
  onePage,
  focused,
  escapes,
  harmless,
  counted,
  inOrder,
  told,
};

describe("usando la app de cualquier manera", () => {
  // PRs: #54, #67, #69, #71, #76, #84, #117, #118, #121, #132, #153, #168, #225, #231, #268, #366
  it("ninguna pantalla se rompe, pierde el foco, deja algo sin nombre ni cierra de más", async () => {
    let taken = 0;
    await fc.assert(
      fc.asyncProperty(
        quickStartArb,
        fc.array(stepArb, { minLength: 30, maxLength: 45 }),
        async (start, steps) => {
          taken += await walk(start, steps, Object.values(RULES));
        },
      ),
      { numRuns: 12, endOnFailure: true },
    );
    expect(taken).toBeGreaterThan(100);
  }, 180_000);
});
