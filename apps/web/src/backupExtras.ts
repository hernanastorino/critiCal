import {
  arrayOf,
  bool,
  type Check,
  dupes,
  instant,
  int,
  isRec,
  list,
  listOf,
  MEALS,
  name,
  num,
  type Ok,
  oneOf,
  opt,
  type Rec,
  recordOf,
  shape,
  str,
  strings,
  type Test,
  text,
  upTo,
} from "./backupChecks.js";
import { taskIssue } from "./backupNamed.js";
import { isRealDate, SYNC_KEY_MAX } from "./limits.js";

// Eaten during an event: where the meal was, a stretch of that day (minutes).
const mealSpanOk: Ok = (v) =>
  isRec(v) &&
  int(0, 2880)(v.start) &&
  int(0, 2880)(v.end) &&
  (v.end as number) > (v.start as number);

const mealTests: Test[] = [
  ["kind", oneOf(...MEALS)],
  ["start", opt(int(0, 2880))],
  ["skip", opt(bool)],
  ["asked", opt(bool)],
  ["during", opt(mealSpanOk)],
];

const mealChoice: Ok = (v) => shape(mealTests)(v);

export const overridesProblem: Check = (d) => {
  const days = list(d.overrides);
  if (dupes(days.map((o) => o.date))) return "El respaldo tiene un día de ajuste repetido.";
  const bad = days.some(
    (o) => !opt((m) => Array.isArray(m) && m.every((c) => mealChoice(c)))(o.meals, o),
  );
  return bad ? "Un ajuste de día tiene comidas que no son válidas." : null;
};

export const unitsProblem: Check = (d) => {
  // Repeated inside one task has its own message (`taskProblem`).
  const ids = list(d.tasks).flatMap((t) => [...new Set(list(t.units).map((u) => u.id))]);
  return dupes(ids) ? "El respaldo tiene partes repetidas entre tareas." : null;
};

// ---- Data kept as loose JSON in the settings row: not rejected by the database, but the
// ---- screens read it, so a wrong shape would break them.

export const looseBlockTests: Test[] = [
  ["id", str],
  ["taskId", str],
  ["start", instant],
  ["end", instant],
];

export const looseProposalTests: Test[] = [
  ["id", str],
  ["plan", listOf(looseBlockTests)],
];

const movedTests: Test[] = [
  ["eventId", str],
  ["from", instant],
  ["start", instant],
  ["end", instant],
];

const startAfterOk: Ok = (v) =>
  isRec(v) && [isRealDate(v.date), int(0, 365)(v.daysBefore), v.now === true].some(Boolean);

const statuses = oneOf("active", "done", "dropped");

const roles = oneOf("busy", "ignore", "parcial", "entrega", "presentacion", "clases", "flexible");

const calendarTests: Test[] = [
  ["id", str],
  ["source", oneOf("google", "icloud")],
  ["externalId", str],
  ["externalId", upTo(SYNC_KEY_MAX)],
  ["id", (v, x) => v === `${String(x?.source)}:${String(x?.externalId)}`],
  ["name", name],
  ["color", opt(text)],
  ["role", opt(roles)],
];

/** A task of the undo history: what the screens read of it when it is put back. */
const oldTask: Ok = (t) => isRec(t) && taskIssue(t) === null;

const decisionTests: Test[] = [
  ["id", str],
  ["label", text],
  ["at", instant],
  ["before", arrayOf(oldTask)],
  ["dropped", opt(strings)],
  ["after", opt(recordOf(statuses))],
  ["afterMinutes", opt(recordOf((m) => isRec(m) && num(m.min) && num(m.estimate)))],
  ["freeTimeUntil", opt(instant)],
  ["addedBlocks", opt(strings)],
  ["skippedUnits", opt(strings)],
  ["movedEventId", opt(text)],
  ["previousMove", opt(shape(movedTests))],
  ["move", opt(shape(movedTests))],
  ["skipUntil", opt(recordOf(num))],
  ["startAfter", opt(recordOf(startAfterOk))],
];

const mealDayTests: Test[] = [["date", isRealDate], ...mealTests];

const versionTests: Test[] = [
  ["at", instant],
  ["label", text],
  ["pins", listOf(looseBlockTests)],
  ["today", listOf(looseBlockTests)],
  ["overrides", listOf([["date", isRealDate]])],
  ["proposals", listOf(looseProposalTests)],
  ["mealChoices", opt(listOf(mealDayTests))],
  ["freeTimeUntil", opt(instant)],
  ["relaxContextUntil", opt(instant)],
  ["tentativeHoldUntil", opt(instant)],
];

const tentativeTests: Test[] = [
  ["id", str],
  ["title", text],
  ["start", instant],
  ["end", instant],
];

const travelMinutesTests: Test[] = [
  ["minutes", int(0, 1440)],
  ["key", text],
];

