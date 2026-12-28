import {
  aliasesFit,
  bool,
  broken,
  type Check,
  called,
  dupes,
  firstBroken,
  instant,
  int,
  isRec,
  list,
  MEALS,
  name,
  num,
  type Ok,
  oneOf,
  opt,
  type Rec,
  type Rule,
  STATUSES,
  shortStrings,
  str,
  TOO_MANY_ALIASES,
  text,
  upTo,
} from "./backupChecks.js";
import { overridesProblem, unitsProblem } from "./backupExtras.js";
import {
  ADDRESS_MAX,
  BACKUP_MINUTES_MAX,
  BACKUP_TEXT_MAX,
  BLOCK_ID_MAX,
  isRealDate,
  RECORD_UNITS_MAX,
  SESSIONS_PER_WEEK_MAX,
  SOURCE_EVENT_ID_MAX,
  SYNC_KEY_MAX,
  UNITS_PER_TASK_MAX,
} from "./limits.js";

export {
  allOf,
  arrayOf,
  bool,
  dupes,
  instant,
  int,
  isRec,
  list,
  listOf,
  name,
  num,
  type Ok,
  oneOf,
  opt,
  type Rec,
  type Rule,
  shape,
  shortStrings,
  str,
  strings,
  type Test,
  text,
} from "./backupChecks.js";
export { dropBadExtras, looseBlockTests, looseProposalTests } from "./backupExtras.js";

const settingsProblem: Check = (d) => {
  const s = d.settings;
  if (!isRec(s)) return null;
  const rules: Rule[] = [
    [
      "timezone",
      (v) => typeof v === "string" && v.length >= 1 && v.length <= 64,
      "la zona horaria no es válida",
    ],
    ["slotMinutes", oneOf15, "los bloques tienen que ser de 15, 30 o 60 minutos"],
    ["maxActivitiesPerDay", int(1, 50), "las materias por día tienen que ser un entero de 1 a 50"],
    [
      "warnSlackMinutes",
      int(0, 10_080),
      "el aviso de margen tiene que ser un entero de 0 a 10080 minutos",
    ],
  ];
  const found = broken("Ajustes:", s, rules);
  if (found) return found;
  return JSON.stringify(s).length > 65_536
    ? "Los ajustes del respaldo son demasiado grandes."
    : null;
};

function oneOf15(v: unknown) {
  return v === 15 || v === 30 || v === 60;
}

const hoursRange = (r: unknown) =>
  isRec(r) &&
  int(0, 1440)(r.start, r) &&
  int(0, 1440)(r.end, r) &&
  (r.end as number) > (r.start as number);

/** A routine's valid hours: a range for every day and ranges (or null) for weekdays 0 to 6. */
export const validHoursOk: Ok = (v) =>
  isRec(v) &&
  Object.keys(v).every((k) => k === "all" || k === "days") &&
  (v.all === undefined || hoursRange(v.all)) &&
  (v.days === undefined ||
    (isRec(v.days) &&
      Object.entries(v.days).every(
        // null: «No ese día».
        ([k, r]) => /^[0-6]$/.test(k) && (r === null || hoursRange(r)),
      )));

const activityRules = (): Rule[] => [
  [
    "validHours",
    opt(validHoursOk),
    "tiene un horario válido que no son rangos de 0 a 1440 minutos, con el fin después del inicio",
  ],
  ["id", str, "tiene un identificador que no es texto"],
  ["name", name, `tiene un nombre vacío o de más de ${BACKUP_TEXT_MAX} caracteres`],
  ["kind", opt(oneOf("materia", "rutina")), "tiene un tipo que no es materia ni rutina"],
  [
    "maxSessionMinutes",
    int(1, 1440),
    "tiene una sesión máxima que no son minutos enteros de 1 a 1440",
  ],
  [
    "minBlockMinutes",
    int(1, 1440),
    "tiene un bloque mínimo que no son minutos enteros de 1 a 1440",
  ],
  [
    "preferred",
    opt(
      (p) =>
        isRec(p) &&
        int(0, 1440)(p.start, p) &&
        int(0, 1440)(p.end, p) &&
        (p.end as number) > (p.start as number),
    ),
    "tiene un horario preferido que no son minutos enteros de 0 a 1440, con el fin después del inicio",
  ],
  [
    "studyMinutes",
    opt(int(1, 1440)),
    "tiene minutos de estudio entre descansos que no son un entero de 1 a 1440",
  ],
  ["breakMinutes", opt(int(0, 1440)), "tiene minutos de descanso que no son un entero de 0 a 1440"],
  [
    "aliases",
    opt(shortStrings),
    `tiene alias que no son texto de hasta ${BACKUP_TEXT_MAX} caracteres`,
  ],
  ["aliases", opt(aliasesFit), TOO_MANY_ALIASES],
];

