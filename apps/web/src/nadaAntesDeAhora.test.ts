import { describe, expect, it } from "vitest";
import { DEMO_KIND_KEY } from "./demoPruebas.js";
import type { PlanBlock } from "./engine.js";
import type { AppData } from "./model.js";
import { keepPast } from "./pastGuard.js";
import { pendingConfirmations } from "./planning.js";
import { refresh } from "./refresh.js";
import { type Action, loadDemo, reducer } from "./store.js";

// Lo que ya pasó en el plan de critiCal no se crea, no se mueve ni se borra (SPEC §5, «El pasado no se recalcula»).
// Solo los calendarios externos cambian el pasado: la app muestra lo que dicen.

const H = 3_600_000;
const MONDAY = Date.parse("2026-11-30T10:00:00Z");

const key = (b: PlanBlock) => `${b.id}|${b.taskId}|${b.start}|${b.end}`;
const show = (k: string) =>
  k
    .split("|")
    .map((v, i) => (i > 1 ? new Date(Number(v)).toISOString().slice(5, 16) : v))
    .join(" ");

/** What `after` did to the plan before `now`, if anything. */
function pastChanges(before: AppData, after: AppData, now: number): string[] {
  const tasks = new Set(after.tasks.map((t) => t.id));
  const had = new Set(before.plan.map(key));
  const has = new Set(after.plan.map(key));
  const lost = before.plan
    .filter((b) => b.end <= now && tasks.has(b.taskId) && !has.has(key(b)))
    .map((b) => `se movió o borró ${show(key(b))}`);
  const added = after.plan
    .filter((b) => b.start < now && !had.has(key(b)))
    .map((b) => `apareció ${show(key(b))}`);
  return [...lost, ...added];
}

/** Deterministic random numbers, so a failure is the same on every run. */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function demoAt(kind: string, now: number): AppData {
  localStorage.clear();
  if (kind === "pruebas") localStorage.setItem(DEMO_KIND_KEY, "pruebas");
  return loadDemo(now);
}

const STATUSES = ["missed", "done", "partial"] as const;

function answer(d: AppData, b: PlanBlock, pick: number, now: number): Action {
  const status = STATUSES.at(Math.floor(pick * STATUSES.length)) ?? "missed";
  const length = (b.end - b.start) / 60_000;
  const minutesDone = status === "done" ? length : status === "partial" ? length / 2 : 0;
  const id = `fuzz-${d.checkIns.length}-${b.id}`;
  return {
    type: "checkIn",
    checkIn: { id, blockId: b.id, taskId: b.taskId, status, minutesDone, unitIds: [] },
    now,
  };
}

function localDate(d: AppData, now: number) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: d.settings.timezone }).format(now);
}

/** An answer, a «Deshacer» or an OK to a proposal, if `roll` falls on one that can be done. */
function onRecords(
  d: AppData,
  now: number,
  [roll, pick, kind]: [number, number, number],
): Action | undefined {
  const pending = pendingConfirmations(d, now);
  const block = pending.at(Math.floor(roll * pending.length));
  if (block && pick < 0.55) return answer(d, block, kind, now);
  const last = d.checkIns.at(-1);
  if (last && pick < 0.65) return { type: "undoCheckIn", id: last.id, now };
  const proposal = d.proposals.at(0);
  if (proposal && pick < 0.75) return { type: "acceptProposal", id: proposal.id, now };
  return undefined;
}

/** A change to the plan or the day: a block moved by hand, a later morning, a re-plan. */
function onPlan(d: AppData, now: number, pick: number): Action {
  const ahead = d.plan.filter((b) => b.start > now).at(0);
  if (ahead && pick < 0.82) return { type: "pin", blockId: ahead.id, start: ahead.start + H, now };
  if (pick < 0.9) {
    const date = localDate(d, now);
    return { type: "override", override: { date, wake: 10 * 60, bed: 22 * 60 }, now };
  }
  return pick < 0.95 ? { type: "replanWeek", now } : { type: "refresh", now };
}

/** One action a person could take at `now`, picked at random. */
function anyAction(d: AppData, now: number, rnd: () => number): Action {
  const [roll, pick, kind] = [rnd(), rnd(), rnd()];
  return onRecords(d, now, [roll, pick, kind]) ?? onPlan(d, now, pick);
}

describe("keepPast", () => {
  const NOW = MONDAY + 30 * H;
  const block = (id: string, start: number, taskId = "t"): PlanBlock =>
    ({ id, taskId, start, end: start + H, level: "ok" }) as PlanBlock;
  const data = (plan: PlanBlock[], tasks = ["t"]) =>
    ({ plan, tasks: tasks.map((id) => ({ id })) }) as unknown as AppData;

  it("un bloque que ya terminó vuelve a donde estaba", () => {
    const before = data([block("a", NOW - 5 * H)]);
    const after = keepPast(before, data([block("a", NOW - 3 * H)]), NOW);
    expect(after.plan.map((b) => b.start)).toEqual([NOW - 5 * H]);
  });

  it("no aparece un bloque nuevo antes de ahora, ni uno que ya empezó", () => {
    const before = data([]);
    const moved = data([block("x", NOW - 4 * H), block("y", NOW - H / 2), block("z", NOW + H)]);
    expect(keepPast(before, moved, NOW).plan.map((b) => b.id)).toEqual(["z"]);
  });

  it("el bloque en curso que ya estaba se queda, y lo que viene puede cambiar", () => {
    const now = block("n", NOW - H / 2);
    const before = data([now, block("f", NOW + H)]);
    const after = data([now, block("f", NOW + 3 * H)]);
    expect(keepPast(before, after, NOW)).toBe(after);
  });

  it("si la tarea se borró, su pasado se va con ella", () => {
    const before = data([block("a", NOW - 5 * H, "gone")], ["t"]);
    expect(keepPast(before, data([]), NOW).plan).toEqual([]);
  });

  it("si nada del pasado cambió devuelve lo mismo", () => {
    const after = data([block("a", NOW - 5 * H), block("b", NOW + H)]);
    expect(keepPast(data([block("a", NOW - 5 * H)]), after, NOW)).toBe(after);
  });
});

