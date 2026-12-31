// What an assistant can change of Ajustes: Mi semana, the rules, the cuatrimestre and so on.
import {
  AgentError,
  type Args,
  given,
  ids,
  KINDS,
  list,
  minutes,
  run,
  type Step,
  shown,
} from "./agent.js";
import { clock, dateOf, oneOf, said, weekday, when, yes } from "./agentTime.js";
import { DEFAULTS } from "./calendars.js";
import { addDays, localParts } from "./engine.js";
import { minutesToHhmm } from "./format.js";
import type { AppData, CalendarRole, DetectedKind, Preferences } from "./model.js";
import { nextWeekStart } from "./planning.js";
import { dayOf, formOf, type WeekFormValues, weekProblems } from "./weekForm.js";

const DAY_FIELDS: [string, keyof WeekFormValues][] = [
  ["me_levanto", "wake"],
  ["me_acuesto", "bed"],
  ["nada_de_estudio_desde", "freeFrom"],
  ["desayuno", "breakfast"],
  ["almuerzo", "lunch"],
  ["merienda", "snack"],
  ["cena", "dinner"],
];
const DAY_MINUTES: [string, keyof WeekFormValues][] = [
  ["arreglarse_minutos", "morning"],
  ["desayuno_minutos", "breakfastMin"],
  ["almuerzo_minutos", "lunchMin"],
  ["merienda_minutos", "snackMin"],
  ["cena_minutos", "dinnerMin"],
];

/** Mi semana: the days named, with what the change says over what each one has. */
export function changeWeek(data: AppData, args: Args, now: number): AppData {
  const days = ids(args, "dias").map((d) => weekday(d, "dias"));
  if (days.length === 0) throw new AgentError("Falta «dias».");
  const given_ = new Map(Object.entries(args));
  const patch = Object.fromEntries([
    ...DAY_FIELDS.filter(([k]) => given(given_.get(k))).map(([k, f]) => [
      f,
      minutesToHhmm(clock(given_.get(k), k)),
    ]),
    ...DAY_MINUTES.filter(([k]) => given(given_.get(k))).map(([k, f]) => [
      f,
      String(minutes(given_.get(k), k, 0, 240)),
    ]),
  ]) as Partial<WeekFormValues>;
  if (Object.keys(patch).length === 0) throw new AgentError("No dijiste qué cambiar.");
  const week = data.settings.week.map((d, i) => {
    if (!days.includes(i)) return d;
    const form = { ...formOf(d), ...patch };
    const problem = weekProblems(form).at(0);
    if (problem) throw new AgentError(problem.message);
    return dayOf(form);
  });
  return run(data, now, [{ type: "settings", settings: { ...data.settings, week } }]);
}

function semesterOf(args: Args, now: number, today: string) {
  const start = dateOf(args.cuatrimestre_empieza, "cuatrimestre_empieza", now);
  const end = dateOf(args.cuatrimestre_termina, "cuatrimestre_termina", now);
  if (end <= start) throw new AgentError("El cuatrimestre termina después de empezar.");
  if (end > addDays(start, 366)) throw new AgentError("Un cuatrimestre dura como mucho 12 meses.");
  if (end < today) throw new AgentError("Ese cuatrimestre ya terminó.");
  return { start, end };
}

function notificationsOf(args: Args): NonNullable<Preferences["notifications"]> {
  const flag = (k: string) => {
    const v = new Map(Object.entries(args)).get(k);
    return given(v) ? yes(v, k) : undefined;
  };
  const out = {
    critical: flag("antes_de_bloques_criticos"),
    leadMinutes: given(args.minutos_antes)
      ? minutes(args.minutos_antes, "minutos_antes", 1, 120)
      : undefined,
    proposals: flag("choques"),
    sunday: flag("planificar_el_domingo"),
    sundayAt: given(args.hora_del_domingo)
      ? clock(args.hora_del_domingo, "hora_del_domingo")
      : undefined,
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}

/** The hours a detected parcial, entrega or presentación starts with. */
function effortsOf(data: AppData, args: Args): Preferences["importDefaults"] {
  const all = new Map(Object.entries({ ...DEFAULTS, ...data.preferences?.importDefaults }));
  for (const d of list(args, "horas_detectadas")) {
    const kind: DetectedKind = oneOf(d.tipo, "tipo", KINDS);
    const was = all.get(kind) ?? DEFAULTS.entrega;
    const estimate = minutes(d.minutos ?? was.estimate, "minutos", 1, 200 * 60);
    const least = d.minimo_minutos ?? Math.min(was.min, estimate);
    const min = minutes(least, "minimo_minutos", 0, estimate);
    all.set(kind, { estimate, min, priority: was.priority });
  }
  return Object.fromEntries(all) as Preferences["importDefaults"];
}

function rulesOf(data: AppData, args: Args, now: number): AppData["settings"] {
  const figure = (key: string, v: unknown, min: number, max: number) =>
    when(v, () => minutes(v, key, min, max));
  const next = args.semana_proxima_planificada === true;
  return {
    ...data.settings,
    ...said({
      maxActivitiesPerDay: figure("materias_por_dia", args.materias_por_dia, 1, 10),
      travelMarginMinutes: figure("margen_minutos", args.margen_minutos, 0, 240),
      warnSlackMinutes: figure("avisar_margen_minutos", args.avisar_margen_minutos, 0, 10080),
      weekPlannedFor: next ? nextWeekStart(data.settings.timezone, now) : undefined,
    }),
  };
}

function preferencesOf(data: AppData, args: Args, now: number): Preferences {
  const today = localParts(data.settings.timezone, now).date;
  const semester = [args.cuatrimestre_empieza, args.cuatrimestre_termina].some(given);
  return {
    ...data.preferences,
    ...said({
      semester: semester ? semesterOf(args, now, today) : undefined,
      holidaysOff: when(args.feriados_como_domingo, () =>
        yes(args.feriados_como_domingo, "feriados_como_domingo"),
      ),
      importDefaults: when(args.horas_detectadas, () => effortsOf(data, args)),
      notifications: when(args.avisos, () => ({
        ...data.preferences?.notifications,
        ...notificationsOf(args.avisos as Args),
      })),
    }),
  };
}

/** Rules, cuatrimestre, holidays, detected hours, notices and the week already planned. */
export function changeSettings(data: AppData, args: Args, now: number): AppData {
  const settings = rulesOf(data, args, now);
  const preferences = preferencesOf(data, args, now);
  const changed = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
  const steps: Step[] = [];
  if (changed(settings, data.settings)) steps.push({ type: "settings", settings });
  if (changed(preferences, data.preferences ?? {}))
    steps.push({ type: "preferences", preferences });
  if (args.aplicar_a_las_detectadas === true) steps.push({ type: "resetDetected" });
  if (steps.length === 0) throw new AgentError("Eso ya estaba así: no hay nada para cambiar.");
  if (steps.length === 1) return run(data, now, steps);
  return run(data, now, [{ type: "batch", label: "cambiar Ajustes", actions: steps }]);
}

export const ROLES = [
  "busy",
  "ignore",
  "parcial",
  "entrega",
  "presentacion",
  "clases",
  "flexible",
] as const satisfies readonly CalendarRole[];

export function calendarRole(data: AppData, args: Args, now: number): AppData {
  const c = data.calendars?.find((x) => x.id === args.calendario || x.name === args.calendario);
  if (!c) throw new AgentError(`No existe el calendario «${shown(args.calendario)}».`);
  return run(data, now, [
    { type: "calendarRole", calendarId: c.id, role: oneOf(args.uso, "uso", ROLES) },
  ]);
}
