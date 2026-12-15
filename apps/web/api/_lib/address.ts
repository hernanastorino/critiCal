// Other ways to look up an event address that OpenStreetMap did not find as written.
// Calendars often put the venue before the street («Sala Camacuá Camacuá 575, 11000
// Montevideo Montevideo, Uruguay»), or the venue on a line of its own, and repeat the
// city. Each way is a guess: what it finds is offered as a suggestion, never used alone.

/** Guesses tried per address after the address itself (Nominatim allows one per second). */
export const MAX_FALLBACKS = 3;

const norm = (w: string) => w.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** A house number: digits, maybe with a letter («575», «1234B»). */
const isNumber = (w: string) => /^\d+[a-z]?$/i.test(w);

/** Without postcodes (bare numbers) and without a word said twice in a row. */
function tidy(part: string): string {
  const words = part.split(" ").filter((w) => w && !/^\d+$/.test(w));
  return words.filter((w, i) => i === 0 || norm(w) !== norm(words[i - 1] ?? "")).join(" ");
}

/** The first part with a house number after some words, and where that number is. */
function streetOf(parts: string[]): { at: number; words: string[]; n: number } | null {
  for (const [at, part] of parts.entries()) {
    const words = part.split(" ");
    const n = words.findLastIndex((w, i) => i > 0 && isNumber(w));
    if (n > 0) return { at, words, n };
  }
  return null;
}

/** Where the street could start: right after a word said twice, then dropping words one by one. */
function starts(before: string[]): number[] {
  const twice = before.findIndex((w, i) => i > 0 && norm(w) === norm(before[i - 1] ?? ""));
  const all = [0, ...before.slice(1).map((_, i) => i + 1)];
  return twice > 0 ? [twice, ...all.filter((s) => s !== twice)] : all;
}

/** Street guesses: the street without what comes before it, and the city without repeats. */
function streetGuesses(parts: string[], rest: string[]): string[] {
  const street = streetOf(parts);
  if (!street) return [];
  const before = street.words.slice(0, street.n);
  const number = street.words.at(street.n) ?? "";
  return starts(before).map((s) => [`${before.slice(s).join(" ")} ${number}`, ...rest].join(", "));
}

/** The parts after the street (or after the venue, with no street): the area it is in. */
function areaOf(parts: string[]): string[] {
  const street = streetOf(parts);
  const after = parts
    .slice(street ? street.at + 1 : 1)
    .map(tidy)
    .filter(Boolean);
  return after.filter((p, i) => i === 0 || norm(p) !== norm(after[i - 1] ?? ""));
}

/**
 * Other searches for an address, most precise first: the street and number without the
 * venue, then just the area (neighbourhood, city). Empty when there is nothing to drop.
 */
export function fallbackQueries(text: string): string[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const parts = lines
    .join(", ")
    .split(",")
    .map((p) => p.trim().replace(/\s+/g, " "))
    .filter(Boolean);
  const rest = areaOf(parts);
  const streets = streetGuesses(parts, rest);
  // A venue on a line of its own: the lines after it are the address.
  const below = lines.length > 1 ? [lines.slice(1).join(", ")] : [];
  const area = rest.length > 0 ? [rest.join(", ")] : [];
  const seen = new Set([norm(parts.join(", "))]);
  const unique = [...below, ...streets].filter((q) => {
    const k = norm(q);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const guesses = unique.slice(0, MAX_FALLBACKS - area.length);
  return [...guesses, ...area.filter((a) => !seen.has(norm(a)))];
}
