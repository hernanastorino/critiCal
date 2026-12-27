// Materias, rutinas and the class schedule. Pure; shared by the app and the server.
import { eventRole, normalize, roleOf, subjectOf } from "./calendars.js";
import type { Activity } from "./engine.js";
import { NAME_MAX, stripInvisible } from "./limits.js";
import type { AppData, AppEvent, AppTask, RoutineSplit } from "./model.js";
import { nextColor, stableId } from "./model.js";

/** Name of the activity evaluations wait in until the user says whose they are. */
export const NO_SUBJECT = "Sin materia";
/** Seed of its id, so the app and the server create the same one. */
export const NO_SUBJECT_SEED = "activity:sin-materia";

const nameKey = (name: string) => stripInvisible(name).replace(/\s+/g, " ").toLowerCase();

/**
 * Two names are the same ignoring case, any run of spaces and the characters that are saved
 * as one (`stripInvisible`): «Cálculo   II» is «cálculo ii».
 */
export const sameName = (a: string, b: string) => nameKey(a) === nameKey(b);

export const isMateria = (a: Activity) => a.kind === "materia";
export const isNoSubject = (a: Activity) => !a.kind && a.name === NO_SUBJECT;

/** The user has a class schedule: materias come from it, not from evaluations' names. */
export const hasClasses = (data: AppData) =>
  (data.calendars ?? []).some((c) => roleOf(c) === "clases");

/** Normalized names a materia answers to: its own and its aliases. */
const namesOf = (a: Activity) =>
  [a.name, ...(a.aliases ?? [])].map(normalize).filter((n) => n.length > 0);

/**
 * The materia an event or evaluation title belongs to: one whose name or alias appears
 * in it as whole words, or equals what is left after dropping "Parcial 2 de…" and the
 * like ("P2 ADD" → "p add" contains "add"). The longest match wins.
 */
export function subjectFor(data: AppData, title: string): Activity | undefined {
  const text = ` ${normalize(title)} `;
  const rest = ` ${subjectOf(title)} `;
  let best: { a: Activity; length: number } | undefined;
  for (const a of data.activities.filter(isMateria)) {
    for (const n of namesOf(a)) {
      if ((text.includes(` ${n} `) || rest.includes(` ${n} `)) && (!best || n.length > best.length))
        best = { a, length: n.length };
    }
  }
  return best?.a;
}

/**
 * Titles in the class calendars that are not a known materia yet nor marked as just an
 * event: the inbox asks about each once (all of them at the start of a semester).
 */
export function newClassTitles(data: AppData): { key: string; title: string; event: AppEvent }[] {
  if (!hasClasses(data)) return [];
  const skip = new Set(data.notSubjects ?? []);
  const seen = new Map<string, AppEvent>();
  for (const e of data.events) {
    if (eventRole(data, e) !== "clases") continue;
    const key = normalize(e.title);
    if (!key || skip.has(key) || seen.has(key) || subjectFor(data, e.title)) continue;
    seen.set(key, e);
  }
  return [...seen.entries()].map(([key, event]) => ({ key, title: event.title, event }));
}

/** Activities from before materias and rutinas were told apart: the inbox sorts them. */
export function unsortedActivities(data: AppData): Activity[] {
  if (!hasClasses(data)) return [];
  return data.activities.filter((a) => !a.kind && !isNoSubject(a));
}

/**
 * What can hold exams and weekly study: the materias once there is a class schedule;
 * before that, every activity but routines and "Sin materia".
 */
export function subjectsOf(data: AppData): Activity[] {
  return hasClasses(data)
    ? data.activities.filter(isMateria)
    : data.activities.filter((a) => a.kind !== "rutina" && !isNoSubject(a));
}

/** Evaluations waiting to be told which materia they belong to. */
export function unassignedTasks(data: AppData) {
  const waiting = data.activities.find(isNoSubject);
  if (!waiting) return [];
  return data.tasks.filter((t) => t.activityId === waiting.id && t.status === "active");
}

/** Short forms of kinds of evaluation that titles use: "P2", "Pres", "Preentrega"… */
const CODES = /^(p|tp|ob|lab)\d*$|^(pres|prac|practico|practica|preentrega|pre|eval|evaluacion)$/;

/** What an evaluation's title calls its materia ("P2 ADD" → "add"), to learn as an alias. */
export const aliasFrom = (title: string) =>
  subjectOf(title)
    .split(" ")
    .filter((w) => w && !CODES.test(w))
    .join(" ");

/** Times a week and minutes a session that a routine can be planned with. */
export const validRoutine = (times: number, minutes: number) =>
  Number.isFinite(times) &&
  Number.isFinite(minutes) &&
  Math.round(times) >= 1 &&
  Math.round(times) <= 14 &&
  Math.round(minutes) >= 1 &&
  // At most 6 h a time and 40 h a week: 14 × 999 min could never be planned.
  Math.round(minutes) <= 360 &&
  Math.round(times) * Math.round(minutes) <= 40 * 60;

