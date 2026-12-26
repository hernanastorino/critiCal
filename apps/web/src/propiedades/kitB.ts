// Shared by the property tests of the app's state: whole starting points (both demos and small
// made-up accounts) and commands, which turn random numbers into an action that is valid there.
import fc from "fast-check";
import { defaultSettings, demoData, emptyData, TIMEZONE } from "../demo.js";
import { pruebasData } from "../demoPruebas.js";
import { type Activity, addDays, localParts, type PlanBlock, zonedInstant } from "../engine.js";
import { type AppData, type AppEvent, type AppTask, PALETTE } from "../model.js";
import { endOfDay, pendingConfirmations, standingCheckIns } from "../planning.js";
import { type Action, type DistributiveOmit, reducer, seedHistory } from "../store.js";
import { pastSubjectIds } from "../subjectTerm.js";

export const TZ = TIMEZONE;
export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

export type Step = DistributiveOmit<Action, "now">;
export interface Start {
  kind: string;
  now: number;
  data: AppData;
}

/** `list` at a random position (any natural number); undefined when it is empty. */
export const at = <T>(list: readonly T[], n: number): T | undefined => list.at(n % list.length);
export const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x));
export const act = (d: AppData, step: Step, now: number): AppData =>
  reducer(d, { ...step, now } as Action);
export const refreshed = (d: AppData, now: number) => act(d, { type: "refresh" }, now);

// --- When -----------------------------------------------------------------------------------

const MONDAY = "2026-11-23";
/** Any minute of a whole week, at a quarter of an hour. */
export const anyNow: fc.Arbitrary<number> = fc
  .record({ day: fc.nat(6), quarter: fc.nat(95) })
  .map(({ day, quarter }) => zonedInstant(TZ, addDays(MONDAY, day), quarter * 15));

// --- The demos ------------------------------------------------------------------------------

const seeded = new Map<string, AppData>();

function demoAt(kind: string, now: number): AppData {
  const key = `${kind}@${now}`;
  const have = seeded.get(key);
  if (have) return have;
  // Refreshed too: early on Monday there is no history to seed and the plan is still empty.
  const raw = kind === "pruebas" ? pruebasData(now) : demoData(now);
  const data = refreshed(seedHistory(raw, now), now);
  seeded.set(key, data);
  return data;
}

/** Both demos, any day of the week, from early to late. */
export const demos: fc.Arbitrary<Start> = fc
  .record({
    kind: fc.constantFrom("demo", "pruebas"),
    day: fc.nat(6),
    hour: fc.constantFrom(6.5, 9, 12.25, 15, 18, 21.5, 23),
  })
  .map(({ kind, day, hour }) => {
    const now = zonedInstant(TZ, addDays(MONDAY, day), hour * 60);
    return { kind, now, data: demoAt(kind, now) };
  });

// --- Small accounts: a plan costs a millisecond or two ---------------------------------------

const quarters = (min: number, max: number) => fc.integer({ min, max }).map((n) => n * 15);

const delivery = fc.record({
  estimate: quarters(2, 40),
  /** Share of the estimate that is the minimum, in quarters. */
  share: fc.nat(4),
  due: fc.integer({ min: 1, max: 12 }),
  dueHour: fc.constantFrom(8, 14, 23),
  parts: fc.array(quarters(1, 12), { maxLength: 4 }),
  weighed: fc.boolean(),
  exam: fc.boolean(),
  priority: fc.integer({ min: 1, max: 3 }),
  subject: fc.nat(1),
  waits: fc.constantFrom(undefined, undefined, undefined, 1, 3),
});

const routine = fc.record({
  times: fc.integer({ min: 1, max: 7 }),
  minutes: fc.constantFrom(30, 45, 60, 90),
  hours: fc.constantFrom(undefined, undefined, [9, 13], [17, 21], [7, 9]),
  offDay: fc.constantFrom(undefined, 0, 3, 6),
  /** Days ago it was made (undefined: before that was kept). */
  made: fc.constantFrom(undefined, undefined, 0, 2, 9),
});

