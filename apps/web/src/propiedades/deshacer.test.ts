import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PLAN_KEYS, PROPOSAL_KEYS, SORT_KEYS } from "../components/useUndoable.js";
import { localParts } from "../engine.js";
import type { AppData, AppTask, PlanVersion } from "../model.js";
import { decisions, endOfWeek, mealTimes, pendingConfirmations, refreshPlan } from "../planning.js";
import { leftAfterUndo, removedWith, settleSnapshot, snapshotOf } from "../store.js";
import {
  accounts,
  act,
  answers,
  anyEdit,
  at,
  type Chosen,
  chosen,
  comesBackLast,
  differences,
  EDITS,
  HOUR,
  historyOf,
  MIN,
  onPastSubject,
  plain,
  planKeys,
  refreshed,
  type Start,
  type Step,
  starts,
  stepOf,
  TZ,
  tight,
  touchesPast,
  withClash,
} from "./kitB.js";

const undo = (d: AppData, now: number) => act(d, { type: "undoPlan" }, now);
const newEntries = (before: AppData, after: AppData) =>
  historyOf(after).filter((v) => !historyOf(before).includes(v));

interface Entry {
  version: PlanVersion;
  before: AppData;
  name: string;
}

// Known gap: these leave an entry even when they change nothing (the same hours for today, the
// same meal time, a pin where it already is, an ended routine ended again). See docs/PROPIEDADES.md.
const SAID_AGAIN = new Set([
  "ajustar día",
  "comida",
  "mover bloque",
  "mezclar materias",
  "terminar o borrar rutina",
  // Two logs in one millisecond are one manual block.
  "avance",
]);

/**
 * Two logs in one millisecond are one manual block. Known gap: with a block answered and then
 * corrected, the second ↶ finds the copy the first one wrote and does nothing. See docs/PROPIEDADES.md.
 */
function sameBlockAgain(c: Chosen, stack: readonly Entry[]): boolean {
  const names = new Map([
    ["avance", ["avance"]],
    ["corregir", ["contestar", "corregir"]],
  ]).get(c.name);
  return stack.some((e) => names?.includes(e.name));
}

/** Does `c` (if it can be done) and keeps, for the entry it leaves, how things stood before. */
function doOne(d: AppData, now: number, c: Chosen, stack: Entry[]): AppData {
  const step = stepOf(d, now, c);
  if (!step || onPastSubject(d, now, step) || comesBackLast(d, step)) return d;
  if (sameBlockAgain(c, stack)) return d;
  const next = act(d, step, now);
  if (touchesPast(d, next, now)) return d;
  const added = newEntries(d, next);
  const changed = differences(d, next);
  if (changed.length === 0 && SAID_AGAIN.has(c.name)) return d;
  expect([c.name, added.length, changed]).toEqual([c.name, changed.length ? 1 : 0, changed]);
  const version = added.at(0);
  if (!version) return next;
  expect(version.label.trim(), c.name).not.toBe("");
  // Recovering what was just archived also uses up the entry of the archiving.
  if (historyOf(next).length !== historyOf(d).length + 1) stack.length = 0;
  stack.push({ version, before: d, name: c.name });
  // Known gap: what «Dejar como está» and recovering a silo leave is not settled: the next replan
  // moves blocks of tomorrow, or proposes a change for today. See docs/PROPIEDADES.md.
  return refreshed(next, now);
}

const PINNING = chosen(["fijar varios", "soltar todo", "fijar acá", "soltar", "mover bloque"]);
const RECORDING = chosen(["contestar", "avance", "corregir"]);
const anyList = fc.oneof(
  { arbitrary: fc.array(anyEdit, { minLength: 1, maxLength: 4 }), weight: 5 },
  { arbitrary: fc.array(RECORDING, { minLength: 1, maxLength: 2 }), weight: 1 },
  { arbitrary: fc.array(PINNING, { minLength: 2, maxLength: 4 }), weight: 1 },
);

