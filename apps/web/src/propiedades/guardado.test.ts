import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import * as fc from "fast-check";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App.js";
import { Connected, type SyncApi, SyncContext } from "../Connected.js";
import { FirstStepsCard } from "../components/FirstSteps.js";
import {
  applyWrites,
  applyWritesEach,
  DELETE_BATCH,
  diffData,
  isLostAccess,
  isPermanent,
  loadData,
  refusedTaskIds,
  revertTasks,
  rowsToData,
} from "../data.js";
import { defaultSettings, emptyData } from "../demo.js";
import { useFreshSave } from "../freshSave.js";
import type { AppData, AppTask, CheckIn } from "../model.js";
import { clearLocal, isOffline, writeLocal } from "../offline.js";
import { standingCheckIns } from "../planning.js";
import { writeSettings } from "../settingsRow.js";
import { type Action, loadDemo, reducer, StoreProvider, type useStore } from "../store.js";
import { dbClient, overriding, type Row } from "../testingDb.js";
import { rowsClient } from "../testingRows.js";
import { held, hold } from "../updates.js";
import { ACCOUNT_A, account, DAY, HOUR, NOW, Probe, plain, strictDb, uuid } from "./kitD.js";

// Properties of saving, loading and merging with what other devices wrote.

vi.mock("../monitoring.js", async (original) => ({
  ...(await original<object>()),
  reportError: vi.fn(),
}));

