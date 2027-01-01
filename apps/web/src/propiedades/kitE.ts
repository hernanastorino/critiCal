// Generators shared by the property tests of forms, text, places and dragging.
import * as fc from "fast-check";
import { TIMEZONE } from "../demo.js";
import { zonedInstant } from "../engine.js";

export const NOW = zonedInstant(TIMEZONE, "2026-11-18", 12 * 60);

/** Instants across a few weeks, every weekday and hour. */
export const instantArb = fc
  .integer({ min: 0, max: 60 * 24 * 40 })
  .map((m) => zonedInstant(TIMEZONE, "2026-11-01", 0) + m * 180_000);

export const two = (n: number) => String(n).padStart(2, "0");

/** ASCII digits as their full-width twins (what a Japanese keyboard types). */
export const fullWidth = (s: string) =>
  s.replace(/\d/g, (d) => String.fromCodePoint(0xff10 + Number(d)));

/** Every way of writing the time of day `minutes` that the app says it reads. */
export function clockSpellings(minutes: number): string[] {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const full = [`${two(h)}:${two(m)}`, `${h}:${two(m)}`, `${h}:${m}`, ` ${h}:${two(m)} `];
  return m === 0 ? [...full, String(h), two(h), ` ${h} `] : full;
}

/** A spelling of a time of day, with the minutes it means. */
export const clockArb = (min = 0, max = 1439) =>
  fc
    .tuple(fc.integer({ min, max }), fc.nat(20))
    .map(([minutes, i]) => ({ minutes, text: clockSpellings(minutes).at(i % 4) ?? "" }));

/** Characters that draw nothing or turn the writing direction around. */
export const INVISIBLES = [
  0x00, 0x1b, 0x7f, 0x9f, 0xad, 0x34f, 0x61c, 0x115f, 0x17b4, 0x180e, 0x200b, 0x200c, 0x200f,
  0x2028, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2060, 0x2063, 0x2066, 0x2067, 0x2068, 0x2069,
  0x2800, 0x3164, 0xfeff, 0xffa0,
].map((c) => String.fromCodePoint(c));
export const BIDI = [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069].map(
  (c) => String.fromCodePoint(c),
);

/** Text made of letters, spaces and invisible characters, in any mix (blank ones included). */
export const messyTextArb = fc
  .array(
    fc.oneof(
      { weight: 3, arbitrary: fc.constantFrom("a", "B", "é", "ñ", "7", "-", "(", "🏠", " ") },
      { weight: 2, arbitrary: fc.constantFrom(...INVISIBLES, " ", "\t", "\u00a0") },
    ),
    { maxLength: 12 },
  )
  .map((c) => c.join(""));

/** Whether nothing of `s` can be seen: an oracle written apart from the app's lists. */
export const looksBlank = (s: string) =>
  Array.from(s).every((c) => INVISIBLES.includes(c) || /\s/.test(c));
