import { afterEach, describe, expect, it } from "vitest";
import { applyWrites, diffData, loadData } from "./data.js";
import { DEMO_KIND_KEY } from "./demoPruebas.js";
import { overlaps, type PlanBlock } from "./engine.js";
import { type AppData, type AppEvent, type AppTask, stableId } from "./model.js";
import { endOfDay, pendingConfirmations } from "./planning.js";
import { refresh } from "./refresh.js";
import { type Action, loadDemo, reducer } from "./store.js";
import { dbClient, type Row } from "./testingDb.js";

// Estados y transiciones que no deben alcanzarse (docs/ESTADOS.md). Cada prueba nombra la
// invariante que cuida.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MON = Date.parse("2026-11-30T10:00:00Z");
const OWNER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

afterEach(() => localStorage.clear());

const demo = (now: number, kind?: string): AppData => {
  localStorage.clear();
  if (kind) localStorage.setItem(DEMO_KIND_KEY, kind);
  return { ...reducer(loadDemo(now), { type: "refresh", now }), owner: OWNER };
};
const taskOf = (d: AppData, id: string): AppTask => {
  const t = d.tasks.find((x) => x.id === id);
  if (!t) throw new Error(`no task ${id}`);
  return t;
};
const first = <T>(list: T[]): T => {
  const x = list.at(0);
  if (x === undefined) throw new Error("empty");
  return x;
};
/** Pairs of blocks still ahead that take the same time. */
const doubled = (d: AppData, now: number): string[] => {
  const ahead = d.plan.filter((b) => b.end > now);
  return ahead.flatMap((a, i) =>
    ahead
      .slice(i + 1)
      .filter((b) => overlaps(a, b))
      .map((b) => `${a.id} / ${b.id}`),
  );
};

describe("T1: una tarea activa no tiene fecha de fin", () => {
  const calendar = {
    id: "google:c",
    source: "google" as const,
    externalId: "c",
    name: "Parciales",
    role: "parcial" as const,
  };
  const exam: AppEvent = {
    id: "google:c|1",
    title: "Parcial Historia",
    start: MON + 10 * DAY,
    end: MON + 10 * DAY + 2 * HOUR,
    busy: true,
    source: "google",
    calendarId: "google:c",
  };
  const withExam = () => {
    const d = demo(MON);
    return refresh(
      { ...d, calendars: [...(d.calendars ?? []), calendar], events: [...d.events, exam] },
      MON,
    );
  };
  const imported = (d: AppData) => first(d.tasks.filter((t) => t.sourceEventId === exam.id));
  const without = (d: AppData) => ({ ...d, events: d.events.filter((e) => e.id !== exam.id) });

  it("recuperar una evaluación sin evento la deja activa, también en los refrescos que siguen", () => {
    const gone = refresh(without(withExam()), MON + HOUR);
    const { id } = imported(gone);
    expect(taskOf(gone, id).status).toBe("dropped");
    const back = reducer(gone, {
      type: "unarchive",
      taskId: id,
      status: "active",
      now: MON + 2 * HOUR,
    });
    expect(taskOf(back, id)).toMatchObject({ status: "active" });
    expect(taskOf(back, id).endedAt).toBeUndefined();
    expect(taskOf(refresh(back, MON + 3 * HOUR), id).status).toBe("active");
  });

  it("si el evento vuelve, sigue de nuevo al calendario: otra baja la archiva", () => {
    const gone = refresh(without(withExam()), MON + HOUR);
    const { id } = imported(gone);
    const now = MON + 2 * HOUR;
    const back = reducer(gone, { type: "unarchive", taskId: id, status: "active", now });
    const again = refresh({ ...back, events: [...back.events, exam] }, now + HOUR);
    expect(taskOf(again, id)).toMatchObject({ status: "active" });
    expect(taskOf(again, id).autoDroppedAt).toBeUndefined();
    expect(taskOf(refresh(without(again), now + 2 * HOUR), id).status).toBe("dropped");
  });

  it("una rutina terminada y recuperada no queda activa y terminada a la vez", () => {
    const d = demo(MON);
    const { id } = first(d.tasks.filter((t) => t.kind === "habit" && !t.study));
    const ended = reducer(d, { type: "recurrence", taskId: id, change: "endFromToday", now: MON });
    expect(taskOf(ended, id).endedAt).toBe(MON);
    const back = reducer(ended, {
      type: "unarchive",
      taskId: id,
      status: "active",
      now: MON + HOUR,
    });
    expect(taskOf(back, id).status).toBe("active");
    expect(taskOf(back, id).endedAt).toBeUndefined();
  });
});