describe("la flecha ↶", () => {
  // PRs: #54, #104, #105, #174, #204, #275, #286, #308, #309, #314, #319
  it("cada acción deja una sola entrada con nombre, y ↶ las deshace de a una dejando todo como estaba", () => {
    let undone = 0;
    fc.assert(
      fc.property(starts, anyList, fc.boolean(), (s, list, clash) => {
        const stack: Entry[] = [];
        const from = clash ? withClash(s.data, s.now, "choque") : s.data;
        let d = list.reduce((x, c) => doOne(x, s.now, c, stack), from);
        for (const { version, before, name } of stack.reverse()) {
          expect(historyOf(d).at(-1)).toBe(version);
          d = undo(d, s.now);
          expect([name, differences(d, before)]).toEqual([name, []]);
          undone += 1;
        }
      }),
      { numRuns: 54 },
    );
    expect(undone).toBeGreaterThan(16);
  }, 180_000);

  const again = chosen([...EDITS.keys()].filter((k) => !SAID_AGAIN.has(k)));

  // PRs: #153, #336
  it("repetir una acción que ya no cambia nada no deja otra entrada", () => {
    let repeated = 0;
    fc.assert(
      fc.property(accounts, again, (s, c) => {
        const step = stepOf(s.data, s.now, c);
        if (!step) return;
        const once = act(s.data, step, s.now);
        const twice = act(once, step, s.now);
        if (differences(once, twice).length > 0) return;
        repeated += 1;
        expect([c.name, newEntries(once, twice)]).toEqual([c.name, []]);
      }),
      { numRuns: 43 },
    );
    expect(repeated).toBeGreaterThan(3);
  }, 180_000);

  // PRs: #336
  it("dejar una comida donde está, contestando la Bandeja, no deja entrada", () => {
    let answered = 0;
    fc.assert(
      fc.property(accounts, fc.nat(20), (s, n) => {
        const meals = mealTimes(s.data, s.now, s.now, s.now + 48 * HOUR);
        const m = at(
          meals.filter((x) => x.at && x.kind && x.at.start > s.now),
          n,
        );
        if (!m?.at || !m.kind) return;
        const start = minuteOfDay(m.at.start);
        const step = { type: "mealChoice" as const, date: m.date, kind: m.kind, start };
        const put = act(s.data, step, s.now);
        const left = act(put, { ...step, asked: true, label: "Dejarla ahí" }, s.now);
        answered += 1;
        expect(planKeys(left)).toEqual(planKeys(put));
        expect(newEntries(put, left)).toEqual([]);
      }),
      { numRuns: 25 },
    );
    expect(answered).toBeGreaterThan(5);
  }, 180_000);

  // PRs: #314
  it("deshacer la hora de levantarse vuelve a preguntar por lo que cerró como «dormías»", () => {
    let closed = 0;
    fc.assert(
      fc.property(accounts, fc.nat(9), fc.nat(3), (s, n, late) => {
        const { date } = localParts(TZ, s.now);
        const over = pendingConfirmations(s.data, s.now).filter(
          (b) => localParts(TZ, b.start).date === date,
        );
        const block = at(over, n);
        if (!block) return;
        const wake = localParts(TZ, block.start).minuteOfDay + 15 + late * 30;
        const next = act(s.data, { type: "override", override: { date, wake } }, s.now);
        const asks = (d: AppData) => pendingConfirmations(d, s.now).map((b) => b.id);
        if (asks(next).length < asks(s.data).length) closed += 1;
        const back = undo(next, s.now);
        expect(asks(back)).toEqual(asks(s.data));
        expect(answers(back)).toEqual(answers(s.data));
      }),
      { numRuns: 43 },
    );
    expect(closed).toBeGreaterThan(2);
  }, 180_000);

  // PRs: #54, #115
  it("↶ no trae bloques ni fijados por delante de lo que otro dispositivo borró o cerró", () => {
    let had = 0;
    fc.assert(
      fc.property(accounts, fc.nat(99), fc.nat(9), fc.boolean(), (s, m, n, erased) => {
        const step = stepOf(s.data, s.now, { name: "fijar varios", p: { a: m, b: n, c: 0 } });
        if (step?.type !== "pinAll") return;
        const pinned = act(s.data, step, s.now);
        const task = pinned.tasks.find((t) => t.id === at(pinned.pins ?? [], n)?.taskId);
        const blockIds = pinned.pins?.map((p) => p.id) ?? [];
        const next = act(pinned, { type: "unpinAll", blockIds }, s.now);
        if (!task) return;
        const mine = (b: { taskId: string }) => b.taskId === task.id;
        const tasks = erased
          ? next.tasks.filter((t) => t.id !== task.id)
          : next.tasks.map((t) => (t.id === task.id ? { ...t, status: "done" as const } : t));
        const pins = next.pins?.filter((b) => !mine(b));
        const synced = { ...next, tasks, pins, plan: next.plan.filter((b) => !mine(b)) };
        const back = undo(refreshed(synced, s.now), s.now);
        const kept = [...back.plan, ...(back.pins ?? [])].filter((b) => b.start > s.now);
        expect(kept.filter(mine)).toEqual([]);
        had += 1;
      }),
      { numRuns: 43 },
    );
    expect(had).toBeGreaterThan(6);
  }, 180_000);

  // PRs: #324
  it("un toque que cambia varias cosas deja una sola entrada, y ↶ las devuelve todas", () => {
    let taps = 0;
    const parts = chosen([
      "editar tarea",
      "tarea nueva",
      "renombrar",
      "lugar",
      "minutos en auto",
      "dirección",
      "traslado",
      "estudio semanal",
      "título de clase",
    ]);
    fc.assert(
      fc.property(starts, fc.array(parts, { minLength: 2, maxLength: 4 }), (s, list) => {
        const actions = list.flatMap((c) => stepOf(s.data, s.now, c) ?? []);
        const label = "Guardar todo junto";
        const next = act(s.data, { type: "batch", label, actions }, s.now);
        const changed = differences(s.data, next).length > 0;
        if (touchesPast(s.data, next, s.now)) return;
        expect(newEntries(s.data, next).map((v) => v.label)).toEqual(changed ? [label] : []);
        if (!changed) return;
        taps += 1;
        expect(differences(undo(next, s.now), s.data)).toEqual([]);
      }),
      { numRuns: 32 },
    );
    expect(taps).toBeGreaterThan(6);
  }, 180_000);

  // PRs: #319, #324
  it("lo automático (replanificar, cálculos de traslado) no toca la pila, y salir la vacía", () => {
    fc.assert(
      fc.property(accounts, anyEdit, fc.nat(90), fc.nat(9), (s, c, minutes, n) => {
        const step = stepOf(s.data, s.now, c);
        const d = step ? act(s.data, step, s.now) : s.data;
        const event = at(d.events, n);
        const auto: Step[] = [
          { type: "refresh" },
          { type: "spots", results: [{ text: "Rivera 2000", minutes }] },
          ...(event
            ? [{ type: "tripMinutes" as const, eventId: event.id, minutes, start: event.start }]
            : []),
        ];
        const later = auto.reduce((x, a) => act(x, a, s.now + 5 * MIN), d);
        expect(historyOf(later)).toEqual(historyOf(d));
        expect(historyOf(act(later, { type: "forgetHistory" }, s.now))).toEqual([]);
      }),
      { numRuns: 29 },
    );
  }, 180_000);

  // PRs: #308
  it("borrar una dirección no deja su texto en la pila", () => {
    const spots = chosen(["dirección", "borrar lugar", "minutos en auto", "Mi semana"]);
    let kept = 0;
    fc.assert(
      fc.property(accounts, fc.array(spots, { minLength: 1, maxLength: 4 }), (s, list) => {
        const d = list.reduce((x, c) => {
          const step = stepOf(x, s.now, c);
          return step ? act(x, step, s.now) : x;
        }, s.data);
        const spot = d.spots?.at(0);
        if (!spot) return;
        if (JSON.stringify(historyOf(d)).includes(spot.text)) kept += 1;
        const gone = act(d, { type: "dropSpotAddress", key: spot.key }, s.now);
        expect(JSON.stringify(historyOf(gone))).not.toContain(spot.text);
      }),
      { numRuns: 25 },
    );
    expect(kept).toBeGreaterThan(1);
  }, 180_000);
});

