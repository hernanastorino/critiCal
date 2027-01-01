import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { maxLogMinutes } from "../components/TaskDetail.js";
import { emptyData } from "../demo.js";
import { type Activity, addDays, localParts, type PlanBlock, zonedInstant } from "../engine.js";
import { type AppData, type AppTask, PALETTE, uniqueColors } from "../model.js";
import { needOf } from "../need.js";
import { placeOfEvent } from "../places.js";
import {
  creationWeekCut,
  doneMinutes,
  isUndoCopy,
  pendingConfirmations,
  progress,
  settleUnits,
  shownTotal,
  toEngineTasks,
  weekStart,
} from "../planning.js";
import { weekLeft } from "../week-review.js";
import {
  accounts,
  act,
  answers,
  at,
  type Chosen,
  chosen,
  DAY,
  demos,
  HOUR,
  refreshed,
  type Start,
  type Step,
  stepOf,
  TZ,
} from "./kitB.js";

const NOW = zonedInstant(TZ, "2026-11-25", 15 * 60);
const UNITS = ["u0", "u1", "u2"];
const BLOCKS = ["t@1", "t@2", "t@3"];

/** One delivery with three parts and three blocks of it already over. */
function oneDelivery(estimates: readonly number[] = [60, 90, 30]): AppData {
  const task: AppTask = {
    id: "t",
    activityId: "mat",
    title: "Trabajo",
    kind: "deliverable",
    deadline: NOW + 5 * DAY,
    estimateMinutes: estimates.reduce((n, m) => n + m, 0),
    minMinutes: 60,
    priority: 2,
    status: "active",
    units: estimates.map((estimateMinutes, i) => ({
      id: `u${i}`,
      title: `P${i}`,
      estimateMinutes,
    })),
  };
  const plan: PlanBlock[] = BLOCKS.map((id, i) => {
    const start = NOW - (i + 1) * 4 * HOUR;
    return {
      id,
      taskId: "t",
      activityId: "mat",
      start,
      end: start + HOUR,
      level: "ok",
      soft: false,
    };
  });
  const subject = {
    id: "mat",
    name: "Matemática",
    color: PALETTE[0],
    academic: true,
    kind: "materia" as const,
    maxSessionMinutes: 120,
    minBlockMinutes: 60,
  };
  return refreshed({ ...emptyData(), activities: [subject], tasks: [task], plan }, NOW);
}

// --- The parts of a delivery, against a small model of who says each one is done ------------------

interface Model {
  /** The answers of each block not taken back, oldest first: the parts each one declares. */
  logs: Map<string, string[][]>;
  /** The records of those answers, as the app named them. */
  ids: Map<string, string[]>;
  hand: Set<string>;
}

type Op =
  | { op: "answer"; block: string; units: string[]; status: "done" | "partial" | "missed" }
  | { op: "undo"; block: string }
  | { op: "hand"; unit: string }
  | { op: "reopen"; unit: string }
  | { op: "log"; unit: string; minutes: number };

const unit = fc.constantFrom(...UNITS);
const block = fc.constantFrom(...BLOCKS);
const op: fc.Arbitrary<Op> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc
      .record({
        op: fc.constant("answer" as const),
        block,
        units: fc.subarray(UNITS),
        status: fc.constantFrom("done" as const, "partial" as const, "missed" as const),
      })
      .map((o) => (o.status === "missed" ? { ...o, units: [] } : o)),
  },
  { weight: 3, arbitrary: fc.record({ op: fc.constant("undo" as const), block }) },
  { weight: 2, arbitrary: fc.record({ op: fc.constant("hand" as const), unit }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant("reopen" as const), unit }) },
  {
    weight: 1,
    arbitrary: fc.record({ op: fc.constant("log" as const), unit, minutes: fc.nat(3) }),
  },
);

const declared = (m: Model) => new Set([...m.logs.values()].flatMap((l) => l.at(-1) ?? []));
const doneIn = (m: Model) => UNITS.filter((u) => m.hand.has(u) || declared(m).has(u));