beforeEach(async () => {
  // Only the date stands still: the app's waits run for real.
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  localStorage.clear();
  await clearLocal();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** What a save writes of an account (the calendar's events are the server's). */
const own = (d: AppData): AppData => ({ ...d, events: [] });

/** A second state of the same account: what is left of `b`, with `a`'s log carried over. */
function after(a: AppData, b: AppData): AppData {
  const tasks = new Set(b.tasks.map((t) => t.id));
  const old = a.checkIns.filter((c) => tasks.has(c.taskId));
  const seen = new Set(a.checkIns.map((c) => c.id));
  const added = b.checkIns.filter((c) => !seen.has(c.id));
  // A task keeps the date it was made: the app never takes it off.
  const made = new Map(a.tasks.map((t) => [t.id, t.createdAt]));
  const kept = b.tasks.map((t) => {
    const createdAt = made.get(t.id) ?? t.createdAt;
    return createdAt === undefined ? t : { ...t, createdAt };
  });
  return own({ ...b, tasks: kept, checkIns: [...old, ...added] });
}

const pair = fc
  .tuple(account.map(own), account.map(own))
  .map(([a, b]) => [a, after(a, b)] as const);

const comparable = (d: AppData) =>
  plain({
    ...d,
    calendars: d.calendars ?? [],
    checkIns: [...d.checkIns].sort((x, y) => (x.id < y.id ? -1 : 1)),
    plan: [...d.plan].sort((x, y) => (x.id < y.id ? -1 : 1)),
  });

async function saved(a: AppData) {
  const db = strictDb(ACCOUNT_A);
  await applyWrites(db.client, diffData(emptyData(), a));
  return db;
}

// PRs: #54, #358, #354, #441
describe("guardar y volver a cargar", () => {
  it("de cualquier estado a cualquier otro, la base queda igual que la pantalla", async () => {
    await fc.assert(
      fc.asyncProperty(pair, async ([a, b]) => {
        const db = await saved(a);
        await applyWrites(db.client, diffData(a, b));
        expect(comparable(await loadData(db.client))).toEqual(comparable(b));
      }),
      { numRuns: 60 },
    );
  }, 180_000);

  // PRs: #54
  it("no escribe bloques, registros ni traslados que apunten a algo que ya no está", async () => {
    await fc.assert(
      fc.property(pair, fc.array(fc.boolean(), { maxLength: 9 }), ([a, b], keep) => {
        const next = { ...b, tasks: b.tasks.filter((_, i) => keep.at(i)) };
        const w = diffData(a, next);
        const tasks = new Set<unknown>(next.tasks.map((t) => t.id));
        const rows = [...w.upserts, ...w.inserts]
          .filter((x) => x.table === "plan_blocks" || x.table === "check_ins")
          .flatMap((x) => x.rows);
        expect(rows.filter((r) => !tasks.has(r.task_id))).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });

  // PRs: #30
  it("si parte de los registros ya había llegado, el resto se escribe igual", async () => {
    await fc.assert(
      fc.asyncProperty(pair, fc.array(fc.boolean(), { maxLength: 6 }), async ([a, b], landed) => {
        const db = await saved(a);
        const w = diffData(a, b);
        // A first attempt whose answer was lost: everything but some of the records.
        await applyWrites(db.client, { ...w, inserts: [], deletes: [] });
        for (const i of w.inserts) {
          await db.client.from(i.table).upsert(i.rows.filter((_, n) => landed.at(n)));
        }
        await applyWrites(db.client, w);
        expect(comparable(await loadData(db.client))).toEqual(comparable(b));
      }),
      { numRuns: 60 },
    );
  }, 180_000);
});

/** A client that only notes what each delete asked for. */
function notingDeletes(asked: { table: string; ids: unknown[] }[]) {
  const done = Promise.resolve({ error: null });
  return {
    from: (table: string) => ({
      delete: () => ({
        in: (_: string, ids: unknown[]) => {
          asked.push({ table, ids });
          return done;
        },
      }),
    }),
  } as never;
}

// PRs: #65
describe("borrar muchas filas", () => {
  it(`ningún pedido lleva más de ${DELETE_BATCH} ids y entre todos van todos`, async () => {
    const counts = fc.record({
      blocks: fc.integer({ min: 0, max: 700 }),
      days: fc.integer({ min: 0, max: 100 }),
      tasks: fc.integer({ min: 0, max: 100 }),
    });
    await fc.assert(
      fc.asyncProperty(counts, async ({ blocks, days, tasks }) => {
        const many = <T>(n: number, of: (i: number) => T) =>
          Array.from({ length: n }, (_, i) => of(i));
        const prev = {
          ...emptyData(),
          plan: many(blocks, (i) => ({ id: `t@${i}`, taskId: "t" })),
          overrides: many(days, (i) => ({ date: `d${i}` })),
          tasks: many(tasks, (i) => ({ id: `t${i}`, units: [{ id: `u${i}` }] })),
        } as unknown as AppData;
        const asked: { table: string; ids: unknown[] }[] = [];
        await applyWrites(notingDeletes(asked), diffData(prev, emptyData()));
        expect(asked.filter((q) => q.ids.length > 40)).toEqual([]);
        const sent = (table: string) =>
          asked.filter((q) => q.table === table).flatMap((q) => q.ids);
        expect(sent("plan_blocks")).toHaveLength(blocks);
        expect(sent("day_overrides")).toHaveLength(days);
        expect(sent("tasks")).toHaveLength(tasks);
      }),
      { numRuns: 40 },
    );
  });
});

const permanent = fc.oneof(
  fc.stringMatching(/^2[23][0-9A-Z]{3}$/),
  fc.constantFrom("22001", "22P02", "23502", "23505", "23514", "42501"),
);

// PRs: #140, #144, #365, #368
describe("lo que la base rechaza para siempre", () => {
  it("no traba las demás filas, y la tarea rechazada queda entera como antes", async () => {
    const chosen = fc.array(fc.nat({ max: 8 }), { minLength: 1, maxLength: 3 });
    await fc.assert(
      fc.asyncProperty(
        pair,
        chosen,
        fc.boolean(),
        permanent,
        async ([a, b], which, parts, code) => {
          const bad = new Set(which.map((n) => b.tasks.at(n)?.id).filter(Boolean));
          const column = parts ? "task_id" : "id";
          let refusing = false;
          const db = strictDb(ACCOUNT_A, (table, row) => {
            const target = parts ? "task_units" : "tasks";
            return refusing &&
              table === target &&
              bad.has(new Map(Object.entries(row)).get(column) as string)
              ? code
              : undefined;
          });
          await applyWrites(db.client, diffData(emptyData(), a));
          refusing = true;
          const refused = await applyWritesEach(db.client, diffData(a, b));
          const ids = refusedTaskIds(refused);
          refusing = false;
          await revertTasks(db.client, a, b, ids);
          const got = await loadData(db.client);
          const was = new Map(a.tasks.map((t) => [t.id, t]));
          const expected = b.tasks.flatMap((t) => (ids.includes(t.id) ? (was.get(t.id) ?? []) : t));
          expect(plain(got.tasks)).toEqual(plain(expected));
          expect(plain(got.activities)).toEqual(plain(b.activities));
          expect(plain(got.places)).toEqual(plain(b.places));
          expect(plain(got.settings)).toEqual(plain(b.settings));
        },
      ),
      { numRuns: 80 },
    );
  }, 180_000);

  it("se reconoce por su código; lo pasajero no, y perder el acceso se distingue", async () => {
    const passing = fc.oneof(
      fc.constantFrom("08006", "40001", "53300", "57014", "XX000", "PGRST116", "42P01", ""),
      fc.constant(undefined),
    );
    await fc.assert(
      fc.property(permanent, passing, fc.integer({ min: 200, max: 599 }), (bad, ok, status) => {
        expect(isPermanent({ code: bad })).toBe(true);
        expect(isPermanent({ code: ok })).toBe(false);
        expect(isLostAccess({ code: bad })).toBe(bad === "42501");
        expect(isLostAccess({ code: ok, status })).toBe(status === 401 || status === 403);
        expect(isLostAccess({ code: "PGRST301", status })).toBe(true);
      }),
    );
  });
});

// PRs: #155
describe("cargar tablas grandes", () => {
  it("trae todas las filas de cada tabla, sean cuantas sean", async () => {
    const size = fc.oneof(
      fc.integer({ min: 0, max: 30 }),
      fc.constantFrom(999, 1000, 1001, 1999, 2000, 2001),
      fc.integer({ min: 1000, max: 3200 }),
    );
    await fc.assert(
      fc.asyncProperty(size, size, size, async (acts, records, events) => {
        const at = (i: number) => new Date(NOW - i * 1000).toISOString();
        const many = (n: number, of: (i: number) => Row) =>
          Array.from({ length: n }, (_, i) => of(i));
        const { client } = rowsClient({
          activities: many(acts, (i) => ({ id: uuid(1, i) })),
          check_ins: many(records, (i) => ({
            id: uuid(5, i),
            created_at: at(i),
            block_id: `${i}`,
          })),
          calendar_events: many(events, (i) => ({
            source: "google",
            external_id: `e${i}`,
            start_at: at(i),
            end_at: at(i),
          })),
        });
        const got = await loadData(client);
        expect(new Set(got.activities.map((x) => x.id)).size).toBe(acts);
        expect(new Set(got.checkIns.map((x) => x.id)).size).toBe(records);
        expect(new Set(got.events.map((x) => x.id)).size).toBe(events);
        const times = got.checkIns.map((c) => c.createdAt);
        expect(times).toEqual([...times].sort((x, y) => x - y));
      }),
      { numRuns: 25 },
    );
  }, 180_000);
});

// PRs: #154
describe("el registro que vale", () => {
  const spec = fc.record({
    block: fc.integer({ min: 0, max: 3 }),
    hour: fc.integer({ min: 0, max: 3 }),
    status: fc.constantFrom("done" as const, "missed" as const, "retired" as const),
    order: fc.nat(),
  });

  it("es el mismo en cualquier orden en que lleguen los registros", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(spec, { maxLength: 8 }), async (specs) => {
        const records = specs.map((r, i) => ({
          id: uuid(5, i),
          block_id: `b${r.block}`,
          task_id: uuid(2, 0),
          status: r.status,
          created_at: new Date(NOW + r.hour * HOUR).toISOString(),
        }));
        const shuffled = [...records].sort(
          (x, y) =>
            (specs.at(records.indexOf(x))?.order ?? 0) - (specs.at(records.indexOf(y))?.order ?? 0),
        );
        const stand = async (rows: Row[]) => {
          const db = dbClient(ACCOUNT_A, new Map([["check_ins", [...rows]]]));
          const d = await loadData(db.client);
          const inOrder = standingCheckIns(d).map((c) => c.id);
          const reversed = standingCheckIns({ ...d, checkIns: [...d.checkIns].reverse() });
          expect(reversed.map((c) => c.id).sort()).toEqual([...inOrder].sort());
          return inOrder.sort();
        };
        expect(await stand(shuffled)).toEqual(await stand(records));
      }),
      { numRuns: 100 },
    );
  });
});

type Answer = { act: "answer"; block: number; status: CheckIn["status"] };
type Step = Answer | { act: "undo" } | { act: "header" };
const step: fc.Arbitrary<Step> = fc.oneof(
  fc.record({
    act: fc.constant("answer" as const),
    block: fc.nat({ max: 2 }),
    status: fc.constantFrom("done" as const, "missed" as const, "partial" as const),
  }),
  fc.constant({ act: "undo" as const }),
  fc.constant({ act: "header" as const }),
);

function actionFor(d: AppData, s: Step, now: number): Action | null {
  if (s.act === "header") return { type: "undoPlan", now };
  if (s.act === "undo") {
    const last = standingCheckIns(d).at(-1);
    return last ? { type: "undoCheckIn", id: last.id, now } : null;
  }
  const block = d.plan.at(s.block);
  if (!block) return null;
  const checkIn = {
    blockId: block.id,
    taskId: block.taskId,
    status: s.status,
    minutesDone: s.status === "missed" ? 0 : 30,
    unitIds: [],
  };
  return { type: "checkIn", checkIn, now };
}

// PRs: #154
describe("deshacer un registro con cuenta", () => {
  it("no borra registros, y al recargar vale lo mismo que en pantalla", async () => {
    let undone = 0;
    await fc.assert(
      fc.asyncProperty(account.map(own), fc.array(step, { maxLength: 7 }), async (start, steps) => {
        const base = { ...start, checkIns: [], pins: [], applied: [] };
        const db = await saved(base);
        let data: AppData = base;
        for (const [i, s] of steps.entries()) {
          const action = actionFor(data, s, NOW + i * 180_000);
          if (!action) continue;
          const next = reducer(data, action);
          const w = diffData(data, next);
          const gone = next.tasks.map((t) => t.id);
          expect(w.deletes.filter((x) => x.table === "check_ins")).toEqual([]);
          expect(
            data.checkIns.filter((c) => !next.checkIns.includes(c) && gone.includes(c.taskId)),
          ).toEqual([]);
          if (s.act !== "answer" && next.checkIns.length > data.checkIns.length) undone += 1;
          await applyWrites(db.client, w);
          data = next;
        }
        const stand = (d: AppData) =>
          standingCheckIns(d)
            .map((c) => [c.blockId, c.status])
            .sort();
        expect(stand(await loadData(db.client))).toEqual(stand(data));
      }),
      { numRuns: 80 },
    );
    expect(undone).toBeGreaterThan(5);
  }, 180_000);
});

/** One edit of something kept in the settings row, and how to tell it is there. */
type Edit = [make: (d: AppData) => AppData, there: (d: AppData) => unknown, value: unknown];

const setting = (
  key: "travelMarginMinutes" | "maxActivitiesPerDay" | "warnSlackMinutes",
  v: number,
): Edit => [
  (d) => ({ ...d, settings: { ...d.settings, [key]: v } }),
  (d) => new Map(Object.entries(d.settings)).get(key),
  v,
];
const named = (key: "noTravel" | "notSubjects" | "removedSubjects", v: string): Edit => [
  (d) => ({ ...d, [key]: [...(d[key] ?? []), v] }),
  (d) => new Map(Object.entries(d)).get(key)?.includes(v),
  true,
];
const EDITS: Edit[] = [
  setting("travelMarginMinutes", 33),
  setting("maxActivitiesPerDay", 7),
  setting("warnSlackMinutes", 90),
  named("noTravel", "meet"),
  named("notSubjects", "charla"),
  named("removedSubjects", "taller"),
  [
    (d) => ({ ...d, preferences: { ...d.preferences, holidaysOff: false } }),
    (d) => d.preferences?.holidaysOff,
    false,
  ],
  [(d) => ({ ...d, tripModes: { ...d.tripModes, one: "bus" } }), (d) => d.tripModes?.one, "bus"],
  [(d) => ({ ...d, tripModes: { ...d.tripModes, two: "car" } }), (d) => d.tripModes?.two, "car"],
  [(d) => ({ ...d, freeTimeUntil: NOW }), (d) => d.freeTimeUntil, NOW],
  [
    (d) => ({ ...d, spots: [...(d.spots ?? []), { key: "k", text: "k", minutes: 4 }] }),
    (d) => d.spots?.some((s) => s.key === "k"),
    true,
  ],
  [
    (d) => ({
      ...d,
      mealChoices: [...(d.mealChoices ?? []), { date: "2026-12-28", kind: "cena", skip: true }],
    }),
    (d) => d.mealChoices?.some((m) => m.date === "2026-12-28"),
    true,
  ],
];

/** Another device writes just after this one read the row and before it writes it. */
function inBetween(db: ReturnType<typeof dbClient>, other: () => Promise<void>) {
  const real = db.client.from.bind(db.client);
  let pending: (() => Promise<void>) | null = other;
  return overriding(db.client, {
    from: (table: string) => {
      const t = real(table);
      return overriding(t, {
        select: (columns?: string) => {
          const q = t.select(columns);
          return overriding(q, {
            maybeSingle: async () => {
              const seen = await q.maybeSingle();
              const run = pending;
              pending = null;
              await run?.();
              return seen;
            },
          });
        },
      });
    },
  });
}

async function send(client: ReturnType<typeof dbClient>["client"], base: AppData, mine: AppData) {
  for (const u of diffData(base, mine).upserts) {
    const row = u.rows.at(0);
    if (u.base && row) expect(await writeSettings(client, row, u.base)).toBeFalsy();
  }
}

// PRs: #441
describe("dos dispositivos que cambian ajustes distintos desde la misma copia", () => {
  it("conservan los dos cambios, en cualquier orden y aun cruzándose al escribir", async () => {
    const sides = fc.array(fc.constantFrom(0, 1, 2), {
      minLength: EDITS.length,
      maxLength: EDITS.length,
    });
    await fc.assert(
      fc.asyncProperty(sides, fc.boolean(), account.map(own), async (who, cross, base) => {
        const start = { ...base, noTravel: ["zoom"], pins: [], applied: [] };
        const db = await saved(start);
        const chosen = (side: number) => EDITS.filter((_, i) => who.at(i) === side);
        const apply = (side: number) =>
          chosen(side).reduce((d, [make]) => make(d), start as AppData);
        const second = () => send(db.client, start, apply(2));
        const moved = chosen(2).length > 0 && chosen(1).length > 0;
        if (cross && moved) await send(inBetween(db, second), start, apply(1));
        else {
          await send(db.client, start, apply(1));
          await second();
        }
        const got = await loadData(db.client);
        for (const [, there, value] of [...chosen(1), ...chosen(2)])
          expect(there(got)).toEqual(value);
        expect(got.noTravel).toContain("zoom");
      }),
      { numRuns: 80 },
    );
  }, 180_000);
});

// PRs: #347
describe("los hábitos creados a la vieja usanza", () => {
  it("al cargar son rutinas, con límites que alcanzan para su sesión", async () => {
    const spec = fc.record({
      session: fc.integer({ min: 1, max: 360 }),
      academic: fc.boolean(),
      extra: fc.constantFrom("none", "deliverable", "study", "second"),
    });
    await fc.assert(
      fc.property(spec, ({ session, academic, extra }) => {
        const habit = {
          id: "t",
          activity_id: "a",
          title: "Gimnasio",
          kind: "habit",
          status: "active",
          session_minutes: session,
          sessions_per_week: 2,
        };
        const more = new Map<string, Row[]>([
          ["none", []],
          ["deliverable", [{ ...habit, id: "u", kind: "deliverable" }]],
          ["study", [{ ...habit, id: "u", study: true }]],
          ["second", [{ ...habit, id: "u" }]],
        ]);
        const d = rowsToData({
          settings: null,
          activities: [{ id: "a", name: "Gimnasio", color: "#000000", academic, kind: null }],
          tasks: [habit, ...(more.get(extra) ?? [])],
          units: [],
          checkIns: [],
          events: [],
          overrides: [],
          blocks: [],
        });
        const [a] = d.activities;
        const routine = !academic && (extra === "none" || extra === "second");
        expect(a?.kind).toBe(routine ? "rutina" : undefined);
        if (!routine) return;
        expect(a?.maxSessionMinutes).toBeGreaterThanOrEqual(session);
        expect(a?.minBlockMinutes).toBeLessThanOrEqual(a?.maxSessionMinutes ?? 0);
      }),
      { numRuns: 100 },
    );
  });
});

// PRs: #41
describe("si el navegador no deja guardar la demo", () => {
  it("no se recarga la app hasta que un guardado vuelva a entrar", async () => {
    await fc.assert(
      fc.property(fc.array(fc.boolean(), { minLength: 1, maxLength: 6 }), (fails) => {
        localStorage.clear();
        hold("demo", false);
        hold("edit", false);
        let broken = false;
        const real = Storage.prototype.setItem;
        const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
          this: Storage,
          k: string,
          v: string,
        ) {
          if (broken) throw new Error("QuotaExceededError");
          real.call(this, k, v);
        });
        let store: ReturnType<typeof useStore> | undefined;
        const see = (s: ReturnType<typeof useStore>) => {
          store = s;
        };
        const props = {
          initial: () => emptyData(),
          fixedNow: NOW,
          children: createElement(Probe, { see }),
        };
        render(createElement(StoreProvider, props));
        fails.forEach((fail, i) => {
          broken = fail;
          const activity = {
            id: `a${i}`,
            name: `M${i}`,
            color: "#000000",
            academic: true,
            maxSessionMinutes: 60,
            minBlockMinutes: 30,
          };
          act(() => {
            store?.dispatch({ type: "saveActivity", activity });
          });
          expect(held()).toBe(fail);
          if (!fail) expect(loadDemo(NOW).activities).toHaveLength(i + 1);
        });
        spy.mockRestore();
        cleanup();
      }),
      { numRuns: 30 },
    );
  }, 180_000);
});

