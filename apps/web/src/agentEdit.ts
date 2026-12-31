// What an assistant can change of routines, materias, blocks, days and the Bandeja. Pure, as
// `agent.ts`: every change is an action of the app, with the checks its screen makes.
import {
  AgentError,
  type Args,
  evaluation,
  given,
  ids,
  list,
  minutes,
  run,
  type Step,
  shown,
  subject,
  text,
} from "./agent.js";
import {
  clock,
  dateOf,
  instantOf,
  oneOf,
  rangeOf,
  said,
  startOf,
  weekday,
  when,
  yes,
} from "./agentTime.js";
import { visibleEvents } from "./calendars.js";
import { awakeProblem, bedPassedProblem } from "./dayLength.js";
import {
  type Activity,
  type DayOverride,
  localParts,
  type MealKind,
  type ValidHours,
  zonedInstant,
} from "./engine.js";
import { minutesToHhmm } from "./format.js";
import { NAME_MAX } from "./limits.js";
import { type AppData, type AppEvent, type AppTask, PALETTE } from "./model.js";
import { moveBounds, moveRefusal, pinRefusal } from "./moveBounds.js";
import {
  decisions,
  endOfDay,
  eventsUnder,
  isPinned,
  isRoutine,
  mealOutOfOrder,
  mealTimes,
  refreshPlan,
  wakingDay,
} from "./planning.js";
import { daysAllowed, hoursHold } from "./routineHours.js";
import type { RecurrenceChange } from "./store.js";
import { newClassTitles, pendingSplits, sameName, unsortedActivities } from "./subjects.js";

const MINUTE = 60_000;

// ---- routines ----

/** A routine or weekly study by the id of its task, or by its name. */
export function weekly(data: AppData, ref: unknown): AppTask {
  const all = data.tasks.filter((t) => t.kind === "habit");
  const named = all.filter((t) => typeof ref === "string" && sameName(t.title, ref));
  const found =
    all.find((t) => t.id === ref) ?? named.find((t) => t.status === "active") ?? named.at(0);
  if (found) return found;
  const names = all.filter((t) => t.status === "active").map((t) => t.title);
  throw new AgentError(
    `No existe la rutina «${shown(ref)}». Las que hay: ${names.join(", ") || "ninguna"}.`,
  );
}

/** The days with hours of their own, or that are left out. */
function daysOf(h: Args): ValidHours["days"] {
  const days = list(h, "dias").map((d) => [
    weekday(d.dia),
    d.no_va === true ? null : rangeOf(d, "dias"),
  ]);
  return days.length ? (Object.fromEntries(days) as ValidHours["days"]) : undefined;
}

function hoursOf(args: Args, was: ValidHours | undefined): ValidHours | undefined {
  if (args.sin_horario === true) return undefined;
  if (!given(args.horario)) return was;
  const h = args.horario as Args;
  if (typeof h !== "object" || Array.isArray(h))
    throw new AgentError("«horario» lleva «desde», «hasta» y «dias».");
  const days = daysOf(h);
  const all = [h.desde, h.hasta].some(given) ? rangeOf(h, "horario") : undefined;
  if (!all && !days) return undefined;
  return { ...(all && { all }), ...(days && { days }) };
}

/** A colour of the app nobody else has. */
function colorOf(data: AppData, args: Args, own?: string): string {
  const color = PALETTE.find((c) => c.toLowerCase() === shown(args.color).toLowerCase());
  if (!color) throw new AgentError(`«color» es uno de: ${PALETTE.join(", ")}.`);
  const taken = data.activities.find(
    (a) => a.id !== own && a.color.toLowerCase() === color.toLowerCase(),
  );
  if (taken) throw new AgentError(`Ese color ya lo usa «${taken.name}».`);
  return color;
}

function freeName(data: AppData, args: Args, own?: string): string {
  const name = text(args, "nombre", NAME_MAX);
  if (data.activities.some((a) => a.id !== own && sameName(a.name, name)))
    throw new AgentError(`Ya hay una materia o rutina que se llama «${name}».`);
  return name;
}

/** The times, minutes and hours of a routine, as its form takes them. */
function sessionsOf(data: AppData, args: Args, was?: AppTask, hours?: ValidHours) {
  const sessionsPerWeek = minutes(args.veces ?? was?.sessionsPerWeek, "veces", 1, 14);
  const sessionMinutes = minutes(args.minutos ?? was?.sessionMinutes, "minutos", 1, 360);
  if (sessionsPerWeek * sessionMinutes > 40 * 60)
    throw new AgentError("Eso suma más de 40 h por semana.");
  const validHours = hoursOf(args, hours);
  checkFit(data, validHours, sessionsPerWeek, sessionMinutes);
  return { sessionsPerWeek, sessionMinutes, validHours };
}