const activitiesProblem: Check = (d) =>
  firstBroken(
    list(d.activities),
    (a) => `La materia ${called(a, "name", "sin nombre")}`,
    activityRules(),
  );

const unitRules = (): Rule[] => [
  ["id", str, "tiene una parte con un identificador que no es texto"],
  [
    "estimateMinutes",
    (v) => Number.isInteger(v),
    "tiene una parte con minutos que no son un número entero",
  ],
  ["weight", opt(int(0, 100)), "tiene una parte con un peso que no es un entero de 0 a 100"],
  ["doneAt", opt(instant), "tiene una parte con una fecha de hecho que no es válida"],
  ["doneByHand", opt(bool), "tiene una parte con un dato de «marcada a mano» que no es sí o no"],
];

const taskRules = (): Rule[] => [
  ["id", str, "tiene un identificador que no es texto"],
  ["activityId", str, "tiene una materia con un identificador que no es texto"],
  ["title", name, `tiene el título vacío o de más de ${BACKUP_TEXT_MAX} caracteres`],
  ["kind", oneOf("deliverable", "habit"), "tiene un tipo que no es entrega ni hábito"],
  [
    "status",
    oneOf("active", "done", "dropped"),
    "tiene un estado que no es activa, hecha ni descartada",
  ],
  ["priority", int(1, 3), "tiene una prioridad que no es 1, 2 ni 3"],
  [
    "estimateMinutes",
    int(0, BACKUP_MINUTES_MAX),
    `tiene minutos estimados que no son enteros de 0 a ${BACKUP_MINUTES_MAX}`,
  ],
  [
    "minMinutes",
    int(0, BACKUP_MINUTES_MAX),
    `tiene un mínimo que no son minutos enteros de 0 a ${BACKUP_MINUTES_MAX}`,
  ],
  [
    "sessionsPerWeek",
    opt(int(1, SESSIONS_PER_WEEK_MAX)),
    `tiene sesiones por semana que no son un entero de 1 a ${SESSIONS_PER_WEEK_MAX}`,
  ],
  ["sessionMinutes", opt(int(1, 1440)), "tiene una sesión que no son minutos enteros de 1 a 1440"],
  [
    "maxPerDayMinutes",
    opt(int(1, 1440)),
    "tiene un máximo por día que no son minutos enteros de 1 a 1440",
  ],
  [
    "sourceRole",
    opt(oneOf("parcial", "entrega", "presentacion")),
    "tiene un origen que no es parcial, entrega ni presentación",
  ],
  [
    "sourceEventId",
    opt(upTo(SOURCE_EVENT_ID_MAX)),
    `tiene un evento de origen que no es texto de hasta ${SOURCE_EVENT_ID_MAX} caracteres`,
  ],
  ["skipUntil", opt(instant), "tiene una fecha de pausa que no es válida"],
  ["endedAt", opt(instant), "tiene una fecha de fin que no es válida"],
  ["autoDroppedAt", opt(instant), "tiene una fecha de descarte que no es válida"],
  ["createdAt", opt(instant), "tiene una fecha de creación que no es válida"],
  ["units", (v) => Array.isArray(v), "no tiene la lista de partes"],
];