// PRs: #365
describe("guardar un formulario que edita algo ya guardado", () => {
  it("cada vez lee la base antes de correr sus controles; uno nuevo, solo si vino de un borrador", async () => {
    vi.useFakeTimers({ now: NOW });
    const spec = fc.record({
      restored: fc.boolean(),
      existing: fc.boolean(),
      waits: fc.array(fc.integer({ min: 0, max: 2500 }), { minLength: 1, maxLength: 3 }),
      offline: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(spec, async ({ restored, existing, waits, offline }) => {
        const log: string[] = [];
        let wait = 0;
        const refresh = () =>
          new Promise<void>((ok, no) => {
            setTimeout(() => {
              log.push("read");
              if (offline) no(new Error("Failed to fetch"));
              else ok();
            }, wait);
          });
        const api = { refresh } as unknown as SyncApi;
        const wrapper = ({ children }: { children: ReactNode }) =>
          createElement(SyncContext.Provider, { value: api }, children);
        const hook = renderHook(
          () =>
            useFreshSave<number>(
              restored,
              (n) => {
                log.push(`save ${n}`);
              },
              existing,
            ),
          { wrapper },
        );
        const expected: string[] = [];
        for (const [i, ms] of waits.entries()) {
          wait = ms;
          await act(async () => {
            hook.result.current(i);
            await vi.advanceTimersByTimeAsync(3000);
          });
          if (existing || (restored && i === 0)) expected.push("read");
          expected.push(`save ${i}`);
        }
        expect(log).toEqual(expected);
        hook.unmount();
      }),
      { numRuns: 40 },
    );
  }, 180_000);
});

type AppProps = NonNullable<Parameters<typeof App>[0]>;

// PRs: #105
describe("la fila «Mi semana» de Ajustes", () => {
  it("dice «Varía» si y solo si algún día es distinto", async () => {
    const change = fc.record({
      day: fc.integer({ min: 0, max: 6 }),
      field: fc.constantFrom("none", "wake", "bed", "freeFrom"),
    });
    await fc.assert(
      fc.property(change, ({ day, field }) => {
        localStorage.clear();
        cleanup();
        localStorage.setItem("critical.mode", "demo");
        const base = { wake: 480, bed: 60, freeFrom: 1140, meals: [] };
        const week = Array.from({ length: 7 }, (_, i) => {
          if (i !== day || field === "none") return { ...base };
          return { ...base, [field]: (new Map(Object.entries(base)).get(field) as number) + 30 };
        });
        const data = { ...emptyData(), settings: { ...defaultSettings, week } };
        render(
          createElement(App as (p: AppProps) => ReactNode, { fixedNow: NOW, initial: () => data }),
        );
        fireEvent.click(screen.getByLabelText("Ajustes"));
        expect(screen.queryByText("Varía") !== null).toBe(field !== "none");
      }),
      { numRuns: 12 },
    );
  }, 180_000);
});

// PRs: #215
describe("saltar «Primeros pasos»", () => {
  it("esconde la guía solo en la cuenta que la saltó", async () => {
    const who = fc.constantFrom("uno", "dos", "tres");
    await fc.assert(
      fc.property(fc.array(who, { minLength: 1, maxLength: 5 }), (visits) => {
        localStorage.clear();
        const skipped = new Set<string>();
        for (const owner of visits) {
          const card = createElement(FirstStepsCard, {
            google: false,
            onSettings: () => undefined,
          });
          const props = {
            initial: () => ({ ...emptyData(), owner }),
            fixedNow: NOW,
            persist: false,
            children: card,
          };
          render(createElement(StoreProvider, props));
          const skip = screen.queryByText("Saltar por ahora");
          expect(skip === null).toBe(skipped.has(owner));
          if (skip) fireEvent.click(skip);
          skipped.add(owner);
          cleanup();
        }
      }),
      { numRuns: 30 },
    );
  }, 180_000);
});

// ---- The whole signed-in app over the fake database, with slow and failing requests.

const ACT = uuid(1, 0);
const DOOMED = uuid(1, 1);
const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
const wait = (ms: number) => act(() => sleep(ms));

const taskNamed = (n: number, title: string, activityId = ACT): AppTask => ({
  id: uuid(2, n),
  activityId,
  title,
  kind: "deliverable",
  deadline: Date.now() + 40 * DAY,
  estimateMinutes: 30,
  minMinutes: 30,
  priority: 2,
  status: "active",
  units: [],
});
const activity = (id: string, name: string, color: string) => ({
  id,
  name,
  color,
  academic: true,
  maxSessionMinutes: 120,
  minBlockMinutes: 60,
});
const startData = (): AppData => ({
  ...emptyData(),
  owner: ACCOUNT_A,
  activities: [activity(ACT, "Física", "#FF8A00"), activity(DOOMED, "Taller", "#0A72FF")],
  tasks: [taskNamed(0, "L0"), taskNamed(1, "L1"), taskNamed(2, "F0"), taskNamed(3, "D0", DOOMED)],
});

interface Net {
  offline: boolean;
  delays: number[];
  at: number;
}
const lost = () => ({ data: null, error: { message: "TypeError: Failed to fetch", code: "" } });
const nextDelay = (net: Net) => {
  net.at += 1;
  return net.delays.at(net.at % net.delays.length) ?? 0;
};

/** A request builder that answers late, or not at all while there is no network. */
function late<T extends object>(query: T, net: Net): T {
  return new Proxy(query, {
    get(target, key) {
      if (key === "then") {
        return (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) =>
          sleep(nextDelay(net))
            .then(() => (net.offline ? lost() : (target as unknown as Promise<unknown>)))
            .then(ok, no);
      }
      const member = Reflect.get(target, key) as unknown;
      if (typeof member !== "function") return member;
      return (...args: unknown[]) => {
        const out: unknown = member.apply(target, args);
        if (out instanceof Promise) return out;
        return late(out as object, net);
      };
    },
  });
}

type Client = ReturnType<typeof dbClient>["client"];
function slowClient(client: Client, net: Net): Client {
  const real = client.from.bind(client);
  return overriding(client, {
    from: (table: string) => {
      const t = real(table);
      const write =
        (run: (...args: never[]) => PromiseLike<unknown>) =>
        async (...args: never[]) => {
          await sleep(nextDelay(net));
          return net.offline ? lost() : run(...args);
        };
      return overriding(t, {
        upsert: write(t.upsert),
        insert: write(t.insert),
        select: (columns?: string) => late(t.select(columns), net),
        delete: () => late(t.delete(), net),
        update: (values: Row) => late(t.update(values), net),
      });
    },
  });
}

interface Mounted {
  data: () => AppData;
  sync: () => SyncApi;
  save: (task: AppTask) => void;
}
/** Mounts the app signed in, and waits for its first screen. */
async function signedIn(client: Client): Promise<Mounted> {
  cleanup();
  let store: ReturnType<typeof useStore> | undefined;
  let api: SyncApi | null = null;
  const see = (s: ReturnType<typeof useStore>, sync: SyncApi) => {
    store = s;
    api = sync;
  };
  const session = { user: { id: ACCOUNT_A } } as never;
  const props = { client, session, children: createElement(Probe, { see }) };
  render(createElement(Connected, props));
  await screen.findByTestId("up");
  return {
    data: () => (store as ReturnType<typeof useStore>).data,
    sync: () => api as unknown as SyncApi,
    save: (task) => {
      store?.dispatch({ type: "saveTask", task });
    },
  };
}

/** Waits for whatever is pending to be written and read back. */
async function settle(app: Mounted) {
  for (let i = 0; i < 2; i++) {
    await act(async () => {
      await app.sync().flush();
      await app.sync().refresh();
    });
    await wait(30);
  }
}

const titles = (tasks: { id?: unknown; title?: unknown }[]) =>
  Object.fromEntries(tasks.map((t) => [String(t.id), t.title]));

type Op =
  | { op: "local"; which: number }
  | { op: "add" }
  | { op: "theirs" }
  | { op: "theirNew" }
  | { op: "theirSetting" }
  | { op: "theirDelete" }
  | { op: "refresh" }
  | { op: "network"; up: boolean }
  | { op: "pause"; ms: number };
const simple = (op: "add" | "theirs" | "theirNew" | "theirSetting" | "theirDelete" | "refresh") =>
  fc.constant({ op });
const ops: fc.Arbitrary<Op> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ op: fc.constant("local" as const), which: fc.nat(2) }) },
  simple("add"),
  simple("theirs"),
  simple("theirNew"),
  simple("theirSetting"),
  simple("theirDelete"),
  { weight: 3, arbitrary: simple("refresh") },
  fc.record({ op: fc.constant("network" as const), up: fc.boolean() }),
  { weight: 3, arbitrary: fc.record({ op: fc.constant("pause" as const), ms: fc.nat(25) }) },
);