const event = fc.record({
  day: fc.nat(13),
  quarter: fc.integer({ min: 28, max: 88 }),
  quarters: fc.integer({ min: 2, max: 16 }),
  kind: fc.constantFrom("busy", "busy", "place", "place", "address", "flexible", "class", "exam"),
});

const week = fc.record({
  wake: fc.constantFrom(6, 7.5, 9),
  morning: fc.constantFrom(0, 30, 90),
  bed: fc.constantFrom(22, 0, 1),
  lunch: fc.constantFrom(12, 13, 14),
  free: fc.constantFrom(17, 19.5, 22),
  snack: fc.boolean(),
});

type Week = typeof week extends fc.Arbitrary<infer T> ? T : never;

const calm = {
  now: anyNow,
  deliveries: fc.array(delivery, { minLength: 1, maxLength: 4 }),
  routines: fc.array(routine, { maxLength: 2 }),
  study: fc.constantFrom(0, 0, 60, 150, 330),
  events: fc.array(event, { maxLength: 6 }),
  week,
};
const spec = fc.record(calm);
type Spec = typeof spec extends fc.Arbitrary<infer T> ? T : never;

/** Deliveries that ask for more than the days to their date hold: the Bandeja has to ask. */
const heavy = delivery.map((d) => ({
  ...d,
  estimate: 300 + d.estimate * 2,
  share: Math.max(d.share, 2),
  due: 1 + (d.due % 4),
  parts: d.parts.map((m) => m * 3),
}));
const tightSpec = fc.record({
  ...calm,
  deliveries: fc.array(heavy, { minLength: 1, maxLength: 3 }),
});

function weekOf(w: Week): AppData["settings"]["week"] {
  const h = (hour: number, minutes: number) => ({ start: hour * 60, end: hour * 60 + minutes });
  return defaultSettings.week.map(() => ({
    wake: w.wake * 60,
    morningMinutes: w.morning,
    bed: w.bed * 60,
    freeFrom: w.free * 60,
    meals: [
      { kind: "desayuno" as const, ...h(w.wake, 30) },
      { kind: "almuerzo" as const, ...h(w.lunch, 60) },
      ...(w.snack ? [{ kind: "merienda" as const, ...h(17, 30) }] : []),
      { kind: "cena" as const, ...h(20.5, 45) },
    ],
  }));
}

const subject = (id: string, name: string, n: number): Activity => ({
  id,
  name,
  color: PALETTE.at(n) ?? "#000000",
  academic: true,
  kind: "materia",
  maxSessionMinutes: 120,
  minBlockMinutes: 30 + 30 * n,
});

const SUBJECTS = [
  subject("mat", "Matemática", 0),
  subject("his", "Historia", 1),
  subject("geo", "Geografía", 2),
];
const SUBJECT_IDS = SUBJECTS.map((a) => a.id);

function deliveryTask(s: Spec["deliveries"][number], i: number, now: number): AppTask {
  const date = addDays(localParts(TZ, now).date, s.due);
  const minimum = Math.floor((s.estimate * s.share) / 60) * 15;
  return {
    id: `t${i}`,
    activityId: SUBJECT_IDS.at(s.subject) ?? "mat",
    title: s.exam ? `Parcial ${i}` : `Trabajo ${i}`,
    kind: "deliverable",
    deadline: zonedInstant(TZ, date, s.dueHour * 60),
    estimateMinutes: s.estimate,
    minMinutes: minimum,
    priority: s.priority,
    status: "active",
    ...(s.exam && { exam: true }),
    ...(s.waits !== undefined && { startAfter: { daysBefore: s.waits } }),
    units: s.parts.map((minutes, u) => ({
      id: `t${i}u${u}`,
      title: `Tema ${u}`,
      estimateMinutes: minutes,
      ...(s.weighed && { weight: 10 + 7 * u }),
    })),
  };
}