describe("P3: hoy no cambia sin un sí", () => {
  it("«Dejar como está» no aplica el reacomodo rechazado en el refresco siguiente", () => {
    let asked = 0;
    for (const day of [0, 1, 2, 4]) {
      const now = MON + day * DAY;
      const d = demo(now);
      const todayEnd = endOfDay(d.settings.timezone, now);
      const today = (x: AppData) =>
        x.plan.filter((b) => b.start > now && b.start < todayEnd).map((b) => b.id);
      const block = first(d.plan.filter((b) => b.start > now && b.start < todayEnd));
      const clash: AppEvent = {
        id: "demo:choque",
        title: "Reunión",
        start: block.start,
        end: block.end,
        busy: true,
        source: "demo",
      };
      const proposed = refresh({ ...d, events: [...d.events, clash] }, now);
      const { id } = first(proposed.proposals.filter((p) => p.id.startsWith("conflict@")));
      const rejected = reducer(proposed, { type: "rejectProposal", id, now });
      const later = reducer(rejected, { type: "refresh", now: now + 60_000 });
      expect(today(later).filter((b) => !today(rejected).includes(b))).toEqual([]);
      // «Reacomodar» sigue a mano: levanta la espera.
      expect(
        reducer(later, { type: "replanWeek", now: now + 120_000 }).tentativeHoldUntil,
      ).toBeUndefined();
      asked += 1;
    }
    expect(asked).toBe(4);
  });
});