interface World {
  app: Mounted;
  net: Net;
  other: Client;
  tables: Map<string, Row[]>;
  /** The titles every task should end with, by id. */
  expected: Map<string, string>;
  margin: number | null;
  gone: boolean;
  n: number;
}

async function theirEdit(w: World, op: Op["op"]) {
  if (op === "theirs" || op === "theirNew") {
    const rows = w.tables.get("tasks") ?? [];
    const row = rows.find((r) => r.id === uuid(2, 2));
    const id = op === "theirs" ? uuid(2, 2) : uuid(3, w.n);
    await w.other.from("tasks").upsert({ ...row, id, title: `ajeno ${w.n}` });
    w.expected.set(id, `ajeno ${w.n}`);
  }
  if (op === "theirDelete") {
    await w.other.from("activities").delete().in("id", [DOOMED]);
    w.expected.delete(uuid(2, 3));
    w.gone = true;
  }
  if (op === "theirSetting") {
    const row = w.tables.get("settings")?.at(0) ?? { data: startData().settings, state: {} };
    w.margin = 20 + w.n;
    const data = { ...(row.data as object), travelMarginMinutes: w.margin };
    await w.other.from("settings").upsert({ ...row, data });
  }
}

function ourEdit(w: World, op: Op) {
  if (op.op === "add") {
    w.expected.set(uuid(4, w.n), `nuevo ${w.n}`);
    w.app.save({ ...taskNamed(0, `nuevo ${w.n}`), id: uuid(4, w.n) });
  }
  if (op.op !== "local") return;
  const id = [uuid(2, 0), uuid(2, 1), uuid(2, 3)].at(op.which) ?? "";
  const task = w.app.data().tasks.find((t) => t.id === id);
  if (!task) return;
  w.app.save({ ...task, title: `mio ${w.n}` });
  if (id !== uuid(2, 3) || !w.gone) w.expected.set(id, `mio ${w.n}`);
}