const tripMinutesTests: Test[] = [
  ["minutes", int(0, 1440)],
  ["start", instant],
  ["back", opt(int(0, 1440))],
];

const routeTests: Test[] = [
  ["from_place", str],
  ["to_place", str],
  ["weekday", (v) => v === null || int(1, 7)(v)],
  ["time_minutes", int(0, 1439)],
  ["mode", oneOf("arrive", "depart")],
  ["feed_version", (v) => typeof v === "string" && v.length <= 200],
  // What `bus_routes.plan` takes (an object under 16 kB) and the card reads (its legs).
  [
    "plan",
    (v) =>
      isRec(v) &&
      isRec(v.option) &&
      Array.isArray(v.option.legs) &&
      typeof v.option.theoretical === "boolean" &&
      JSON.stringify(v).length < 16_000,
  ],
];

/** A saved bus route whose two places are in the file (the table points at them). */
const routeOk: Ok = (r, d) => {
  const places = new Set(list(d?.places).map((p) => p.id));
  return (
    shape(routeTests)(r) &&
    isRec(r) &&
    r.from_place !== r.to_place &&
    places.has(r.from_place) &&
    places.has(r.to_place)
  );
};

/** A materia kept in the lists or sent to «Anteriores» by hand, until a date. */
const subjectChoiceTests: Test[] = [
  ["id", str],
  ["shown", bool],
  ["until", isRealDate],
];

const routineSplitTests: Test[] = [
  ["routine", str],
  ["from", str],
];

/** How an optional top-level key is read: a list or an object of entries, or one value. */
type Kind = "list" | "record" | "value";

/** Optional top-level keys: `[key, kind, valid entry, what it is, for the notice]`. */
type Extra = [key: string, kind: Kind, ok: Ok, label: string];

const extras: Extra[] = [
  ["calendars", "list", shape(calendarTests), "calendarios"],
  ["applied", "list", shape(decisionTests), "decisiones que se pueden deshacer"],
  ["planHistory", "list", shape(versionTests), "versiones del historial del plan"],
  ["eventTravel", "record", shape(travelMinutesTests), "traslados guardados de eventos"],
  ["tripModes", "record", oneOf("car", "bus"), "formas de llegar elegidas para un evento"],
  ["tripMinutes", "record", shape(tripMinutesTests), "minutos de ómnibus de un evento"],
  ["mealChoices", "list", shape(mealDayTests), "comidas cambiadas"],
  ["movedEvents", "list", shape(movedTests), "eventos movidos"],
  ["tentativeSeen", "list", shape(tentativeTests), "eventos tentativos"],
  ["noTravel", "list", text, "lugares sin traslado"],
  ["notSubjects", "list", text, "clases que no son materia"],
  ["removedSubjects", "list", text, "materias eliminadas"],
  ["subjectChoices", "list", shape(subjectChoiceTests), "materias mostradas u ocultadas a mano"],
  ["routineSplits", "list", shape(routineSplitTests), "rutinas separadas de una materia"],
  ["busRoutes", "list", routeOk, "rutas de ómnibus"],
  ["freeTimeUntil", "value", instant, "tiempo libre permitido"],
  ["relaxContextUntil", "value", instant, "permiso de cambiar de materia"],
  ["tentativeHoldUntil", "value", instant, "espera por un plan B"],
];

/** What stays of an optional value, and how many entries went (`null`: all of it, it had the wrong kind). */
function trimmed(kind: Kind, v: unknown, ok: Ok, d: Rec): { value?: unknown; lost: number | null } {
  if (kind === "value") return ok(v, d) ? { value: v, lost: 0 } : { lost: null };
  if (kind === "record") {
    if (!isRec(v)) return { lost: null };
    const kept = Object.entries(v).filter(([, e]) => ok(e, d));
    return { value: Object.fromEntries(kept), lost: Object.keys(v).length - kept.length };
  }
  if (!Array.isArray(v)) return { lost: null };
  const kept = v.filter((e) => ok(e, d));
  return { value: kept, lost: v.length - kept.length };
}

/**
 * The file without the optional data the screens could not read, and what was left out
 * (for the notice). Only the bad entry goes: the rest of the list stays, and a key of the
 * wrong kind altogether goes whole. Nothing here rejects the file.
 */
export function dropBadExtras(d: Rec): { data: Rec; dropped: string[] } {
  const data: Rec = { ...d };
  const dropped: string[] = [];
  for (const [key, kind, ok, label] of extras) {
    const v = Reflect.get(data, key);
    if (v === undefined) continue;
    const { value, lost } = trimmed(kind, v, ok, data);
    if (lost === 0) continue;
    if (lost === null) Reflect.deleteProperty(data, key);
    else Reflect.set(data, key, value);
    dropped.push(lost === null ? label : `${label} (${lost})`);
  }
  return { data, dropped };
}
