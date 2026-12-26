// Which materias belong to the current cuatrimestre (SPEC §18, «Materias anteriores»).
// Pure; shared by the app and the server. A materia with nothing ahead (no class in the
// class calendars, no entrega or parcial from this week on) moves to «Anteriores» by itself:
// it leaves the lists and its weekly study stops being planned. Nothing is deleted, and a new
// class or evaluation of it (a recursada, a February exam) brings it back on its own.

import { eventRole, normalize } from "./calendars.js";
import { standingAnswers } from "./checkInLog.js";
import type { Activity } from "./engine.js";
import { addDays, localParts, zonedInstant } from "./engine.js";
import type { AppData, AppTask, SubjectChoice } from "./model.js";
import { hasClasses, isNoSubject, subjectFor } from "./subjects.js";

/** Without a cuatrimestre saved, a weekly study counts if the materia was used this many days back. */
export const RECENT_DAYS = 28;
/** Without a cuatrimestre saved, a choice made by hand holds this long. */
export const CHOICE_DAYS = 183;

/** What the rule looks at: materias and the activities from before materias and rutinas were told apart. */
export const isTermSubject = (a: Activity) => a.kind !== "rutina" && !isNoSubject(a);

/** The choice made by hand about a materia, while it still holds (until its date, inclusive). */
export function choiceOf(data: AppData, id: string, today: string): SubjectChoice | undefined {
  return data.subjectChoices?.find((c) => c.id === id && c.until >= today);
}

/**
 * Until when a choice made today holds: the end of the cuatrimestre saved in «Inicio de
 * cuatrimestre» if it has not ended, else half a year. Then the automatic rule rules again.
 */
export function choiceUntil(data: AppData, now: number): string {
  const today = localParts(data.settings.timezone, now).date;
  const end = data.preferences?.semester?.end;
  return end && end >= today ? end : addDays(today, CHOICE_DAYS);
}

/** The classes of each materia: the last one it has (`-Infinity`: never had one). */
function lastClassOf(data: AppData): Map<string, number> {
  const last = new Map<string, number>();
  if (!hasClasses(data)) return last;
  // Classes repeat every week: each title is matched once.
  const owner = new Map<string, string | undefined>();
  for (const e of data.events) {
    if (eventRole(data, e) !== "clases") continue;
    const key = normalize(e.title);
    if (!owner.has(key)) owner.set(key, subjectFor(data, e.title)?.id);
    const id = owner.get(key);
    if (id) last.set(id, Math.max(last.get(id) ?? Number.NEGATIVE_INFINITY, e.end));
  }
  return last;
}

/**
 * Why a materia is of this cuatrimestre; `null`: it is not (it goes to «Anteriores»).
 * - `kept`: put back by hand (the choice holds until the end of the cuatrimestre).
 * - `classes`: a class of it in the class calendars is still ahead.
 * - `tasks`: an entrega or parcial of it is due this week or later.
 * - `new`: nothing of it yet (no class, no record, nothing done or due before).
 * - `study`: its weekly study, while the cuatrimestre lasts, if the materia was used in it
 *   (a record, a class or an evaluation since the cuatrimestre began; without one saved,
 *   in the last 4 weeks). A materia of the cuatrimestre before is not, even if its weekly
 *   study was never turned off.
 */
export type CurrentReason = "kept" | "classes" | "tasks" | "new" | "study";

/** The moments the rule compares with, worked out once for all the materias. */
interface TermFrame {
  now: number;
  today: string;
  /** Monday of this week: an evaluation due since then still shows in the silos. */
  since: number;
  /** When the cuatrimestre began (without one saved, 4 weeks back). */
  termStart: number;
  /** The saved cuatrimestre has not ended (or none is saved). */
  termOn: boolean;
  lastClass: Map<string, number>;
  /** The last record of each task (not counting the ones taken back). */
  records: Map<string, number>;
}

function frameOf(data: AppData, now: number): TermFrame {
  const tz = data.settings.timezone;
  const { date: today, weekday } = localParts(tz, now);
  const semester = data.preferences?.semester;
  const records = new Map<string, number>();
  for (const c of standingAnswers(data.checkIns)) {
    records.set(c.taskId, Math.max(records.get(c.taskId) ?? 0, c.createdAt));
  }
  return {
    now,
    today,
    // planning.ts's weekStart; not imported, planning imports this file.
    since: zonedInstant(tz, addDays(today, -((weekday + 6) % 7)), 0),
    // Saved for a cuatrimestre that has not begun yet, nothing of the one before counts either.
    termStart: semester ? zonedInstant(tz, semester.start, 0) : now - RECENT_DAYS * 86_400_000,
    termOn: !semester || today <= semester.end,
    lastClass: lastClassOf(data),
    records,
  };
}