/** A reload rejects without a network, for its caller to handle. Anything else is a failure. */
const cutOff = (e: unknown) => {
  if (!isOffline(e)) throw e;
};

async function run(w: World, op: Op) {
  w.n += 1;
  if (op.op === "pause") await wait(op.ms);
  else if (op.op === "network") {
    w.net.offline = !op.up;
    if (op.up) window.dispatchEvent(new Event("online"));
  } else if (op.op === "refresh") {
    act(() => {
      void w.app.sync().refresh().catch(cutOff);
      void w.app.sync().refresh().catch(cutOff);
    });
  } else if (op.op === "local" || op.op === "add") {
    act(() => {
      ourEdit(w, op);
    });
  } else await theirEdit(w, op.op);
}

/** `fresh`: an account with no settings row yet, so that either device may be the one to create it. */
async function newWorld(delays: number[], fresh: boolean): Promise<World> {
  localStorage.clear();
  await clearLocal();
  const db = strictDb(ACCOUNT_A);
  await applyWrites(db.client, diffData(emptyData(), startData()));
  if (fresh) db.tables.set("settings", []);
  else await db.client.from("settings").upsert({ data: startData().settings, state: {} });
  const net = { offline: false, delays, at: 0 };
  const app = await signedIn(slowClient(db.client, net));
  const expected = new Map(startData().tasks.map((t) => [t.id, t.title]));
  const other = db.client;
  return { app, net, other, tables: db.tables, expected, margin: null, gone: false, n: 0 };
}