function taskOf(d: AppData): AppTask {
  const t = d.tasks.find((x) => x.id === "t");
  if (!t) throw new Error("no task");
  return t;
}

function answerBlock(m: Model, o: Extract<Op, { op: "answer" }>, i: number): Step {
  m.logs.set(o.block, [...(m.logs.get(o.block) ?? []), o.units]);
  const minutesDone = o.status === "missed" ? 0 : 60;
  const { status, units: unitIds } = o;
  const checkIn = { id: `c${i}`, blockId: o.block, taskId: "t", status, minutesDone, unitIds };
  return { type: "checkIn", checkIn };
}

/** Takes back the answer that stands, as the notice and the ↶ do: by its own record. */
function undoBlock(m: Model, blockId: string): Step | undefined {
  const id = m.ids.get(blockId)?.pop();
  if (!id) return undefined;
  m.logs.set(blockId, (m.logs.get(blockId) ?? []).slice(0, -1));
  return { type: "undoCheckIn", id };
}

/** Marked by hand in the form, or the mark taken off. */
function byHand(d: AppData, m: Model, id: string, now: number): Step {
  const task = taskOf(d);
  const off = m.hand.delete(id);
  if (!off) m.hand.add(id);
  const units = task.units.map((u) => {
    if (u.id !== id) return u;
    const { doneAt: _at, doneByHand: _by, ...rest } = u;
    return off ? rest : { ...rest, doneAt: now, doneByHand: true };
  });
  return { type: "saveTask", task: { ...task, units } };
}

function reopen(m: Model, id: string): Step {
  if (doneIn(m).includes(id)) {
    m.hand.delete(id);
    for (const [k, log] of m.logs) {
      const last = log.at(-1);
      if (last?.includes(id)) m.logs.set(k, [...log, last.filter((x) => x !== id)]);
    }
  }
  return { type: "logProgress", taskId: "t", minutes: 0, reopenUnitIds: [id] };
}

function logUnit(m: Model, o: Extract<Op, { op: "log" }>, now: number): Step {
  const fresh = doneIn(m).includes(o.unit) ? [] : [o.unit];
  if (fresh.length > 0 || o.minutes > 0) m.logs.set(`manual@${now}`, [fresh]);
  return { type: "logProgress", taskId: "t", minutes: o.minutes * 15, unitIds: [o.unit] };
}

function stepFor(d: AppData, m: Model, o: Op, now: number, i: number): Step | undefined {
  if (o.op === "answer") return answerBlock(m, o, i);
  if (o.op === "undo") return undoBlock(m, o.block);
  if (o.op === "hand") return byHand(d, m, o.unit, now);
  return o.op === "reopen" ? reopen(m, o.unit) : logUnit(m, o, now);
}

const ops = fc.array(fc.record({ o: op, wait: fc.constantFrom(0, 0, 1, 60_000) }), {
  minLength: 1,
  maxLength: 9,
});

/** Runs the operations on the app and on the model, looking at both after each one. */
function follow(
  list: { o: Op; wait: number }[],
  look: (d: AppData, m: Model, was: AppData) => void,
) {
  const m: Model = { logs: new Map(), ids: new Map(), hand: new Set() };
  let d = oneDelivery();
  let now = NOW;
  list.forEach(({ o, wait }, i) => {
    // Two logs of the same instant would be one manual block.
    now += o.op === "log" ? wait + 1 : wait;
    const step = stepFor(d, m, o, now, i);
    if (!step) return;
    const next = act(d, step, now);
    // The same answer again writes nothing.
    if (o.op === "answer" && next.checkIns.length === d.checkIns.length)
      m.logs.set(o.block, (m.logs.get(o.block) ?? []).slice(0, -1));
    for (const c of next.checkIns.slice(d.checkIns.length)) {
      if (c.origin !== "undo") m.ids.set(c.blockId, [...(m.ids.get(c.blockId) ?? []), c.id]);
    }
    look(next, m, d);
    d = next;
  });
}