function routineOf(s: Spec["routines"][number], i: number, now: number) {
  const [from, to] = s.hours ?? [];
  const all = from !== undefined && to !== undefined && { all: { start: from * 60, end: to * 60 } };
  const days = s.offDay !== undefined && { days: { [s.offDay]: null } };
  const activity: Activity = {
    id: `r${i}`,
    name: `Rutina ${i}`,
    color: PALETTE.at(3 + i) ?? "#000000",
    academic: false,
    kind: "rutina",
    maxSessionMinutes: Math.max(s.minutes, 30),
    minBlockMinutes: Math.min(s.minutes, 60),
    ...((all || days) && { validHours: { ...all, ...days } }),
  };
  const task: AppTask = {
    id: `h${i}`,
    activityId: activity.id,
    title: activity.name,
    kind: "habit",
    estimateMinutes: 0,
    minMinutes: s.times * s.minutes,
    sessionsPerWeek: s.times,
    sessionMinutes: s.minutes,
    ...(s.made !== undefined && { createdAt: now - s.made * DAY }),
    priority: 2,
    status: "active",
    units: [],
  };
  return { activity, task };
}

const EVENT_EXTRAS = new Map<string, Partial<AppEvent>>([
  ["busy", {}],
  ["place", { location: "Facultad" }],
  ["address", { location: "Rivera 2000" }],
  ["flexible", { flexible: true }],
  ["class", { calendarId: "google:clases", source: "google" }],
  ["exam", { calendarId: "google:parciales", source: "google" }],
]);

function eventOf(s: Spec["events"][number], i: number, monday: string): AppEvent {
  const start = zonedInstant(TZ, addDays(monday, s.day), s.quarter * 15);
  const title = new Map([
    ["class", `Taller ${i}`],
    ["exam", `Parcial Historia ${i}`],
  ]).get(s.kind);
  return {
    id: `e${i}`,
    title: title ?? `Evento ${i}`,
    start,
    end: start + s.quarters * 15 * MIN,
    busy: true,
    source: "demo",
    ...EVENT_EXTRAS.get(s.kind),
  };
}

const study = (minutes: number): AppTask => ({
  id: "estudio",
  activityId: "mat",
  title: "Estudio Matemática",
  study: true,
  kind: "habit",
  estimateMinutes: minutes,
  minMinutes: minutes,
  sessionsPerWeek: Math.ceil(minutes / 60),
  sessionMinutes: 60,
  priority: 2,
  status: "active",
  units: [],
});

const CALENDARS: AppData["calendars"] = [
  { id: "google:clases", source: "google", externalId: "clases", name: "Clases", role: "clases" },
  {
    id: "google:parciales",
    source: "google",
    externalId: "parciales",
    name: "Parciales",
    role: "parcial",
  },
];

const PLACES: Pick<AppData, "places" | "travelTimes" | "spots"> = {
  places: [
    { id: "casa", name: "Casa", aliases: [], address: "Colonia 1000", isHome: true },
    { id: "facu", name: "Facultad", aliases: ["FING"], address: "Reissig 565" },
  ],
  travelTimes: [
    { from: "casa", to: "facu", minutes: 20, manual: true },
    { from: "facu", to: "casa", minutes: 25, manual: true },
  ],
  spots: [{ key: "rivera 2000", text: "Rivera 2000", minutes: 15, fresh: true }],
};

/** The account a spec describes, before anything is planned. */
function accountOf(s: Spec): AppData {
  const monday = addDays(MONDAY, 0);
  const routines = s.routines.map((r, i) => routineOf(r, i, s.now));
  return {
    ...emptyData(),
    owner: "cuenta",
    settings: { ...defaultSettings, week: weekOf(s.week) },
    activities: [...SUBJECTS, ...routines.map((r) => r.activity)],
    tasks: [
      ...s.deliveries.map((d, i) => deliveryTask(d, i, s.now)),
      ...routines.map((r) => r.task),
      ...(s.study > 0 ? [study(s.study)] : []),
    ],
    events: s.events.map((e, i) => eventOf(e, i, monday)),
    calendars: CALENDARS,
    ...PLACES,
  };
}

