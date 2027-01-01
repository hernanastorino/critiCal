import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as fc from "fast-check";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportJson, parseBackup, withReadable } from "../backup.js";
import { eventRow, saveEvents } from "../backupSave.js";
import { replaceRoutes } from "../busRoutes.js";
import { importFromCalendars } from "../calendars.js";
import { Backup, importCandidate } from "../components/Backup.js";
import { RuleSettings } from "../components/Preferences.js";
import { ToastProvider } from "../components/Toast.js";
import { applyWrites, diffData, loadData } from "../data.js";
import { emptyData } from "../demo.js";
import {
  forgetImport,
  importToUndo,
  rememberImport,
  rememberImportExtras,
  takeBackImport,
  undoImportExtras,
} from "../importUndo.js";
import type { AppData, AppTask, CheckIn, PlanVersion } from "../model.js";
import { refresh } from "../refresh.js";
import { StoreProvider, type useStore } from "../store.js";
import { syllabusTasks } from "../syllabus.js";
import type { Row } from "../testingDb.js";
import {
  ACCOUNT_A,
  ACCOUNT_B,
  account,
  accountOf,
  accountSpec,
  DAY,
  INVISIBLE_CHARS,
  isInvisibleFree,
  NOW,
  Probe,
  plain,
  routesOf,
  strictDb,
  title,
  uuid,
} from "./kitD.js";

// Properties of the backup file: export, import, refusal and what an import leaves behind.

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const read = (text: string, user = ACCOUNT_A) => {
  const r = parseBackup(text, { account: user });
  if ("error" in r) throw new Error(r.error);
  return r;
};
const exported = (d: AppData) => exportJson(withReadable(d), NOW, []);

/** Saves a whole account the way the app does: the sync's writes and the calendar's events. */
async function save(db: ReturnType<typeof strictDb>, before: AppData, after: AppData) {
  await applyWrites(db.client, diffData(before, after));
  expect(await saveEvents(db.client, after.events)).toBe(true);
}

// PRs: #69, #140, #137
describe("ida y vuelta del respaldo", () => {
  it("lo que se exporta de una cuenta vuelve igual al cargarlo en la misma cuenta", async () => {
    await fc.assert(
      fc.property(account, (d) => {
        const got = read(exported(d));
        expect(got.dropped).toBeUndefined();
        expect(plain({ ...got.data, busRoutes: undefined })).toEqual(plain(d));
      }),
      { numRuns: 80 },
    );
  }, 180_000);
});

/** Every row id of `a` replaced by the one in the same place of `b`. */
function renamed(a: AppData, b: AppData): (value: unknown) => unknown {
  const ids = (d: AppData) => [
    ...d.activities.map((x) => x.id),
    ...d.tasks.flatMap((t) => [t.id, ...t.units.map((u) => u.id)]),
    ...d.checkIns.map((c) => c.id),
    ...(d.places ?? []).map((p) => p.id),
  ];
  const [from, to] = [ids(a), ids(b)];
  expect(to).toHaveLength(from.length);
  return (value) => {
    let text = JSON.stringify(value);
    from.forEach((old, i) => {
      const next = String(to.at(i));
      expect(next).not.toBe(old);
      text = text.replaceAll(old, `#${i}#`);
    });
    from.forEach((_, i) => {
      text = text.replaceAll(`#${i}#`, String(to.at(i)));
    });
    return JSON.parse(text);
  };
}

const slot = (r: Row) => `${String(r.from_place)}>${String(r.to_place)}@${String(r.weekday)}`;

/** Account A in its database, its backup file, and account B (with things of its own) loading it. */
async function transfer(a: AppData, own: AppData) {
  const dbA = strictDb(ACCOUNT_A);
  await save(dbA, emptyData(), a);
  const atA = await loadData(dbA.client);
  const routes = routesOf(a).map((r, i) => ({ ...r, id: uuid(9, i) }));
  const text = exportJson(withReadable(atA), NOW, routes);
  const mine = { ...own, owner: ACCOUNT_B, events: [] };
  const dbB = strictDb(ACCOUNT_B);
  await save(dbB, emptyData(), mine);
  const current = await loadData(dbB.client);
  const { busRoutes, ...data } = read(text, ACCOUNT_B).data;
  expect(data.owner).toBe(ACCOUNT_B);
  await save(dbB, current, data);
  const flush = () => Promise.resolve(true);
  expect(await replaceRoutes(dbB.client, busRoutes ?? [], flush)).toBe(true);
  // The calendar syncs again: the same events, by the same keys.
  await dbB.client.from("calendar_events").upsert(atA.events.map(eventRow));
  return { atA, atB: await loadData(dbB.client), dbB, routes };
}

// PRs: #144, #354, #358
describe("cargar un respaldo en otra cuenta", () => {
  it("deja lo mismo, con ids nuevos y referencias consistentes, en el mismo orden", async () => {
    await fc.assert(
      fc.asyncProperty(account, account, async (spec, own) => {
        const { atA, atB, dbB, routes } = await transfer(spec, own);
        const map = renamed(atA, atB);
        expect(atB.owner).toBe(ACCOUNT_B);
        const same = (d: AppData) => plain({ ...d, owner: undefined });
        expect(same(atB)).toEqual(map(same(atA)));
        expect(dbB.rows("bus_routes").map(slot).sort()).toEqual(
          (map(routes) as typeof routes).map(slot).sort(),
        );
        expect(dbB.rows("calendar_events")).toHaveLength(atA.events.length);
      }),
      { numRuns: 25 },
    );
  }, 180_000);
});