const minuteOfDay = (instant: number) => {
  const day = new Date(instant).toLocaleString("en-GB", { timeZone: TZ });
  const [h, m] = (day.split(", ").at(1) ?? "").split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

// --- «Deshacer» of a notice, as the screens send it ---------------------------------------------

type Keys = readonly (keyof AppData)[];
const ANSWERS = new Map<string, Keys>([
  ["título de clase", SORT_KEYS],
  ["materia o rutina", SORT_KEYS],
  ["juntar", SORT_KEYS],
  ["revisar", PLAN_KEYS],
  ["aceptar propuesta", PROPOSAL_KEYS],
  ["dejar como está", PROPOSAL_KEYS],
]);

/** An answer taken with its notice: what the notice keeps, to be sent back by «Deshacer». */
function answer(d: AppData, now: number, c: Chosen) {
  const step = stepOf(d, now, c);
  const keys = ANSWERS.get(c.name);
  if (!step || !keys) return undefined;
  const mine = step.type === "review" ? d.tasks.filter((t) => t.id === step.taskId) : [];
  const before = snapshotOf(d, keys, mine);
  const after = act(d, step, now);
  settleSnapshot(before, after);
  const entries = newEntries(d, after);
  return { after, before, back: { type: "restoreState" as const, before, entries } };
}

/** An account with everything the Bandeja asks about: a detected exam, a new class, a clash. */
const asking = fc
  .record({ s: accounts, c: chosen([...ANSWERS.keys()]) })
  .map(({ s, c }) => ({ s: { ...s, data: withClash(withDetected(s), s.now, "choque") }, c }));

function withDetected(s: Start): AppData {
  const start = s.now + 9 * 24 * HOUR;
  const event = { start, end: start + HOUR, busy: true, source: "google" as const };
  const events = [
    ...s.data.events,
    { ...event, id: "examen", title: "Parcial Historia", calendarId: "google:parciales" },
    { ...event, id: "clase", title: "Química", calendarId: "google:clases" },
  ];
  return act({ ...s.data, events }, { type: "refresh" }, s.now);
}

type Fields = Map<string, string>;
const fieldsOf = (x: object | undefined): Fields | undefined =>
  x && new Map(Object.entries(plain(x)).map(([k, v]) => [k, JSON.stringify(v)]));
const sameFields = (a: Fields, b: Fields) =>
  a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);

