// Shared generators for the backup and saving properties: valid accounts, and a database that
// refuses what the migrations refuse (an oracle written from supabase/migrations, not from the app).
import * as fc from "fast-check";
import { createElement } from "react";
import type { BackupRoute } from "../busRoutes.js";
import { type SyncApi, useSync } from "../Connected.js";
import { emptyData } from "../demo.js";
import type { Activity, DayOverride, DaySettings, PlanBlock, Settings } from "../engine.js";
import type { AppData, AppEvent, AppTask, CheckIn, MealRun, Place, Unit } from "../model.js";
import { useStore } from "../store.js";
import { dbClient, overriding, type Row } from "../testingDb.js";

export const NOW = Date.UTC(2026, 11, 26, 13);
export const DAY = 86_400_000;
export const HOUR = 3_600_000;
export const ACCOUNT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const ACCOUNT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

export const uuid = (kind: number, n: number) =>
  `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;

const WORDS = ["Cálculo", "Física", "Gimnasio", "Entrega 3", "Ñandú", "parcial", "x", "Inglés II"];
export const title = (max: number) =>
  fc.oneof(
    { weight: 4, arbitrary: fc.constantFrom(...WORDS) },
    { weight: 1, arbitrary: fc.constant("L".repeat(max)) },
  );

const day: fc.Arbitrary<DaySettings> = fc
  .record({
    wake: fc.integer({ min: 0, max: 720 }),
    awake: fc.integer({ min: 240, max: 1320 }),
    free: fc.integer({ min: 0, max: 240 }),
    lunch: fc.boolean(),
  })
  .map(({ wake, awake, free, lunch }) => ({
    wake,
    bed: (wake + awake) % 1440,
    freeFrom: wake + free,
    meals: lunch ? [{ kind: "almuerzo" as const, start: 780, end: 840 }] : [],
  }));

export const settings: fc.Arbitrary<Settings> = fc.record({
  timezone: fc.constant("America/Montevideo"),
  week: fc.array(day, { minLength: 7, maxLength: 7 }),
  slotMinutes: fc.constantFrom(15, 30, 60),
  travelMarginMinutes: fc.integer({ min: 0, max: 240 }),
  maxActivitiesPerDay: fc.integer({ min: 1, max: 50 }),
  warnSlackMinutes: fc.integer({ min: 0, max: 10_080 }),
});

const COLORS = ["#FF8A00", "#0A72FF", "#12a150", "#000000"];

const optional = <T>(arb: fc.Arbitrary<T>) => fc.option(arb, { nil: undefined });

const unitSpec = fc.record({
  title: title(80),
  estimateMinutes: fc.oneof(fc.integer({ min: 1, max: 600 }), fc.constant(60_000)),
  weight: optional(fc.integer({ min: 0, max: 100 })),
  done: fc.boolean(),
  skipped: fc.boolean(),
});

const taskSpec = fc.record({
  title: title(80),
  deadline: optional(fc.integer({ min: 0, max: 900 })),
  estimate: fc.oneof(fc.integer({ min: 1, max: 3000 }), fc.constant(60_000)),
  minShare: fc.double({ min: 0, max: 1, noNaN: true }),
  sessions: fc.integer({ min: 1, max: 168 }),
  session: fc.integer({ min: 30, max: 1440 }),
  priority: fc.integer({ min: 1, max: 3 }),
  status: fc.constantFrom("active" as const, "done" as const, "dropped" as const),
  units: fc.array(unitSpec, { maxLength: 3 }),
});

const activitySpec = fc.record({
  name: title(60),
  color: fc.constantFrom(...COLORS),
  kind: fc.constantFrom("materia" as const, "rutina" as const),
  max: fc.integer({ min: 60, max: 1440 }),
  aliases: fc.array(title(24), { maxLength: 2 }),
  preferred: fc.boolean(),
  tasks: fc.array(taskSpec, { maxLength: 3 }),
});

const placeSpec = fc.record({
  name: title(60),
  address: optional(title(200)),
  alias: optional(title(24)),
  at: optional(fc.integer({ min: -90, max: 90 })),
  bus: fc.boolean(),
});

const eventSpec = fc.record({
  source: fc.constantFrom("google" as const, "icloud" as const),
  title: title(300),
  day: fc.integer({ min: -400, max: 400 }),
  minutes: fc.oneof(fc.integer({ min: 1, max: 600 }), fc.constant(366 * 1440)),
  location: optional(title(200)),
  busy: fc.boolean(),
});

const checkSpec = fc.record({
  task: fc.nat(),
  block: fc.integer({ min: 0, max: 3 }),
  status: fc.constantFrom("done" as const, "missed" as const, "partial" as const),
  minutes: fc.integer({ min: 0, max: 600 }),
  declares: fc.boolean(),
});

const runSpec = fc.record({
  meal: fc.constantFrom("almuerzo" as const, "cena" as const),
  weekday: fc.integer({ min: 0, max: 6 }),
  from: fc.integer({ min: 1, max: 28 }),
  start: fc.integer({ min: 0, max: 1400 }),
  place: optional(fc.nat()),
});

export const accountSpec = fc.record({
  settings,
  activities: fc.array(activitySpec, { minLength: 1, maxLength: 3 }),
  places: fc.array(placeSpec, { maxLength: 3 }),
  events: fc.array(eventSpec, { maxLength: 3 }),
  checks: fc.array(checkSpec, { maxLength: 4 }),
  runs: fc.array(runSpec, { maxLength: 3 }),
  overrides: fc.uniqueArray(
    fc.record({
      day: fc.integer({ min: 1, max: 28 }),
      wake: optional(fc.integer({ min: 0, max: 1440 })),
      asWeekday: optional(fc.integer({ min: 0, max: 6 })),
    }),
    { maxLength: 3, selector: (o) => o.day },
  ),
});

export type AccountSpec = typeof accountSpec extends fc.Arbitrary<infer T> ? T : never;
type TaskSpec = AccountSpec["activities"][number]["tasks"][number];

const date = (d: number) => `2026-11-${String(d).padStart(2, "0")}`;

function unitOf(spec: TaskSpec["units"][number], id: string): Unit {
  return {
    id,
    title: spec.title,
    estimateMinutes: spec.estimateMinutes,
    ...(spec.weight !== undefined && { weight: spec.weight }),
    ...(spec.done && { doneAt: NOW - DAY, doneByHand: true }),
    ...(spec.skipped && { skipped: true }),
  };
}

function taskOf(spec: TaskSpec, n: number, activity: Activity): AppTask {
  const base = {
    id: uuid(2, n),
    activityId: activity.id,
    title: spec.title,
    priority: spec.priority,
    status: spec.status,
  };
  if (activity.kind === "rutina") {
    const session = Math.min(spec.session, 360);
    return {
      ...base,
      kind: "habit",
      estimateMinutes: session,
      minMinutes: 0,
      sessionsPerWeek: ((spec.sessions - 1) % 6) + 1,
      sessionMinutes: session,
      createdAt: NOW - 60 * DAY,
      units: [],
    };
  }
  return {
    ...base,
    kind: "deliverable",
    ...(spec.deadline !== undefined && { deadline: NOW + (spec.deadline - 300) * DAY }),
    estimateMinutes: spec.estimate,
    minMinutes: Math.floor(spec.estimate * spec.minShare),
    units: spec.units.map((u, k) => unitOf(u, uuid(3, n * 10 + k))),
  };
}

function activityOf(spec: AccountSpec["activities"][number], i: number): Activity {
  return {
    id: uuid(1, i),
    name: spec.name,
    color: spec.color,
    academic: spec.kind === "materia",
    kind: spec.kind,
    maxSessionMinutes: spec.max,
    minBlockMinutes: 30,
    ...(spec.aliases.length > 0 && { aliases: spec.aliases }),
    ...(spec.preferred && { preferred: { start: 600, end: 900 } }),
  };
}

function placeOf(spec: AccountSpec["places"][number], i: number): Place {
  return {
    id: uuid(4, i),
    name: spec.name,
    aliases: spec.alias === undefined ? [] : [spec.alias],
    ...(spec.address !== undefined && { address: spec.address }),
    ...(spec.at !== undefined && { lat: spec.at, lon: spec.at }),
    ...(i === 0 && { isHome: true }),
    ...(spec.bus && { travelMode: "bus" as const }),
  };
}

function eventOfSpec(spec: AccountSpec["events"][number], i: number): AppEvent {
  const start = NOW + spec.day * DAY;
  return {
    id: `${spec.source}:ev${i}`,
    source: spec.source,
    title: spec.title,
    start,
    end: start + spec.minutes * 60_000,
    busy: spec.busy,
    allDay: false,
    ...(spec.location !== undefined && { location: spec.location }),
  };
}

function checkOf(spec: AccountSpec["checks"][number], n: number, tasks: AppTask[]): CheckIn[] {
  const task = tasks.at(spec.task % Math.max(tasks.length, 1));
  if (!task) return [];
  return [
    {
      id: uuid(5, n),
      taskId: task.id,
      blockId: `${task.id}@${NOW - (spec.block + 2) * DAY}`,
      status: spec.status,
      minutesDone: spec.status === "missed" ? 0 : spec.minutes,
      unitIds:
        spec.declares && spec.status !== "missed" ? task.units.slice(0, 1).map((u) => u.id) : [],
      createdAt: NOW - DAY + n * 1000,
    },
  ];
}

function runsOf(specs: AccountSpec["runs"], places: Place[]): MealRun[] {
  const runs = specs.map((r): MealRun => {
    const place = r.place === undefined ? undefined : places.at(r.place % (places.length || 1));
    return {
      meal: r.meal,
      weekday: r.weekday,
      from: date(r.from),
      to: date(r.from),
      start: r.start,
      end: r.start + 30,
      ...(place && { placeId: place.id }),
    };
  });
  const byKey = new Map(runs.map((r) => [`${r.meal}|${r.weekday}|${r.from}`, r]));
  return [...byKey.keys()].sort().flatMap((k) => byKey.get(k) ?? []);
}

const overrideOfSpec = (o: AccountSpec["overrides"][number]): DayOverride => ({
  date: date(o.day),
  ...(o.wake !== undefined && { wake: o.wake }),
  ...(o.asWeekday !== undefined && { asWeekday: o.asWeekday }),
});

const blockFor = (t: AppTask, i: number): PlanBlock => {
  const start = NOW + (i + 1) * HOUR;
  return {
    id: `${t.id}@${start}`,
    taskId: t.id,
    activityId: t.activityId,
    start,
    end: start + HOUR,
    level: "ok",
    soft: false,
  };
};

/** A whole account as the app would hold it: ids in list order, the way the database returns them. */
export function accountOf(spec: AccountSpec): AppData {
  const activities = spec.activities.map(activityOf);
  const tasks = spec.activities.flatMap((a, i) => {
    const activity = activities.at(i);
    return activity ? a.tasks.map((t, j) => taskOf(t, i * 10 + j, activity)) : [];
  });
  const places = spec.places.map(placeOf);
  return {
    ...emptyData(),
    owner: ACCOUNT_A,
    settings: spec.settings,
    activities,
    tasks,
    events: spec.events.map(eventOfSpec),
    checkIns: spec.checks.flatMap((c, n) => checkOf(c, n, tasks)),
    overrides: spec.overrides.map(overrideOfSpec).sort((a, b) => (a.date < b.date ? -1 : 1)),
    plan: tasks.slice(0, 3).map(blockFor),
    places,
    travelTimes: places.slice(1).map((p) => ({
      from: uuid(4, 0),
      to: p.id,
      minutes: 20,
      manual: true,
    })),
    mealRuns: runsOf(spec.runs, places),
    mealsFrozenThrough: "2026-11-28",
    pins: tasks.slice(0, 1).map(blockFor),
    applied: tasks.slice(0, 1).map((t) => ({ id: "d1", label: "Priorizar", at: NOW, before: [t] })),
    noTravel: ["zoom"],
  };
}

export const account: fc.Arbitrary<AppData> = accountSpec.map(accountOf);

export const routesOf = (d: AppData): BackupRoute[] => {
  const [a, b] = [d.places?.at(0), d.places?.at(1)];
  if (!a || !b) return [];
  const option = {
    leaveMin: 1,
    arriveMin: 9,
    totalMinutes: 8,
    walkMinutes: 1,
    waitMinutes: 1,
    rideMinutes: 6,
    transfers: 0,
    theoretical: false,
    legs: [],
  };
  return [null, 2].map((weekday) => ({
    from_place: a.id,
    to_place: b.id,
    weekday,
    time_minutes: 810,
    mode: "arrive" as const,
    feed_version: "v1",
    plan: { option, dayType: 1 as const, validTo: null },
  }));
};

// ---- What the database takes (the CHECKs, types and foreign keys of the migrations).

type Has = (table: string, id: unknown) => boolean;
type Check = (r: Row, has: Has) => boolean;
const nil = (v: unknown) => v === null || v === undefined;
const int = (v: unknown, lo: number, hi: number) =>
  nil(v) || (Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi);
const len = (v: unknown, max: number) => nil(v) || String(v).length <= max;
const among = (v: unknown, ...xs: string[]) => nil(v) || xs.includes(v as string);
const list = (v: unknown, max: number, joined = 1e9) =>
  nil(v) || ((v as string[]).length <= max && (v as string[]).join(",").length <= joined);
const at = (v: unknown, lo: string, hi: string) =>
  nil(v) || (Date.parse(String(v)) >= Date.parse(lo) && Date.parse(String(v)) < Date.parse(hi));
const span = (a: unknown, b: unknown) =>
  (nil(a) && nil(b)) || (int(a, 0, 1440) && int(b, 0, 1440) && (b as number) > (a as number));

const CHECKS = new Map<string, Check[]>([
  [
    "activities",
    [
      (r) => len(r.name, 300) && /^#[0-9a-f]{6}$/i.test(String(r.color)),
      (r) => int(r.max_session_minutes, 1, 1440) && int(r.min_block_minutes, 1, 1440),
      (r) => (r.min_block_minutes as number) <= (r.max_session_minutes as number),
      (r) => span(r.preferred_start, r.preferred_end) && among(r.kind, "materia", "rutina"),
      (r) => int(r.study_minutes, 1, 1440) && int(r.break_minutes, 0, 1440),
      (r) => list(r.aliases, 50, 500),
    ],
  ],
  [
    "tasks",
    [
      (r) => len(r.title, 300),
      (r) => among(r.kind, "deliverable", "habit") && among(r.status, "active", "done", "dropped"),
      (r) => int(r.priority, 1, 3) && int(r.estimate_minutes, 0, 100_000),
      (r) => int(r.min_minutes, 0, 100_000) && int(r.session_minutes, 1, 1440),
      (r) => int(r.sessions_per_week, 1, 168) && int(r.max_per_day_minutes, 1, 1440),
      (r) => at(r.deadline, "2000-01-01", "2100-01-01") && len(r.source_event_id, 1000),
      (r) => among(r.source_role, "parcial", "entrega", "presentacion"),
    ],
  ],
  [
    "task_units",
    [
      (r) => len(r.title, 300),
      (r) => int(r.estimate_minutes, 1, 60_000) && int(r.position, 0, 1_000_000),
      (r) => int(r.weight, 0, 100),
    ],
  ],
  [
    "check_ins",
    [
      (r) => len(r.block_id, 200),
      (r) => among(r.status, "done", "missed", "partial", "retired"),
      (r) => int(r.minutes_done, 0, 100_000) && list(r.unit_ids, 1000),
      (r) => among(r.origin, "undo", "slept"),
    ],
  ],
  [
    "plan_blocks",
    [
      (r) => len(r.id, 200),
      (r) => Date.parse(String(r.end_at)) > Date.parse(String(r.start_at)),
      (r) => among(r.level, "ok", "warn", "critical"),
    ],
  ],
  [
    "calendar_events",
    [
      (r) => among(r.source, "google", "icloud") && len(r.title, 300),
      (r) => len(r.location, 500) && len(r.link, 2000) && len(r.external_id, 2000),
    ],
  ],
  ["calendars", [(r) => len(r.name, 300) && len(r.color, 50)]],
  [
    "places",
    [
      (r) => len(r.name, 300) && len(r.address, 200) && list(r.aliases, 50, 500),
      (r) => among(r.travel_mode, "car", "bus"),
    ],
  ],
  ["travel_times", [(r) => int(r.minutes, 0, 100_000)]],
  [
    "day_overrides",
    [(r) => int(r.wake, 0, 1440) && int(r.bed, 0, 1440) && int(r.as_weekday, 0, 6)],
  ],
  [
    "meal_runs",
    [
      (r, has) => nil(r.place_id) || has("places", r.place_id),
      (r) => int(r.weekday, 0, 6) && int(r.start_minutes, 0, 2880),
      (r) => int(r.end_minutes, r.start_minutes as number, 2880),
      (r) => among(r.meal, "desayuno", "almuerzo", "merienda", "cena"),
    ],
  ],
]);

/** The columns that point at another table: a missing parent is a foreign key violation. */
const PARENTS = new Map<string, [string, string][]>([
  ["tasks", [["activity_id", "activities"]]],
  ["task_units", [["task_id", "tasks"]]],
  ["check_ins", [["task_id", "tasks"]]],
  ["plan_blocks", [["task_id", "tasks"]]],
  [
    "travel_times",
    [
      ["from_place", "places"],
      ["to_place", "places"],
    ],
  ],
]);
const orphan = (table: string, row: Row, has: Has) =>
  (PARENTS.get(table) ?? []).some(
    ([col, parent]) => !has(parent, new Map(Object.entries(row)).get(col)),
  );

export type Refusal = (table: string, row: Row) => string | undefined;

/**
 * The fake database made strict: a batch is all or nothing, it refuses what the migrations
 * refuse (and what `extra` says), and a plain insert of a key already there fails.
 */
export function strictDb(user: string, extra: Refusal = () => undefined) {
  const tables = new Map<string, Row[]>();
  const has = (table: string, id: unknown) => (tables.get(table) ?? []).some((r) => r.id === id);
  const codeOf: Refusal = (table, row) =>
    extra(table, row) ??
    (orphan(table, row, has) ? "23503" : undefined) ??
    ((CHECKS.get(table) ?? []).every((ok) => ok(row, has)) ? undefined : "23514");
  const db = dbClient(user, tables);
  const refusedBy = (table: string, rows: Row | Row[]) =>
    [rows].flat().reduce<string | undefined>((code, r) => code ?? codeOf(table, r), undefined);
  const fail = (code: string) => Promise.resolve({ error: { code, message: `refused ${code}` } });
  const real = db.client.from.bind(db.client);
  const client = overriding(db.client, {
    from: (name: string) => {
      const t = real(name);
      return overriding(t, {
        upsert: (rows: Row | Row[], options?: object) => {
          const code = refusedBy(name, rows);
          return code ? fail(code) : t.upsert(rows, options);
        },
        insert: (rows: Row | Row[]) => {
          const taken = [rows].flat().some((r) => r.id !== undefined && has(name, r.id));
          const code = taken ? "23505" : refusedBy(name, rows);
          return code ? fail(code) : t.insert(rows);
        },
      });
    },
  });
  return { ...db, client, tables };
}

/** What JSON keeps of a value: no `undefined` keys. */
export const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** Characters that draw nothing or turn the writing direction, as a pasted text may bring them. */
export const INVISIBLE_CHARS = [
  "\u0000",
  "\u0007",
  "\u009f",
  "\u00ad",
  "\u061c",
  "\u180e",
  "\u200b",
  "\u200f",
  "\u2028",
  "\u202e",
  "\u2060",
  "\u2066",
  "\u2069",
  "\ufeff",
  "\u3164",
] as const;
export const isInvisibleFree = (s: string) => INVISIBLE_CHARS.every((c) => !s.includes(c));

/** Hands what the providers hold to the test on every render. */
export function Probe({
  see,
}: {
  see: (store: ReturnType<typeof useStore>, sync: SyncApi) => void;
}) {
  see(useStore(), useSync() as SyncApi);
  return createElement("output", { "data-testid": "up" });
}