/** Planned since Monday morning (nothing answered yet), so there are blocks behind too. */
function lived(raw: AppData, now: number): AppData {
  const monday = zonedInstant(TZ, MONDAY, 5 * 60);
  return refreshed(refreshed(raw, Math.min(monday, now)), now);
}

const started = (s: Spec): Start => ({
  kind: "cuenta",
  now: s.now,
  data: lived(accountOf(s), s.now),
});
export const accounts: fc.Arbitrary<Start> = spec.map(started);
export const tight: fc.Arbitrary<Start> = tightSpec.map(started);

/** Mostly small accounts, and the demos. */
export const starts: fc.Arbitrary<Start> = fc.oneof(
  { arbitrary: accounts, weight: 4 },
  { arbitrary: demos, weight: 1 },
);

// --- Commands -------------------------------------------------------------------------------

/** Random numbers a command picks with: which one, how much, and one more choice. */
interface Picks {
  a: number;
  b: number;
  c: number;
}
type Command = (d: AppData, now: number, p: Picks) => Step | undefined;
const picks = fc.record({ a: fc.nat(997), b: fc.nat(997), c: fc.nat(997) });

const today = (now: number) => localParts(TZ, now).date;
const ahead = (d: AppData, now: number) => d.plan.filter((b) => b.start > now);
const isPin = (b: PlanBlock) => b.id.startsWith("pin:");
const live = (d: AppData) => d.tasks.filter((t) => t.status === "active");
const habits = (d: AppData) => live(d).filter((t) => t.kind === "habit");
const lengthOf = (b: PlanBlock) => (b.end - b.start) / MIN;

const answer: Command = (d, now, { a, b, c }) => {
  const block = at(pendingConfirmations(d, now), a);
  const task = d.tasks.find((t) => t.id === block?.taskId);
  if (!block || !task) return undefined;
  const status = at(["done", "missed", "partial"] as const, b) ?? "done";
  const open = task.units.filter((u) => !u.doneAt && !u.skipped);
  const unitIds = status === "missed" ? [] : open.slice(0, c % 3).map((u) => u.id);
  const share = status === "done" ? 1 : status === "partial" ? 0.5 : 0;
  return {
    type: "checkIn",
    checkIn: {
      id: `c${d.checkIns.length}-${a}${b}${c}`,
      blockId: block.id,
      taskId: task.id,
      status,
      minutesDone: lengthOf(block) * share,
      unitIds,
    },
  };
};

const correct: Command = (d, now, { a, b, c }) => {
  const old = at(
    standingCheckIns(d).filter((r) => r.origin !== "slept" && !r.blockId.startsWith("manual@")),
    a,
  );
  const task = d.tasks.find((t) => t.id === old?.taskId);
  const block = d.plan.find((x) => x.id === old?.blockId);
  if (!old || !task || !block || block.end > now) return undefined;
  const status = at(["missed", "partial", "done"] as const, b) ?? "missed";
  const units = task.units.map((u) => u.id).slice(0, c % 4);
  return {
    type: "checkIn",
    checkIn: {
      id: `x${d.checkIns.length}-${a}${b}${c}`,
      blockId: block.id,
      taskId: task.id,
      status,
      minutesDone: status === "missed" ? 0 : lengthOf(block) / 2,
      unitIds: status === "missed" ? [] : units,
    },
  };
};