const delays = fc.array(fc.nat(8), { minLength: 3, maxLength: 9 });

// PRs: #29, #30, #54, #441
describe("lo de este dispositivo y lo de otro, cruzados con recargas y cortes", () => {
  it("al final la base y la pantalla tienen los dos cambios, y lo borrado afuera no traba nada", async () => {
    await fc.assert(
      fc.asyncProperty(
        delays,
        fc.array(ops, { minLength: 3, maxLength: 10 }),
        fc.boolean(),
        async (ms, list, fresh) => {
          const w = await newWorld(ms, fresh);
          for (const op of list) await run(w, op);
          w.net.offline = false;
          await wait(60);
          await settle(w.app);
          const want = Object.fromEntries(w.expected);
          expect(titles(w.tables.get("tasks") ?? [])).toEqual(want);
          expect(titles(w.app.data().tasks)).toEqual(want);
          if (w.margin !== null) expect(w.app.data().settings.travelMarginMinutes).toBe(w.margin);
          // What another device deleted is dropped, not reported as a change that failed.
          expect(screen.queryByRole("alert")).toBeNull();
          cleanup();
        },
      ),
      { numRuns: 18 },
    );
  }, 180_000);
});

const part = [{ id: uuid(6, 0), title: "Parte", estimateMinutes: 30 }];