/** Whether the sessions fit in the hours: one a day at most, and long enough. */
function checkFit(data: AppData, hours: ValidHours | undefined, times: number, long: number) {
  const slot = data.settings.slotMinutes;
  if (hours && !hoursHold(hours, long, slot))
    throw new AgentError(`En ese horario no entra una sesión de ${String(long)} min.`);
  const days = daysAllowed(hours, long, slot);
  if (times > days)
    throw new AgentError(`Como mucho una por día: con esos días son ${String(days)} por semana.`);
}

export function saveRoutine(data: AppData, args: Args, now: number): AppData {
  if (!given(args.id)) {
    const name = freeName(data, args);
    const color = given(args.color) ? colorOf(data, args) : undefined;
    return run(data, now, [
      { type: "saveRoutine", name, ...sessionsOf(data, args), ...(color && { color }) },
    ]);
  }
  const task = weekly(data, args.id);
  const own = data.activities.find((a) => a.id === task.activityId);
  if (!own || !isRoutine(data, task))
    throw new AgentError(`«${task.title}» no es una rutina: usá estudio_semanal.`);
  if (task.status !== "active")
    throw new AgentError(`«${task.title}» está archivada: recuperala con estado_tarea.`);
  const { validHours, ...sessions } = sessionsOf(data, args, task, own.validHours);
  const total = sessions.sessionsPerWeek * sessions.sessionMinutes;
  const { sessionMinutes } = sessions;
  const activity: Activity = {
    ...own,
    ...(given(args.nombre) && { name: freeName(data, args, own.id) }),
    ...(given(args.color) && { color: colorOf(data, args, own.id) }),
    maxSessionMinutes: Math.max(sessionMinutes, own.maxSessionMinutes),
    minBlockMinutes: Math.min(sessionMinutes, own.minBlockMinutes),
    validHours,
  };
  return run(data, now, [
    {
      type: "saveTask",
      task: { ...task, ...sessions, estimateMinutes: total, minMinutes: total },
      activity,
    },
  ]);
}

export const REPEATS = [
  "saltear_semana",
  "pausar",
  "retomar",
  "terminar",
  "eliminar_con_historial",
] as const;
const REPEAT: Record<(typeof REPEATS)[number], RecurrenceChange> = {
  saltear_semana: "skipWeek",
  pausar: "pause",
  retomar: "resume",
  terminar: "endFromToday",
  eliminar_con_historial: "deleteAll",
};

/** Skips this week, pauses, resumes or ends a routine or a weekly study. */
export function repeat(data: AppData, args: Args, now: number): AppData {
  const task = weekly(data, args.rutina);
  const change = REPEAT[oneOf(args.accion, "accion", REPEATS)];
  if (task.status !== "active" && change !== "deleteAll")
    throw new AgentError(`«${task.title}» está archivada: recuperala con estado_tarea.`);
  return run(data, now, [{ type: "recurrence", taskId: task.id, change }]);
}

// ---- materias ----

export function editSubject(data: AppData, args: Args, now: number): AppData {
  const a = subject(data, args.materia);
  const max = given(args.sesion_maxima)
    ? minutes(args.sesion_maxima, "sesion_maxima", 30, 480)
    : a.maxSessionMinutes;
  const min = given(args.bloque_minimo)
    ? minutes(args.bloque_minimo, "bloque_minimo", 30, 480)
    : a.minBlockMinutes;
  if (min > max)
    throw new AgentError("El bloque mínimo no puede ser más largo que la sesión máxima.");
  const activity: Activity = {
    ...a,
    ...(given(args.nombre) && { name: freeName(data, args, a.id) }),
    ...(given(args.color) && { color: colorOf(data, args, a.id) }),
    ...said({ preferred: when(args.prefiero, () => rangeOf(args.prefiero as Args, "prefiero")) }),
    ...(args.sin_preferencia === true && { preferred: undefined }),
    ...(given(args.empezar) && { startAfter: startOf(args.empezar, now) }),
    ...(given(args.usa_tiempo_libre) && {
      academic: !yes(args.usa_tiempo_libre, "usa_tiempo_libre"),
    }),
    maxSessionMinutes: max,
    minBlockMinutes: min,
  };
  return run(data, now, [{ type: "saveActivity", activity }]);
}