const logSome: Command = (d, _now, { a, b, c }) => {
  const task = at(live(d), a);
  if (!task) return undefined;
  const ids = (done: boolean) => task.units.filter((u) => !!u.doneAt === done).map((u) => u.id);
  return {
    type: "logProgress",
    taskId: task.id,
    minutes: (b % 5) * 15,
    unitIds: ids(false).slice(0, c % 3),
    reopenUnitIds: b % 4 === 0 ? ids(true).slice(0, 1) : [],
    ...(task.units.length === 0 && task.kind === "deliverable" && c % 3 === 0
      ? { topics: 1 + (b % 6), topicsDone: a % 3 }
      : {}),
  };
};

const editTask: Command = (d, _now, { a, b, c }) => {
  const task = at(live(d), a);
  if (!task) return undefined;
  const change = at(
    [
      { title: `${task.title} v${c}` },
      { priority: 1 + (c % 3) },
      task.kind === "habit" ? { paused: true } : { estimateMinutes: 60 + (c % 20) * 30 },
      task.kind === "habit" ? {} : { deadline: (task.deadline ?? 0) + (c % 3) * DAY },
      { minMinutes: Math.min(task.minMinutes, (c % 6) * 30) },
    ],
    b,
  );
  return { type: "saveTask", task: { ...task, ...change } };
};

const close: Command = (d, _now, { a, b }) => {
  const task = at(live(d), a);
  const status = b % 3 === 0 ? ("done" as const) : ("dropped" as const);
  return task && { type: "saveTask", task: { ...task, status } };
};

const recover: Command = (d, _now, { a }) => {
  const task = at(
    d.tasks.filter((t) => t.status === "dropped"),
    a,
  );
  return task && { type: "unarchive", taskId: task.id, status: "active" };
};

const newTask: Command = (d, now, { a, b, c }) => {
  const activity = at(
    d.activities.filter((x) => x.kind !== "rutina"),
    a,
  );
  if (!activity) return undefined;
  const task: AppTask = {
    id: `n${d.tasks.length}-${a}${b}${c}`,
    activityId: activity.id,
    title: `Nueva ${b}`,
    kind: "deliverable",
    deadline: now + (1 + (b % 9)) * DAY,
    estimateMinutes: 60 + (c % 12) * 30,
    minMinutes: (c % 3) * 30,
    priority: 2,
    status: "active",
    units: [],
  };
  return { type: "saveTask", task };
};

const newRoutine: Command = (_d, _now, { a, b, c }) => ({
  type: "saveRoutine",
  name: `Hábito ${a}`,
  sessionsPerWeek: 1 + (b % 7),
  sessionMinutes: 30 + (c % 3) * 30,
});

const recur =
  (changes: readonly Extract<Action, { type: "recurrence" }>["change"][]): Command =>
  (d, _now, { a, b }) => {
    const task = at(habits(d), a);
    const change = at(changes, b);
    return task && change && { type: "recurrence", taskId: task.id, change };
  };

const pinOne: Command = (d, now, { a, b }) => {
  const block = at(ahead(d, now), a);
  // Around where it was, a quarter of an hour at a time; never before now.
  const start = block && Math.max(block.start + ((b % 41) - 20) * 15 * MIN, now + 15 * MIN);
  return block && start ? { type: "pin", blockId: block.id, start } : undefined;
};

const pinHere: Command = (d, now, { a }) => {
  const block = at(
    ahead(d, now).filter((b) => !isPin(b)),
    a,
  );
  return block && { type: "pin", blockId: block.id, start: block.start };
};

const pinRun: Command = (d, now, { a, b }) => {
  const free = ahead(d, now).filter((x) => !isPin(x));
  const from = free.length ? a % free.length : 0;
  const blockIds = free.slice(from, from + 1 + (b % 3)).map((x) => x.id);
  return blockIds.length ? { type: "pinAll", blockIds } : undefined;
};

const freePins = (d: AppData, now: number) => (d.pins ?? []).filter((p) => p.start > now);
const unpinOne: Command = (d, now, { a }) => {
  const pin = at(freePins(d, now), a);
  return pin && { type: "unpin", blockId: pin.id };
};
const unpinRun: Command = (d, now) => {
  const blockIds = freePins(d, now).map((p) => p.id);
  return blockIds.length ? { type: "unpinAll", blockIds } : undefined;
};

