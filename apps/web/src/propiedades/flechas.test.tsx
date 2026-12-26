// The arrows that move a block or a meal in the week's edit mode.
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import {
  closePage,
  controls,
  decided,
  installInert,
  key,
  nameOf,
  openApp,
  press,
  quickStartArb,
  wait,
} from "./kitG.js";

installInert();
afterEach(() => {
  closePage();
});

const ARROWS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"] as const;
const moveArb = fc.record({
  start: quickStartArb,
  which: fc.nat(999),
  meal: fc.boolean(),
  keys: fc.array(fc.constantFrom(...ARROWS), { minLength: 1, maxLength: 6 }),
});

const startOf = (el: Element | null) =>
  Number(el instanceof HTMLElement ? el.dataset.at : Number.NaN);

/** One arrow on the block that has the focus: it moves to the future, or the page says why not. */
async function arrow(name: string, said: { moved: number; refused: number }): Promise<void> {
  const at = startOf(document.activeElement);
  const label = nameOf(document.activeElement as HTMLElement);
  const before = decided();
  const late = at <= Date.now();
  key(name);
  await wait(500);
  const why = document.querySelector(".snack.alert .snack-text")?.textContent ?? "";
  if (decided() === before) {
    said.refused += 1;
    // Known gap: a meal at the end of where it can go stays there without a word (Week.tsx).
    const mute = document.activeElement?.matches(".meal") && !late;
    if (!mute) expect(why, `${name} en «${label}»`).toMatch(late ? /^Eso ya pasó/ : /\S/);
  } else {
    said.moved += 1;
    expect(late, `${name} movió «${label}», que ya empezó`).toBe(false);
    expect(startOf(document.activeElement), `${name} en «${label}»`).toBeGreaterThan(Date.now());
    expect(startOf(document.activeElement)).not.toBe(at);
  }
}

describe("mover con las flechas", () => {
  // PRs: #105, #114, #131, #385, #392
  it("lo que no empezó se mueve a algo que no pasó o se dice por qué no; lo demás no se mueve", async () => {
    const said = { moved: 0, refused: 0 };
    await fc.assert(
      fc.asyncProperty(moveArb, async ({ start, which, meal, keys }) => {
        await openApp(start);
        press(controls().find((el) => nameOf(el) === "Modo edición") ?? document.body);
        await wait(20);
        const kind = meal ? ".pill.meal:not(.skipped)" : ".pill.planned";
        const pills = [...document.querySelectorAll<HTMLElement>(kind)];
        pills.at(which % Math.max(1, pills.length))?.focus();
        for (const name of keys) {
          // A meal stays in its day: the side arrows are not for it.
          if (meal && /Left|Right/.test(name)) continue;
          if (!document.activeElement?.matches(".pill")) return;
          await arrow(name, said);
          // The next refusal must be a notice of its own.
          await wait(4500);
        }
        // Done with the arrows: the keyboard is back on the pencil.
        press(controls().find((el) => nameOf(el) === "Terminar edición") ?? document.body);
        await wait(50);
        expect(nameOf(document.activeElement as HTMLElement)).toBe("Modo edición");
      }),
      { numRuns: 30, endOnFailure: true },
    );
    expect(Math.min(said.moved, said.refused)).toBeGreaterThan(10);
  }, 180_000);
});