/**
 * A habit as Rutinas allows it: up to 14 sessions a week, 6 h a time and 40 h a week. The weekly
 * study of a materia may be bigger (up to 168 sessions): when the materia becomes a routine its
 * habit is fitted to those limits, so the backup it goes into can be imported back.
 */
export function fitRoutine(t: AppTask): AppTask {
  const { sessionsPerWeek: times, sessionMinutes: minutes } = t;
  if (t.kind !== "habit" || times === undefined || minutes === undefined) return t;
  if (validRoutine(times, minutes)) return t;
  const fitTimes = Math.max(1, Math.min(14, Math.round(times)));
  const fitMinutes = Math.max(1, Math.min(360, Math.round(minutes), Math.floor(2400 / fitTimes)));
  return {
    ...t,
    sessionsPerWeek: fitTimes,
    sessionMinutes: fitMinutes,
    minMinutes: Math.min(t.minMinutes, fitTimes * fitMinutes),
  };
}

/** Title of a materia's weekly study silo (Inicio de cuatrimestre uses it too). */
export const studyTitle = (a: Activity) => `Estudio ${a.name}`;

/** A materia's weekly study: its active habit marked as such, never another habit. */
export const studyOf = (data: AppData, a: Activity): AppTask | undefined =>
  data.tasks.find(
    (t) => t.activityId === a.id && t.kind === "habit" && t.status === "active" && t.study,
  );

/**
 * Marks the weekly study of materias saved before the mark existed (a backup): the
 * active habit titled «Estudio <materia>», if the materia has no marked one yet. Same
 * rule as the database migration.
 */
export function markLegacyStudy(data: AppData): AppData {
  let changed = false;
  // One per materia: those already marked, then each one marked here.
  const marked = new Set(data.tasks.filter((t) => t.study).map((t) => t.activityId));
  const tasks = data.tasks.map((t) => {
    const a = data.activities.find((x) => x.id === t.activityId);
    if (!a || t.study || t.kind !== "habit" || t.status !== "active" || t.title !== studyTitle(a))
      return t;
    if (marked.has(a.id)) return t;
    marked.add(a.id);
    changed = true;
    return { ...t, study: true };
  });
  return changed ? { ...data, tasks } : data;
}

/**
 * A habit made from «Nueva › Hábito semanal» before it was a routine got its own activity with
 * no kind (it showed in Materias, with study fields). A habit is a routine: such an activity
 * is read as one, with the limits a routine of those minutes gets (`saveRoutine`). Only an
 * activity with nothing but one active habit of its own, never a weekly study nor an entrega.
 * Derived on every load: nothing is rewritten in the database.
 */
export function habitsAsRoutines(data: AppData): AppData {
  let changed = false;
  const activities = data.activities.map((a) => {
    if (a.kind || a.academic || isNoSubject(a)) return a;
    const own = data.tasks.filter((t) => t.activityId === a.id);
    const habit = own.find((t) => t.kind === "habit" && t.status === "active");
    if (!habit?.sessionMinutes || own.some((t) => t.kind !== "habit" || t.study)) return a;
    changed = true;
    return {
      ...a,
      kind: "rutina" as const,
      maxSessionMinutes: Math.max(habit.sessionMinutes, 30),
      minBlockMinutes: Math.min(habit.sessionMinutes, 60),
    };
  });
  if (!changed) return data;
  const routine = new Set(activities.filter((a) => a.kind === "rutina").map((a) => a.id));
  return {
    ...data,
    activities,
    tasks: data.tasks.map((t) => (routine.has(t.activityId) ? fitRoutine(t) : t)),
  };
}

/** A materia's weekly study (its marked habit, or one still titled «Estudio <materia>»): it stays with the materia. */
const isStudyOf = (t: AppTask, a: Activity) => !!t.study || t.title === studyTitle(a);

/**
 * What a routine may still hang from, from before rutinas stood on their own: a materia or,
 * without a class schedule, an activity of no kind with entregas or study (the materias
 * then). Never «Sin materia»,
 * nor an activity the Bandeja still asks about (with classes, «Ordenar tus actividades» says
 * first whether it is a materia or a rutina).
 */
function holdsRoutines(data: AppData, a: Activity): boolean {
  if (a.kind === "materia") return true;
  if (a.kind !== undefined || hasClasses(data) || isNoSubject(a)) return false;
  // One of no kind with nothing but habits (a gym from before rutinas) is a rutina already
  // (`habitsAsRoutines`), not a materia: it is left as it is.
  const own = data.tasks.filter((t) => t.activityId === a.id);
  return a.academic || own.some((t) => t.kind !== "habit" || t.study);
}