/** What must stand of one thing: what changed after the answer, and the rest as it was before. */
function expected(was?: Fields, mid?: Fields, cur?: Fields): Fields | undefined {
  if (!cur) return was && !mid ? was : undefined;
  if (!was) return mid && sameFields(mid, cur) ? undefined : cur;
  if (!mid) return cur;
  const out: Fields = new Map();
  for (const k of new Set([...was.keys(), ...mid.keys(), ...cur.keys()])) {
    const value = cur.get(k) === mid.get(k) ? was.get(k) : cur.get(k);
    if (value !== undefined) out.set(k, value);
  }
  return out;
}

const byId = (list: readonly { id: string }[]) =>
  new Map(list.map((x) => [x.id, fieldsOf(x)] as const));

/** Compares a list after «Deshacer» with what must stand; returns how much could not go back. */
function checkList(lists: readonly (readonly { id: string }[])[], label: string): number {
  const [was, mid, cur, got] = lists.map(byId);
  if (!was || !mid || !cur || !got) return 0;
  let stuck = 0;
  for (const id of new Set([...was.keys(), ...mid.keys(), ...cur.keys(), ...got.keys()])) {
    const [w, m, c] = [was.get(id), mid.get(id), cur.get(id)];
    const want = expected(w, m, c);
    expect([label, id, got.get(id)]).toEqual([label, id, want]);
    if (!w || !m || !c || !want) continue;
    const moved = [...new Set([...w.keys(), ...m.keys()])].filter((k) => w.get(k) !== m.get(k));
    stuck += moved.filter((k) => want.get(k) !== w.get(k)).length;
  }
  return stuck;
}