const dayChange: Command = (_d, now, { a, b, c }) => ({
  type: "override",
  override: {
    date: addDays(today(now), c % 3),
    ...(a % 3 !== 1 && { wake: 420 + (a % 12) * 30 }),
    ...(a % 3 !== 0 && { bed: 1260 + (b % 6) * 30 }),
  },
});

const KINDS = ["desayuno", "almuerzo", "cena"] as const;
const meal: Command = (d, now, { a, b, c }) => {
  const kind = at(KINDS, a) ?? "cena";
  const date = addDays(today(now), b % 3);
  const old = d.mealChoices?.find((m) => m.kind === kind && m.date === date);
  if (c % 4 === 0) return { type: "mealChoice", kind, date, start: old?.start, skip: true };
  return { type: "mealChoice", kind, date, start: 480 + (c % 56) * 15 };
};

const habitsWeek: Command = (d, _now, { a, b, c }) => ({
  type: "settings",
  settings: {
    ...d.settings,
    week: d.settings.week.map((day, i) =>
      a % 4 !== 0 && i !== a % 7
        ? day
        : {
            ...day,
            wake: 360 + (b % 9) * 30,
            meals: day.meals.map((m) => ({
              ...m,
              start: m.start + ((c % 5) - 2) * 30,
              end: m.end + ((c % 5) - 2) * 30,
            })),
          },
    ),
  },
});

const rename: Command = (d, _now, { a, b }) => {
  const activity = at(d.activities, a);
  return activity && { type: "saveActivity", activity: { ...activity, name: `Nombre ${b}` } };
};
const removeActivity: Command = (d, _now, { a }) => {
  const activity = at(d.activities, a);
  return activity && { type: "deleteActivity", activityId: activity.id };
};
const subjects = (d: AppData) => d.activities.filter((x) => x.kind === "materia");
const weekly: Command = (d, _now, { a, b }) => {
  const activity = at(subjects(d), a);
  return activity && { type: "weeklyStudy", activityId: activity.id, minutes: (b % 13) * 30 };
};
const merge: Command = (d, _now, { a, b }) => {
  const from = at(subjects(d), a);
  const into = at(
    subjects(d).filter((x) => x !== from),
    b,
  );
  return from && into && { type: "mergeActivity", activityId: from.id, into: into.id };
};
const sortIt: Command = (d, _now, { a, b }) => {
  const activity = at(d.activities, a);
  const as = b % 2 ? ("materia" as const) : ("rutina" as const);
  return activity && { type: "sortActivity", activityId: activity.id, as };
};
const showIt: Command = (d, _now, { a, b }) => {
  const activity = at(subjects(d), a);
  return activity && { type: "subjectShown", activityId: activity.id, shown: b % 2 === 0 };
};
const classIt: Command = (d, _now, { a, b }) => {
  const event = at(
    d.events.filter((e) => e.calendarId === "google:clases"),
    a,
  );
  if (!event) return undefined;
  return { type: "classTitle", title: event.title, as: b % 2 ? "materia" : "event" };
};

const reviewIt: Command = (d, _now, { a, b }) => {
  const task = at(
    d.tasks.filter((t) => t.needsReview && t.status === "active"),
    a,
  );
  return task && { type: "review", taskId: task.id, keep: b % 2 === 0 };
};
const detected: Command = (d, _now, { a, b }) => ({
  type: "preferences",
  preferences: {
    ...d.preferences,
    importDefaults: { parcial: { estimate: 60 + (a % 9) * 60, min: (b % 3) * 30, priority: 2 } },
  },
});
const resetHours: Command = () => ({ type: "resetDetected" });