export const taskIssue = (t: Rec): string | null =>
  broken(`La tarea ${called(t, "title", "sin título")}`, t, taskRules()) ??
  (list(t.units).length > UNITS_PER_TASK_MAX
    ? `La tarea ${called(t, "title", "sin título")} tiene más de ${UNITS_PER_TASK_MAX} partes: dividila en varias tareas.`
    : null) ??
  firstBroken(list(t.units), () => `La tarea ${called(t, "title", "sin título")}`, unitRules());

const tasksProblem: Check = (d) => {
  for (const t of list(d.tasks)) {
    const found = taskIssue(t);
    if (found) return found;
  }
  return null;
};

const checkInRules = (): Rule[] => [
  ["id", str, "tiene un identificador que no es texto"],
  ["blockId", str, "no dice de qué bloque es"],
  [
    "blockId",
    upTo(BLOCK_ID_MAX),
    `tiene un identificador de bloque de más de ${BLOCK_ID_MAX} caracteres`,
  ],
  ["taskId", str, "tiene una tarea con un identificador que no es texto"],
  ["status", oneOf(...STATUSES), "tiene un estado que no es hecho, perdido ni parcial"],
  [
    "minutesDone",
    int(0, BACKUP_MINUTES_MAX),
    `tiene minutos que no son un entero de 0 a ${BACKUP_MINUTES_MAX}`,
  ],
  [
    "unitIds",
    (v) => Array.isArray(v) && v.every((u) => str(u)),
    "tiene partes con identificadores que no son texto",
  ],
  [
    "unitIds",
    (v) => (v as unknown[]).length <= RECORD_UNITS_MAX,
    `tiene más de ${RECORD_UNITS_MAX} partes`,
  ],
  ["createdAt", instant, "tiene una fecha que no es válida"],
  ["origin", opt(oneOf("undo", "slept")), "tiene un origen que no es «undo» ni «slept»"],
];

const checkInsProblem: Check = (d) =>
  firstBroken(list(d.checkIns), () => "Un registro de tareas", checkInRules());

const blockRules = (): Rule[] => [
  ["id", opt(upTo(BLOCK_ID_MAX)), `tiene un identificador de más de ${BLOCK_ID_MAX} caracteres`],
  ["taskId", str, "tiene una tarea con un identificador que no es texto"],
  ["level", opt(oneOf("ok", "warn", "critical")), "tiene un nivel que no es ok, warn ni critical"],
  ["soft", opt(bool), "tiene un dato de «libre» que no es sí o no"],
];

// A pinned block is written as a block of the plan too.
const planProblem: Check = (d) =>
  firstBroken([...list(d.plan), ...list(d.pins)], () => "Un bloque del plan", blockRules());

const placeRules = (): Rule[] => [
  ["id", str, "tiene un identificador que no es texto"],
  ["name", name, `tiene un nombre vacío o de más de ${BACKUP_TEXT_MAX} caracteres`],
  ["aliases", shortStrings, `tiene alias que no son texto de hasta ${BACKUP_TEXT_MAX} caracteres`],
  ["aliases", aliasesFit, TOO_MANY_ALIASES],
  [
    "address",
    opt(upTo(ADDRESS_MAX)),
    `tiene una dirección que no es texto de hasta ${ADDRESS_MAX} caracteres`,
  ],
  ["isHome", opt(bool), "tiene un dato de «es mi casa» que no es sí o no"],
  ["travelMode", opt(oneOf("car", "bus")), "tiene una forma de llegar que no es auto ni ómnibus"],
];