describe("dos escritores a la vez", () => {
  const ACT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const nueva = (d: AppData, seed: string, now: number): AppData =>
    reducer(d, {
      type: "saveTask",
      now,
      activity: {
        id: ACT,
        name: "Taller",
        color: "#123456",
        academic: true,
        maxSessionMinutes: 120,
        minBlockMinutes: 30,
      },
      task: {
        id: stableId(seed),
        activityId: ACT,
        title: seed,
        kind: "deliverable",
        deadline: now + 30 * HOUR,
        estimateMinutes: 180,
        minMinutes: 180,
        priority: 3,
        status: "active",
        units: [],
      },
    });
  /** La cuenta guardada en la base, y su copia leída (la que tiene cada dispositivo). */
  const stored = async (d: AppData) => {
    const tables = new Map<string, Row[]>();
    const db = dbClient(OWNER, tables);
    const empty: AppData = {
      ...d,
      activities: [],
      tasks: [],
      plan: [],
      checkIns: [],
      overrides: [],
      calendars: [],
      places: [],
      travelTimes: [],
      mealRuns: [],
      proposals: [],
      pins: undefined,
      planHistory: undefined,
    };
    await applyWrites(db.client, diffData(empty, d));
    await applyWrites(db.client, diffData({ ...d, settings: { ...d.settings, week: [] } }, d));
    const load = async () => ({ ...(await loadData(db.client)), events: d.events });
    return { db, load, base: await load() };
  };

  it("P1: dos planes escritos sobre la misma base no dejan dos bloques en la misma hora", async () => {
    let mixed = 0;
    for (const kind of [undefined, "pruebas"]) {
      for (const day of [0, 1, 2, 3]) {
        const now = MON + day * DAY;
        const { db, base, load } = await stored(demo(now, kind));
        const [a, b] = [nueva(base, "Una", now), nueva(base, "Otra", now)];
        expect([...doubled(a, now), ...doubled(b, now)]).toEqual([]);
        await applyWrites(db.client, diffData(base, a));
        await applyWrites(db.client, diffData(base, b));
        const both = await load();
        if (doubled(both, now).length) mixed += 1;
        const settled = refresh(both, now);
        expect(doubled(settled, now)).toEqual([]);
        // Dos dispositivos resuelven lo mismo, y el resultado queda quieto.
        expect(refresh(settled, now).plan).toEqual(settled.plan);
      }
    }
    // La mezcla de verdad pasa: si no, esta prueba no cuida nada.
    expect(mixed).toBeGreaterThan(0);
  }, 30_000);

  it("S1: guardar con una copia vieja no borra lo que otro dispositivo cambió en los ajustes", async () => {
    const { db, base, load } = await stored(demo(MON));
    const [one, two] = base.plan.filter((b) => b.start > MON) as [PlanBlock, PlanBlock];
    const at = (b: PlanBlock) => b.start + 15 * 60_000;
    // A fija un bloque y descarta un traslado; B, con la copia de antes, cambia otra cosa.
    const a = reducer(reducer(base, { type: "pin", blockId: one.id, start: at(one), now: MON }), {
      type: "locate",
      text: "Zoom",
      placeId: null,
      now: MON,
    });
    expect(a.pins?.length).toBe((base.pins?.length ?? 0) + 1);
    const b = reducer(base, { type: "locate", text: "Online", placeId: null, now: MON });
    await applyWrites(db.client, diffData(base, a));
    await applyWrites(db.client, diffData(base, b));
    const after = await load();
    expect(after.pins).toEqual(a.pins);
    expect(after.noTravel).toEqual(expect.arrayContaining(["zoom", "online"]));
    // Y lo que B sacó, sale, aunque A no lo sepa.
    const c = reducer(after, { type: "countTravel", text: "Zoom", now: MON });
    await applyWrites(db.client, diffData(after, c));
    expect((await load()).noTravel).not.toContain("zoom");
    expect(two.id).not.toBe(one.id);
  });

  it("S1: si la fila cambia entre leerla y escribirla, se vuelve a leer", async () => {
    const { db, base, load } = await stored(demo(MON));
    const a = reducer(base, { type: "locate", text: "Zoom", placeId: null, now: MON });
    const b = reducer(base, { type: "locate", text: "Online", placeId: null, now: MON });
    const real = db.client.from.bind(db.client);
    let raced = false;
    const client = {
      ...db.client,
      from: (table: string) => {
        const t = real(table);
        if (table !== "settings") return t;
        return {
          ...t,
          update: (values: Row) => ({
            eq: (col: string, v: unknown) => ({
              select: async (cols: string) => {
                if (!raced) {
                  raced = true;
                  await applyWrites(db.client, diffData(base, a));
                }
                return t.update(values).eq(col, v).select(cols);
              },
            }),
          }),
        };
      },
    } as unknown as typeof db.client;
    await applyWrites(client, diffData(base, b));
    expect(raced).toBe(true);
    expect((await load()).noTravel).toEqual(expect.arrayContaining(["zoom", "online"]));
  });
});

describe("D1: lo que la app sabe de un día se guarda entero", () => {
  it("«como un domingo» vuelve de la base", async () => {
    const db = dbClient(OWNER);
    const d = demo(MON);
    const next = reducer(d, {
      type: "override",
      override: { date: "2026-12-02", asWeekday: 0 },
      now: MON,
    });
    await applyWrites(db.client, diffData(d, next));
    const { overrides } = await loadData(db.client);
    expect(overrides).toEqual([expect.objectContaining({ date: "2026-12-02", asWeekday: 0 })]);
    // Sacarlo también se guarda.
    const plain = reducer(next, {
      type: "override",
      override: { date: "2026-12-02", wake: 480 },
      now: MON,
    });
    await applyWrites(db.client, diffData(next, plain));
    expect((await loadData(db.client)).overrides.at(0)?.asWeekday).toBeUndefined();
  });
});