interface Refused {
  edit: boolean;
  good: boolean;
  stuck: boolean;
  code: string;
}

/** A database that will not take a part, and may also refuse to undo the rest of that task. */
async function refusing({ edit, stuck, code }: Refused) {
  localStorage.clear();
  await clearLocal();
  let armed = false;
  let undoing = false;
  const bad = edit ? uuid(2, 0) : uuid(2, 9);
  const db = strictDb(ACCOUNT_A, (table, row) => {
    if (!armed) return undefined;
    if (table === "task_units" && row.task_id === bad) {
      undoing = true;
      return code;
    }
    return stuck && undoing && table === "tasks" && row.id === bad ? "23514" : undefined;
  });
  await applyWrites(db.client, diffData(emptyData(), startData()));
  armed = true;
  const app = await signedIn(db.client);
  await wait(30);
  return { db, app, bad };
}

async function saveBoth(app: Mounted, spec: Refused) {
  const was = spec.edit ? app.data().tasks.find((t) => t.id === uuid(2, 0)) : undefined;
  act(() => {
    if (spec.good) app.save(taskNamed(8, "Buena"));
    app.save({ ...(was ?? taskNamed(9, "")), title: "Mala", units: part });
  });
  await screen.findByRole("alert");
  await wait(60);
}

// PRs: #199, #365, #368
describe("un cambio que la base no acepta", () => {
  it("vuelve como estaba, lo demás queda guardado y el aviso dice justo eso", async () => {
    const spec = fc.record({
      edit: fc.boolean(),
      good: fc.boolean(),
      stuck: fc.boolean(),
      code: fc.constantFrom("23514", "22001", "22P02", "23505"),
    });
    await fc.assert(
      fc.asyncProperty(spec, async (s) => {
        const given = { ...s, stuck: s.stuck && s.edit };
        const { db, app } = await refusing(given);
        await saveBoth(app, given);
        const said = screen.getByRole("alert").textContent ?? "";
        expect(said).toMatch(given.stuck ? /No pude guardar ni deshacer/ : /No se pudo guardar/);
        expect(said.includes("Lo demás sí se guardó")).toBe(given.good && !given.stuck);
        const rows = titles(db.tables.get("tasks") ?? []);
        expect(titles(app.data().tasks)).toEqual(rows);
        const byId = new Map(Object.entries(rows));
        expect(byId.get(uuid(2, 8))).toBe(given.good ? "Buena" : undefined);
        if (!given.stuck) expect(byId.get(uuid(2, 0))).toBe("L0");
        expect(byId.get(uuid(2, 9))).toBeUndefined();
        expect(screen.queryByText("Algo falló")).toBeNull();
        cleanup();
      }),
      { numRuns: 14 },
    );
  }, 180_000);

  // PRs: #365
  it("si es porque la cuenta perdió el acceso, se dice eso y no se deshace nada", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.boolean(), async (edit, good) => {
        const spec = { edit, good, stuck: false, code: "42501" };
        const { app, bad } = await refusing(spec);
        await saveBoth(app, spec);
        expect(screen.getByRole("alert").textContent).toContain("ya no tiene acceso");
        expect(app.data().tasks.find((t) => t.id === bad)?.title).toBe("Mala");
        cleanup();
      }),
      { numRuns: 6 },
    );
  }, 180_000);
});

// PRs: #41
describe("«guardado» quiere decir guardado", () => {
  it("flush da true solo si lo de la copia del dispositivo está en la base", async () => {
    const spec = fc.record({ baseline: fc.boolean(), offline: fc.boolean() });
    await fc.assert(
      fc.asyncProperty(spec, async ({ baseline, offline }) => {
        localStorage.clear();
        await clearLocal();
        const db = strictDb(ACCOUNT_A);
        await applyWrites(db.client, diffData(emptyData(), startData()));
        const data = { ...startData(), tasks: [...startData().tasks, taskNamed(7, "Offline")] };
        await writeLocal(ACCOUNT_A, { data, stored: baseline ? startData() : null });
        const net = { offline, delays: [1], at: 0 };
        const app = await signedIn(slowClient(db.client, net));
        let done = false;
        await act(async () => {
          done = await app.sync().flush();
        });
        const there = db.tables.get("tasks")?.some((t) => t.title === "Offline");
        if (done) expect(there).toBe(true);
        if (baseline && !offline) expect(done).toBe(true);
        await wait(30);
        cleanup();
      }),
      { numRuns: 12 },
    );
  }, 180_000);
});

const oldBlock = (weeksAgo: number) => {
  const start = Date.now() - weeksAgo * 7 * DAY;
  return {
    id: `${uuid(2, 2)}@${start}`,
    task_id: uuid(2, 2),
    start_at: new Date(start).toISOString(),
    end_at: new Date(start + HOUR).toISOString(),
  };
};

/** A database with blocks of past weeks, noting which plan rows are written again. */
async function withOldWeeks(weeks: number[]) {
  const old = weeks.map(oldBlock);
  const db = strictDb(ACCOUNT_A);
  await applyWrites(db.client, diffData(emptyData(), startData()));
  db.tables.set(
    "plan_blocks",
    old.map((r) => ({ ...r })),
  );
  const rewritten: unknown[] = [];
  const real = db.client.from.bind(db.client);
  const watched = overriding(db.client, {
    from: (table: string) => {
      const t = real(table);
      if (table !== "plan_blocks") return t;
      return overriding(t, {
        upsert: (rows: Row | Row[]) => {
          rewritten.push(...[rows].flat().map((r) => r.id));
          return t.upsert(rows);
        },
      });
    },
  });
  return { db, watched, rewritten, ids: old.map((r) => r.id) };
}