/** Weekly habits that are not a materia's study but hang from one: rutinas waiting to stand alone. */
export function boundRoutines(data: AppData): { task: AppTask; from: Activity }[] {
  const holders = new Map(
    data.activities.filter((a) => holdsRoutines(data, a)).map((a) => [a.id, a]),
  );
  const bound: { task: AppTask; from: Activity }[] = [];
  for (const task of data.tasks) {
    const from = holders.get(task.activityId);
    if (from && task.kind === "habit" && task.status === "active" && !isStudyOf(task, from))
      bound.push({ task, from });
  }
  return bound;
}

/** Id of the rutina a habit of a materia becomes: the same on every device and on the server. */
export const splitRoutineId = (taskId: string, owner?: string) =>
  stableId(owner ? `${owner}:rutina-de:${taskId}` : `rutina-de:${taskId}`);

/**
 * Rutinas stand on their own (SPEC §18, «Rutinas aparte»): a weekly habit that hung from a
 * materia becomes a rutina of its own, with the name it had, its sessions and its history
 * (the same silo: records, blocks and pins stay). The materia stays as it was, with the rest
 * of it, and the Bandeja asks once whether it can go (`routineSplits`). Run on every refresh,
 * by the app and the server: what is split once is not split again, and the ids are stable.
 * Answers about a rutina or a materia gone since are dropped. Same data if nothing changes.
 */
export function splitRoutines(data: AppData, owner?: string): AppData {
  const bound = boundRoutines(data);
  const has = new Set(data.activities.map((a) => a.id));
  const asked = data.routineSplits;
  const live = asked?.filter((s) => has.has(s.routine) && has.has(s.from)) ?? [];
  if (bound.length === 0) {
    if (!asked || live.length === asked.length) return data;
    return { ...data, routineSplits: live.length > 0 ? live : undefined };
  }
  let activities = data.activities;
  const splits: RoutineSplit[] = [...live];
  const moved = new Map<string, string>();
  for (const { task, from } of bound) {
    const id = splitRoutineId(task.id, owner);
    if (!activities.some((a) => a.id === id))
      activities = [...activities, routineOf(task, from, id, activities)];
    moved.set(task.id, id);
    if (!splits.some((s) => s.routine === id)) splits.push({ routine: id, from: from.id });
  }
  const tasks = data.tasks.map((t) => {
    const id = moved.get(t.id);
    return id ? fitRoutine({ ...t, activityId: id }) : t;
  });
  return { ...data, activities, tasks, routineSplits: splits };
}

/** The rutina a habit of a materia becomes: its name, and the limits `saveRoutine` gives those minutes. */
function routineOf(task: AppTask, from: Activity, id: string, taken: Activity[]): Activity {
  const minutes = task.sessionMinutes ?? 60;
  const title = task.title.trim();
  return {
    id,
    name: (title.length > 0 ? title : from.name).slice(0, NAME_MAX),
    color: nextColor(taken),
    academic: false,
    kind: "rutina",
    maxSessionMinutes: Math.max(minutes, 30),
    minBlockMinutes: Math.min(minutes, 60),
  };
}

/**
 * The weekly habits that stay when the activity `id` is deleted: every active one that is not
 * its weekly study. A rutina never goes with a materia (SPEC §18, «Rutinas aparte»), even one
 * that was not split yet (a materia of no kind, or one still waiting in «Ordenar»).
 */
export function keptRoutinesOf(data: AppData, id: string): AppTask[] {
  const from = data.activities.find((a) => a.id === id);
  if (!from || from.kind === "rutina") return [];
  return data.tasks.filter(
    (t) =>
      t.activityId === id && t.kind === "habit" && t.status === "active" && !isStudyOf(t, from),
  );
}

/** The data with the habits that stay (`keptRoutinesOf`) made rutinas of their own, before `id` goes. */
export function keepRoutinesOf(data: AppData, id: string, owner?: string): AppData {
  const kept = keptRoutinesOf(data, id);
  const from = data.activities.find((a) => a.id === id);
  if (kept.length === 0 || !from) return data;
  let activities = data.activities;
  const moved = new Map<string, string>();
  for (const task of kept) {
    const routineId = splitRoutineId(task.id, owner);
    if (!activities.some((a) => a.id === routineId))
      activities = [...activities, routineOf(task, from, routineId, activities)];
    moved.set(task.id, routineId);
  }
  const tasks = data.tasks.map((t) => {
    const routineId = moved.get(t.id);
    return routineId ? fitRoutine({ ...t, activityId: routineId }) : t;
  });
  return { ...data, activities, tasks };
}

/** The rutinas that came out of a materia still there, for the Bandeja to ask about it once. */
export function pendingSplits(data: AppData): { routine: Activity; from: Activity }[] {
  const out: { routine: Activity; from: Activity }[] = [];
  for (const s of data.routineSplits ?? []) {
    const routine = data.activities.find((a) => a.id === s.routine);
    const from = data.activities.find((a) => a.id === s.from);
    if (routine && from) out.push({ routine, from });
  }
  return out;
}
