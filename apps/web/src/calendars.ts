import type { Activity } from "./engine.js";
import { BACKUP_TEXT_MAX, deadlineInRange } from "./limits.js";
import {
  type AppCalendar,
  type AppData,
  type AppEvent,
  type AppTask,
  type CalendarRole,
  type DetectedKind,
  type Effort,
  nextColor,
} from "./model.js";
import { hasClasses, isNoSubject, NO_SUBJECT, NO_SUBJECT_SEED, subjectFor } from "./subjects.js";

export const normalize = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Role from the calendar's name: "Parciales" → parcial, "Entregas" → entrega, … */
export function guessRole(name: string): CalendarRole {
  const n = normalize(name);
  if (/\b(parcial|parciales|examen|examenes|prueba|pruebas|final|finales)\b/.test(n))
    return "parcial";
  if (/\b(entrega|entregas|deadline|deadlines)\b/.test(n)) return "entrega";
  if (/\b(presentacion|presentaciones|exposicion|exposiciones|defensa)\b/.test(n))
    return "presentacion";
  if (/\b(feriado|feriados|holiday|holidays|cumpleanos|birthdays)\b/.test(n)) return "ignore";
  return "busy";
}

/** The app's own output calendar: never an input. */
export const isPlanCalendar = (name: string) => normalize(name) === "plan";

export const roleOf = (c: AppCalendar): CalendarRole =>
  isPlanCalendar(c.name) ? "ignore" : (c.role ?? guessRole(c.name));

export const ROLE_LABEL: Record<CalendarRole, string> = {
  busy: "Ocupado (fijo)",
  parcial: "Parciales",
  entrega: "Entregas",
  presentacion: "Presentaciones",
  clases: "Clases (materias)",
  flexible: "Flexible (se puede mover)",
  ignore: "Ignorar",
};

/** Default effort per kind of deadline, in minutes. */
export const DEFAULTS: Record<DetectedKind, Effort> = {
  parcial: { estimate: 600, min: 360, priority: 3 },
  entrega: { estimate: 360, min: 240, priority: 2 },
  presentacion: { estimate: 240, min: 120, priority: 2 },
};

const KEYWORDS =
  /\b(parcial|parciales|1er|2do|3er|primer|segundo|tercer|examen|final|prueba|entrega|entregable|presentacion|exposicion|defensa|de|del|la|el|tp|obligatorio)\b/g;