describe("partes y registros", () => {
  // PRs: #154, #155, #156
  it("una parte está hecha si se marcó a mano o la declara el registro vigente de algún bloque, y nada más", async () => {
    await fc.assert(
      fc.property(ops, (list) => {
        follow(list, (d, m) => {
          const units = taskOf(d).units;
          expect(units.filter((u) => u.doneAt !== undefined).map((u) => u.id)).toEqual(doneIn(m));
          const hand = units.filter((u) => u.doneByHand).map((u) => u.id);
          expect(hand).toEqual(UNITS.filter((u) => m.hand.has(u)));
        });
      }),
      { numRuns: 200 },
    );
  }, 180_000);

  // PRs: #155
  it("los registros no se editan ni se borran: cada acción solo agrega", async () => {
    await fc.assert(
      fc.property(ops, (list) => {
        follow(list, (d, _m, was) => {
          expect(d.checkIns.slice(0, was.checkIns.length)).toEqual(was.checkIns);
        });
      }),
      { numRuns: 54 },
    );
  }, 180_000);

  // PRs: #155, #156
  it("solo es novedad (y se festeja) lo que contestó la persona, no lo que escribe Deshacer", async () => {
    await fc.assert(
      fc.property(ops, (list) => {
        follow(list, (d, _m, was) => {
          const added = d.checkIns.slice(was.checkIns.length);
          const mine = added.filter((c) => /^c\d+$/.test(c.id));
          const undone = added.filter((c) => c.origin === "undo");
          expect(mine.filter((c) => isUndoCopy(d, c))).toEqual([]);
          expect(undone.filter((c) => !isUndoCopy(d, c))).toEqual([]);
        });
      }),
      { numRuns: 54 },
    );
  }, 180_000);

  // PRs: #154, #156
  it("el orden en que llegan los registros no cambia las partes, lo hecho ni lo que falta", async () => {
    await fc.assert(
      fc.property(ops, fc.iterator(fc.nat(997)), (list, keys) => {
        let last = oneDelivery();
        follow(list, (d) => {
          last = d;
        });
        const order = last.checkIns.map((c) => ({ c, k: keys.next().value ?? 0 }));
        const checkIns = order.sort((a, b) => a.k - b.k).map((x) => x.c);
        const other = settleUnits({ ...last, checkIns });
        expect(taskOf(other)).toEqual(taskOf(last));
        expect(answers(other)).toEqual(answers(last));
        expect(progress(other, NOW + DAY)).toEqual(progress(last, NOW + DAY));
      }),
      { numRuns: 54 },
    );
  }, 180_000);
});

// --- Any account, a few edits later --------------------------------------------------------------

/** Edits that move what the figures are made of. */
const moves = chosen([
  "contestar",
  "contestar",
  "corregir",
  "avance",
  "avance",
  "editar tarea",
  "tarea nueva",
  "rutina nueva",
  "estudio semanal",
]);
/** Each edit a moment after the one before: two logs of one instant would be one manual block. */
const after = (s: Start, edits: readonly Chosen[]): AppData =>
  edits.reduce((d, e, i) => {
    const step = stepOf(d, s.now + i, e);
    return step ? act(d, step, s.now + i) : d;
  }, s.data);
const mostly = fc.oneof({ arbitrary: accounts, weight: 9 }, { arbitrary: demos, weight: 1 });
const lately = fc
  .record({ s: mostly, edits: fc.array(moves, { maxLength: 4 }) })
  .map(({ s, edits }) => ({ now: s.now + edits.length, data: after(s, edits) }));

const sum = (list: readonly number[]) => list.reduce((n, x) => n + x, 0);
const partsOf = (t: AppTask, open = false) =>
  sum(t.units.filter((u) => !u.skipped && !(open && u.doneAt)).map((u) => u.estimateMinutes));

/** What the engine is asked for, by task. */
const asked = (d: AppData, now: number) => new Map(toEngineTasks(d, now).map((t) => [t.id, t]));