export const SUBJECT_MOVES = ["anteriores", "mostrar", "juntar", "eliminar"] as const;

export function sortSubject(data: AppData, args: Args, now: number): AppData {
  const a = subject(data, args.materia);
  switch (oneOf(args.accion, "accion", SUBJECT_MOVES)) {
    case "anteriores":
      return run(data, now, [{ type: "subjectShown", activityId: a.id, shown: false }]);
    case "mostrar":
      return run(data, now, [{ type: "subjectShown", activityId: a.id, shown: true }]);
    case "juntar": {
      const into = subject(data, args.con);
      if (into.id === a.id) throw new AgentError("«con» tiene que ser otra materia.");
      return run(data, now, [{ type: "mergeActivity", activityId: a.id, into: into.id }]);
    }
    default:
      return run(data, now, [{ type: "deleteActivity", activityId: a.id }]);
  }
}

// ---- tasks ----

export const TASK_MOVES = ["archivar", "recuperar", "horas_por_defecto"] as const;

export function taskState(data: AppData, args: Args, now: number): AppData {
  const task = data.tasks.find((t) => t.id === args.id);
  if (!task) throw new AgentError(`No existe la tarea «${shown(args.id)}».`);
  switch (oneOf(args.accion, "accion", TASK_MOVES)) {
    case "archivar":
      if (task.kind === "habit")
        throw new AgentError("Una rutina se termina con repeticion («terminar»).");
      return run(data, now, [{ type: "saveTask", task: { ...task, status: "dropped" } }]);
    case "recuperar":
      if (task.status !== "dropped") throw new AgentError(`«${task.title}» no está archivada.`);
      return run(data, now, [{ type: "unarchive", taskId: task.id, status: "active" }]);
    default:
      if (!evaluation(data, task.id).sourceEventId)
        throw new AgentError("Solo las detectadas en el calendario tienen horas por defecto.");
      return run(data, now, [{ type: "resetDetected", taskId: task.id }]);
  }
}

// ---- the plan ----

export const BLOCK_MOVES = ["mover", "fijar", "soltar", "reacomodar_semana"] as const;

function moveBlock(data: AppData, id: string | undefined, to: unknown, now: number): Step {
  const block = data.plan.find((b) => b.id === id);
  if (!block) throw new AgentError(`No existe el bloque «${shown(id)}».`);
  const start = instantOf(data, to, "a", now);
  if (block.start <= now) throw new AgentError("Ese bloque ya empezó: no se mueve.");
  if (start <= now) throw new AgentError("Esa hora ya pasó.");
  const at = localParts(data.settings.timezone, start);
  const task = data.tasks.find((t) => t.id === block.taskId);
  const long = (block.end - block.start) / MINUTE;
  const refusal =
    moveRefusal(moveBounds(data, now, at.date, task), at.minuteOfDay, long) ??
    pinRefusal(data, now, block, start);
  if (refusal) throw new AgentError(`${refusal}.`);
  return { type: "pin", blockId: block.id, start };
}

export function arrange(data: AppData, args: Args, now: number): AppData {
  const wanted = ids(args, "bloques");
  const action = oneOf(args.accion, "accion", BLOCK_MOVES);
  if (action === "reacomodar_semana") return run(data, now, [{ type: "replanWeek" }]);
  if (wanted.length === 0) throw new AgentError("Falta «bloques».");
  if (action === "mover") {
    if (wanted.length > 1) throw new AgentError("Se mueve un bloque por vez.");
    return run(data, now, [moveBlock(data, wanted.at(0), args.a, now)]);
  }
  for (const id of wanted) checkBlock(data, id, action === "soltar", now);
  return run(data, now, [{ type: action === "fijar" ? "pinAll" : "unpinAll", blockIds: wanted }]);
}

/** Only a block still to come is fixed, and only a fixed one is released. */
function checkBlock(data: AppData, id: string, release: boolean, now: number) {
  const b = data.plan.find((x) => x.id === id);
  if (!b) throw new AgentError(`No existe el bloque «${id}».`);
  if (b.start <= now) throw new AgentError("Un bloque que ya empezó no se fija ni se suelta.");
  if (release && !isPinned(b)) throw new AgentError(`«${id}» no está fijado.`);
}