const placeEdit: Command = (d, _now, { a, b }) => {
  const place = at(d.places ?? [], a);
  return place && { type: "savePlace", place: { ...place, name: `Lugar ${b}` } };
};
const placeGone: Command = (d, _now, { a }) => {
  const place = at(d.places ?? [], a);
  return place && { type: "deletePlace", placeId: place.id };
};
const travel: Command = (d, _now, { a, b }) => {
  const time = at(d.travelTimes ?? [], a);
  if (!time) return undefined;
  const { from, to } = time;
  if (b % 5 === 0) return { type: "forgetTravelTime", from, to };
  return { type: "travelTime", from, to, minutes: b % 90 };
};
const address: Command = (d, _now, { a, b }) => {
  const spot = at(d.spots ?? [], a);
  if (!spot) return undefined;
  return b % 4 === 0
    ? { type: "keepSpot", key: spot.key }
    : { type: "spotMinutes", text: spot.text, minutes: b % 90 };
};
const trip: Command = (d, _now, { a, b }) => {
  const event = at(d.events, a);
  if (!event) return undefined;
  if (b % 2) return { type: "tripMode", eventId: event.id, mode: "bus" };
  return { type: "eventTravelMinutes", eventId: event.id, minutes: b % 60 };
};
const moveIt: Command = (d, now, { a, b }) => {
  const event = at(
    d.events.filter((e) => e.flexible && e.start > now),
    a,
  );
  if (!event) return undefined;
  const start = Math.max(event.start + ((b % 21) - 10) * HOUR, now + HOUR);
  return { type: "moveEvent", eventId: event.id, start, end: start + event.end - event.start };
};

const relax: Command = (_d, now) => ({ type: "relaxContext", until: endOfDay(TZ, now) });
const replan: Command = () => ({ type: "replanWeek" });
const accept: Command = (d, _now, { a }) => {
  const p = at(d.proposals, a);
  return p && { type: "acceptProposal", id: p.id };
};
const reject: Command = (d, _now, { a }) => {
  const p = at(d.proposals, a);
  return p && { type: "rejectProposal", id: p.id };
};

/** What a person can do that changes data: each leaves one entry in the ↶ (SPEC §14). */
export const EDITS = new Map<string, Command>([
  ["contestar", answer],
  ["corregir", correct],
  ["avance", logSome],
  ["editar tarea", editTask],
  ["cerrar o archivar", close],
  ["recuperar", recover],
  ["tarea nueva", newTask],
  ["rutina nueva", newRoutine],
  ["pausar", recur(["skipWeek", "pause", "resume"])],
  ["terminar o borrar rutina", recur(["endFromToday", "deleteAll"])],
  ["mover bloque", pinOne],
  ["fijar acá", pinHere],
  ["fijar varios", pinRun],
  ["soltar", unpinOne],
  ["soltar todo", unpinRun],
  ["ajustar día", dayChange],
  ["comida", meal],
  ["Mi semana", habitsWeek],
  ["renombrar", rename],
  ["borrar materia", removeActivity],
  ["estudio semanal", weekly],
  ["juntar", merge],
  ["materia o rutina", sortIt],
  ["mostrar materia", showIt],
  ["título de clase", classIt],
  ["revisar", reviewIt],
  ["horas detectadas", detected],
  ["volver a lo detectado", resetHours],
  ["lugar", placeEdit],
  ["borrar lugar", placeGone],
  ["minutos en auto", travel],
  ["dirección", address],
  ["traslado", trip],
  ["mover evento", moveIt],
  ["mezclar materias", relax],
  ["reacomodar", replan],
  ["aceptar propuesta", accept],
  ["dejar como está", reject],
]);

export interface Chosen {
  name: string;
  p: Picks;
}
export const chosen = (names: readonly string[]): fc.Arbitrary<Chosen> =>
  fc.record({ name: fc.constantFrom(...names), p: picks });
export const anyEdit = chosen([...EDITS.keys()]);