describe("lo que falta y lo hecho", () => {
  // PRs: #130, #133, #280, #283, #332, #343, #346
  it("el mínimo pendiente no supera lo que falta, ni lo que falta el total, y el plan reserva lo que se muestra", async () => {
    let withParts = 0;
    await fc.assert(
      fc.property(lately, ({ now, data }) => {
        const engine = asked(data, now);
        for (const p of progress(data, now)) {
          const need = needOf(data, now, p.task.id);
          expect(need?.left).toBe(p.remainingMinutes);
          expect(p.minRemainingMinutes).toBeLessThanOrEqual(p.remainingMinutes);
          expect(need?.minimum).toBe(p.minRemainingMinutes);
          expect(p.remainingMinutes).toBeLessThanOrEqual(shownTotal(p));
          expect(shownTotal(p)).toBeLessThanOrEqual(p.totalMinutes);
          const cut = creationWeekCut(p.task, p.totalMinutes, TZ, now);
          const reserved = engine.get(p.task.id)?.remainingMinutes ?? 0;
          if (p.deadline > now)
            expect(reserved).toBe(Math.max(0, Math.ceil(p.remainingMinutes - cut)));
          if (p.task.units.length > 0) withParts += 1;
        }
      }),
      { numRuns: 61 },
    );
    expect(withParts).toBeGreaterThan(10);
  }, 180_000);

  // PRs: #130, #133, #343, #346
  it("con partes y sin nada aprendido, falta lo que suman las que no están marcadas y el total es la suma de todas", async () => {
    let cases = 0;
    await fc.assert(
      fc.property(lately, ({ now, data }) => {
        for (const p of progress(data, now)) {
          const { units, estimateMinutes, kind } = p.task;
          if (kind === "habit" || units.length === 0 || (p.ratio ?? 1) !== 1) continue;
          cases += 1;
          const cap = estimateMinutes > 0 ? estimateMinutes : Number.POSITIVE_INFINITY;
          expect(p.remainingMinutes).toBe(Math.min(cap, partsOf(p.task, true)));
          expect(shownTotal(p)).toBe(Math.min(cap, partsOf(p.task)));
          expect(p.totalMinutes).toBe(Math.min(cap, partsOf(p.task)));
        }
      }),
      { numRuns: 61 },
    );
    expect(cases).toBeGreaterThan(10);
  }, 180_000);

  // PRs: #130, #280
  it("anotar solo minutos no mueve lo que falta de una entrega con partes, y marcar una parte sin minutos no mueve el de las demás", async () => {
    let cases = 0;
    await fc.assert(
      fc.property(lately, fc.nat(99), fc.integer({ min: 1, max: 8 }), ({ now, data }, n, k) => {
        const open = (t: AppTask) => t.units.find((u) => !u.doneAt && !u.skipped);
        const task = at(
          data.tasks.filter((t) => t.status === "active" && open(t)),
          n,
        );
        if (!task) return;
        cases += 1;
        const left = (d: AppData) =>
          new Map(progress(d, now).map((p) => [p.task.id, p.remainingMinutes]));
        const before = left(data);
        const log = { type: "logProgress" as const, taskId: task.id };
        const minutes = act(data, { ...log, minutes: k * 15 }, now);
        expect(left(minutes)).toEqual(before);
        const part = act(data, { ...log, minutes: 0, unitIds: [open(task)?.id ?? ""] }, now);
        const others = (m: Map<string, number>) => [...m].filter(([id]) => id !== task.id);
        expect(others(left(part))).toEqual(others(before));
        expect(left(part).get(task.id) ?? 0).toBeLessThanOrEqual(before.get(task.id) ?? 0);
      }),
      { numRuns: 61 },
    );
    expect(cases).toBeGreaterThan(10);
  }, 180_000);

  // PRs: #131, #154
  it("lo contestado cuenta enseguida, entero, en la semana en que empieza el bloque y en ninguna otra", async () => {
    let cases = 0;
    let lateAnswers = 0;
    const late = fc.constantFrom(0, 0, 3, 7);
    await fc.assert(
      fc.property(accounts, late, fc.nat(99), fc.nat(120), (s, days, n, minutes) => {
        const now = s.now + days * DAY;
        const data = refreshed(s.data, now);
        const block = at(pendingConfirmations(data, now), n);
        if (!block) return;
        cases += 1;
        const monday = zonedInstant(TZ, weekStart(TZ, block.start), 0);
        const nextMonday = zonedInstant(TZ, addDays(weekStart(TZ, block.start), 7), 0);
        if (nextMonday <= now) lateAnswers += 1;
        const { id: blockId, taskId } = block;
        const checkIn = { blockId, taskId, status: "partial" as const, minutesDone: minutes };
        const next = act(data, { type: "checkIn", checkIn: { ...checkIn, unitIds: [] } }, now);
        const gained = (since: number) =>
          doneMinutes(next, taskId, since) - doneMinutes(data, taskId, since);
        expect(gained(monday)).toBe(minutes);
        expect(gained(nextMonday)).toBe(0);
      }),
      { numRuns: 68 },
    );
    expect(cases).toBeGreaterThan(10);
    expect(lateAnswers).toBeGreaterThan(1);
  }, 180_000);

  // PRs: #120, #308, #366
  it("«Falta / asignado»: la misma unidad en los dos, nunca falta más de lo asignado, y el orden no depende del total", async () => {
    let seen = 0;
    await fc.assert(
      fc.property(lately, fc.nat(99), fc.integer({ min: 1, max: 40 }), ({ now, data }, n, k) => {
        const rows = weekLeft(data, now);
        seen += rows.length;
        const byId = new Map(progress(data, now).map((p) => [p.task.id, p]));
        for (const r of rows) {
          expect(r.left).toBeLessThanOrEqual(r.assigned);
          const p = byId.get(r.taskId);
          // The share left is the one its silo shows, whatever the unit.
          const total = p ? shownTotal(p) : 0;
          expect(Math.abs(r.left * total - r.assigned * (p?.remainingMinutes ?? 0))).toBeLessThan(
            r.assigned + total + 1,
          );
        }
        const task = at(rows, n);
        const bigger = data.tasks.map((t) =>
          t.id === task?.taskId ? { ...t, estimateMinutes: t.estimateMinutes + k * 60 } : t,
        );
        const ids = weekLeft({ ...data, tasks: bigger }, now).map((r) => r.taskId);
        expect(ids).toEqual(rows.map((r) => r.taskId));
      }),
      { numRuns: 61 },
    );
    expect(seen).toBeGreaterThan(33);
  }, 180_000);

  // PRs: #314
  it("«Le dediqué» no acepta más minutos que los que se está despierto ese día", async () => {
    const hour = fc.integer({ min: 0, max: 47 });
    await fc.assert(
      fc.property(accounts, hour, hour, fc.boolean(), (s, wake, bed, today) => {
        fc.pre(wake !== bed);
        const date = localParts(TZ, s.now).date;
        const override = { date, wake: wake * 30, bed: bed * 30 };
        // With no events: a late night in the calendar moves the wake-up.
        const quiet = { ...s.data, events: [] };
        const data: AppData = today ? { ...quiet, overrides: [override] } : quiet;
        const day = data.settings.week.at(localParts(TZ, s.now).weekday);
        const [from, to] = today ? [override.wake, override.bed] : [day?.wake ?? 0, day?.bed ?? 0];
        const awake = (to - from + 1440) % 1440;
        expect(maxLogMinutes(data, s.now)).toBe(awake);
      }),
      { numRuns: 68 },
    );
  }, 180_000);
});

