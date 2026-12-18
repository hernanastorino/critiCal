// Whether two texts are the same street address, written differently. Calendars send the
// full form a map gives («Bulevar General Artigas 1234, 11300 Montevideo, Uruguay») while
// a saved place has what was typed («Bvar. Artigas 1234»). Pure.

/** Abbreviations as their whole word, so «Gral.» and «General» are one. */
const LONG = new Map([
  ["gral", "general"],
  ["gra", "general"],
  ["dr", "doctor"],
  ["dra", "doctora"],
  ["ing", "ingeniero"],
  ["pte", "presidente"],
  ["pres", "presidente"],
  ["sta", "santa"],
  ["sto", "santo"],
  ["sn", "san"],
  ["cno", "camino"],
  ["mtro", "maestro"],
  ["prof", "profesor"],
  ["cnel", "coronel"],
  ["tte", "teniente"],
  ["mons", "monsenor"],
]);

/** Kinds of street and connecting words: they say nothing about which street. */
const FILLER = new Set([
  "calle",
  "c",
  "avenida",
  "av",
  "avda",
  "ave",
  "bulevar",
  "boulevard",
  "bvar",
  "bv",
  "bvr",
  "blvd",
  "de",
  "del",
  "la",
  "el",
  "los",
  "las",
  "y",
  "n",
  "nro",
  "numero",
  "no",
  // The city and country a map adds and a typed address leaves out.
  "montevideo",
  "uruguay",
  "uy",
  "departamento",
  "dpto",
]);

/** Words after which comes an apartment or office, not the street: both are dropped. */
const UNIT = new Set(["apto", "apartamento", "ap", "apt", "piso", "oficina", "of", "esc"]);

const isNumber = (w: string) => /^\d+[a-z]?$/.test(w);

/** Texts already split: the plan asks about the same few addresses over and over. */
const cache = new Map<string, string[]>();
const CACHE_MAX = 2000;

/** The words that tell the street apart: accents, case, filler, postcode and unit aside. */
export function addressWords(text: string): string[] {
  const hit = cache.get(text);
  if (hit) return hit;
  const words = split(text);
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(text, words);
  return words;
}

/** Not a postcode (11300), a filler word or an initial («Luis A. de Herrera»). */
const telling = (w: string) => !/^\d{5}$/.test(w) && !FILLER.has(w) && w.length > 1;

function split(text: string): string[] {
  const raw = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  const out: string[] = [];
  // The word after «apto», «piso»… is the unit's, not the street's.
  let unit = false;
  for (const w of raw) {
    if (unit) unit = false;
    else if (UNIT.has(w)) unit = true;
    else if (telling(w)) out.push(LONG.get(w) ?? w);
  }
  return out;
}

/** At most one letter added, dropped or changed (for words long enough to bear a typo). */
function nearly(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 6 || Math.abs(a.length - b.length) > 1) return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  let k = 0;
  while (k < short.length && short.charAt(k) === long.charAt(k)) k++;
  // The same length: one letter changed there. One more: one letter added there.
  const same = short.length === long.length;
  return short.slice(same ? k + 1 : k) === long.slice(k + 1);
}

/** Every word of `few` is among `many` (numbers exactly, long words maybe with a typo). */
const within = (few: string[], many: string[]) =>
  few.every((w) => many.some((m) => (isNumber(w) ? m === w : nearly(w, m))));

/**
 * Whether two texts name the same address: the shorter one's street and house number are
 * all in the longer one (a venue name or a neighbourhood more is fine), or, without a
 * number, both say exactly the same once tidied.
 */
export function sameAddress(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const x = addressWords(a);
  const y = addressWords(b);
  if (x.join(" ") === y.join(" ")) return x.some((w) => w.length > 2);
  const [few, many] = x.length <= y.length ? [x, y] : [y, x];
  const numbers = few.filter(isNumber);
  const words = few.filter((w) => !isNumber(w));
  // A number alone or a street alone could be anywhere.
  if (numbers.length === 0 || !words.some((w) => w.length > 2)) return false;
  return within(few, many);
}

const EARTH_M = 6_371_000;

/** Metres between two points (haversine). */
export function metres(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.sqrt(h));
}

/** A map pin this close to a saved place's coordinates is that place: the same door. */
export const SAME_PLACE_METRES = 60;
