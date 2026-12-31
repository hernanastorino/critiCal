// Export and import of everything as one JSON file (also a manual backup).
import { needsNewIds, withNewIds } from "./backupIds.js";
import { backupProblem, dropBadExtras } from "./backupNamed.js";
import { dayProblem, settingsProblem, shapeOk, weekProblem } from "./backupRules.js";
import { stateFits } from "./backupSize.js";
import { cleanBackupTexts } from "./backupText.js";
import { type BusRoute, backupRoute } from "./busRoutes.js";
import {
  BACKUP_EVENTS_MAX,
  BACKUP_TASKS_MAX,
  BACKUP_TASKS_TOTAL_MAX,
  BACKUP_TEXT_MAX,
  deadlineInRange,
  deadlineMaxYear,
  eventLengthOk,
  eventTimeInRange,
  SYNC_COLOR_MAX,
  SYNC_LINK_MAX,
  SYNC_LOCATION_MAX,
  stripInvisible,
  UNIT_MINUTES_MAX,
  UNIT_MINUTES_MIN,
} from "./limits.js";
import { type AppCalendar, type AppData, type AppEvent, PALETTE } from "./model.js";
import { withHandMarks } from "./planning.js";
import { markLegacyStudy } from "./subjects.js";

export { dayProblem };

/**
 * 2: tasks carry the `study` mark; version 1 files get it from their titles.
 * 3: the saved bus routes travel in `data.busRoutes` (SPEC §18.20); older files have none and
 * leave the account's routes as they are.
 */
export const BACKUP_VERSION = 3;

/**
 * A deliverable whose minimum is above its estimate (the form lets it be saved so) is read
 * with the minimum cut to the estimate: the file is not rejected for it (SPEC §18.19).
 */
function withMinimumsCut<T>(data: T): T {
  const tasks = (data as { tasks?: unknown }).tasks;
  if (!Array.isArray(tasks)) return data;
  const cut = tasks.map((t) =>
    isRecord(t) && minimumProblemOf(t) ? { ...t, minMinutes: t.estimateMinutes } : t,
  );
  return { ...data, tasks: cut };
}

/**
 * Everything of the account in one file (SPEC §18.20), so loading it in another account leaves
 * it the same. What stays out: the history of the ↶ (it is this device's) and what is not
 * `AppData` (calendar connections, notifications, friends, the widget token, the Gemini key,
 * drafts). The saved bus routes go in, as `routes` says (they have their own table).
 */
export function exportJson(data: AppData, now: number, routes: readonly BusRoute[] = []): string {
  const whole = {
    ...withMinimumsCut(data),
    planHistory: undefined,
    busRoutes: routes.map(backupRoute),
  };
  return JSON.stringify(
    { app: "critiCal", version: BACKUP_VERSION, exportedAt: now, data: whole },
    null,
    2,
  );
}

/**
 * What the file carries is what the import reads (SPEC §18.27): an event with times the import
 * refuses (the calendar sync brings it back) is left out, and a deadline past the last year
 * the app takes is cut to it, so a backup the app made always loads again.
 */
export function withReadable(data: AppData): AppData {
  const now = Date.now();
  const last = Date.UTC(deadlineMaxYear(now), 11, 31, 12);
  const events = data.events.filter(
    (e) =>
      eventTimeInRange(e.start) &&
      eventTimeInRange(e.end) &&
      e.end >= e.start &&
      eventLengthOk(e.end - e.start, e.allDay === true),
  );
  const tasks = data.tasks.map((t) =>
    t.deadline !== undefined && t.deadline > last && !deadlineInRange(t.deadline, now)
      ? { ...t, deadline: last }
      : t,
  );
  return { ...data, events, tasks };
}

type Task = Record<string, unknown>;
const isRecord = (x: unknown): x is Task => !!x && typeof x === "object" && !Array.isArray(x);
const nameOf = (t: Task) =>
  `"${typeof t.title === "string" ? stripInvisible(t.title.slice(0, 120)).slice(0, 80) || "sin título" : "sin título"}"`;

/** What is wrong with the minutes of a part of a silo, or null. */
function partProblem(t: Task): string | null {
  const parts = Array.isArray(t.units) ? t.units : [];
  const bad = parts.find(
    (u) =>
      !isRecord(u) ||
      typeof u.estimateMinutes !== "number" ||
      !(u.estimateMinutes >= UNIT_MINUTES_MIN && u.estimateMinutes <= UNIT_MINUTES_MAX),
  );
  if (bad === undefined) return null;
  const m = isRecord(bad) ? bad.estimateMinutes : undefined;
  const said = typeof m === "number" ? `${m} min` : "minutos inválidos";
  return `La entrega ${nameOf(t)} tiene una parte de ${said}: tiene que ser de ${UNIT_MINUTES_MIN} a ${UNIT_MINUTES_MAX} min.`;
}

