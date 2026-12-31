import { ALIASES_FIELD_MAX, ALIASES_MAX, BACKUP_TEXT_MAX, stripInvisible } from "./limits.js";

export type Rec = Record<string, unknown>;

export type Ok = (v: unknown, x?: Rec) => boolean;

/** `[key, valid, what is wrong when it is not]` */
export type Test = [key: string, ok: Ok, ...say: string[]];

export type Rule = [key: string, ok: Ok, say: string];

export type Check = (d: Rec) => string | null;

export const isRec = (x: unknown): x is Rec => !!x && typeof x === "object" && !Array.isArray(x);

export const list = (x: unknown): Rec[] => (Array.isArray(x) ? x.filter(isRec) : []);

export const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export const int =
  (lo: number, hi: number): Ok =>
  (v) =>
    Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

export const opt =
  (ok: Ok): Ok =>
  (v, x) =>
    v === undefined || ok(v, x);

export const oneOf =
  (...xs: string[]): Ok =>
  (v) =>
    xs.includes(v as string);

export const str: Ok = (v) => typeof v === "string" && v.length > 0;

export const text: Ok = (v) => typeof v === "string";

export const bool: Ok = (v) => typeof v === "boolean";

/** A name or title: something to read, not longer than a backup takes. */
export const name: Ok = (v) =>
  typeof v === "string" && v.trim() !== "" && v.length <= BACKUP_TEXT_MAX;

/** An instant the database's timestamps hold (years 1900 to 9999). */
export const instant: Ok = (v) =>
  num(v) && v >= Date.UTC(1900, 0, 1) && v <= Date.UTC(9999, 11, 31);

/** Text that may be empty but not longer than `max` characters. */
export const upTo =
  (max: number): Ok =>
  (v) =>
    typeof v === "string" && v.length <= max;

/** A list of aliases the database holds: so many, and so long all together. */
export const aliasesFit: Ok = (v) =>
  Array.isArray(v) && v.length <= ALIASES_MAX && v.join(",").length <= ALIASES_FIELD_MAX;

export const TOO_MANY_ALIASES = `tiene más de ${ALIASES_MAX} alias, o alias que suman más de ${ALIASES_FIELD_MAX} caracteres`;

export const strings: Ok = (v) => Array.isArray(v) && v.every((s) => typeof s === "string");

export const shortStrings: Ok = (v) =>
  Array.isArray(v) && v.every((s) => typeof s === "string" && s.length <= BACKUP_TEXT_MAX);

export const MEALS = ["desayuno", "almuerzo", "merienda", "cena"];

export const STATUSES = ["done", "missed", "partial", "retired"];

export function broken(who: string, x: Rec, rules: Rule[]): string | null {
  const bad = rules.find(([key, ok]) => !ok(Reflect.get(x, key), x));
  return bad ? `${who} ${bad[2]}.` : null;
}

export function firstBroken(xs: Rec[], who: (x: Rec) => string, rules: Rule[]): string | null {
  for (const x of xs) {
    const found = broken(who(x), x, rules);
    if (found) return found;
  }
  return null;
}

export const called = (x: Rec, key: string, fallback: string) => {
  const v = Reflect.get(x, key);
  // What is quoted never carries direction-changing or invisible characters.
  const shown = typeof v === "string" ? stripInvisible(v.slice(0, 120)).slice(0, 40) : "";
  return shown ? `«${shown}»` : fallback;
};

export const arrayOf =
  (ok: Ok): Ok =>
  (v, x) =>
    Array.isArray(v) && v.every((e) => ok(e, x));

export const recordOf =
  (ok: Ok): Ok =>
  (v, x) =>
    isRec(v) && Object.values(v).every((e) => ok(e, x));

export const allOf = (x: Rec, tests: Test[]) =>
  tests.every(([key, ok]) => ok(Reflect.get(x, key), x));

export const shape =
  (tests: Test[]): Ok =>
  (v) =>
    isRec(v) && allOf(v, tests);

export const listOf = (tests: Test[]): Ok => arrayOf(shape(tests));

export const dupes = (xs: unknown[]) => new Set(xs).size !== xs.length;