/** That day only: when the person gets up and goes to bed, and whose routine it follows. */
export function changeDay(data: AppData, args: Args, now: number): AppData {
  const today = localParts(data.settings.timezone, now).date;
  const date = when(args.fecha, () => dateOf(args.fecha, "fecha", now)) ?? today;
  if (date < today) throw new AgentError("Ese día ya pasó.");
  const change: DayOverride = {
    ...data.overrides.find((o) => o.date === date),
    date,
    ...said({
      wake: when(args.me_levanto, () => clock(args.me_levanto, "me_levanto")),
      bed: when(args.me_acuesto, () => clock(args.me_acuesto, "me_acuesto")),
      asWeekday: when(args.como, () => weekday(args.como, "como")),
    }),
  };
  const override = args.volver_a_lo_normal === true ? { date } : change;
  checkDay(data, override, args, now);
  return run(data, now, [{ type: "override", override }]);
}

/** The checks of «Hoy»: a day that lasts what a day does, and today nothing already past. */
function checkDay(data: AppData, override: DayOverride, args: Args, now: number) {
  const { date } = override;
  const others = data.overrides.filter((o) => o.date !== date);
  const day = wakingDay({ ...data, overrides: [...others, override] }, now, date);
  const [from, to] = [minutesToHhmm(day.wake), minutesToHhmm(day.bed % 1440)];
  const wrong = awakeProblem(from, to);
  if (wrong) throw new AgentError(wrong);
  const today = localParts(data.settings.timezone, now);
  if (date !== today.date) return;
  if (given(args.me_levanto) && day.wake > today.minuteOfDay)
    throw new AgentError(`Todavía no son las ${from}.`);
  const passed = when(args.me_acuesto, () => bedPassedProblem(from, to, today.minuteOfDay));
  if (passed) throw new AgentError(passed);
}

export const MEALS = ["desayuno", "almuerzo", "merienda", "cena"] as const;
export const MEAL_MOVES = ["mover", "saltear", "durante_el_evento", "automatica"] as const;

export function changeMeal(data: AppData, args: Args, now: number): AppData {
  const date = dateOf(args.fecha, "fecha", now);
  if (date < localParts(data.settings.timezone, now).date) throw new AgentError("Ese día ya pasó.");
  const kind: MealKind = oneOf(args.comida, "comida", MEALS);
  const action = oneOf(args.accion, "accion", MEAL_MOVES);
  const step = { type: "mealChoice" as const, date, kind };
  if (action === "automatica") return run(data, now, [step]);
  if (action === "mover")
    return run(data, now, [{ ...step, start: mealStart(data, step, args.hora, now) }]);
  const kept = data.mealChoices?.find((c) => c.date === date && c.kind === kind)?.start;
  const how = action === "saltear" ? { skip: true } : { during: mealDuring(data, step, now) };
  return run(data, now, [{ ...step, ...said({ start: kept }), ...how }]);
}

interface MealDay {
  date: string;
  kind: MealKind;
}

/** Where the plan has that meal, in minutes of its day; one already over is not changed. */
function mealNow(data: AppData, { date, kind }: MealDay, now: number) {
  const midnight = zonedInstant(data.settings.timezone, date, 0);
  const at = mealTimes(data, now, midnight, midnight + 2880 * MINUTE).find(
    (m) => m.date === date && m.kind === kind,
  )?.at;
  if (!at) throw new AgentError(`Ese día no hay ${kind} en el plan.`);
  if (at.end <= now) throw new AgentError("Esa comida ya pasó.");
  const minuteOf = (t: number) => (t - midnight) / MINUTE;
  return { at, midnight, start: minuteOf(at.start), end: minuteOf(at.end) };
}

function mealDuring(data: AppData, meal: MealDay, now: number) {
  const { at, start, end } = mealNow(data, meal, now);
  if (eventsUnder(data, at).length === 0) throw new AgentError("No hay un evento a esa hora.");
  return { start, end };
}

/** The minute a meal moves to: awake, still ahead and in order with the others. */
function mealStart(data: AppData, meal: MealDay, hour: unknown, now: number): number {
  const { midnight, start, end } = mealNow(data, meal, now);
  const long = end - start;
  const { wake, bed } = wakingDay(data, now, meal.date);
  const typed = clock(hour, "hora");
  // After midnight it still belongs to the day before.
  const minute = typed < wake && typed + 1440 + long <= bed ? typed + 1440 : typed;
  if (minute < wake || minute + long > bed) throw new AgentError("A esa hora estás dormido.");
  if (midnight + minute * MINUTE <= now) throw new AgentError("Esa hora ya pasó.");
  if (mealOutOfOrder(data, now, meal.date, meal.kind, minute, long))
    throw new AgentError("Las comidas van en orden, de desayuno a cena.");
  return minute;
}

// ---- the Bandeja ----