describe("«Deshacer» de un aviso", () => {
  // PRs: #139, #319
  it("deja todo como antes de la respuesta y saca su entrada de la pila", () => {
    let undone = 0;
    fc.assert(
      fc.property(asking, ({ s, c }) => {
        const a = answer(s.data, s.now, c);
        if (!a) return;
        const back = act(a.after, a.back, s.now);
        // These two are worked out again on every refresh: they are compared after one.
        const derived = ["proposals", "routineSplits"];
        const differ = differences(back, s.data).filter((k) => !derived.includes(k));
        expect([c.name, differ]).toEqual([c.name, []]);
        expect(differences(refreshed(back, s.now), refreshed(s.data, s.now))).toEqual([]);
        expect(historyOf(back)).toEqual(historyOf(s.data));
        undone += 1;
      }),
      { numRuns: 32 },
    );
    expect(undone).toBeGreaterThan(5);
  }, 180_000);

  // PRs: #157, #161
  it("conserva lo que se agregó, editó o borró después, y avisa si algo no pudo volver", () => {
    const later = chosen([
      "editar tarea",
      "renombrar",
      "tarea nueva",
      "cerrar o archivar",
      "materia o rutina",
      "juntar",
      "juntar",
    ]);
    let undone = 0;
    let conflicts = 0;
    fc.assert(
      fc.property(asking, fc.array(later, { minLength: 1, maxLength: 3 }), ({ s, c }, edits) => {
        const a = answer(s.data, s.now, c);
        if (!a || ANSWERS.get(c.name) === PROPOSAL_KEYS) return;
        const cur = edits.reduce((x, e) => {
          const step = stepOf(x, s.now, e);
          return step ? act(x, step, s.now + MIN) : x;
        }, a.after);
        const got = act(cur, a.back, s.now + 2 * MIN);
        const lists = [s.data, a.after, cur, got];
        const stuck =
          checkList(
            lists.map((d) => d.tasks),
            "tasks",
          ) +
          checkList(
            lists.map((d) => d.activities),
            "activities",
          );
        // Known gap: a block that was only planned again is told too, by its field («quedó end»);
        // those have no name. See docs/PROPIEDADES.md.
        const told = leftAfterUndo(got, a.before).filter((x) => x.includes("«"));
        expect(told.length > 0).toBe(stuck > 0);
        undone += 1;
        if (stuck > 0) conflicts += 1;
      }),
      { numRuns: 80 },
    );
    expect(undone).toBeGreaterThan(6);
    expect(conflicts).toBeGreaterThan(0);
  }, 180_000);

  // PRs: #270, #308
  it("contestar un bloque y deshacerlo deja el plan idéntico", () => {
    let undone = 0;
    fc.assert(
      fc.property(starts, chosen(["contestar", "corregir"]), fc.nat(50), (s, c, minutes) => {
        const step = stepOf(s.data, s.now, c);
        if (step?.type !== "checkIn" || !step.checkIn.id) return;
        const after = act(s.data, step, s.now);
        const plans = { before: s.data.plan, after: after.plan };
        const later = s.now + (minutes * MIN) / 50;
        const back = act(after, { type: "undoCheckIn", id: step.checkIn.id, plans }, later);
        expect(planKeys(back)).toEqual(planKeys(s.data));
        expect(answers(back)).toEqual(answers(s.data));
        expect(historyOf(back)).toEqual(historyOf(s.data));
        undone += 1;
      }),
      { numRuns: 36 },
    );
    expect(undone).toBeGreaterThan(2);
  }, 180_000);

  // PRs: #319
  it("eliminar una materia o rutina y deshacerlo deja todo idéntico, también lo pasado", () => {
    let past = 0;
    fc.assert(
      fc.property(starts, fc.nat(20), chosen(["contestar", "avance"]), (s, n, c) => {
        const answer = stepOf(s.data, s.now, c);
        const d = answer ? act(s.data, answer, s.now) : s.data;
        // One with something behind, half of the times.
        const begunIds = d.plan.filter((b) => b.start <= s.now).map((b) => b.activityId);
        const from = n % 2 && begunIds.length > 0 ? begunIds : d.activities.map((a) => a.id);
        const step = { type: "deleteActivity" as const, activityId: at(from, n) ?? "" };
        const removed = removedWith(d, step.activityId);
        if (!removed || comesBackLast(d, step)) return;
        const gone = act(d, step, s.now);
        const ids = new Set(removed.tasks.map((t) => t.id));
        expect([...gone.plan, ...gone.checkIns].filter((x) => ids.has(x.taskId))).toEqual([]);
        const back = act(gone, { type: "restoreActivity", removed }, s.now);
        // Known gap: the blocks ahead are planned again from nothing, and with a tie the lengths can
        // trade places between days. See docs/PROPIEDADES.md.
        expect(differences(back, d).filter((k) => k !== "plan")).toEqual([]);
        const begun = (x: AppData) => x.plan.filter((b) => b.start < s.now);
        const [is, was] = [begun(back), begun(d)].map((plan) => planKeys({ ...d, plan }));
        expect(is).toEqual(was);
        if (removed.blocks?.some((b) => b.start < s.now)) past += 1;
      }),
      { numRuns: 43 },
    );
    expect(past).toBeGreaterThan(1);
  }, 180_000);
});

// --- Decisions of the Bandeja ---------------------------------------------------------------------