function repeatedPartProblem(t: Task): string | null {
  const ids = (Array.isArray(t.units) ? t.units : []).map((u) => (u as Task)?.id);
  return new Set(ids).size === ids.length
    ? null
    : `Hay dos partes con el mismo id en ${nameOf(t)}.`;
}

function minimumProblemOf(t: Task): string | null {
  const [min, estimate] = [t.minMinutes, t.estimateMinutes];
  const over = typeof min === "number" && typeof estimate === "number" && min > estimate;
  return t.kind === "deliverable" && over
    ? `El mínimo de ${nameOf(t)} es mayor que lo estimado.`
    : null;
}

function dateProblem(t: Task, now: number): string | null {
  const at = t.deadline;
  const ok = at === undefined || (typeof at === "number" && deadlineInRange(at, now));
  return ok ? null : `La fecha de ${nameOf(t)} está fuera de 2000–${deadlineMaxYear(now)}.`;
}

function hoursProblemOf(t: Task): string | null {
  const ok = (x: unknown) => typeof x === "number" && x >= 0 && x <= 100_000;
  return ok(t.estimateMinutes) && ok(t.minMinutes)
    ? null
    : `Las horas de ${nameOf(t)} no son válidas (de 0 a 100000 min).`;
}

/** The first thing wrong with a silo of the file, said with its name, or null. */
export function taskProblem(tasks: unknown, now: number): string | null {
  const checks = [partProblem, repeatedPartProblem, minimumProblemOf, hoursProblemOf];
  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (!isRecord(t)) continue;
    const found = checks.map((check) => check(t)).find(Boolean) ?? dateProblem(t, now);
    if (found) return found;
  }
  return null;
}

/** Two materias, tareas or bloques with one id would overwrite each other in the database. */
const repeated = (d: AppData) =>
  [d.activities, d.tasks, d.plan].some((l) => new Set(l.map((x) => x.id)).size !== l.length);

/** What is missing or repeated between the lists of the file, or null. */
function linksProblem(d: AppData): string | null {
  const activities = new Set(d.activities.map((a) => a.id));
  const tasks = new Set(d.tasks.map((t) => t.id));
  const checks: [boolean, string][] = [
    [
      new Set(d.checkIns.map((c) => c.id)).size !== d.checkIns.length,
      "El respaldo tiene registros duplicados.",
    ],
    [repeated(d), "El respaldo tiene materias, tareas o bloques repetidos."],
    [
      d.tasks.some((t) => !activities.has(t.activityId)),
      "El respaldo está incompleto: hay actividades sin materia.",
    ],
    // Every check-in needs its task in the file (the database enforces it too).
    [
      d.checkIns.some((c) => !tasks.has(c.taskId)),
      "El respaldo está incompleto: hay registros de tareas que no están.",
    ],
  ];
  return checks.find(([bad]) => bad)?.[1] ?? null;
}

/** A file with more than a person could have made is refused before anything is worked on (it would freeze the page). */
function sizeProblem(data: Task): string | null {
  const count = (x: unknown) => (Array.isArray(x) ? x.length : 0);
  if (count(data.events) > BACKUP_EVENTS_MAX) {
    return `El respaldo tiene ${count(data.events)} eventos: el máximo son ${BACKUP_EVENTS_MAX}.`;
  }
  // Only the tasks the planner works on weigh: done and dropped ones are history (SPEC §18.8).
  const tasks = Array.isArray(data.tasks) ? data.tasks : [];
  const active = tasks.filter(
    (t) => !(isRecord(t) && (t.status === "done" || t.status === "dropped")),
  ).length;
  if (active > BACKUP_TASKS_MAX) {
    return `El respaldo tiene ${active} tareas activas: el máximo son ${BACKUP_TASKS_MAX}.`;
  }
  if (count(tasks) > BACKUP_TASKS_TOTAL_MAX) {
    return `El respaldo tiene ${count(tasks)} tareas: el máximo son ${BACKUP_TASKS_TOTAL_MAX}.`;
  }
  return null;
}

/**
 * A delivery with nothing to do (0 estimated, 0 minimum, no parts) is read as done: it would
 * be a silo of «0h» that asks for nothing. Kept, so its records and blocks still have a task.
 */