/** Nothing of it yet: no class, no record, nothing done, dropped or due before this week. */
function isNew(tasks: AppTask[], last: number | undefined, lastRecord: number, since: number) {
  if (last !== undefined || lastRecord > 0) return false;
  return tasks.every(
    (t) => t.status === "active" && (t.kind !== "deliverable" || (t.deadline ?? 0) >= since),
  );
}

/** Its weekly study counts: the cuatrimestre goes on and the materia was used in it. */
function studied(tasks: AppTask[], last: number | undefined, lastRecord: number, f: TermFrame) {
  if (!f.termOn || !tasks.some((t) => t.kind === "habit" && t.status === "active")) return false;
  const used = [
    lastRecord,
    last ?? 0,
    ...tasks.map((t) => (t.kind === "deliverable" ? (t.deadline ?? 0) : 0)),
  ];
  return used.some((at) => at >= f.termStart);
}

/** Why one materia is of this cuatrimestre, or `null`. */
function reasonOf(data: AppData, a: Activity, f: TermFrame): CurrentReason | null {
  const choice = choiceOf(data, a.id, f.today);
  if (choice) return choice.shown ? "kept" : null;
  const tasks = data.tasks.filter((t) => t.activityId === a.id);
  const last = f.lastClass.get(a.id);
  if (last !== undefined && last > f.now) return "classes";
  const due = (t: AppTask) =>
    t.kind === "deliverable" && t.status === "active" && (t.deadline ?? 0) >= f.since;
  if (tasks.some(due)) return "tasks";
  const lastRecord = Math.max(0, ...tasks.map((t) => f.records.get(t.id) ?? 0));
  if (isNew(tasks, last, lastRecord, f.since)) return "new";
  return studied(tasks, last, lastRecord, f) ? "study" : null;
}

function reasonsOf(data: AppData, now: number): Map<string, CurrentReason | null> {
  const f = frameOf(data, now);
  return new Map(data.activities.filter(isTermSubject).map((a) => [a.id, reasonOf(data, a, f)]));
}

const cache = new WeakMap<AppData, { now: number; reasons: Map<string, CurrentReason | null> }>();

/** The reason of each materia (cached per data for a minute: classes end by the minute at most). */
function reasons(data: AppData, now: number) {
  const hit = cache.get(data);
  if (hit && Math.abs(hit.now - now) < 60_000) return hit.reasons;
  const fresh = reasonsOf(data, now);
  cache.set(data, { now, reasons: fresh });
  return fresh;
}

/** Why the activity is of this cuatrimestre, `null` if it is an «Anterior», `undefined` if the rule does not apply (rutinas). */
export const currentReason = (data: AppData, id: string, now: number) => reasons(data, now).get(id);

/** Ids of the materias in «Anteriores». */
export function pastSubjectIds(data: AppData, now: number): Set<string> {
  return new Set([...reasons(data, now)].filter(([, r]) => r === null).map(([id]) => id));
}

export const isPastSubject = (data: AppData, id: string, now: number) =>
  reasons(data, now).get(id) === null;

/** Whether the materia is in «Anteriores» because it was put there by hand (and the choice still holds). */
export const hiddenByHand = (data: AppData, id: string, now: number) =>
  choiceOf(data, id, localParts(data.settings.timezone, now).date)?.shown === false;

/** The activities without the materias in «Anteriores» (rutinas and the rest stay). */
export function withoutPast<T extends Activity>(data: AppData, list: T[], now: number): T[] {
  const past = pastSubjectIds(data, now);
  return past.size === 0 ? list : list.filter((a) => !past.has(a.id));
}

/** The data with one choice made by hand about a materia (the old one for it goes). */
export function choose(data: AppData, id: string, shown: boolean, now: number): AppData {
  const kept = (data.subjectChoices ?? []).filter((c) => c.id !== id);
  return {
    ...data,
    subjectChoices: [...kept, { id, shown, until: choiceUntil(data, now) }],
  };
}