describe("lo que se guarda", () => {
  // PRs: #138
  it("repartir una entrega en temas da esa cantidad de partes, todas de un minuto o más", async () => {
    const estimate = fc.integer({ min: 1, max: 600 });
    await fc.assert(
      fc.property(
        estimate,
        fc.integer({ min: 1, max: 500 }),
        fc.nat(500),
        (minutes, topics, done) => {
          const start = oneDelivery([]);
          const task = { ...taskOf(start), estimateMinutes: minutes, minMinutes: 0 };
          const step = { type: "logProgress" as const, taskId: "t", minutes: 0, topics };
          const topicsDone = Math.min(done, topics);
          const units = taskOf(
            act({ ...start, tasks: [task] }, { ...step, topicsDone }, NOW),
          ).units;
          expect(units.length).toBe(topics);
          expect(units.filter((u) => u.estimateMinutes < 1)).toEqual([]);
          expect(units.filter((u) => u.doneAt).length).toBe(topicsDone);
        },
      ),
      { numRuns: 41 },
    );
  }, 180_000);

  // PRs: #247
  it("un nombre escrito se guarda con todas sus letras y sin caracteres invisibles ni espacios de más", async () => {
    const odd = fc.constantFrom(" ", "  ", "\u200b", "\u202e", "\u2060", "\ufeff", "\u00ad", "\t");
    const typed = fc
      .array(fc.oneof(fc.constantFrom("a", "Ñ", "é", "3", "¿"), odd), { maxLength: 12 })
      .map((l) => `${l.join("")}z`);
    const letters = (s: string) => s.replace(/[^\p{L}\p{N}¿]/gu, "");
    const start = refreshed(emptyData(), NOW);
    const subject = { ...oneDelivery().activities[0], id: "nueva" } as Activity;
    const task = { ...taskOf(oneDelivery()), activityId: subject.id };
    const spot = { key: "rivera 1", text: "Rivera 1", minutes: 5 };
    // The first three are typed in one tap; the forms after them already clean what they send, and
    // the reducer only takes off what turns the text around.
    const saving = (name: string): Step[] => [
      { type: "newSubject", name },
      { type: "saveRoutine", name, sessionsPerWeek: 2, sessionMinutes: 30 },
      { type: "saveSpot", key: "rivera 1", name },
      { type: "saveActivity", activity: { ...subject, name } },
      { type: "saveTask", task: { ...task, title: name }, activity: { ...subject, name } },
      { type: "savePlace", place: { id: "p", name, aliases: [] } },
    ];
    await fc.assert(
      fc.property(typed, fc.nat(5), (name, which) => {
        const step = at(saving(name), which);
        if (!step) return;
        const d = act({ ...start, spots: [spot] }, step, NOW);
        const names = [...d.activities, ...(d.places ?? [])].map((x) => x.name);
        const saved = [...names, ...d.tasks.map((t) => t.title)];
        expect(saved.length).toBeGreaterThan(0);
        for (const x of saved) {
          if (which < 3) expect(x).toBe(x.trim());
          expect(x).not.toMatch(which < 3 ? / {2}|[\p{Cc}\p{Cf}]/u : /[\u202a-\u202e]/u);
          expect(letters(x)).toBe(letters(name));
        }
      }),
      { numRuns: 300 },
    );
  }, 180_000);

  // PRs: #32, #69, #146, #246, #312, #21
  it("cada tarea tiene su materia, ningún id se repite, los colores no se repiten y una rutina y su silo llevan un solo nombre", async () => {
    const edits = chosen([
      "renombrar",
      "renombrar",
      "tarea nueva",
      "rutina nueva",
      "terminar o borrar rutina",
      "terminar o borrar rutina",
      "borrar materia",
      "título de clase",
      "estudio semanal",
    ]);
    const saves = fc.array(fc.record({ e: edits, asNew: fc.nat(5), n: fc.nat(99) }), {
      minLength: 1,
      maxLength: 5,
    });
    let renamed = 0;
    let removed = 0;
    await fc.assert(
      fc.property(accounts, saves, (s, list) => {
        let d = s.data;
        for (const { e, asNew, n } of list) {
          const step = asNew < 3 ? withForm(d, n, asNew) : stepOf(d, s.now, e);
          if (!step) continue;
          const before = d;
          d = act(d, step, s.now);
          sound(d);
          if (step.type === "saveActivity" && routineIds(d).has(step.activity.id)) renamed += 1;
          if (step.type === "recurrence" && d.activities.length < before.activities.length)
            removed += 1;
        }
      }),
      { numRuns: 110 },
    );
    expect(renamed).toBeGreaterThan(0);
    expect(removed).toBeGreaterThan(0);
  }, 180_000);

  // PRs: #21
  it("con materias que entran en la paleta, no queda ningún color repetido y nadie cambia el suyo de más", async () => {
    const color = fc
      .record({ c: fc.constantFrom(...PALETTE), low: fc.boolean() })
      .map(({ c, low }) => (low ? c.toLowerCase() : c));
    await fc.assert(
      fc.property(fc.array(color, { maxLength: PALETTE.length }), (list) => {
        const out = uniqueColors(list.map((c) => ({ color: c }))).map((x) => x.color.toLowerCase());
        expect(new Set(out).size).toBe(list.length);
        const first = list.map((c, i) =>
          list.findIndex((x) => x.toLowerCase() === c.toLowerCase()) === i ? c.toLowerCase() : "",
        );
        for (const [i, c] of first.entries()) if (c) expect(out.at(i)).toBe(c);
      }),
      { numRuns: 300 },
    );
  });

  // PRs: #334
  it("el estudio semanal que se escribe es el que se guarda, se muestra y se reserva", async () => {
    const amount = fc.integer({ min: 1, max: 40 }).map((n) => n * 15);
    await fc.assert(
      fc.property(accounts, fc.array(amount, { minLength: 1, maxLength: 3 }), (s, list) => {
        for (const minutes of list) {
          const d = act(s.data, { type: "weeklyStudy", activityId: "his", minutes }, s.now);
          const p = progress(d, s.now).find((x) => x.task.study && x.task.activityId === "his");
          expect(p?.task.estimateMinutes).toBe(minutes);
          expect(p && shownTotal(p)).toBe(minutes);
          expect(asked(d, s.now).get(p?.task.id ?? "")?.remainingMinutes).toBe(minutes);
        }
      }),
      { numRuns: 41 },
    );
  }, 180_000);

  // PRs: #27, #322
  it("cambiar las horas de lo detectado solo toca lo que nadie aceptó, y volver a ellas no revive nada", async () => {
    let waiting = 0;
    let settled = 0;
    const review = chosen(["revisar", "revisar", "cerrar o archivar", "editar tarea"]);
    const hours = fc.record({ estimate: fc.integer({ min: 1, max: 20 }), min: fc.nat(2) });
    await fc.assert(
      fc.property(accounts, fc.array(review, { maxLength: 4 }), hours, (s, edits, h) => {
        const data = after(s, edits);
        const parcial = { estimate: h.estimate * 60, min: h.min * 30, priority: 2 };
        const preferences = { ...data.preferences, importDefaults: { parcial } };
        const next = act(data, { type: "preferences", preferences }, s.now);
        for (const t of data.tasks) {
          const n = next.tasks.find((x) => x.id === t.id);
          if (t.needsReview && t.sourceEventId) waiting += 1;
          else if (t.sourceEventId) settled += 1;
          const got = t.needsReview && t.sourceEventId ? parcial.estimate : t.estimateMinutes;
          expect(n?.estimateMinutes).toBe(got);
        }
        const back = act(next, { type: "resetDetected" }, s.now);
        const status = (d: AppData) => d.tasks.map((t) => [t.id, t.status, t.endedAt]);
        expect(status(back)).toEqual(status(next));
        const detected = back.tasks.filter((t) => t.sourceEventId);
        for (const t of detected) expect(t.estimateMinutes).toBe(parcial.estimate);
      }),
      { numRuns: 54 },
    );
    expect(waiting).toBeGreaterThan(0);
    expect(settled).toBeGreaterThan(0);
  }, 180_000);

  // PRs: #309
  it("los minutos de un viaje se cambian en su lugar de la lista, y olvidarlos los borra", async () => {
    const place = fc.constantFrom("casa", "facu", "club");
    const edit = fc.record({
      from: place,
      to: place,
      minutes: fc.option(fc.integer({ min: 0, max: 200 }), { nil: undefined }),
    });
    await fc.assert(
      fc.property(fc.array(edit, { minLength: 1, maxLength: 12 }), (edits) => {
        let d = refreshed(emptyData(), NOW);
        // A Map keeps the place of a key that is written again.
        const model = new Map<string, number>();
        for (const { from, to, minutes } of edits) {
          const key = `${from}>${to}`;
          if (minutes === undefined) model.delete(key);
          else model.set(key, minutes);
          const step: Step =
            minutes === undefined
              ? { type: "forgetTravelTime", from, to }
              : { type: "travelTime", from, to, minutes };
          d = act(d, step, NOW);
          const rows = (d.travelTimes ?? []).map((t) => [`${t.from}>${t.to}`, t.minutes]);
          expect(rows).toEqual([...model]);
        }
      }),
      { numRuns: 54 },
    );
  }, 180_000);

  // PRs: #274
  it("renombrar un lugar no desvincula los eventos que lo nombraban", async () => {
    let linked = 0;
    const names = fc.array(fc.constantFrom("Sede A", "Sede B", "Sede C"), {
      minLength: 1,
      maxLength: 3,
    });
    await fc.assert(
      fc.property(accounts, names, (s, list) => {
        let d = s.data;
        const at = (x: AppData) => x.events.map((e) => placeOfEvent(x, e)?.id);
        const before = at(d);
        linked += before.filter((id) => id === "facu").length;
        for (const name of list) {
          const place = d.places?.find((p) => p.id === "facu");
          if (place) d = act(d, { type: "savePlace", place: { ...place, name } }, s.now);
        }
        expect(at(d)).toEqual(before);
      }),
      { numRuns: 41 },
    );
    expect(linked).toBeGreaterThan(6);
  }, 180_000);
});