/** The decision a random number falls on, taken. */
function decide(d: AppData, now: number, n: number): AppData | undefined {
  const r = refreshPlan(d, now);
  const option = at(decisions(r.input, r.result, { data: d, now }).options, n);
  return option && act(d, { type: "applyOption", optionId: option.id }, now);
}
const takeFreeTime = (d: AppData, now: number) => {
  const next = act(d, { type: "applyOption", optionId: "use-free-time" }, now);
  return next === d ? undefined : next;
};
const lastDecision = (d: AppData) => d.applied?.at(-1)?.id ?? "";
// Known gap: undoing a decision from its notice (not with the ↶) keeps today's blocks where the
// decision left them, for the kinds that make room in today's plan. See docs/PROPIEDADES.md.
const SHUFFLES_TODAY = /^(drop:|lower-minimum:|minimum-viable:|start-earlier:|use-free-time)/;
/** The minutes each task has ahead, wherever they are. */
const aheadMinutes = (d: AppData, now: number) =>
  d.tasks.map((t) => {
    const mine = d.plan.filter((b) => b.taskId === t.id && b.end > now);
    return [t.id, mine.reduce((n, b) => n + (b.end - b.start) / MIN, 0)];
  });
const undoDecision = (d: AppData, id: string, now: number) =>
  act(d, { type: "undoDecision", id }, now);

describe("deshacer una decisión", () => {
  // PRs: #27, #111, #131, #276
  it("dos decisiones deshechas en cualquier orden dejan todo como estaba, y una sola deja la otra", () => {
    let pairs = 0;
    fc.assert(
      fc.property(tight, fc.nat(20), fc.nat(20), fc.boolean(), (s, m, n, firstBack) => {
        const one = decide(s.data, s.now, m);
        if (!one) return;
        // Known gap: a silo dropped with its block in progress does not get that block back.
        if (touchesPast(s.data, one, s.now)) return;
        const id = lastDecision(one);
        const loose = SHUFFLES_TODAY.test(id) ? ["plan", "proposals"] : [];
        const alone = differences(undoDecision(one, id, s.now), s.data);
        expect([id, alone.filter((k) => !loose.includes(k))]).toEqual([id, []]);
        if (id.startsWith("use-free-time"))
          expect(aheadMinutes(undoDecision(one, id, s.now), s.now)).toEqual(
            aheadMinutes(s.data, s.now),
          );
        expect([id, differences(undo(one, s.now), s.data)]).toEqual([id, []]);
        const two = n % 2 ? takeFreeTime(one, s.now + MIN) : decide(one, s.now + MIN, n);
        if (!two || touchesPast(one, two, s.now)) return;
        pairs += 1;
        const ids = [lastDecision(one), lastDecision(two)];
        const [x = "", y = ""] = firstBack ? ids : ids.toReversed();
        const half = undoDecision(two, x, s.now + MIN);
        if (!firstBack) expect(half.tasks).toEqual(one.tasks);
        else if (y.startsWith("use-free-time"))
          expect(half.freeTimeUntil).toBe(endOfWeek(TZ, s.now));
        const none = undoDecision(half, y, s.now + MIN);
        expect(none.tasks).toEqual(s.data.tasks);
        expect([none.freeTimeUntil, none.movedEvents ?? [], none.applied ?? []]).toEqual([
          s.data.freeTimeUntil,
          s.data.movedEvents ?? [],
          [],
        ]);
      }),
      { numRuns: 20 },
    );
    expect(pairs).toBeGreaterThan(0);
  }, 180_000);

  const CLOSED = ["cerrar o archivar", "terminar o borrar rutina", "borrar materia"];
  // PRs: #27, #35
  it("no revive lo cerrado o borrado después ni pisa lo que se editó en otras tareas", () => {
    const later = chosen(["editar tarea", "tarea nueva", ...CLOSED]);
    let checked = 0;
    fc.assert(
      fc.property(
        tight,
        fc.nat(20),
        fc.array(later, { minLength: 1, maxLength: 4 }),
        (s, n, es) => {
          const one = decide(s.data, s.now, n);
          if (!one) return;
          const id = lastDecision(one);
          const mine = one.tasks.find((t) => t.id === one.applied?.at(-1)?.before.at(0)?.id);
          const closed = mine && { ...mine, status: "done" as const };
          // Closed on another device: it arrives without passing through the reducer.
          const synced = closed && one.tasks.map((t) => (t === mine ? closed : t));
          const first = synced && n % 2 ? { ...one, tasks: synced } : one;
          const cur = es.reduce((x, e) => {
            const step = stepOf(x, s.now, e);
            return step ? act(x, step, s.now) : x;
          }, first);
          const back = undoDecision(cur, id, s.now);
          const touched = new Set(one.applied?.at(-1)?.before.map((t) => t.id));
          expect(back.tasks.map((t) => t.id)).toEqual(cur.tasks.map((t) => t.id));
          for (const t of cur.tasks) checkKept(t, back, one, touched);
          checked += 1;
        },
      ),
      { numRuns: 16 },
    );
    expect(checked).toBeGreaterThan(2);
  }, 180_000);

  function checkKept(t: AppTask, back: AppData, decided: AppData, touched: ReadonlySet<string>) {
    const now = back.tasks.find((x) => x.id === t.id);
    const then = decided.tasks.find((x) => x.id === t.id);
    if (!touched.has(t.id)) expect(now).toEqual(t);
    else if (then?.status !== t.status) expect(now?.status).toBe(t.status);
    else expect(now?.title).toBe(t.title);
  }

  // PRs: #319
  it("↶ no vuelve a poner lo que ya se había deshecho aparte", () => {
    let checked = 0;
    const plans = ["mover bloque", "fijar acá", "comida", "ajustar día"];
    fc.assert(
      fc.property(tight, chosen(plans), (s, c) => {
        const free = act(s.data, { type: "applyOption", optionId: "use-free-time" }, s.now);
        const step = stepOf(free, s.now, c);
        if (!step || free.freeTimeUntil === undefined) return;
        const next = act(free, step, s.now);
        if (newEntries(free, next).length === 0) return;
        const without = undoDecision(next, lastDecision(free), s.now);
        expect(undo(without, s.now).freeTimeUntil).toBe(s.data.freeTimeUntil);
        checked += 1;
      }),
      { numRuns: 14 },
    );
    expect(checked).toBeGreaterThan(0);
  }, 180_000);
});