/** What the forms let through at their edges, and what an account may carry from before. */
const edges = fc.record({
  eventTitle: fc.integer({ min: 1, max: 4000 }),
  eventMinutes: fc.constantFrom(-10, 0, 1, 600, 366 * 1440, 400 * 1440),
  deadline: fc.constantFrom(Date.UTC(2000, 0, 1), Date.UTC(2031, 11, 31), Date.UTC(2099, 5, 1)),
  minOver: fc.integer({ min: 1, max: 500 }),
  emptied: fc.boolean(),
  color: fc.constantFrom("red", "#fff", "", "rgb(1,2,3)", "#12AB3f"),
  sessions: fc.constantFrom(1, 57, 168),
  noDate: fc.boolean(),
  address: fc.constantFrom(1, 199, 200),
});
type Edges = typeof edges extends fc.Arbitrary<infer T> ? T : never;

function atEdges(d: AppData, e: Edges): AppData {
  const stretch = (t: AppTask): AppTask => {
    if (t.kind === "habit") {
      // A materia's «Estudio semanal» may ask for up to 168 sessions of an hour.
      const study = d.activities.find((a) => a.id === t.activityId)?.kind === "materia";
      const createdAt = e.noDate ? undefined : t.createdAt;
      return { ...t, createdAt, ...(study && { sessionsPerWeek: e.sessions }) };
    }
    if (e.emptied) return { ...t, estimateMinutes: 0, minMinutes: 0, units: [] };
    return { ...t, deadline: e.deadline, minMinutes: t.estimateMinutes + e.minOver };
  };
  const materias: AppTask = {
    id: uuid(2, 999),
    activityId: uuid(1, 9),
    title: "Estudio",
    kind: "habit",
    estimateMinutes: 60,
    minMinutes: 0,
    sessionsPerWeek: e.sessions,
    sessionMinutes: 60,
    priority: 2,
    status: "active",
    units: [],
  };
  const materia = {
    id: uuid(1, 9),
    name: "Materia",
    color: e.color,
    academic: true,
    kind: "materia" as const,
    maxSessionMinutes: 120,
    minBlockMinutes: 60,
  };
  return {
    ...d,
    activities: [...d.activities, materia],
    tasks: [...d.tasks.map(stretch), materias],
    events: d.events.map((x) => ({
      ...x,
      title: "E".repeat(e.eventTitle),
      end: x.start + e.eventMinutes * 60_000,
    })),
    places: d.places?.map((p) => ({ ...p, address: "c".repeat(e.address) })),
  };
}