export function eventOf(data: AppData, id: unknown): AppEvent {
  const e = visibleEvents(data).find((x) => x.id === id);
  if (!e) throw new AgentError(`No existe el evento «${shown(id)}».`);
  return e;
}

function chooseOption(data: AppData, a: Args, now: number): Step {
  const r = refreshPlan(data, now);
  const { options } = decisions(r.input, r.result, { data, now });
  if (!options.some((o) => o.id === a.id))
    throw new AgentError("Esa opción ya no está: mirá «bandeja» con ver.");
  return { type: "applyOption", optionId: String(a.id) };
}

/** What each answer takes in `id`, and the step it is. */
const ANSWERS = {
  elegir_opcion: chooseOption,
  deshacer_decision: (data, a) => {
    if (!data.applied?.some((d) => d.id === a.id)) throw new AgentError("No existe esa decisión.");
    return { type: "undoDecision", id: String(a.id) };
  },
  aceptar_cambio: (data, a) => ({ type: "acceptProposal", id: proposal(data, a) }),
  rechazar_cambio: (data, a) => ({ type: "rejectProposal", id: proposal(data, a) }),
  aceptar_detectada: (data, a) => ({ type: "review", taskId: detected(data, a), keep: true }),
  ignorar_detectada: (data, a) => ({ type: "review", taskId: detected(data, a), keep: false }),
  asignar_materia: (data, a) => ({
    type: "assignSubject",
    taskId: evaluation(data, a.id).id,
    activityId: subject(data, a.materia).id,
  }),
  clase_es_materia: (data, a) => ({
    type: "classTitle",
    title: classTitle(data, a),
    as: "materia",
  }),
  clase_es_evento: (data, a) => ({ type: "classTitle", title: classTitle(data, a), as: "event" }),
  clase_es_de: (data, a) => ({
    type: "classOf",
    title: classTitle(data, a),
    activityId: subject(data, a.materia).id,
  }),
  es_materia: (data, a) => ({ type: "sortActivity", activityId: unsorted(data, a), as: "materia" }),
  es_rutina: (data, a) => ({ type: "sortActivity", activityId: unsorted(data, a), as: "rutina" }),
  dejar_la_materia: (data, a) => {
    if (!pendingSplits(data).some((s) => s.routine.id === a.id))
      throw new AgentError("Esa pregunta ya no está en la Bandeja.");
    return { type: "keepSplit", routine: String(a.id) };
  },
  mezclar_materias_hoy: (data, _a, now) => ({
    type: "relaxContext",
    until: endOfDay(data.settings.timezone, now),
  }),
  mover_evento: (data, a, now) => {
    const e = eventOf(data, a.id);
    if (!e.flexible) throw new AgentError(`«${e.title}» no es un evento que se pueda mover.`);
    const start = instantOf(data, a.a, "a", now);
    if (start <= now) throw new AgentError("Esa hora ya pasó.");
    return { type: "moveEvent", eventId: e.id, start, end: start + (e.end - e.start) };
  },
  evento_a_su_hora: (data, a) => {
    if (!data.movedEvents?.some((m) => m.eventId === a.id))
      throw new AgentError("Ese evento no está movido.");
    return { type: "unmoveEvent", eventId: String(a.id) };
  },
} satisfies Record<string, typeof chooseOption>;

export const INBOX_ANSWERS = Object.keys(ANSWERS) as (keyof typeof ANSWERS)[];

function proposal(data: AppData, a: Args): string {
  if (!data.proposals.some((p) => p.id === a.id))
    throw new AgentError("Ese cambio propuesto ya no está.");
  return String(a.id);
}

function detected(data: AppData, a: Args): string {
  const t = evaluation(data, a.id);
  if (!t.needsReview) throw new AgentError(`«${t.title}» no espera respuesta.`);
  return t.id;
}

function classTitle(data: AppData, a: Args): string {
  const found = newClassTitles(data).find((c) => c.key === a.id || c.title === a.id);
  if (!found) throw new AgentError("Esa clase ya no espera respuesta.");
  return found.title;
}

function unsorted(data: AppData, a: Args): string {
  const found = unsortedActivities(data).find((x) => x.id === a.id);
  if (!found) throw new AgentError("Esa actividad ya está ordenada.");
  return found.id;
}

export function answerInbox(data: AppData, args: Args, now: number): AppData {
  const answer: typeof chooseOption = ANSWERS[oneOf(args.accion, "accion", INBOX_ANSWERS)];
  return run(data, now, [answer(data, args, now)]);
}