function withEmptyDeliveriesDone(tasks: AppData["tasks"]): AppData["tasks"] {
  return tasks.map((t) =>
    t.kind === "deliverable" &&
    t.status === "active" &&
    t.estimateMinutes === 0 &&
    t.minMinutes === 0 &&
    t.units.length === 0
      ? { ...t, status: "done" as const }
      : t,
  );
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/**
 * A materia whose colour is not #rrggbb (the database takes any short text, SPEC §18.27) is read
 * with a palette colour no other materia of the file uses; how many were changed goes to the notice.
 */
function withValidColors(raw: Task): { data: Task; fixed: number } {
  const activities = Array.isArray(raw.activities) ? raw.activities : [];
  const bad = (a: unknown) =>
    isRecord(a) && !(typeof a.color === "string" && HEX_COLOR.test(a.color));
  if (!activities.some(bad)) return { data: raw, fixed: 0 };
  const used = new Set(
    activities.flatMap((a) =>
      isRecord(a) && typeof a.color === "string" ? [a.color.toLowerCase()] : [],
    ),
  );
  let fixed = 0;
  const colors = activities.map((a) => {
    if (!bad(a)) return a;
    const free =
      PALETTE.find((c) => !used.has(c.toLowerCase())) ??
      PALETTE.at(fixed % PALETTE.length) ??
      "#FF8A00";
    used.add(free.toLowerCase());
    fixed += 1;
    return { ...(a as Task), color: free };
  });
  return { data: { ...raw, activities: colors }, fixed };
}

/** One route per slot (the table holds one): the first of a repeated one stays. */
function withoutRepeatedRoutes(routes: NonNullable<AppData["busRoutes"]>) {
  const seen = new Set<string>();
  return routes.filter((r) => {
    const slot = [r.from_place, r.to_place, r.weekday ?? 0, r.mode, r.time_minutes].join("|");
    if (seen.has(slot)) return false;
    seen.add(slot);
    return true;
  });
}

/** When a backup file was made (the instant it was exported), or null if it does not say. */
export function backupMadeAt(text: string): number | null {
  try {
    const at = (JSON.parse(text) as { exportedAt?: unknown } | null)?.exportedAt;
    return typeof at === "number" && Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

/** The file's contents when it is a backup this version reads, or what is wrong with it. */
function readFile(text: string): { raw: Task; version: number } | { error: string } {
  let parsed: { app?: unknown; version?: unknown; data?: unknown } | null;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { error: "El archivo no es JSON." };
  }
  const { app, version, data } = parsed ?? {};
  if (app !== "critiCal" || typeof version !== "number" || !isRecord(data)) {
    return { error: "No es un respaldo de critiCal." };
  }
  if (version > BACKUP_VERSION) return { error: "El respaldo es de una versión más nueva." };
  // Only the versions that existed: 1, 2 and 3 (0, -1 or 1.5 are not a backup of this app).
  if (![1, 2, 3].includes(version)) return { error: "No es un respaldo de critiCal." };
  const big = sizeProblem(data);
  return big ? { error: big } : { raw: data, version };
}

/** «Falta tu semana tipo»: Mi semana has to have its seven days. */
function weekMissing(settings: unknown): string | null {
  if (!isRecord(settings)) return null;
  const week = settings.week;
  if (!Array.isArray(week) || week.length === 0) return "Falta tu semana tipo.";
  return week.length === 7
    ? null
    : `Tu semana tipo tiene ${week.length} días: tienen que ser los 7.`;
}

/** What is wrong with the times of one event, said with its name, or null. */
function oneEventProblem(e: Task): string | null {
  const { start, end } = e;
  if (typeof start !== "number" || typeof end !== "number") return null;
  if (!eventTimeInRange(start) || !eventTimeInRange(end))
    return `El evento ${nameOf(e)} tiene una fecha imposible.`;
  if (end < start) return `El evento ${nameOf(e)} termina antes de empezar.`;
  return !eventLengthOk(end - start, e.allDay === true)
    ? `El evento ${nameOf(e)} tiene que durar de 1 min a 366 días.`
    : null;
}

/** The first event with times that make no sense, said with its name, or null. */
function eventTimeProblem(events: unknown): string | null {
  for (const e of Array.isArray(events) ? events : []) {
    const found = isRecord(e) ? oneEventProblem(e) : null;
    if (found) return found;
  }
  return null;
}

/** What is wrong with the data of the file, said for the user, or null. */
function dataProblem(raw: Task, now: number): string | null {
  const named = backupProblem(raw);
  if (named || shapeOk(raw, now)) return named;
  // Say which day is the problem when that is the only one (the rest of the file reads).
  const week = (raw.settings as { week?: unknown } | undefined)?.week;
  return (
    weekMissing(raw.settings) ??
    weekProblem(week) ??
    eventTimeProblem(raw.events) ??
    settingsProblem(raw.settings) ??
    taskProblem(raw.tasks, now) ??
    "Al respaldo le faltan datos."
  );
}

/**
 * A habit without a creation date (a file from before it was kept, or the demo) is older than
 * any week: the database would stamp «now» on its row, and the routine would then ask only the
 * share of the week left, when the ones from before ask the whole week (SPEC §5.4).
 */
export const BEFORE_CREATION_DATES = Date.UTC(2000, 0, 1);

/** A long title, place or link is cut, as the calendar sync cuts them: the rest is kept. */
const cutEvent = (e: AppEvent): AppEvent => ({
  ...e,
  title: e.title.slice(0, BACKUP_TEXT_MAX),
  ...(e.location && { location: e.location.slice(0, SYNC_LOCATION_MAX) }),
  ...(e.link && { link: e.link.slice(0, SYNC_LINK_MAX) }),
});

/** A «colour» longer than the database holds is no colour: the calendar stays without one. */
const withShortColor = (c: AppCalendar): AppCalendar =>
  (c.color?.length ?? 0) > SYNC_COLOR_MAX ? { ...c, color: undefined } : c;

/**
 * A past meal at a place that is not in the file (deleted since, or typed by hand) is left
 * without one: the database would refuse the row.
 */
function withKnownPlaces(d: AppData): AppData {
  if (!d.mealRuns) return d;
  const known = new Set((d.places ?? []).map((p) => p.id));
  const mealRuns = d.mealRuns.map((r) =>
    r.placeId === undefined || known.has(r.placeId) ? r : { ...r, placeId: undefined },
  );
  return { ...d, mealRuns };
}

/** `d` as the account's: new ids when needed, and every habit with a creation date. */
function ownedBy(d: AppData, account: string): AppData {
  const fresh = needsNewIds(d, account) ? withNewIds(d) : d;
  const tasks = fresh.tasks.map((t) =>
    t.kind === "habit" && t.createdAt === undefined
      ? { ...t, createdAt: BEFORE_CREATION_DATES }
      : t,
  );
  return { ...fresh, tasks, owner: account };
}

/** The data with its texts, routes and colors as the app writes them. */
const tidied = (d: AppData): AppData => ({
  ...d,
  ...(d.busRoutes && { busRoutes: withoutRepeatedRoutes(d.busRoutes) }),
  tasks: withEmptyDeliveriesDone(d.tasks),
  events: d.events.map(cutEvent),
  ...(d.calendars && { calendars: d.calendars.map(withShortColor) }),
});

/** The data within what the database takes for the account's state; undefined if it can't be. */
function lightened(d: AppData, dropped: string[]): AppData | undefined {
  if (stateFits(d)) return d;
  // The undo history is the first to go: without it nothing of the person's is missing.
  const light = { ...d, planHistory: undefined };
  if (!stateFits(light)) return undefined;
  dropped.push("el historial del plan (ocupaba demasiado)");
  return light;
}

/**
 * The data in a backup file, or an error message in Spanish for the user. `dropped` names the
 * optional data left out because it was malformed (the rest is imported). With `account` (the
 * signed-in user's id) the data is that account's: a file from another owner, from the demo or
 * with ids that are not uuids gets new ids everywhere; the account's own file keeps its ids.
 */
export function parseBackup(
  text: string,
  options: { account?: string } = {},
): { data: AppData; dropped?: string[] } | { error: string } {
  const read = readFile(text);
  if ("error" in read) return read;
  const colored = withValidColors(cleanBackupTexts(withMinimumsCut(read.raw)));
  const { data: clean, dropped } = dropBadExtras(colored.data);
  if (colored.fixed > 0) dropped.push(`colores de materias que no eran válidos (${colored.fixed})`);
  const problem = dataProblem(clean, Date.now());
  const d = clean as unknown as AppData;
  const error = problem ?? linksProblem(d);
  if (error) return { error };
  // A file from before `doneByHand` is read with the migration's rule, against its own records.
  // Parts that say «declared by a record» when no record of the file declares them are read as
  // by hand later, in `importCandidate`, once the records made after the backup are counted.
  const light = lightened(withHandMarks(tidied(d)), dropped);
  if (!light)
    return {
      error: "El respaldo tiene demasiadas propuestas, bloques fijados o cambios guardados.",
    };
  const placed = withKnownPlaces(light);
  const marked = read.version < 2 ? markLegacyStudy(placed) : placed;
  const { account } = options;
  const data = account === undefined ? marked : ownedBy(marked, account);
  return dropped.length > 0 ? { data, dropped } : { data };
}