async function saveWhileArriving(app: Mounted, start: number, saves: number[]) {
  await wait(start);
  for (const [i, pause] of saves.entries()) {
    act(() => {
      app.save(taskNamed(10 + i, `nuevo ${i}`));
    });
    await wait(pause);
  }
  await wait(600);
  await act(async () => {
    await app.sync().flush();
  });
}

const weeksSpec = fc.record({
  weeks: fc.uniqueArray(fc.integer({ min: 6, max: 14 }), { minLength: 1, maxLength: 4 }),
  ms: fc.array(fc.integer({ min: 15, max: 50 }), { minLength: 3, maxLength: 6 }),
  // The weeks reach the screen in a batch some 400 ms after opening: save around then.
  start: fc.integer({ min: 200, max: 450 }),
  saves: fc.array(fc.nat(60), { minLength: 1, maxLength: 3 }),
});

// PRs: #441
describe("las semanas que llegan durante un guardado", () => {
  it("quedan en pantalla y no se vuelven a escribir ni se borran", async () => {
    await fc.assert(
      fc.asyncProperty(weeksSpec, async ({ weeks, ms, start, saves }) => {
        localStorage.clear();
        await clearLocal();
        const { db, watched, rewritten, ids } = await withOldWeeks(weeks);
        const app = await signedIn(slowClient(watched, { offline: false, delays: ms, at: 0 }));
        await saveWhileArriving(app, start, saves);
        const kept = (list: { id?: unknown }[]) => list.filter((r) => ids.includes(r.id as string));
        expect(rewritten.filter((id) => ids.includes(id as string))).toEqual([]);
        expect(kept(db.tables.get("plan_blocks") ?? [])).toHaveLength(ids.length);
        expect(kept(app.data().plan)).toHaveLength(ids.length);
        cleanup();
      }),
      { numRuns: 4 },
    );
  }, 180_000);
});

// ---- What gets reported.

const thrown = fc.oneof(
  fc.string({ minLength: 1 }).map((s) => new Error(s)),
  fc.record({
    message: fc.string({ minLength: 1 }),
    code: fc.constantFrom("23505", "PGRST116", ""),
    details: fc.constantFrom("a", null),
  }),
  fc.string({ minLength: 1 }),
  fc.constantFrom(
    new TypeError("Failed to fetch"),
    { message: "TypeError: Load failed", code: "" },
    "NetworkError when attempting to fetch resource.",
    new Error("Network request failed"),
    new Error("Upload failed: too big"),
    { message: `<!DOCTYPE html><html><title>522: timeout</title>${"<p>x</p>".repeat(99)}</html>` },
    new Error(`<html lang="es"><head><title>Error</title></head>${"y".repeat(999)}</html>`),
    new Error("z".repeat(2000)),
  ),
);
const messageOf = (x: unknown) =>
  String(typeof x === "object" && x && "message" in x ? x.message : x);
const isNetwork = (x: unknown) =>
  /(^|[^a-z])(failed to fetch|load failed|networkerror|network request failed)($|[^a-z])/i.test(
    messageOf(x),
  );

interface Sent {
  events: unknown[];
  beforeSend?: (e: unknown) => { exception: { values: { value: string }[] } };
}

/** A fresh monitoring module, with a Sentry that fails to start the first `fails` times. */
async function monitoring(fails: number) {
  const sent: Sent = { events: [] };
  let left = fails;
  vi.resetModules();
  vi.doMock("@sentry/browser", () => ({
    init: (options: { beforeSend: Sent["beforeSend"] }) => {
      if (left-- > 0) throw new Error("blocked");
      sent.beforeSend = options.beforeSend;
    },
    captureException: (e: unknown) => {
      sent.events.push(e);
    },
  }));
  vi.stubEnv("VITE_SENTRY_DSN", "https://x@example.invalid/1");
  const mod = await vi.importActual<typeof import("../monitoring.js")>("../monitoring.js");
  return { mod, sent };
}

/** What Sentry would show for a captured value: the SDK's `beforeSend` has the last word. */
function shown(sent: Sent, e: unknown): string {
  const value = e instanceof Error ? e.message : String(e);
  return sent.beforeSend?.({ exception: { values: [{ value }] } }).exception.values[0]?.value ?? "";
}

// PRs: #51, #70
describe("los errores que se reportan", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.doUnmock("@sentry/browser");
  });

  it("llegan todos menos los cortes de red, también los de antes de estar listo, cortos y legibles", async () => {
    const batch = fc.array(thrown, { maxLength: 4 });
    await fc.assert(
      fc.asyncProperty(batch, batch, batch, fc.boolean(), async (early, middle, late_, fails) => {
        const { mod, sent } = await monitoring(fails ? 1 : 0);
        const report = (list: unknown[]) => {
          for (const x of list) mod.reportError(x);
        };
        const starting = mod.startMonitoring();
        report(early);
        await starting;
        report(middle);
        await mod.startMonitoring();
        report(late_);
        const all = [...early, ...middle, ...late_].filter((x) => !isNetwork(x));
        expect(sent.events).toHaveLength(all.length);
        all.forEach((x, i) => {
          const got = sent.events.at(i);
          if (typeof x === "object") expect(got).toBeInstanceOf(Error);
          const text = shown(sent, got);
          expect(text.length).toBeLessThanOrEqual(300);
          expect(text).not.toMatch(/<html|<!doctype|\[object Object\]/i);
          const plainText = messageOf(x);
          if (plainText.length <= 300 && !/<html|<!doctype/i.test(plainText)) {
            expect(text).toBe(plainText);
          }
        });
      }),
      { numRuns: 60 },
    );
  }, 180_000);
});
