// Dates, times and choices as an assistant writes them, read with the app's own rules.
import { AgentError, type Args, given, shown } from "./agent.js";
import { type MinuteRange, type StartAfter, zonedInstant } from "./engine.js";
import { minutesToHhmm, parseClock } from "./format.js";
import { dateError } from "./limits.js";
import type { AppData } from "./model.js";

/** Indexed by weekday, 0 = Sunday, as the settings are. */
export const DAYS = [
  "domingo",
  "lunes",
  "martes",
  "miercoles",
  "jueves",
  "viernes",
  "sabado",
] as const;

const plain = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

/** One of `options`, by its exact word. */
export function oneOf<T extends string>(v: unknown, key: string, options: readonly T[]): T {
  const found = options.find((o) => o === v);
  if (found) return found;
  throw new AgentError(`«${key}» es uno de: ${options.join(", ")}.`);
}

export function weekday(v: unknown, key = "dia"): number {
  const i = typeof v === "string" ? (DAYS as readonly string[]).indexOf(plain(v)) : -1;
  if (i < 0) throw new AgentError(`«${key}» es uno de: ${DAYS.join(", ")}.`);
  return i;
}

export function clock(v: unknown, key: string): number {
  const m = typeof v === "string" ? parseClock(v) : null;
  if (m === null) throw new AgentError(`«${key}» va como HH:MM.`);
  return m;
}

export function dateOf(v: unknown, key: string, now: number): string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v))
    throw new AgentError(`«${key}» va como AAAA-MM-DD.`);
  const wrong = dateError(v, now);
  if (wrong) throw new AgentError(wrong);
  return v;
}

/** «AAAA-MM-DD HH:MM» in the person's time zone. */
export function instantOf(data: AppData, v: unknown, key: string, now: number): number {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}:\d{2})$/.exec(typeof v === "string" ? v.trim() : "");
  if (!m) throw new AgentError(`«${key}» va como AAAA-MM-DD HH:MM.`);
  return zonedInstant(data.settings.timezone, dateOf(m[1], key, now), clock(m[2], key));
}

export function yes(v: unknown, key: string): boolean {
  if (typeof v !== "boolean") throw new AgentError(`«${key}» es true o false.`);
  return v;
}

/** A range of a day: an empty side is the start or the end of the day. */
export function rangeOf(args: Args, key: string): MinuteRange {
  const start = given(args.desde) ? clock(args.desde, "desde") : 0;
  const end = given(args.hasta) && args.hasta !== "24:00" ? clock(args.hasta, "hasta") : 1440;
  if (start >= end) throw new AgentError(`En «${key}», «desde» tiene que ser antes de «hasta».`);
  return { start, end };
}

export const rangeText = (r: MinuteRange) => ({
  desde: minutesToHhmm(r.start),
  hasta: r.end === 1440 ? "24:00" : minutesToHhmm(r.end),
});

/** «Puedo empezar»: a date, days before the deadline, «ya», or «como la materia» (no rule). */
export function startOf(v: unknown, now: number): StartAfter | undefined {
  if (v === "ya") return { now: true };
  if (v === "sin_regla") return undefined;
  const days = typeof v === "string" ? /^(\d{1,3}) dias antes$/.exec(plain(v)) : null;
  if (days && Number(days[1]) <= 365) return { daysBefore: Number(days[1]) };
  if (typeof v === "string" && /^\d{4}-/.test(v)) return { date: dateOf(v, "empezar", now) };
  throw new AgentError(
    `«empezar» es una fecha AAAA-MM-DD, «N dias antes», «ya» o «sin_regla»; llegó «${shown(v)}».`,
  );
}

export function startText(s: StartAfter | undefined): string | null {
  if (!s) return null;
  if ("date" in s) return s.date;
  return "now" in s ? "ya" : `${String(s.daysBefore)} dias antes`;
}

/** What `read` says of an argument, or nothing when the assistant did not send it. */
export const when = <T>(v: unknown, read: () => T): T | undefined =>
  given(v) ? read() : undefined;

/** Only what was said: what is undefined does not touch what there was. */
export const said = <T extends object>(o: T): Partial<T> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