describe("archivar y recuperar", () => {
  // PRs: #396
  it("recuperar enseguida lo archivado deja el mismo plan por delante", () => {
    let checked = 0;
    fc.assert(
      fc.property(starts, fc.nat(20), (s, n) => {
        const task = at(
          s.data.tasks.filter((t) => t.status === "active" && !t.needsReview),
          n,
        );
        if (!task) return;
        const step = { type: "saveTask" as const, task: { ...task, status: "dropped" as const } };
        const gone = act(s.data, step, s.now);
        const back = act(
          gone,
          { type: "unarchive", taskId: task.id, status: "active" },
          s.now + MIN,
        );
        const ahead = (d: AppData) => planKeys({ ...d, plan: aheadOf(d, s.now + MIN) });
        expect(ahead(back)).toEqual(ahead(s.data));
        expect(back.tasks).toEqual(s.data.tasks);
        checked += 1;
      }),
      { numRuns: 29 },
    );
    expect(checked).toBeGreaterThan(6);
  }, 180_000);

  const aheadOf = (d: AppData, now: number) => d.plan.filter((b) => b.start > now);

  // PRs: #105
  it("una comida sacada ese día vuelve a la hora a la que se la había movido", () => {
    fc.assert(
      fc.property(accounts, fc.nat(2), fc.integer({ min: 32, max: 84 }), (s, k, quarter) => {
        const kind = at(["desayuno", "almuerzo", "cena"] as const, k) ?? "cena";
        const date = new Date(s.now + 24 * HOUR).toLocaleDateString("en-CA", { timeZone: TZ });
        const base = { type: "mealChoice" as const, kind, date };
        const moved = act(s.data, { ...base, start: quarter * 15 }, s.now);
        const out = act(moved, { ...base, start: quarter * 15, skip: true }, s.now);
        const had = out.mealChoices?.find((m) => m.kind === kind && m.date === date)?.start;
        const again = act(out, { ...base, start: had }, s.now);
        expect(again.mealChoices).toEqual(moved.mealChoices);
        expect(planKeys(again)).toEqual(planKeys(moved));
        expect(differences(undo(undo(out, s.now), s.now), s.data)).toEqual([]);
      }),
      { numRuns: 18 },
    );
  }, 180_000);
});
