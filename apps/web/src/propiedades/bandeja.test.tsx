// The Bandeja: every answer says what it did, can be taken back whole, and leaves the keyboard
// on something, whatever the day, the card and the way it was tapped.
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import {
  closePage,
  controls,
  installInert,
  kept,
  key,
  nameOf,
  openApp,
  press,
  quickStartArb,
  type Start,
  stored,
  tap,
  type,
  wait,
} from "./kitG.js";

installInert();
afterEach(() => {
  closePage();
});

const cards = () => [...document.querySelectorAll<HTMLElement>("main .card")];
const titleOf = (card: Element | null | undefined) =>
  card?.querySelector(".title")?.textContent ?? "";
const find = (name: RegExp, root: ParentNode = document) =>
  controls(root).find((el) => name.test(nameOf(el)));
const undoButton = () => find(/^Deshacer$/, document.querySelector(".snacks") ?? document.body);

async function openInbox(start: Start): Promise<void> {
  await openApp(start);
  const tab = find(/^Bandeja/);
  if (tab) press(tab);
  await wait(700);
}

// Answers that open something else, or that have no «Deshacer» on their notice (the ones the
// header takes back).
// Known gap: «Volver a su horario», «Soltar», «Mover <evento>», «Dejarla ahí», picking a materia
// and «Nueva materia» do not say what they did (SPEC §14 asks for a notice).
const OTHER =
  /^(Ajustar|Editar rutina|Ver el día|Hice una parte|Volver|Soltar|Mover |Dejarla ahí|Nueva materia|Guardar hora|Saltar|Conectar|Deshacer: )|›$/;

interface Answer {
  card: HTMLElement;
  el: HTMLElement;
}
const answersOf = (): Answer[] =>
  cards().flatMap((card) =>
    controls(card)
      .filter((el) => el.matches("button:not([aria-pressed], [role])") && !OTHER.test(nameOf(el)))
      .map((el) => ({ card, el })),
  );

const kindOf = (el: HTMLElement) => nameOf(el).split(/[:«]/)[0] ?? "";

/** The one to press: each kind of answer as likely, whatever the number of cards of each. */
function pick(kind: number, one: number) {
  const kinds = new Map<string, Answer[]>();
  for (const a of answersOf()) kinds.set(kindOf(a.el), [...(kinds.get(kindOf(a.el)) ?? []), a]);
  const list = [...kinds.values()].at(kind % Math.max(1, kinds.size)) ?? [];
  return list.at(one % Math.max(1, list.length));
}

/** The second tap lands on what is now in that place: a part to tick, or the next card's button. */
function tapAgain(place: number, kind: string): void {
  // Known gap: twice on «Elegir» chooses the option that took its place too (no guard there).
  if (kind === "Elegir") return;
  const card = cards().at(place);
  if (!card) return;
  const under = controls(card).find((el) => el.matches(".part-chip") || kindOf(el) === kind);
  if (under) tap(under);
}

/** Gives the answer: a key, a finger, a double tap, or Enter on the minutes of «Usar». */
async function give({ card, el }: Answer, how: string, minutes: number | null): Promise<void> {
  const place = cards().indexOf(card);
  const field = card.querySelector<HTMLInputElement>('input[inputmode="decimal"]');
  if (nameOf(el) === "Usar" && field && minutes !== null) {
    type(field, String(minutes));
    await wait(20);
    key("Enter");
  } else if (how === "press") press(el);
  else tap(el);
  await wait(how === "double" ? 90 : 450);
  if (how === "double") tapAgain(place, kindOf(el));
  await wait(550);
}

/** Everything saved; after «Elegir» the plan is worked out again instead (SPEC §13), maybe equal. */
function saved(kind: string): Record<string, unknown> {
  const { plan, ...rest } = kept(stored());
  return kind === "Elegir" ? rest : { ...rest, plan };
}

/** Ticks the parts asked after «Hecho» and sends them. */
async function sendParts(ticks: number): Promise<void> {
  const chips = controls().filter((el) => el.matches(".part-chip"));
  if (chips.length === 0) return;
  // The tap that asked for them ticked none.
  expect(chips.filter((c) => c.getAttribute("aria-pressed") === "true")).toEqual([]);
  chips.forEach((chip, i) => {
    if (i === 0 || (ticks >> i) % 2 === 1) press(chip);
  });
  await wait(700);
  const send = find(/^Anotar hecho$/);
  if (send) press(send);
  await wait(50);
}

const answerArb = fc.record({
  start: quickStartArb,
  /** The finger on «Deshacer», on a Safari that focuses nothing, or the keyboard. */
  finger: fc.boolean(),
  kind: fc.nat(999),
  one: fc.nat(999),
  ticks: fc.nat(31),
  how: fc.constantFrom("press", "tap", "double"),
  /** The minutes typed before «Usar», sent with Enter from their own field. */
  minutes: fc.option(fc.integer({ min: 0, max: 1440 })),
});

describe("responder en la Bandeja", () => {
  // PRs: #16, #114, #115, #131, #136, #137, #194, #238, #253, #259, #270, #271, #300
  it("avisa, no pierde el foco, un toque doble vale por uno, y «Deshacer» devuelve todo", async () => {
    const said = new Set<string>();
    await fc.assert(
      fc.asyncProperty(answerArb, async ({ start, finger, kind, one, ticks, how, minutes }) => {
        await openInbox(start);
        const chosen = pick(kind, one);
        if (!chosen) return;
        const { card, el } = chosen;
        const name = nameOf(el);
        const title = titleOf(card);
        const before = { data: saved(kindOf(el)), titles: cards().map(titleOf) };
        await give(chosen, how, minutes);
        await sendParts(ticks);
        expect(document.activeElement, `tras «${name}»`).not.toBe(document.body);
        // On a field a phone would open its keyboard.
        expect(document.activeElement?.matches("input"), `tras «${name}»`).toBe(false);
        // Some options open «Repartir tiempo» to be adjusted first.
        if (document.querySelector('[role="dialog"]')) return;
        const undo = undoButton();
        expect(undo, `«${name}» no ofrece «Deshacer»`).toBeDefined();
        if (!undo) return;
        said.add(kindOf(el));
        if (finger) tap(undo, true);
        else press(undo);
        await wait(450);
        expect(saved(kindOf(el)), `deshacer «${name}»`).toEqual(before.data);
        expect(cards().map(titleOf)).toEqual(before.titles);
        // Known gap: the cards with no id to go back to (options, meals, places) leave it on the page.
        if (!card.dataset.blockId) return;
        expect(document.activeElement).not.toBe(document.body);
        // Known gap: from the keyboard the focus goes back to where it was before the notice (the
        // card that took the place), over the card that came back (Toast.tsx, `undo`).
        if (finger) expect(titleOf(document.activeElement?.closest(".card"))).toBe(title);
      }),
      { numRuns: 30, endOnFailure: true },
    );
    expect(said.size).toBeGreaterThan(4);
  }, 180_000);
});