export const stepOf = (d: AppData, now: number, c: Chosen): Step | undefined =>
  EDITS.get(c.name)?.(d, now, c.p);

/** An event that falls on the next block of today: what makes the app propose a rearrangement. */
export function withClash(d: AppData, now: number, id: string): AppData {
  const next = ahead(d, now).find((b) => b.start < endOfDay(TZ, now) && !isPin(b));
  if (!next) return d;
  const { start, end } = next;
  const clash: AppEvent = { id, title: "Reunión", start, end, busy: true, source: "demo" };
  return refreshed({ ...d, events: [...d.events, clash] }, now);
}

// --- What two states are compared by -----------------------------------------------------------

export const blockKey = (b: PlanBlock) => [b.id, b.taskId, b.activityId, b.start, b.end].join("|");
export const planKeys = (d: AppData) => d.plan.map(blockKey).sort();

/** The log only grows: two logs are the same when the same answer stands for each block. */
export const answers = (d: AppData) =>
  standingCheckIns(d)
    .map((c) => [c.blockId, c.taskId, c.status, c.minutesDone, [...c.unitIds].sort()].join("|"))
    .sort();

const isEmpty = (x: unknown) =>
  x === undefined || (typeof x === "object" && x !== null && Object.keys(x).length === 0);

/** Bookkeeping, not what the person sees: the undo history itself and the frozen meals. */
const ASIDE = new Set(["planHistory", "mealRuns", "mealsFrozenThrough", "plan", "checkIns"]);

/** The state in the parts that matter, missing and empty lists being the same. */
const view = (d: AppData): Record<string, unknown> => ({
  ...Object.fromEntries(Object.entries(plain(d)).filter(([k, v]) => !ASIDE.has(k) && !isEmpty(v))),
  tasks: plain(d.tasks).sort((x, y) => (x.id < y.id ? -1 : 1)),
  plan: planKeys(d),
  answers: answers(d),
});

export const historyOf = (d: AppData) => d.planHistory ?? [];

/** The names of the parts in which two states differ (none: the same state). */
export function differences(a: AppData, b: AppData): string[] {
  const [x, y] = [new Map(Object.entries(view(a))), new Map(Object.entries(view(b)))];
  const keys = [...new Set([...x.keys(), ...y.keys()])];
  return keys.filter((k) => JSON.stringify(x.get(k)) !== JSON.stringify(y.get(k)));
}

const behind = (d: AppData, now: number) =>
  d.plan
    .filter((b) => b.start <= now)
    .map(blockKey)
    .sort()
    .join();

/**
 * Known gap: taking back with the ↶ an action that removed or rewrote blocks that had already
 * begun does not bring those blocks back (a deleted silo loses its past in the Semana, an archived
 * one its block in progress, a merged materia leaves its past blocks with the other's colour).
 * See docs/PROPIEDADES.md.
 */
export const touchesPast = (before: AppData, after: AppData, now: number) =>
  behind(before, now) !== behind(after, now);

/**
 * Known gap: a deleted materia comes back with its tasks at the end of the list, and the plan
 * depends on that order when two tasks tie. See docs/PROPIEDADES.md.
 */
export function comesBackLast(d: AppData, step: Step): boolean {
  if (step.type !== "deleteActivity") return false;
  const mine = d.tasks.map((t) => t.activityId === step.activityId);
  return mine.slice(mine.indexOf(true)).includes(false) && mine.includes(true);
}

/**
 * Known gap: a record taken back still counts as «used» for a materia of a past term, so its
 * weekly study returns to the plan after the undo (subjectTerm.ts, `frameOf`). See docs/PROPIEDADES.md.
 */
export const onPastSubject = (d: AppData, now: number, step: Step) => {
  const taskId =
    step.type === "logProgress" ? step.taskId : step.type === "checkIn" ? step.checkIn.taskId : "";
  const past = pastSubjectIds(d, now);
  return d.tasks.some((t) => t.id === taskId && past.has(t.activityId));
};