describe("cualquier secuencia de acciones deja un estado válido", () => {
  /** Números al azar que se repiten igual en cada corrida. */
  const seeded = (seed: number) => {
    let s = seed;
    return () => {
      s = (Math.imul(s, 1_103_515_245) + 12_345) & 0x7fffffff;
      return s / 0x80000000;
    };
  };
  const pick = <T>(list: readonly T[], r: number) => list.at(Math.floor(r * list.length));

  /** Las invariantes del documento que se pueden mirar en una copia sola. */
  function broken(d: AppData, now: number): string[] {
    const tasks = new Map(d.tasks.map((t) => [t.id, t]));
    const running = (id: string) => tasks.get(id)?.status === "active" && !tasks.get(id)?.paused;
    return [
      ...d.tasks.filter((t) => t.status === "active" && t.endedAt).map((t) => `T1 ${t.id}`),
      ...doubled(d, now).map((x) => `P1 ${x}`),
      ...d.plan.filter((b) => b.start > now && !running(b.taskId)).map((b) => `P2 ${b.id}`),
      ...d.checkIns.filter((c) => !tasks.has(c.taskId)).map((c) => `R1 ${c.id}`),
      ...d.proposals
        .flatMap((p) => p.conflicts)
        .filter((id) => !d.plan.some((b) => b.id === id))
        .map((id) => `P4 ${id}`),
    ];
  }

  function onTask(d: AppData, now: number, k: number, r: () => number): Action {
    const t = pick(d.tasks, r());
    if (!t) return { type: "refresh", now };
    const archived = pick(
      d.tasks.filter((x) => x.status === "dropped"),
      r(),
    );
    if (k < 0.5 && archived)
      return { type: "unarchive", taskId: archived.id, status: "active", now };
    if (t.kind === "habit") {
      const change = pick(["skipWeek", "pause", "resume", "endFromToday"] as const, r());
      return { type: "recurrence", taskId: t.id, change: change ?? "resume", now };
    }
    return { type: "saveTask", task: { ...t, status: "dropped" }, now };
  }

  function onPlan(d: AppData, now: number, k: number, r: () => number): Action {
    const asked = d.proposals.at(0);
    if (asked && k < 0.75)
      return { type: r() < 0.5 ? "acceptProposal" : "rejectProposal", id: asked.id, now };
    const block = pick(pendingConfirmations(d, now), r());
    if (block && k < 0.85) {
      const status = pick(["missed", "done"] as const, r()) ?? "missed";
      const { id: blockId, taskId } = block;
      const id = `azar-${d.checkIns.length}`;
      return {
        type: "checkIn",
        checkIn: { id, blockId, taskId, status, minutesDone: 0, unitIds: [] },
        now,
      };
    }
    const ahead = d.plan.filter((b) => b.start > now).at(0);
    if (ahead && k < 0.95)
      return { type: "pin", blockId: ahead.id, start: ahead.start + HOUR, now };
    return { type: "undoPlan", now };
  }

  it.each([1, 2, 3, 4])("semilla %i", (seed) => {
    const r = seeded(seed);
    let now = MON + (seed % 5) * DAY;
    let d = demo(now, seed % 2 ? "pruebas" : undefined);
    for (let i = 0; i < 15; i++) {
      now += Math.floor(r() * 5 * HOUR);
      const next = d.plan.filter((b) => b.start > now).at(0);
      // Cada tanto un evento nuevo cae sobre el próximo bloque.
      if (next && r() < 0.3) {
        const event: AppEvent = {
          id: `demo:azar${i}`,
          title: "Choque",
          start: next.start,
          end: next.end,
          busy: true,
          source: "demo",
        };
        d = { ...d, events: [...d.events, event] };
      }
      d = reducer(d, { type: "refresh", now });
      const k = r();
      const action = k < 0.6 ? onTask(d, now, k, r) : onPlan(d, now, k, r);
      d = reducer(d, action);
      expect({ i, action: action.type, broken: broken(d, now) }).toMatchObject({ broken: [] });
    }
  });
});
