import { isBlank, stripInvisible } from "../limits.js";
import type { Place } from "../model.js";

/** A place whose name is only invisible characters (seeded data) still shows as a row. */
export const label = (name: string) => (isBlank(name) ? "Sin nombre" : name);

/** Looks like a map address: letters, a door number and at least two words. */
const looksLikeAddress = (text: string) =>
  /\p{L}/u.test(text) && /\d/.test(text) && text.split(" ").length >= 2;

/**
 * The street address, one line: `address`, else the longest alias that looks like one (the
 * location Google Calendar gave an event). Never the other aliases or event names.
 */
export const placeAddress = (p: Place): string | undefined => {
  const clean = (t: string) => stripInvisible(t).replace(/\s+/g, " ").trim();
  const own = clean(p.address ?? "");
  if (own) return own;
  const found = p.aliases.map(clean).filter(looksLikeAddress);
  return found.sort((x, y) => y.length - x.length).at(0);
};

/** A label-sized piece of a long address or title (a 3000-character one is still read whole). */
export const short = (s: string, max = 40) => (s.length > max ? `${s.slice(0, max)}…` : s);

/** After saving a place the keyboard goes to its row, or to «Agregar lugar». */
export const refocusPlace = (id: string) =>
  requestAnimationFrame(() =>
    (document.getElementById(`place-${id}`) ?? document.getElementById("add-place"))?.focus(),
  );

/** After a row goes away, the keyboard stays nearby: on the section heading. */
export const refocus = (id: string) =>
  requestAnimationFrame(() =>
    (
      document.getElementById(id) ??
      document.getElementById("spots") ??
      document.getElementById("kept-travel") ??
      // The last row went: the top of Lugares is always there.
      document.getElementById("places-intro")
    )?.focus(),
  );