function expectUsable(d: AppData) {
  const tasks = new Set(d.tasks.map((t) => t.id));
  expect(d.checkIns.filter((c) => !tasks.has(c.taskId))).toEqual([]);
  expect(
    d.tasks.filter((t) => t.kind === "deliverable" && t.minMinutes > t.estimateMinutes),
  ).toEqual([]);
  for (const a of d.activities) {
    expect(a.color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(a.name.trim()).not.toBe("");
  }
  expect(d.events.filter((x) => x.title.length > 300)).toEqual([]);
}

// PRs: #69, #140, #225, #343, #349
describe("lo que un formulario acepta", () => {
  it("vuelve a cargar, sin referencias huérfanas y con filas que la base acepta", async () => {
    await fc.assert(
      fc.asyncProperty(account, edges, async (spec, e) => {
        const d = atEdges(spec, e);
        const { data } = read(exported(d));
        expectUsable(data);
        refresh(data, NOW);
        await save(strictDb(ACCOUNT_A), emptyData(), data);
      }),
      { numRuns: 60 },
    );
  }, 180_000);

  // PRs: #140
  it("un programa leído por la IA, por grande que sea, queda dentro de los topes del respaldo", async () => {
    const minutes = fc.oneof(fc.integer({ min: 0, max: 600 }), fc.integer({ min: 0, max: 2e6 }));
    const assessment = fc.record({
      title: title(80),
      kind: fc.constantFrom("parcial" as const, "entrega" as const),
      date: fc.constant("2026-12-30"),
      minutes,
      units: fc.array(fc.record({ title: title(80), minutes }), { maxLength: 5 }),
    });
    await fc.assert(
      fc.property(fc.array(assessment, { minLength: 1, maxLength: 3 }), (assessments) => {
        let n = 0;
        const made = syllabusTasks({
          subject: "Física",
          activities: [],
          assessments,
          timeZone: "America/Montevideo",
          newId: () => uuid(7, n++),
          color: "#0A72FF",
        });
        for (const t of made.tasks) expect(t.estimateMinutes).toBeLessThanOrEqual(180_000);
        const d = {
          ...emptyData(),
          owner: ACCOUNT_A,
          activities: [made.activity],
          tasks: made.tasks,
        };
        expect(read(exported(d)).data.tasks).toHaveLength(made.tasks.length);
      }),
      { numRuns: 80 },
    );
  }, 180_000);
});

const calendar = {
  id: "google:c",
  source: "google" as const,
  externalId: "c",
  name: "Parciales",
  role: "parcial" as const,
};

// PRs: #123, #140
describe("evaluaciones que vienen del calendario", () => {
  it("con cualquier título el respaldo vuelve, y la fecha que cambiaste queda hasta que el evento se mueve", async () => {
    const length = fc.integer({ min: 1, max: 3000 });
    const shift = fc.integer({ min: 1, max: 20 });
    await fc.assert(
      fc.property(length, shift, shift, (n, mine, moved) => {
        const event = {
          id: "google:c|1",
          title: `Parcial ${"h".repeat(n)}`,
          start: NOW + 30 * DAY,
          end: NOW + 30 * DAY + 3_600_000,
          busy: true,
          source: "google" as const,
          calendarId: "google:c",
        };
        const d = { ...emptyData(), owner: ACCOUNT_A, calendars: [calendar], events: [event] };
        let seed = 0;
        const id = () => uuid(8, seed++);
        const first = importFromCalendars(d, NOW, id);
        const [task] = first.tasks;
        if (!task) throw new Error("the evaluation was not imported");
        expect(read(exported(first)).data.tasks).toHaveLength(1);
        const chosen = event.start - mine * DAY;
        const edited = refresh(first, NOW);
        const tasks = edited.tasks.map((t) =>
          t.id === task.id ? { ...t, deadline: chosen, deadlineSyncedFrom: event.start } : t,
        );
        // Through the backup too: the mark that keeps the date travels in the file.
        const back = read(exported({ ...edited, tasks })).data;
        expect(importFromCalendars(back, NOW, id).tasks.at(0)?.deadline).toBe(chosen);
        const later = { ...event, start: event.start + moved * DAY, end: event.end + moved * DAY };
        const after = importFromCalendars({ ...back, events: [later] }, NOW, id);
        expect(after.tasks.at(0)?.deadline).toBe(later.start);
      }),
      { numRuns: 40 },
    );
  }, 180_000);
});

type Json = Record<string, unknown> | unknown[];
/** Every place of a JSON value where something else could be. */
function paths(x: unknown, at: (string | number)[] = []): (string | number)[][] {
  if (!x || typeof x !== "object") return [at];
  const inner = Object.entries(x).flatMap(([k, v]) => paths(v, [...at, k]));
  return at.length ? [at, ...inner] : inner;
}

function replaced(x: unknown, at: (string | number)[], value: unknown): unknown {
  const [head, ...rest] = at;
  if (head === undefined) return value;
  const entries = Object.entries(x as Json).map(([k, v]) => [
    k,
    k === String(head) ? replaced(v, rest, value) : v,
  ]);
  return Array.isArray(x) ? entries.map(([, v]) => v) : Object.fromEntries(entries);
}

const JUNK: unknown[] = [
  null,
  true,
  -1,
  0,
  1.5,
  1441,
  100_001,
  1e15,
  "",
  " ",
  "x",
  "2026-02-30",
  "x".repeat(201),
  "x".repeat(299),
  "x".repeat(301),
  100_000_000,
  "a\u202Eb\u200B",
  [],
  {},
  [null],
  undefined,
];
const junkAt = fc.record({ path: fc.nat(), junk: fc.nat({ max: JUNK.length - 1 }) });

function corrupted(text: string, edits: { path: number; junk: number }[]): string {
  return edits.reduce((acc, e) => {
    const file = JSON.parse(acc) as { data: unknown };
    const all = paths(file.data);
    const at = all.at(e.path % Math.max(all.length, 1)) ?? [];
    return JSON.stringify({ ...file, data: replaced(file.data, at, JUNK.at(e.junk)) });
  }, text);
}

function expectSaid(message: string) {
  expect(message.trim()).not.toBe("");
  expect(message.length).toBeLessThan(300);
  expect(isInvisibleFree(message)).toBe(true);
}

// PRs: #134, #135, #137, #138, #140, #144, #229, #336
describe("un respaldo con cualquier cosa rota", () => {
  it("se rechaza con un mensaje o entra con datos que la app y la base aceptan", async () => {
    let accepted = 0;
    let refused = 0;
    await fc.assert(
      fc.asyncProperty(
        account,
        fc.array(junkAt, { minLength: 1, maxLength: 2 }),
        async (d, edits) => {
          const got = parseBackup(corrupted(exported(d), edits), {
            account: ACCOUNT_A,
          });
          if ("error" in got) {
            refused += 1;
            expectSaid(got.error);
            return;
          }
          accepted += 1;
          const { busRoutes: _r, ...data } = got.data;
          expectUsable(data);
          refresh(data, NOW);
          await save(strictDb(ACCOUNT_A), emptyData(), data);
        },
      ),
      { numRuns: 300 },
    );
    expect(Math.min(accepted, refused)).toBeGreaterThan(20);
  }, 180_000);
});

/** A small account with one row of each table that has a limit on its texts. */
function oneOfEach(): AppData {
  const [activityId, taskId, placeId] = [uuid(1, 0), uuid(2, 0), uuid(4, 0)];
  const block = { id: `${taskId}@${NOW}`, taskId, activityId, start: NOW, end: NOW + 3_600_000 };
  return {
    ...emptyData(),
    owner: ACCOUNT_A,
    activities: [
      {
        id: activityId,
        name: "Materia",
        color: "#0A72FF",
        academic: true,
        maxSessionMinutes: 120,
        minBlockMinutes: 30,
        aliases: ["mat"],
      },
    ],
    tasks: [
      {
        id: taskId,
        activityId,
        title: "Entrega",
        sourceEventId: "google:c|1",
        kind: "deliverable",
        estimateMinutes: 600,
        minMinutes: 0,
        priority: 2,
        status: "active",
        units: [],
      },
    ],
    checkIns: [
      {
        id: uuid(5, 0),
        taskId,
        blockId: block.id,
        status: "done",
        minutesDone: 60,
        unitIds: [],
        createdAt: NOW,
      },
    ],
    plan: [block],
    places: [{ id: placeId, name: "Lugar", address: "Calle 1", aliases: [] }],
    calendars: [{ ...calendar, color: "#fff" }],
    events: [
      {
        id: "google:c|1",
        title: "Clase",
        start: NOW,
        end: NOW + 3_600_000,
        busy: true,
        source: "google",
        calendarId: "google:c",
        location: "Aula 1",
        link: "https://x.uy/1",
      },
    ],
  };
}

type Edit = [at: (string | number)[], value: unknown, said?: RegExp];
const many = (n: number, length: number) =>
  Array.from({ length: n }, (_, i) => `${i}`.padEnd(length, "a"));
/** One value of a file over what the database holds, and what is said when it is refused. */
const OVER: Edit[] = [
  [["places", 0, "address"], "c".repeat(201), /dirección que no es texto de hasta 200/],
  [["places", 0, "aliases"], many(51, 1), /más de 50 alias/],
  [["places", 0, "aliases"], many(3, 200), /alias que suman más de 500/],
  [["activities", 0, "aliases"], many(51, 1), /más de 50 alias/],
  [["activities", 0, "aliases"], many(3, 200), /alias que suman más de 500/],
  [["checkIns", 0, "minutesDone"], 100_001, /de 0 a 100000/],
  [["checkIns", 0, "blockId"], "b".repeat(201), /identificador de bloque de más de 200/],
  [["checkIns", 0, "unitIds"], many(1001, 5), /más de 1000 partes/],
  [["plan", 0, "id"], "b".repeat(201), /identificador de más de 200/],
  [
    ["tasks", 0, "sourceEventId"],
    "e".repeat(1001),
    /evento de origen que no es texto de hasta 1000/,
  ],
  // Cut, as the calendar sync cuts them: the file loads.
  [["events", 0, "location"], "l".repeat(501)],
  [["events", 0, "link"], `https://x.uy/${"l".repeat(2000)}`],
  [["calendars", 0, "color"], "#".repeat(51)],
];

describe("un respaldo con algo más largo de lo que la base guarda", () => {
  it.each(OVER)("%j se dice, o entra recortado y la base lo toma", async (path, value, said) => {
    const file = JSON.parse(exported(oneOfEach()));
    const got = parseBackup(JSON.stringify({ ...file, data: replaced(file.data, path, value) }), {
      account: ACCOUNT_A,
    });
    if (said) {
      expect("error" in got ? got.error : "entró").toMatch(said);
      return;
    }
    if ("error" in got) throw new Error(got.error);
    await save(strictDb(ACCOUNT_A), emptyData(), got.data);
  });
});

const sampled = await fc.sample(accountSpec, { numRuns: 1, seed: 1 });

/** A file with at least one of everything, on top of a generated account. */
function fileOf(d: AppData) {
  const spec = sampled.at(0);
  if (!spec) throw new Error("no sample");
  const extra = accountOf({
    ...spec,
    activities: [
      {
        name: "Base",
        color: "#000000",
        kind: "materia",
        max: 120,
        aliases: [],
        preferred: false,
        tasks: [0, 1].map(() => ({
          title: "Base",
          deadline: 500,
          estimate: 120,
          minShare: 0.5,
          sessions: 1,
          session: 60,
          priority: 2,
          status: "active" as const,
          units: [{ title: "U", estimateMinutes: 30, weight: 1, done: false, skipped: false }],
        })),
      },
    ],
    places: [0, 1].map(() => ({
      name: "Lugar",
      address: "Calle 1",
      alias: "l",
      at: 1,
      bus: false,
    })),
    events: [
      {
        source: "google",
        title: "Clase",
        day: 1,
        minutes: 60,
        location: "Aula",
        busy: true,
      },
    ],
    checks: [{ task: 0, block: 0, status: "done", minutes: 30, declares: false }],
    runs: [{ meal: "cena", weekday: 1, from: 2, start: 1200, place: undefined }],
    overrides: [{ day: 3, wake: 480, asWeekday: undefined }],
  });
  const file = JSON.parse(exported(extra));
  const own = JSON.parse(exported(d));
  // The generated account only lends its settings: the rest of the ids stay apart.
  file.data.settings = own.data.settings;
  return file;
}

/** The file is edited as the loose JSON it is. */
type Data = ReturnType<typeof JSON.parse>;
/** One way a file can be wrong, and what its message has to name. */
type Break = [what: string, says: RegExp, edit: (d: Data) => void];
const first = (xs: Data[]) => xs.at(0);
const twice = (xs: Data[]) => {
  xs.push(structuredClone(first(xs)));
};
const set = (pick: (d: Data) => Data, key: string, value: unknown) => (d: Data) => {
  Object.assign(pick(d), { [key]: value });
};
const activity = (d: Data) => first(d.activities);
const task = (d: Data) => first(d.tasks);
const unit = (d: Data) => first(task(d).units);
const event = (d: Data) => first(d.events);
const monday = (d: Data) => d.settings.week.at(1);

const BREAKS: Break[] = [
  ["nombre vacío", /La materia .*nombre vacío o de más/, set(activity, "name", "")],
  ["nombre enorme", /La materia .*nombre vacío o de más/, set(activity, "name", "n".repeat(301))],
  ["tipo de materia", /La materia .*materia ni rutina/, set(activity, "kind", "otra")],
  ["título vacío", /La tarea .*título vacío/, set(task, "title", "")],
  ["estado", /La tarea .*estado/, set(task, "status", "pausada")],
  ["prioridad", /La tarea .*prioridad/, set(task, "priority", 4)],
  [
    "dirección enorme",
    /El lugar .*dirección/,
    set((d) => first(d.places), "address", "c".repeat(301)),
  ],
  ["alias enorme", /El lugar .*alias/, set((d) => first(d.places), "aliases", ["a".repeat(301)])],
  ["sin partes", /La tarea .*lista de partes/, set(task, "units", null)],
  ["parte de 0", /tiene una parte de 0 min/, set(unit, "estimateMinutes", 0)],
  ["parte enorme", /tiene una parte de 60001 min/, set(unit, "estimateMinutes", 60_001)],
  [
    "501 partes",
    /más de 500 partes/,
    (d) => {
      task(d).units = Array.from({ length: 501 }, (_, i) => ({ ...unit(d), id: uuid(6, i) }));
    },
  ],
  ["fecha vieja", /La fecha de .*fuera de 2000/, set(task, "deadline", Date.UTC(1999, 11, 1))],
  ["fecha lejana", /La fecha de .*fuera de 2000/, set(task, "deadline", Date.UTC(2040, 0, 1))],
  [
    "materia repetida",
    /repetidos/,
    (d) => {
      twice(d.activities);
    },
  ],
  [
    "tarea repetida",
    /repetid/,
    (d) => {
      twice(d.tasks);
    },
  ],
  [
    "registro repetido",
    /registros duplicados/,
    (d) => {
      twice(d.checkIns);
    },
  ],
  [
    "lugar repetido",
    /lugares repetidos/,
    (d) => {
      twice(d.places);
    },
  ],
  [
    "día repetido",
    /día de ajuste repetido/,
    (d) => {
      twice(d.overrides);
    },
  ],
  [
    "parte repetida",
    /dos partes con el mismo id/,
    (d) => {
      twice(task(d).units);
    },
  ],
  [
    "parte en dos tareas",
    /partes repetidas entre tareas/,
    (d) => {
      d.tasks.at(1).units = structuredClone(task(d).units);
    },
  ],
  ["dos casas", /más de un lugar marcado como casa/, set((d) => d.places.at(1), "isHome", true)],
  [
    "traslado suelto",
    /lugar que no está/,
    (d) => {
      first(d.travelTimes).to = uuid(4, 77);
    },
  ],
  ["materia ausente", /actividades sin materia/, set(task, "activityId", uuid(1, 77))],
  [
    "tarea ausente",
    /registros de tareas que no están/,
    set((d) => first(d.checkIns), "taskId", uuid(2, 77)),
  ],
  ["huso", /huso horario|zona horaria/, set((d) => d.settings, "timezone", "Marte/Olimpo")],
  ["bloques", /15, 30 o 60/, set((d) => d.settings, "slotMinutes", 45)],
  ["materias por día", /materias por día/, set((d) => d.settings, "maxActivitiesPerDay", 0)],
  ["sin semana", /Falta tu semana tipo/, set((d) => d.settings, "week", [])],
  [
    "semana corta",
    /semana tipo tiene 3 días/,
    (d) => {
      d.settings.week.length = 3;
    },
  ],
  [
    "lunes eterno",
    /El lunes tiene 23 ?h.*despierto/,
    (d) => {
      Object.assign(monday(d), { wake: 420, bed: 360, freeFrom: 420 });
    },
  ],
  [
    "libre dormido",
    /El lunes.*dormido/,
    (d) => {
      Object.assign(monday(d), { wake: 420, bed: 1380, freeFrom: 60 });
    },
  ],
  ["comida al revés", /Mi semana/, set(monday, "meals", [{ kind: "cena", start: 100, end: 100 }])],
  [
    "evento al revés",
    /El evento .*termina antes de empezar/,
    (d) => {
      event(d).end = event(d).start - 60_000;
    },
  ],
  [
    "evento de 1900",
    /El evento .*fecha imposible/,
    (d) => {
      Object.assign(event(d), { start: Date.UTC(1999, 0, 1), end: Date.UTC(1999, 0, 2) });
    },
  ],
  [
    "evento de 2100",
    /El evento .*fecha imposible/,
    (d) => {
      Object.assign(event(d), { start: Date.UTC(2100, 1, 1), end: Date.UTC(2100, 1, 2) });
    },
  ],
  [
    "evento de dos años",
    /El evento .*1 min a 366 días/,
    (d) => {
      event(d).end = event(d).start + 700 * DAY;
    },
  ],
  [
    "evento de un segundo",
    /El evento .*1 min a 366 días/,
    (d) => {
      event(d).end = event(d).start + 1000;
    },
  ],
  ["ubicación", /El evento .*ubicación/, set(event, "location", 3)],
  ["comidas no lista", /comidas pasadas.*no son una lista/, set((d) => d, "mealRuns", {})],
  ["comida rota", /comida pasada/, set((d) => first(d.mealRuns), "weekday", 9)],
  ["comida hasta antes", /comida pasada/, set((d) => first(d.mealRuns), "to", "2020-01-01")],
  [
    "comidas abiertas dobles",
    /comidas pasadas repetidas/,
    (d) => {
      delete first(d.mealRuns).to;
      d.mealRuns.push({ ...first(d.mealRuns), from: "2026-11-20" });
    },
  ],
  ["congeladas", /fecha de comidas pasadas/, set((d) => d, "mealsFrozenThrough", "2026-02-30")],
];

/** The quoted names of a file, with invisible characters pasted into them. */
function smeared(d: Data, ch: string) {
  for (const x of d.activities) x.name = `${ch}Ma${ch}teria`;
  for (const x of d.tasks) x.title = `Ta${ch}rea`;
  for (const x of d.events) x.title = `Eve${ch}nto`;
  for (const x of d.places) x.name = `Lu${ch}gar`;
}

// PRs: #134, #135, #136, #137, #138, #223, #229, #268, #336, #354, #358
describe("un respaldo inválido", () => {
  it("se rechaza nombrando lo que falla, sin caracteres invisibles en el mensaje", async () => {
    await fc.assert(
      fc.property(account, fc.constantFrom(...INVISIBLE_CHARS), (d, ch) => {
        const base = fileOf(d);
        const whole = parseBackup(JSON.stringify(base), { account: ACCOUNT_A });
        expect("error" in whole ? whole.error : "").toBe("");
        for (const [what, says, edit] of BREAKS) {
          const file = structuredClone(base);
          smeared(file.data, ch);
          edit(file.data);
          const got = parseBackup(JSON.stringify(file), { account: ACCOUNT_A });
          const error = "error" in got ? got.error : "";
          expect(error, what).toMatch(says);
          expectSaid(error);
        }
      }),
      { numRuns: 12 },
    );
  }, 180_000);

  it("lo que no es un respaldo de una versión conocida se rechaza", async () => {
    const version = fc.oneof(fc.integer(), fc.double({ noNaN: true }), fc.string());
    await fc.assert(
      fc.property(version, fc.string(), (v, noise) => {
        fc.pre(v !== 1 && v !== 2 && v !== 3);
        const file = { app: "critiCal", version: v, data: JSON.parse(exported(emptyData())).data };
        for (const text of [JSON.stringify(file), `{${noise}`, JSON.stringify(noise)]) {
          const got = parseBackup(text);
          expectSaid("error" in got ? got.error : "");
        }
      }),
    );
  });

  // PRs: #336, #364
  it("los topes cuentan eventos, tareas activas y tareas en total, y nada más", async () => {
    const near = (max: number) => fc.integer({ min: max - 1, max: max + 1 });
    const sizes = fc.record({
      events: fc.oneof(near(5000), fc.integer({ min: 0, max: 50 })),
      active: fc.oneof(near(2000), fc.integer({ min: 0, max: 50 })),
      total: fc.oneof(near(10_000), fc.integer({ min: 2100, max: 3000 })),
    });
    await fc.assert(
      fc.property(sizes, fc.constantFrom("done", "dropped"), ({ events, active, total }, old) => {
        const file = fileOf(emptyData());
        const [t, e] = [first(file.data.tasks), first(file.data.events)];
        file.data.tasks = Array.from({ length: total }, (_, i) => ({
          ...t,
          units: [],
          id: uuid(2, i),
          status: i < active ? "active" : old,
        }));
        file.data.events = Array.from({ length: events }, (_, i) => ({ ...e, id: `google:${i}` }));
        file.data.checkIns = [];
        file.data.settings = emptyData().settings;
        const got = parseBackup(JSON.stringify(file));
        const over = events > 5000 || active > 2000 || total > 10_000;
        expect("error" in got ? got.error : "").toMatch(over ? /el máximo son/ : /^$/);
      }),
      { numRuns: 10 },
    );
  }, 180_000);
});

// PRs: #140, #144
describe("los datos opcionales mal formados", () => {
  const at = fc.integer({ min: 0, max: 100 }).map((n) => NOW + n * 3_600_000);
  const key = fc.constantFrom("a", "b", "c");
  const lists = {
    movedEvents: fc.record({ eventId: key, from: at, start: at, end: at }),
    tentativeSeen: fc.record({ id: key, title: key, start: at, end: at }),
    noTravel: key,
    notSubjects: key,
    removedSubjects: key,
    subjectChoices: fc.record({ id: key, shown: fc.boolean(), until: fc.constant("2026-12-30") }),
    routineSplits: fc.record({ routine: key, from: key }),
    mealChoices: fc.record({ date: fc.constant("2026-12-28"), kind: fc.constant("cena") }),
  };
  const junk = fc.constantFrom<unknown>(null, 7, true, [], {}, { id: 3 });
  const mixed = fc.constantFrom(...Object.entries(lists)).chain(([name, good]) =>
    fc.record({
      name: fc.constant(name),
      good: fc.array(good as fc.Arbitrary<unknown>, { maxLength: 3 }),
      bad: fc.array(junk, { minLength: 1, maxLength: 3 }),
    }),
  );

  it("se descarta solo cada entrada mala, se avisa cuántas y la app sigue andando", async () => {
    await fc.assert(
      fc.property(account, mixed, fc.boolean(), (d, extra, whole) => {
        const file = JSON.parse(exported(d));
        const value = whole ? 7 : [...extra.bad, ...extra.good];
        Reflect.set(file.data, extra.name, value);
        const got = read(JSON.stringify(file));
        const kept = Reflect.get(got.data, extra.name);
        expect(kept).toEqual(whole ? undefined : extra.good);
        expect(got.dropped).toHaveLength(1);
        if (!whole) expect(got.dropped?.at(0)).toContain(`(${extra.bad.length})`);
        expect(got.data.tasks).toHaveLength(d.tasks.length);
        refresh(got.data, NOW);
      }),
      { numRuns: 60 },
    );
  }, 180_000);
});

/** Every text of the data a person can see. */
const texts = (d: AppData): string[] => [
  ...d.activities.flatMap((a) => [a.name, ...(a.aliases ?? [])]),
  ...d.tasks.flatMap((t) => [t.title, ...t.units.map((u) => u.title)]),
  ...d.events.flatMap((e) => [e.title, e.location ?? ""]),
  ...(d.places ?? []).flatMap((p) => [p.name, p.address ?? "", ...p.aliases]),
];

// PRs: #336
describe("los textos de un respaldo", () => {
  it("entran sin caracteres invisibles ni de dirección, en cualquier campo", async () => {
    const chars = fc.array(fc.constantFrom(...INVISIBLE_CHARS), { minLength: 1, maxLength: 3 });
    await fc.assert(
      fc.property(account, chars, (d, cs) => {
        const smear = (s: string) => `${cs.join("")}a${cs.join("")}${s.slice(0, 20)}`;
        const file = JSON.parse(exported(d), (k, v) =>
          typeof v === "string" && ["name", "title", "address", "location"].includes(k)
            ? smear(v)
            : v,
        );
        for (const x of [...file.data.places, ...file.data.activities]) x.aliases = [smear("x")];
        const got = read(JSON.stringify(file));
        expect(texts(got.data).filter((t) => !isInvisibleFree(t))).toEqual([]);
      }),
      { numRuns: 40 },
    );
  }, 180_000);
});

const record = fc.record({
  block: fc.integer({ min: 0, max: 2 }),
  status: fc.constantFrom("done" as const, "partial" as const, "retired" as const),
  part: fc.integer({ min: 0, max: 3 }),
  hour: fc.integer({ min: -100, max: 100 }),
  inFile: fc.boolean(),
  known: fc.boolean(),
});
const logbook = fc.record({
  parts: fc.array(fc.constantFrom("open", "hand", "declared", "unset"), {
    minLength: 4,
    maxLength: 4,
  }),
  records: fc.array(record, { maxLength: 6 }),
});
type Logbook = typeof logbook extends fc.Arbitrary<infer T> ? T : never;

const MADE = NOW - 200 * 3_600_000;
const partId = (i: number) => uuid(3, i);

function partOf(state: string, i: number) {
  const done = state !== "open" && { doneAt: MADE - DAY };
  const by = state === "hand" ? true : state === "declared" ? false : undefined;
  return {
    id: partId(i),
    title: `Parte ${i}`,
    estimateMinutes: 30,
    ...done,
    ...(done && by !== undefined && { doneByHand: by }),
  };
}

/** A backup file and the copy it is loaded over, with records before and after it was made. */
function scenario(spec: Logbook) {
  const task: AppTask = {
    id: uuid(2, 0),
    activityId: uuid(1, 0),
    title: "Silo",
    kind: "deliverable",
    estimateMinutes: 600,
    minMinutes: 0,
    priority: 2,
    status: "active",
    units: spec.parts.map(partOf),
  };
  const habit: AppTask = { ...task, id: uuid(2, 1), kind: "habit", sessionsPerWeek: 3, units: [] };
  const records = spec.records.map((r, n): CheckIn => {
    // Records of the file are from before it was made; the others, from either side.
    const hour = r.inFile ? -Math.abs(r.hour) - 1 : r.hour;
    return {
      id: uuid(5, n),
      taskId: r.known ? task.id : uuid(2, 50),
      blockId: `${task.id}@${r.block}`,
      status: r.status,
      minutesDone: r.status === "retired" ? 0 : 30,
      unitIds: r.status === "retired" ? [] : [partId(r.part)],
      createdAt: MADE + hour * 3_600_000 + n,
    };
  });
  const activity = {
    id: uuid(1, 0),
    name: "Materia",
    color: "#0A72FF",
    academic: true,
    maxSessionMinutes: 120,
    minBlockMinutes: 30,
  };
  const inFile = records.filter((_, n) => spec.records.at(n)?.inFile && spec.records.at(n)?.known);
  const file: AppData = {
    ...emptyData(),
    owner: ACCOUNT_A,
    activities: [activity],
    tasks: [task, habit],
    checkIns: inFile,
  };
  return { file, current: { ...file, checkIns: records }, records };
}

/** The records that count: the newest of each block, unless it takes the answer back. */
function standing(records: CheckIn[]): CheckIn[] {
  const last = new Map<string, CheckIn>();
  for (const c of [...records].sort((a, b) => a.createdAt - b.createdAt)) {
    last.set(c.blockId, c);
  }
  return [...last.values()].filter((c) => c.status !== "retired");
}

function expectParts(parts: Logbook["parts"], result: AppData, records: CheckIn[]) {
  const units = result.tasks.find((t) => t.id === uuid(2, 0))?.units ?? [];
  const declared = new Set(standing(records).flatMap((c) => c.unitIds));
  const anyRecord = new Set(records.flatMap((c) => c.unitIds));
  parts.forEach((state, i) => {
    const unit = units.find((u) => u.id === partId(i));
    const done = unit?.doneAt !== undefined;
    if (declared.has(partId(i))) {
      expect(done, `${state} declared`).toBe(true);
      if (state === "declared") expect(unit?.doneByHand).toBe(false);
    } else if (state === "open") expect(done, "open").toBe(false);
    else if (state === "hand" || !anyRecord.has(partId(i))) expect(done, state).toBe(true);
  });
}

// PRs: #151, #155, #157, #197, #358
describe("cargar un respaldo sobre una copia que siguió andando", () => {
  it("quedan solo los registros posteriores que el archivo no tiene, y las partes según los vigentes", async () => {
    await fc.assert(
      fc.property(logbook, (spec) => {
        const { file, current, records } = scenario(spec);
        const parsed = read(exportJson(file, MADE)).data;
        const candidate = importCandidate(parsed, current, MADE);
        const result = refresh({ ...candidate, owner: ACCOUNT_A }, NOW);
        const has = new Set(file.checkIns.map((c) => c.id));
        const later = records.filter(
          (c) => !has.has(c.id) && c.createdAt >= MADE && c.taskId === uuid(2, 0),
        );
        const kept = [...file.checkIns, ...later];
        expect(result.checkIns.map((c) => c.id).sort()).toEqual(kept.map((c) => c.id).sort());
        expectParts(spec.parts, result, kept);
        // A habit with no creation date is older than the week in course: it asks all of it.
        expect(result.tasks.at(1)?.createdAt).toBeLessThan(NOW - 7 * DAY);
      }),
      { numRuns: 250 },
    );
  }, 180_000);
});

type Step = "load" | "edit" | "undo";
const version = (n: number): PlanVersion => ({
  at: NOW + n,
  label: `v${n}`,
  pins: [],
  today: [],
  overrides: [],
  proposals: [],
});

/** The header's «Deshacer»: the newest load when it is the last change, else the plan's version. */
async function undoOnce(data: AppData): Promise<AppData> {
  const before = importToUndo(data);
  if (!before) return { ...data, planHistory: data.planHistory?.slice(0, -1) };
  takeBackImport();
  await undoImportExtras();
  return before;
}

/** What the app holds, with what each step so far has to give back. */
interface Session {
  data: AppData;
  trail: { data: AppData; load?: number }[];
  takenBack: number[];
}

async function undoStep(s: Session) {
  const was = s.trail.pop();
  if (!was) return;
  s.takenBack.length = 0;
  s.data = await undoOnce(s.data);
  expect(plain(s.data)).toEqual(plain(was.data));
  expect(s.takenBack).toEqual(was.load === undefined ? [] : [was.load]);
}

function loadStep(s: Session, n: number) {
  s.trail.push({ data: s.data, load: n });
  const mark = { mealsFrozenThrough: `load-${n}`, planHistory: [] };
  const loaded: AppData = { ...emptyData(), owner: ACCOUNT_A, ...mark };
  rememberImport(s.data, loaded);
  rememberImportExtras(
    Promise.resolve(async () => {
      s.takenBack.push(n);
    }),
  );
  s.data = loaded;
}

async function take(s: Session, step: Step, n: number) {
  if (step === "undo") await undoStep(s);
  else if (step === "load") loadStep(s, n);
  else {
    s.trail.push({ data: s.data });
    s.data = { ...s.data, planHistory: [...(s.data.planHistory ?? []), version(n)] };
  }
}

// PRs: #133, #251, #358
describe("deshacer una carga", () => {
  it("cada deshacer vuelve un paso, también con varias cargas y cambios intercalados", async () => {
    const steps = fc.array(fc.constantFrom<Step>("load", "edit", "undo"), { maxLength: 12 });
    await fc.assert(
      fc.asyncProperty(steps, async (list) => {
        forgetImport();
        const data: AppData = { ...emptyData(), owner: ACCOUNT_A, planHistory: [] };
        const session: Session = { data, trail: [], takenBack: [] };
        for (const [n, step] of list.entries()) await take(session, step, n);
      }),
      { numRuns: 200 },
    );
  });
});

/** The «Respaldo» screen over `data`, and what the app holds as it goes. */
function screenOf(data: AppData, component: () => ReactNode = Backup) {
  cleanup();
  const seen: AppData[] = [];
  const see = (s: ReturnType<typeof useStore>) => {
    seen.push(s.data);
  };
  const screens = [createElement(component, { key: "b" }), createElement(Probe, { see, key: "p" })];
  const toasts = { children: screens };
  const tree = createElement(ToastProvider, toasts);
  const props = { initial: () => data, fixedNow: NOW, persist: false, children: tree };
  render(createElement(StoreProvider, props));
  return () => seen.at(-1) as AppData;
}

/** Types a value in each field of «Reglas» and saves; returns what the app holds then. */
function saveRules(typed: string[]) {
  localStorage.clear();
  const held = screenOf({ ...emptyData(), owner: ACCOUNT_A }, RuleSettings);
  const labels = [/Máximo de materias/, /Margen antes de cada evento/, /Avisar cuando el margen/];
  for (const [i, label] of labels.entries()) {
    fireEvent.change(screen.getByLabelText(label), { target: { value: typed.at(i) } });
  }
  fireEvent.click(screen.getByText("Guardar reglas"));
  return held();
}

const figure = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: 1, max: 10 }).map(String) },
  fc.integer({ min: -10, max: 5000 }).map(String),
  fc.constantFrom("", "1e308", "100000000", "-5abc", "2.5", "240", "241", "168"),
);