const routineIds = (d: AppData) =>
  new Set(d.activities.filter((a) => a.kind === "rutina").map((a) => a.id));

/** The form of a routine, that renames it: the activity goes with its silo. */
function routineForm(d: AppData, n: number): Step | undefined {
  const task = at(
    d.tasks.filter((t) => routineIds(d).has(t.activityId) && t.kind === "habit"),
    n,
  );
  const own = d.activities.find((a) => a.id === task?.activityId);
  return task && own && { type: "saveTask", task, activity: { ...own, name: `Hábito ${n}` } };
}

/** A form saved: a delivery with a materia just made there (0) or its own (1), or a routine (2). */
function withForm(d: AppData, n: number, which: number): Step | undefined {
  if (which === 2) return routineForm(d, n);
  const task = at(
    d.tasks.filter((t) => t.status === "active" && t.kind === "deliverable"),
    n,
  );
  const own = d.activities.find((a) => a.id === task?.activityId);
  if (!task || !own) return undefined;
  if (which === 1)
    return { type: "saveTask", task, activity: { ...own, maxSessionMinutes: 60 + n } };
  const activity = { ...own, id: `m${n}`, name: `Materia ${n}` };
  return { type: "saveTask", task: { ...task, activityId: activity.id }, activity };
}

/** What holds in any saved state. */
function sound(d: AppData): void {
  const ids = d.activities.map((a) => a.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(d.tasks.filter((t) => !ids.includes(t.activityId))).toEqual([]);
  const taskIds = d.tasks.map((t) => t.id);
  expect(new Set(taskIds).size).toBe(taskIds.length);
  if (ids.length <= PALETTE.length)
    expect(new Set(d.activities.map((a) => a.color.toLowerCase())).size).toBe(ids.length);
  for (const a of d.activities.filter((x) => x.kind === "rutina")) {
    const silos = d.tasks.filter((t) => t.activityId === a.id);
    // A routine with nothing of its own left has no screen to be seen or removed from.
    expect(silos.length).toBeGreaterThan(0);
    for (const t of silos.filter((x) => x.kind === "habit")) expect(t.title).toBe(a.name);
  }
}
