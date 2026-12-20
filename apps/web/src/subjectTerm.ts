// Which materias belong to the current cuatrimestre (SPEC §18, «Materias anteriores»).
// Pure; shared by the app and the server. A materia with nothing ahead (no class in the
// class calendars, no entrega or parcial from this week on) moves to «Anteriores» by itself:
// it leaves the lists and its weekly study stops being planned. Nothing is deleted, and a new
// class or evaluation of it (a recursada, a February exam) brings it back on its own.
import { eventRole, normalize } from "./calendars.js";
import type { Activity } from "./engine.js";
import { addDays, localParts, zonedInstant } from "./engine.js";
import type { AppData, SubjectChoice } from "./model.js";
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

function reasonsOf(data: AppData, now: number): Map<string, CurrentReason | null> {
  const tz = data.settings.timezone;
  const { date: today, weekday } = localParts(tz, now);
  // Monday of this week (planning.ts's weekStart; not imported, planning imports this file).
  const since = zonedInstant(tz, addDays(today, -((weekday + 6) % 7)), 0);
  const semester = data.preferences?.semester;
  // Saved for a cuatrimestre that has not begun yet, nothing of the one before counts either.
  const termStart = semester ? zonedInstant(tz, semester.start, 0) : now - RECENT_DAYS * 86_400_000;
  const termOn = !semester || today <= semester.end;
  const lastClass = lastClassOf(data);
  const records = new Map<string, number>();
  for (const c of data.checkIns) {
    if (c.status === "retired") continue;
    records.set(c.taskId, Math.max(records.get(c.taskId) ?? 0, c.createdAt));
  }
  const out = new Map<string, CurrentReason | null>();
  for (const a of data.activities.filter(isTermSubject)) {
    const choice = choiceOf(data, a.id, today);
    if (choice) {
      out.set(a.id, choice.shown ? "kept" : null);
      continue;
    }
    const tasks = data.tasks.filter((t) => t.activityId === a.id);
    const deliverables = tasks.filter((t) => t.kind === "deliverable");
    const lastRecord = Math.max(0, ...tasks.map((t) => records.get(t.id) ?? 0));
    const last = lastClass.get(a.id);
    let reason: CurrentReason | null = null;
    if (last !== undefined && last > now) reason = "classes";
    else if (deliverables.some((t) => t.status === "active" && (t.deadline ?? 0) >= since))
      reason = "tasks";
    else if (
      last === undefined &&
      lastRecord === 0 &&
      tasks.every((t) => t.status === "active") &&
      deliverables.every((t) => (t.deadline ?? 0) >= since)
    )
      reason = "new";
    else if (
      termOn &&
      tasks.some((t) => t.kind === "habit" && t.status === "active") &&
      (lastRecord >= termStart ||
        (last !== undefined && last >= termStart) ||
        deliverables.some((t) => (t.deadline ?? 0) >= termStart))
    )
      reason = "study";
    out.set(a.id, reason);
  }
  return out;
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