describe("«No lo hice» en una rutina de ayer a la mañana no toca ayer a la tarde", () => {
  it.each(["demo", "pruebas"])(
    "%s: contestando todo al día siguiente",
    (kind) => {
      const problems: string[] = [];
      for (let h = 0; h < 24 * 14; h += 7) {
        const seededAt = MONDAY + h * H;
        // Nada contestado, y la app se abre recién al otro día.
        const now = seededAt + 20 * H;
        let d = reducer({ ...demoAt(kind, seededAt), checkIns: [] }, { type: "refresh", now });
        for (const b of pendingConfirmations(d, now)) {
          const next = reducer(d, answer(d, b, 0, now));
          problems.push(...pastChanges(d, next, now).map((p) => `${b.taskId}: ${p}`));
          d = next;
        }
      }
      expect(problems.slice(0, 10)).toEqual([]);
    },
    // Two weeks of answers: 75 to 155 s on CI, depending on the runner.
    300_000,
  );
});

describe("ninguna acción cambia el pasado del plan", () => {
  it.each(
    [1, 2, 3, 4, 5, 6, 7, 8].flatMap((seed) => [
      ["demo", seed],
      ["pruebas", seed],
    ]),
  )(
    "%s, semilla %i: acciones al azar durante dos semanas",
    (kind, seed) => {
      const rnd = seeded(Number(seed));
      const problems: string[] = [];
      let now = MONDAY + Number(seed) * 5 * H;
      let d = demoAt(String(kind), now);
      for (let step = 0; step < 70; step++) {
        now += Math.floor(rnd() * 9 * H);
        const action = anyAction(d, now, rnd);
        const next = reducer(d, action);
        problems.push(...pastChanges(d, next, now).map((p) => `${action.type}: ${p}`));
        d = next;
      }
      expect(problems.slice(0, 10)).toEqual([]);
    },
    120_000,
  );

  it("aceptar tarde una propuesta vieja no reescribe lo que pasó desde que se creó", () => {
    const created = MONDAY + 2 * H;
    const d = demoAt("demo", created);
    const later = created + 30 * H;
    // La propuesta trae el plan de cuando se hizo, con su versión de las horas que ya pasaron.
    const stale = d.plan.map((b) => ({ ...b, start: b.start + H, end: b.end + H }));
    const withProposal: AppData = {
      ...d,
      proposals: [
        { id: "vieja", message: "vieja", plan: stale, conflicts: [], createdAt: created },
      ],
    };
    const after = reducer(withProposal, { type: "acceptProposal", id: "vieja", now: later });
    expect(pastChanges(withProposal, after, later)).toEqual([]);
  });
});

describe("una propuesta de la app aceptada horas después", () => {
  it.each(["demo", "pruebas"])(
    "%s: el reacomodo no pone bloques en horas que ya pasaron",
    (kind) => {
      const problems: string[] = [];
      for (let h = 0; h < 24 * 7; h += 4) {
        const now = MONDAY + h * H;
        const d = demoAt(kind, now);
        // Un evento nuevo encima del próximo bloque de hoy: la app propone reacomodar.
        const next = d.plan.find((b) => b.start > now && b.start < now + 8 * H);
        if (!next) continue;
        const clash = {
          id: `choque-${h}`,
          title: "Choque",
          start: next.start,
          end: next.end,
          busy: true,
          source: "google" as const,
        };
        const asked = refresh({ ...d, events: [...d.events, clash] }, now);
        const proposal = asked.proposals.find((p) => p.conflicts.length > 0);
        if (!proposal) continue;
        const later = next.end + 2 * H;
        const after = reducer(asked, { type: "acceptProposal", id: proposal.id, now: later });
        problems.push(...pastChanges(asked, after, later));
      }
      expect(problems.slice(0, 10)).toEqual([]);
    },
    120_000,
  );
});

describe("los calendarios externos sí cambian el pasado", () => {
  it("un evento de ayer que se movió en el calendario se ve donde quedó", () => {
    const now = MONDAY + 48 * H;
    const d = demoAt("demo", now);
    const past = d.events.filter((e) => e.end <= now && !e.allDay).at(-1);
    if (!past) throw new Error("la demo tiene eventos pasados");
    const moved = { ...past, start: past.start - H, end: past.end - H, title: "Cambió afuera" };
    const after = refresh(
      { ...d, events: d.events.map((e) => (e.id === past.id ? moved : e)) },
      now,
    );
    expect(after.events.find((e) => e.id === past.id)).toMatchObject({
      start: moved.start,
      title: "Cambió afuera",
    });
    expect(pastChanges(d, after, now)).toEqual([]);
  });
});