/** "Parcial 2 de Física I" → "Fisica I"-like subject used to find or name the activity. */
export function subjectOf(title: string): string {
  const cleaned = normalize(title)
    .replace(KEYWORDS, " ")
    .replace(/\b\d+\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned;
}

function calendarFor(data: AppData, e: AppEvent): AppCalendar | undefined {
  return data.calendars?.find((c) => c.id === e.calendarId);
}

/** Tags in an event's title that say what it is, whatever its calendar. */
const TAGS: [RegExp, DetectedKind][] = [
  [/#(parcial|examen)\b/iu, "parcial"],
  [/#presentaci[oó]n\b/iu, "presentacion"],
  [/#entrega\b|📝/iu, "entrega"],
];

/** The kind an event's title tags it as (📝, #entrega, #parcial…), if any. */
export function tagRole(title: string): DetectedKind | undefined {
  return TAGS.find(([re]) => re.test(title))?.[1];
}

/** The title without its tags, as the task is called. */
export const untagged = (title: string) =>
  title
    .replace(/#(parcial|examen|presentaci[oó]n|entrega)\b/giu, "")
    .replace(/📝/gu, "")
    .replace(/\s+/g, " ")
    .trim() || title;

/**
 * What an event is for the planner: a tag in its title wins (it is explicit), except
 * in calendars marked to ignore; otherwise its calendar's role.
 */
export function eventRole(data: AppData, e: AppEvent): CalendarRole {
  const c = calendarFor(data, e);
  const role = c ? roleOf(c) : "busy";
  if (role === "ignore") return role;
  return tagRole(e.title) ?? role;
}

/**
 * The detected kind a task made from a calendar event stands for: its event's role, or,
 * when the event is no longer in the data, the role it was made with (a parcial is an exam).
 */
export function detectedRole(data: AppData, t: AppTask): DetectedKind | undefined {
  if (!t.sourceEventId) return undefined;
  const event = data.events.find((e) => e.id === t.sourceEventId);
  const role = event ? eventRole(data, event) : (t.sourceRole ?? (t.exam ? "parcial" : undefined));
  return role === "parcial" || role === "entrega" || role === "presentacion" ? role : undefined;
}

/** An event that may be moved when the minimums do not fit: #flex, or a flexible calendar. */
export function isFlexible(data: AppData, e: AppEvent): boolean {
  const c = calendarFor(data, e);
  const role = c ? roleOf(c) : "busy";
  // The calendar's role counts even when a tag says what the event is (#presentación).
  return role !== "ignore" && (/#flex\b/iu.test(e.title) || role === "flexible");
}

/**
 * The event where the plan counts it: at its agreed new time while the calendar still
 * shows it where it was, keeping its current length.
 */
export function projected(data: AppData, e: AppEvent): AppEvent {
  const m = data.movedEvents?.find((x) => x.eventId === e.id);
  if (!m || m.from !== e.start) return e;
  return { ...e, start: m.start, end: m.start + (e.end - e.start) };
}

/** An event that may not happen: so marked by its calendar, or a title ending in «?». */
export const isTentative = (e: AppEvent) => !!e.tentative || /\?\s*$/.test(e.title);

/**
 * Events the planner and the week view use: ignored calendars out, deadlines of
 * "entrega" do not block time, and flexible events the user agreed to move are at their
 * new time (until the calendar itself shows them elsewhere).
 */
export function visibleEvents(data: AppData): AppEvent[] {
  return data.events.flatMap((e): AppEvent[] => {
    const role = eventRole(data, e);
    if (role === "ignore") return [];
    if (role === "entrega") return [{ ...e, busy: false }];
    // An evaluation is never offered to move: its date is not the user's to change, and
    // its task's deadline would have to move with it.
    const evaluation = role === "parcial" || role === "presentacion";
    return [{ ...projected(data, e), flexible: (!evaluation && isFlexible(data, e)) || undefined }];
  });
}

/** Original-spelling subject for naming a new activity: "Entrega TP Programación" → "Programación". */
export function subjectName(title: string): string {
  const kept = title.split(/\s+/).filter((w) => {
    const n = normalize(w);
    return n.length > 0 && !/^\d+$/.test(n) && n.replace(KEYWORDS, "").trim().length > 0;
  });
  const name = kept.join(" ") || title;
  // A name over the backup's limit would make the export impossible to import back.
  return (name.charAt(0).toUpperCase() + name.slice(1)).slice(0, BACKUP_TEXT_MAX);
}

/** Whether the user deleted the materia this event title names. */
const wasRemoved = (data: AppData, title: string) =>
  !!data.removedSubjects?.includes(normalize(subjectName(title)));

/** Dropped by the import and recovered by the person: the import does not drop it again. */
const byHand = (t: AppTask) => t.status === "active" && t.autoDroppedAt !== undefined;

/**
 * Keeps tasks in step with deadline events: a new parcial/entrega/presentación
 * creates a task (marked for review) under the matching activity, and a moved
 * event moves the task's deadline. Pure; returns `data` itself if nothing changed.
 * `newId` gets a seed per event (and per new subject) so that the app and the server,
 * importing the same event at once, create the same row instead of two.
 */
export function importFromCalendars(
  data: AppData,
  now: number,
  newId: (seed: string) => string,
): AppData {
  if (!data.calendars?.length) return data;
  const start: Imported = { tasks: data.tasks, activities: data.activities };
  const done = data.events.reduce(
    (acc, e) => importEvent(data, acc, e, now, newId),
    dropGone(data, start, now),
  );
  const changed = done.tasks !== data.tasks || done.activities !== data.activities;
  return changed ? { ...data, tasks: done.tasks, activities: done.activities } : data;
}

/** The lists the import rewrites: the same arrays while nothing changed. */
interface Imported {
  tasks: AppTask[];
  activities: Activity[];
}

const autoDropped = (t: AppTask, now: number): AppTask => ({
  ...t,
  status: "dropped" as const,
  endedAt: now,
  autoDroppedAt: now,
});

/** Its evaluation event is no longer in the calendar, and it is still ahead. */
const lostEvent = (data: AppData, t: AppTask, now: number): boolean => {
  if (!t.sourceEventId || t.status !== "active" || byHand(t)) return false;
  if ((t.deadline ?? Number.POSITIVE_INFINITY) <= now) return false;
  return !data.events.some((e) => e.id === t.sourceEventId);
};

// An evaluation whose event is gone from the calendar (deleted in iCloud or Google): its
// task stops being planned, but is dropped, not deleted, and its check-ins stay: the time
// really spent on it is still there (SPEC §5, the past is not rewritten).
function dropGone(data: AppData, lists: Imported, now: number): Imported {
  if (!data.tasks.some((t) => lostEvent(data, t, now))) return lists;
  const tasks = lists.tasks.map((t) => (lostEvent(data, t, now) ? autoDropped(t, now) : t));
  return { ...lists, tasks };
}

/** What one calendar event does to the tasks and materias. */
function importEvent(
  data: AppData,
  lists: Imported,
  original: AppEvent,
  now: number,
  newId: (seed: string) => string,
): Imported {
  // A moved evaluation is due at its new time: preparation must end before it.
  const e = projected(data, original);
  const role = eventRole(data, e);
  if (role !== "parcial" && role !== "entrega" && role !== "presentacion") {
    return retired(lists, e.id, now);
  }
  const deadline = role === "entrega" ? e.end : e.start;
  const existing = lists.tasks.find((t) => t.sourceEventId === e.id);
  if (existing) {
    const next = followed(existing, e, role, deadline);
    if (!next) return lists;
    return { ...lists, tasks: lists.tasks.map((t) => (t === existing ? next : t)) };
  }
  // Past, or further than a date field takes: it would not import back from a backup.
  if (deadline <= now || !deadlineInRange(deadline, now)) return lists;
  const home = materiaFor(data, lists.activities, e, newId);
  if (!home) return lists;
  return {
    activities: home.activities,
    tasks: [...lists.tasks, deadlineTask(data, e, role, deadline, home.activity.id, newId)],
  };
}

// No longer an evaluation (tag removed, calendar role changed): its task stops
// being planned; dropped, not deleted, so check-ins keep their history.
function retired(lists: Imported, eventId: string, now: number): Imported {
  const stale = lists.tasks.find(
    (t) => t.sourceEventId === eventId && t.status === "active" && !byHand(t),
  );
  if (!stale) return lists;
  return { ...lists, tasks: lists.tasks.map((t) => (t === stale ? autoDropped(t, now) : t)) };
}

/** Dropped by the import and untouched since: it comes back with its event. */
const comesBack = (t: AppTask): boolean =>
  t.status === "dropped" && t.autoDroppedAt !== undefined && t.autoDroppedAt === t.endedAt;

/** The changed exam mark, only when the event's role changed it. */
function examChange(existing: AppTask, role: DetectedKind): Partial<AppTask> {
  // The event says whether it is an exam: a parcial turned entrega stops being one.
  // Only a change of role re-decides it; the user may have (un)marked it by hand.
  // Tasks from before roles were kept just start remembering theirs.
  const roleChanged = existing.sourceRole !== role;
  const exam = role === "parcial" || undefined;
  if (!roleChanged || !existing.sourceRole || !!existing.exam === !!exam) return {};
  return { exam, dayBeforeOnly: exam && existing.dayBeforeOnly };
}

/** The task as its event now says it, or null when it already does. */
function followed(
  existing: AppTask,
  e: AppEvent,
  role: DetectedKind,
  deadline: number,
): AppTask | null {
  const title = untagged(e.title).slice(0, BACKUP_TEXT_MAX);
  // Its event is an evaluation again: it follows the calendar like any other.
  const follows = comesBack(existing) || byHand(existing);
  // The user's own date stays while the event still says what it said when they changed it.
  const mine =
    existing.deadlineSyncedFrom !== undefined && existing.deadlineSyncedFrom === deadline;
  const moved = !mine && existing.deadline !== deadline;
  const changed = [follows, existing.sourceRole !== role, moved, existing.title !== title];
  if (!changed.some(Boolean)) return null;
  return {
    ...existing,
    ...(mine ? {} : { deadline, deadlineSyncedFrom: undefined }),
    title,
    sourceRole: role,
    ...examChange(existing, role),
    ...(follows ? { status: "active" as const, endedAt: undefined, autoDroppedAt: undefined } : {}),
  };
}

interface Materia {
  activity: Activity;
  activities: Activity[];
}

/** The activity a new evaluation hangs from (made if missing), or null if the user removed it. */
function materiaFor(
  data: AppData,
  activities: Activity[],
  e: AppEvent,
  newId: (seed: string) => string,
): Materia | null {
  // With a class schedule, evaluations join its materias and never create one: an
  // unknown name waits under "Sin materia" until the inbox asks.
  const scheduled = hasClasses(data);
  const found = scheduled
    ? subjectFor({ ...data, activities }, e.title)
    : namedIn(activities, e.title);
  if (found) return { activity: found, activities };
  // A materia the user deleted stays deleted: its events bring neither it nor a task.
  if (wasRemoved(data, e.title)) return null;
  const waiting = scheduled ? activities.find(isNoSubject) : undefined;
  if (waiting) return { activity: waiting, activities };
  const name = scheduled ? NO_SUBJECT : subjectName(e.title);
  const created: Activity = {
    id: newId(scheduled ? NO_SUBJECT_SEED : `activity:${normalize(name)}`),
    name,
    color: nextColor(activities),
    academic: true,
    maxSessionMinutes: 120,
    minBlockMinutes: 60,
  };
  return { activity: created, activities: [...activities, created] };
}

/** The activity an event's title names, when there is no class schedule. */
function namedIn(activities: Activity[], title: string): Activity | undefined {
  const subject = subjectOf(title);
  return activities.find((a) => {
    const name = normalize(a.name);
    return (
      name.length > 0 &&
      (normalize(title).includes(name) || (subject.length > 0 && name.includes(subject)))
    );
  });
}

/** The task a parcial/entrega/presentación event becomes, waiting for a quick review. */
function deadlineTask(
  data: AppData,
  e: AppEvent,
  role: DetectedKind,
  deadline: number,
  activityId: string,
  newId: (seed: string) => string,
): AppTask {
  const d = data.preferences?.importDefaults?.[role] ?? DEFAULTS[role];
  return {
    id: newId(`task:${e.id}`),
    activityId,
    title: untagged(e.title).slice(0, BACKUP_TEXT_MAX),
    kind: "deliverable",
    deadline,
    estimateMinutes: d.estimate,
    minMinutes: d.min,
    priority: d.priority,
    status: "active",
    units: [],
    sourceEventId: e.id,
    needsReview: true,
    exam: role === "parcial" || undefined,
    sourceRole: role,
  };
}