// PRs: #69
describe("las reglas que se escriben en Ajustes", () => {
  it("si el formulario las guarda, el respaldo se puede volver a cargar", async () => {
    let stored = 0;
    await fc.assert(
      fc.property(fc.tuple(figure, figure, figure), (typed) => {
        const data = saveRules(typed);
        if (screen.queryByRole("alert") === null) stored += 1;
        expect(parseBackup(exported(data), { account: ACCOUNT_A })).toHaveProperty("data");
      }),
      { numRuns: 60 },
    );
    expect(stored).toBeGreaterThan(0);
  }, 180_000);
});

const pick = async (text: string) => {
  const file = new File([text], "respaldo.json", { type: "application/json" });
  await act(async () => {
    fireEvent.change(screen.getByLabelText("Archivo de respaldo"), { target: { files: [file] } });
  });
};

const contents = (d: AppData) => ({
  activities: d.activities.map((a) => a.name),
  tasks: d.tasks.map((t) => [t.id, t.title, t.status]),
  events: d.events.map((e) => [e.id, e.title]),
  checkIns: d.checkIns.map((c) => c.id),
});

// PRs: #133, #137, #296, #349
describe("la pantalla de respaldo", () => {
  it("avisa al descargar, dice cuánto cargó y de cuándo, y «Deshacer» devuelve lo de antes", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x" }));
    URL.revokeObjectURL = () => undefined;
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {
      // Nothing to navigate to in jsdom.
    });
    await fc.assert(
      fc.asyncProperty(account, account, async (before, file) => {
        const now = screenOf(before);
        fireEvent.click(screen.getByText("Descargar respaldo"));
        expect(screen.getByText("Respaldo descargado")).toBeTruthy();
        const had = contents(now());
        await pick(exportJson(file, NOW - 36 * DAY));
        const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
        const said = `Importé ${many(file.tasks.length, "tarea")} y ${many(file.events.length, "evento")} del 20/11`;
        await waitFor(() => {
          expect(screen.getByText(said)).toBeTruthy();
        });
        expect(now().tasks.map((t) => t.title)).toEqual(file.tasks.map((t) => t.title));
        await act(async () => {
          fireEvent.click(screen.getByText("Deshacer"));
        });
        expect(contents(now())).toEqual(had);
        cleanup();
        forgetImport();
      }),
      { numRuns: 8 },
    );
    click.mockRestore();
  }, 180_000);

  it("un archivo que no sirve se anuncia como alerta y no cambia nada", async () => {
    await fc.assert(
      fc.asyncProperty(account, fc.oneof(fc.string(), fc.json()), async (before, text) => {
        const now = screenOf(before);
        const had = contents(now());
        await pick(text);
        const alert = await screen.findByRole("alert");
        expectSaid(alert.textContent ?? "");
        expect(contents(now())).toEqual(had);
        cleanup();
      }),
      { numRuns: 8 },
    );
  }, 180_000);
});