const placesProblem: Check = (d) => {
  const places = list(d.places);
  const found = firstBroken(
    places,
    (p) => `El lugar ${called(p, "name", "sin nombre")}`,
    placeRules(),
  );
  if (found) return found;
  if (dupes(places.map((p) => p.id))) return "El respaldo tiene lugares repetidos.";
  if (places.filter((p) => p.isHome === true).length > 1)
    return "El respaldo tiene más de un lugar marcado como casa.";
  const known = new Set(places.map((p) => p.id));
  const trips = list(d.travelTimes);
  const lost = trips.some((t) => !known.has(t.from) || !known.has(t.to));
  if (lost) return "Un traslado apunta a un lugar que no está en el respaldo.";
  if (dupes(trips.map((t) => `${String(t.from)}>${String(t.to)}`)))
    return "El respaldo tiene un traslado repetido.";
  return null;
};

/** A map pin: a latitude and a longitude in range. */
const pinOk: Ok = (v) =>
  isRec(v) && num(v.lat) && num(v.lon) && Math.abs(v.lat) <= 90 && Math.abs(v.lon) <= 180;

/** `source:id`, with an id the database holds. */
const syncKeyOk: Ok = (v, x) =>
  typeof v === "string" && v.length <= `${String(x?.source ?? "")}:`.length + SYNC_KEY_MAX;

const LONG_KEY = `de más de ${SYNC_KEY_MAX} caracteres`;

const eventRules: Rule[] = [
  ["id", syncKeyOk, `tiene un identificador ${LONG_KEY}`],
  ["calendarId", opt(syncKeyOk), `tiene un calendario con un identificador ${LONG_KEY}`],
  ["location", opt(text), "tiene una ubicación que no es texto"],
  ["pin", opt(pinOk), "tiene un pin de mapa que no es válido"],
  ["link", opt(text), "tiene un enlace que no es texto"],
  ["calendarId", opt(text), "tiene un calendario que no es texto"],
  ["source", opt(oneOf("google", "icloud", "demo")), "tiene un origen desconocido"],
  ["allDay", opt(bool), "tiene un dato de «todo el día» que no es sí o no"],
  ["tentative", opt(bool), "tiene un dato de «tentativo» que no es sí o no"],
];

const eventsProblem: Check = (d) =>
  firstBroken(list(d.events), (e) => `El evento ${called(e, "title", "sin título")}`, eventRules);

// The meals of the days gone by (§5): a run is a meal of a weekday at one time from a day to another.
const mealRunWhen = (r: Rec): boolean =>
  MEALS.includes(r.meal as string) &&
  int(0, 6)(r.weekday) &&
  isRealDate(r.from) &&
  (r.to === undefined || (isRealDate(r.to) && r.to >= r.from));

const mealRunSpan = (r: Rec): boolean =>
  int(0, 2880)(r.start) &&
  int(0, 2880)(r.end) &&
  (r.end as number) >= (r.start as number) &&
  opt(str)(r.placeId);

const mealRunOk = (r: unknown): boolean => isRec(r) && mealRunWhen(r) && mealRunSpan(r);

const mealRunsProblem: Check = (d) => {
  const frozen = d.mealsFrozenThrough;
  if (frozen !== undefined && !isRealDate(frozen))
    return "El respaldo tiene una fecha de comidas pasadas que no existe.";
  const runs = d.mealRuns;
  if (runs === undefined) return null;
  if (!Array.isArray(runs)) return "Las comidas pasadas del respaldo no son una lista.";
  const bad = runs.find((r) => !mealRunOk(r));
  if (bad !== undefined) return "Una comida pasada del respaldo tiene datos que no son válidos.";
  const open = (runs as Rec[])
    .filter((r) => r.to === undefined)
    .map((r) => `${String(r.meal)}${String(r.weekday)}`);
  return dupes(open) ? "El respaldo tiene comidas pasadas repetidas." : null;
};

const CHECKS: Check[] = [
  settingsProblem,
  activitiesProblem,
  tasksProblem,
  unitsProblem,
  checkInsProblem,
  planProblem,
  placesProblem,
  overridesProblem,
  eventsProblem,
  mealRunsProblem,
];

/** The first thing in the file the database or the screens could not take, said for the user, or null. */
export function backupProblem(d: Rec): string | null {
  for (const check of CHECKS) {
    const found = check(d);
    if (found) return found;
  }
  return null;
}
