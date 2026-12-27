import { stateOf } from "./data.js";
import type { AppData } from "./model.js";

/** The most bytes the database takes for the state of the account (`size_limits`). */
export const STATE_BYTES_MAX = 1_048_576;

const utf8 = new TextEncoder();
/** What padding to 4 bytes may add before a number or a nested value. */
const PAD = 3;

/** At most what a number takes: its headers and two bytes for every four digits. */
const numberBytes = (n: number) => PAD + 8 + 2 * (Math.ceil(String(n).length / 4) + 1);

/**
 * At most the bytes the database's binary JSON (jsonb) takes for `v`: every entry has 4 bytes
 * besides its own, so lists of small numbers weigh more there than as text.
 */
export function jsonbBytes(v: unknown): number {
  if (typeof v === "string") return utf8.encode(v).length;
  if (typeof v === "number") return numberBytes(v);
  if (Array.isArray(v)) return v.reduce<number>((sum, x) => sum + 4 + jsonbBytes(x), PAD + 4);
  if (typeof v !== "object" || v === null) return 0;
  return Object.entries(v)
    .filter(([, x]) => x !== undefined)
    .reduce((sum, [k, x]) => sum + 8 + utf8.encode(k).length + jsonbBytes(x), PAD + 4);
}

/** Whether the database takes what the account keeps in one row (proposals, pins, choices…). */
export const stateFits = (d: AppData) => 4 + jsonbBytes(stateOf(d)) <= STATE_BYTES_MAX;
