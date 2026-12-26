import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Activity, overlaps, type PlanBlock, type PlanOption, schedule } from "../engine.js";
import { hours } from "../format.js";
import { inboxRows } from "../inbox.js";
import { type AppData, type AppEvent, type AppTask, taskTotal } from "../model.js";
import {
  type Decisions,
  decisions,
  endOfDay,
  endOfWeek,
  inboxResult,
  progress,
  type Refresh,
  refreshPlan,
  routineWeek,
  settledPlan,
  siloWeekFit,
  toEngineTasks,
} from "../planning.js";
import {
  accounts,
  act,
  answers,
  at,
  blockKey,
  type Chosen,
  chosen,
  DAY,
  HOUR,
  MIN,
  refreshed,
  type Start,
  stepOf,
  TZ,
  tight,
  touchesPast,
  withClash,
} from "./kitB.js";

// --- What the Bandeja offers, and each option taken ---------------------------------------------

interface Offer {
  now: number;
  data: AppData;
  plan: Refresh;
  asked: Decisions;
  /** Each option offered and the account right after choosing it. */
  taken: { option: PlanOption; after: AppData }[];
}

const choose = (d: AppData, now: number, optionId: string) =>
  act(d, { type: "applyOption", optionId }, now);

function offerOf(data: AppData, now: number): Offer {
  const plan = settledPlan(data, now);
  const asked = decisions(plan.input, plan.result, { data, now });
  const taken = asked.options.map((option) => ({ option, after: choose(data, now, option.id) }));
  return { now, data, plan, asked, taken };
}

/** Minimums a quarter as big: they fit, and what does not is the rest. */
const modest = tight.map((s) => {
  const tasks = s.data.tasks.map((t) => ({
    ...t,
    minMinutes: t.kind === "deliverable" ? Math.ceil(t.minMinutes / 60) * 15 : t.minMinutes,
  }));
  return { ...s, data: refreshed({ ...s.data, tasks }, s.now) };
});
/** Accounts where not everything fits, some with work already done. */
const situation = fc.record({
  s: fc.oneof({ arbitrary: tight, weight: 5 }, { arbitrary: modest, weight: 2 }),
  log: chosen(["avance", "contestar", "avance"]),
  logged: fc.boolean(),
});
/** A routine of the mornings that fits, and a delivery that needs every hour there is without it. */
const crowdedOut = fc
  .record({ s: tight, times: fc.integer({ min: 1, max: 2 }), log: chosen(["avance"]) })
  .map(({ s, times, log }) => {
    const gym: Activity = {
      ...{ id: "r9", name: "Gym", color: "#000000", academic: false, kind: "rutina" },
      ...{ maxSessionMinutes: 90, minBlockMinutes: 60 },
      validHours: { all: { start: 9 * 60, end: 13 * 60 } },
    };
    const same = { status: "active" as const, priority: 2, units: [] };
    const routine: AppTask = {
      ...{ ...same, id: "h9", activityId: "r9", title: "Gym", kind: "habit", estimateMinutes: 0 },
      ...{ minMinutes: times * 90, sessionsPerWeek: times, sessionMinutes: 90 },
    };
    const needing = (minutes: number): AppTask => ({
      ...{ ...same, id: "t9", activityId: "mat", title: "Trabajo", kind: "deliverable" },
      ...{ estimateMinutes: minutes, minMinutes: minutes },
      deadline: endOfWeek(TZ, s.now) + 10 * HOUR,
    });
    const account = (tasks: AppTask[]): AppData => {
      const activities = [...s.data.activities.filter((a) => a.kind === "materia"), gym];
      return { ...s.data, activities, tasks, plan: [], checkIns: [] };
    };
    const most = refreshPlan(account([needing(9000)]), s.now).result.status.at(0);
    const tasks = [needing(Math.max(60, most?.scheduledMinutes ?? 0)), routine];
    const start = { ...s, data: refreshed(account(tasks), s.now) };
    return { s: start, log, logged: false };
  });
const seen = new Map<string, Offer>();
/** The same situation is worked out once for all the properties (each option costs a plan). */
function worked({ s, log, logged }: { s: Start; log: Chosen; logged: boolean }): Offer {
  const key = JSON.stringify([s.now, s.data.tasks, s.data.events, s.data.settings, log, logged]);
  const have = seen.get(key);
  if (have) return have;
  const step = logged ? stepOf(s.data, s.now, log) : undefined;
  const now = s.now + MIN;
  const offer = offerOf(refreshed(step ? act(s.data, step, s.now) : s.data, now), now);
  seen.set(key, offer);
  return offer;
}
const RUNS = { numRuns: 33 };

/** What each task lacks of its minimum. */
const lackOf = (r: Refresh["result"]) =>
  new Map(r.status.map((s) => [s.taskId, Math.round(s.minDeficit)]));
const lacking = (r: Refresh["result"]) => [...lackOf(r)].filter(([, n]) => n > 0).map(([id]) => id);
/** What the Bandeja asks about: what next week's routines lack waits for that week (SPEC §5). */
const resultOf = (d: AppData, now: number) => inboxResult(settledPlan(d, now).result);
const minutesOf = (blocks: readonly PlanBlock[]) =>
  Math.round(blocks.reduce((n, b) => n + (b.end - b.start) / MIN, 0));
const taskIn = (d: AppData, id?: string) => d.tasks.find((t) => t.id === id);

describe("lo que ofrece la Bandeja cuando no se llega a todo", () => {
  // PRs: #120, #276, #302, #360
  it("lo que promete una opción es lo que pasa al elegirla: los mismos bloques y lo mismo que falta", () => {
    let checked = 0;
    fc.assert(
      fc.property(situation, (x) => {
        const { now, taken } = worked(x);
        for (const { option, after } of taken) {
          checked += 1;
          const real = resultOf(after, now);
          expect([option.id, [...lackOf(real)]]).toEqual([option.id, [...lackOf(option.result)]]);
          const ahead = after.plan.filter((b) => b.end > now).map(blockKey);
          const promised = option.result.blocks.filter((b) => b.end > now).map(blockKey);
          // With something to ask about today, today stays as it is until it is answered.
          if (after.proposals.length === 0)
            expect([option.id, ahead.sort()]).toEqual([option.id, promised.sort()]);
        }
      }),
      RUNS,
    );
    expect(checked).toBeGreaterThan(20);
  }, 180_000);

  // PRs: #136, #283, #347
  it("toda opción sirve: algo queda con menos faltante, nada con más, y sin una rutina se llega a todo", () => {
    let drops = 0;
    fc.assert(
      fc.property(fc.oneof(situation, crowdedOut), (x) => {
        const { now, data, plan: full, taken } = worked(x);
        const plan = { ...full, result: inboxResult(full.result) };
        const was = lackOf(plan.result);
        const targets = (r: Refresh["result"]) =>
          Math.round(r.status.reduce((n, s) => n + s.targetDeficit, 0));
        for (const { option, after } of taken) {
          const real = resultOf(after, now);
          if (plan.result.feasible) {
            const gained = targets(plan.result) - targets(real);
            expect([option.id, gained > 0]).toEqual([option.id, true]);
            if (option.kind === "minimum-only") expect(stillShort(plan, real)).toEqual([]);
            continue;
          }
          const is = lackOf(real);
          const ids = [...new Set([...was.keys(), ...is.keys()])];
          const gain = ids.map((id) => (was.get(id) ?? 0) - (is.get(id) ?? 0));
          expect([option.id, Math.min(...gain) >= 0, Math.max(...gain) > 0]).toEqual([
            option.id,
            true,
            true,
          ]);
          const routine = option.kind === "drop" && taskIn(data, option.taskId)?.kind === "habit";
          if (!routine || taskIn(data, option.taskId)?.study) continue;
          drops += 1;
          expect(real.feasible).toBe(true);
          expect(lacking(real)).toEqual([]);
        }
      }),
      { numRuns: 60 },
    );
    expect(drops).toBeGreaterThan(0);
  }, 180_000);

  /** Of what lacked hours beyond its minimum, what still does: settling for the minimum ends it. */
  const stillShort = (was: Refresh, is: Refresh["result"]) => {
    const settles = new Set(
      was.input.tasks.filter((t) => t.minRemainingMinutes > 0).map((t) => t.id),
    );
    const cut = was.result.status.filter(
      (x) => x.minDeficit === 0 && x.targetDeficit > 0 && settles.has(x.taskId),
    );
    const ids = new Set(cut.map((x) => x.taskId));
    return is.status.filter((x) => ids.has(x.taskId) && x.targetDeficit > 0).map((x) => x.taskId);
  };

  const full = (now: number): AppEvent[] =>
    [0, 1].map((n) => {
      const start = endOfDay(TZ, now) + n * DAY + 9 * HOUR;
      const what = { id: `lleno${n}`, title: "Jornada", busy: true, source: "demo" as const };
      return { ...what, start, end: start + 9 * HOUR };
    });

  // PRs: #120, #298, #343
  it("lo que ya se eligió no se vuelve a ofrecer, ni lo que lo contradice, y al deshacerlo sí", () => {
    let again = 0;
    const own = ["lower-minimum", "minimum-viable", "drop"];
    const ways = ["use-free-time", "minimum-only"];
    fc.assert(
      fc.property(situation, fc.nat(20), (x, n) => {
        const { now, data, taken, asked } = worked(x);
        const share = n % 2 ? taken.find((t) => t.option.kind === "proportional") : undefined;
        const one = share ?? at(taken, n);
        if (!one) return;
        const { option, after } = one;
        // Two full days more in the calendar: it falls short again, and there is something to offer.
        const tighter = refreshed({ ...after, events: [...after.events, ...full(now)] }, now);
        const offers = (d: AppData) => {
          const r = settledPlan(d, now);
          return decisions(r.input, r.result, { data: d, now }).options.map((o) => o.id);
        };
        // What it cut can be cut again when it falls short once more.
        const deeper = option.taskId !== undefined && option.kind !== "drop";
        const lower = option.kind === "lower-minimum";
        const offered = offers(after).filter((id) => !lower || id !== option.id);
        const later = offers(tighter).filter((id) => !deeper || id !== option.id);
        const next = [...offered, ...later];
        const same = [option.id];
        const mine = own.includes(option.kind)
          ? own.filter((k) => k !== option.kind).map((k) => `${k}:${option.taskId}`)
          : [];
        const against = ways.includes(option.kind) ? ways : [];
        const out = [...same, ...mine, ...against];
        expect([option.id, next.filter((id) => out.includes(id))]).toEqual([option.id, []]);
        again += 1;
        // Known gap: a silo taken out with its block in progress does not get that block back.
        if (touchesPast(data, after, now)) return;
        const back = act(after, { type: "undoPlan" }, now);
        expect(offers(back).sort()).toEqual(asked.options.map((o) => o.id).sort());
      }),
      { numRuns: 25 },
    );
    expect(again).toBeGreaterThan(5);
  }, 180_000);

  // PRs: #131, #298
  it("una opción cambia solo lo que dice, en minutos enteros, nunca a cero ni más de lo que había", () => {
    const FIELDS = new Map([
      ["use-free-time", []],
      ["move-event", []],
      ["start-earlier", ["startAfter"]],
      ["lower-minimum", ["minMinutes"]],
      ["proportional", ["minMinutes"]],
      ["minimum-only", ["estimateMinutes"]],
      ["minimum-viable", ["minMinutes", "estimateMinutes"]],
      ["prioritize", ["units"]],
      ["drop", ["status", "skipUntil"]],
    ]);
    let cuts = 0;
    fc.assert(
      fc.property(situation, (x) => {
        const { data, taken } = worked(x);
        for (const { option, after } of taken) {
          const allowed = new Set(FIELDS.get(option.kind) ?? []);
          for (const old of data.tasks) {
            const now = taskIn(after, old.id);
            expect(now).toBeDefined();
            if (!now) continue;
            const changed = changedIn(old, now);
            if (option.taskId && option.taskId !== old.id) expect(changed).toEqual([]);
            expect([option.id, changed.filter((f) => !allowed.has(f))]).toEqual([option.id, []]);
            if (!changed.includes("minMinutes") && !changed.includes("estimateMinutes")) continue;
            cuts += 1;
            for (const f of ["minMinutes", "estimateMinutes"] as const) figure(old, now, f);
          }
        }
      }),
      RUNS,
    );
    expect(cuts).toBeGreaterThan(6);
  }, 180_000);

  const changedIn = (a: AppTask, b: AppTask) => {
    const [x, y] = [new Map(Object.entries(a)), new Map(Object.entries(b))];
    return [...new Set([...x.keys(), ...y.keys()])].filter(
      (f) => JSON.stringify(x.get(f)) !== JSON.stringify(y.get(f)),
    );
  };
  function figure(old: AppTask, now: AppTask, f: "minMinutes" | "estimateMinutes") {
    const [was, is] = [f === "minMinutes" ? old.minMinutes : old.estimateMinutes, now[f]];
    if (was === is) return;
    expect(Number.isInteger(is)).toBe(true);
    expect(is).toBeGreaterThan(0);
    expect(is).toBeLessThan(was);
  }

  // PRs: #131, #276, #332
  it("el mínimo que nombra una opción es el que después muestran la ficha y el plan", () => {
    let named = 0;
    fc.assert(
      fc.property(situation, (x) => {
        const { now, taken } = worked(x);
        for (const { option, after } of taken) {
          if (option.kind !== "lower-minimum" && option.kind !== "minimum-viable") continue;
          const task = taskIn(after, option.taskId);
          if (!task) continue;
          named += 1;
          const total = taskTotal(task);
          const kept = total > 0 ? Math.min(total, task.minMinutes) : task.minMinutes;
          expect(option.label).toMatch(new RegExp(`[ (]${hours(kept)}\\)?$`));
          const cut = option.input.tasks.find((t) => t.id === task.id)?.minRemainingMinutes ?? 0;
          const asks = toEngineTasks(after, now).find((t) => t.id === task.id);
          expect(asks?.minRemainingMinutes ?? 0).toBeLessThanOrEqual(Math.max(1, Math.round(cut)));
        }
      }),
      { numRuns: 60 },
    );
    expect(named).toBeGreaterThan(6);
  }, 180_000);

  // PRs: #298, #302
  it("de lo que se dice que no entra, ninguna opción ofrecida lo deja entrar, y solo se dice de lo que no entraría ni solo", () => {
    let none = 0;
    fc.assert(
      fc.property(situation, (x) => {
        const { now, plan, asked, taken } = worked(x);
        for (const id of asked.noFits) {
          none += 1;
          const alone = plan.input.tasks.filter((t) => t.id === id);
          const frozen = plan.input.frozen?.filter((b) => b.taskId === id);
          expect(lacking(schedule({ ...plan.input, tasks: alone, frozen }))).toEqual([id]);
          for (const { option, after } of taken) {
            const real = resultOf(after, now).status.find((s) => s.taskId === id);
            const fits = option.taskId !== id || option.kind !== "drop";
            if (fits && real) expect([option.id, real.minDeficit > 0]).toEqual([option.id, true]);
          }
        }
      }),
      { numRuns: 60 },
    );
    expect(none).toBeGreaterThan(1);
  }, 180_000);

  // PRs: #276
  it("el plan no llega solo cuando a algo le falta para su mínimo, también de la semana próxima", () => {
    let next = 0;
    fc.assert(
      fc.property(fc.oneof(tight, accounts), ({ now, data }) => {
        const { result } = settledPlan(data, now);
        expect(result.feasible).toBe(lacking(result).length === 0);
        if (result.feasible !== inboxResult(result).feasible) next += 1;
      }),
      { numRuns: 200 },
    );
    expect(next).toBeGreaterThan(0);
  }, 180_000);

  // PRs: #111
  it("ninguna decisión saca una rutina para siempre: la semana siguiente vuelve", () => {
    let routines = 0;
    fc.assert(
      fc.property(situation, (x) => {
        const { now, data, taken } = worked(x);
        const habits = data.tasks.filter((t) => t.kind === "habit" && t.status === "active");
        for (const { after } of taken) {
          for (const h of habits) {
            const task = taskIn(after, h.id);
            routines += 1;
            expect(task?.status).toBe("active");
            expect(task?.skipUntil ?? 0).toBeLessThanOrEqual(endOfWeek(TZ, now));
          }
        }
      }),
      RUNS,
    );
    expect(routines).toBeGreaterThan(6);
  }, 180_000);

  // PRs: #35
  it("no queda ninguna decisión cuyos silos ya no están", () => {
    let emptied = 0;
    fc.assert(
      fc.property(situation, fc.nat(20), fc.boolean(), (x, n, whole) => {
        const { now, taken } = worked(x);
        const one = at(taken, n);
        const before = one?.after.applied?.at(-1)?.before ?? [];
        if (!one || before.length === 0) return;
        emptied += 1;
        const activities = [...new Set(before.map((t) => t.activityId))];
        const d = whole
          ? activities.reduce(
              (x, activityId) => act(x, { type: "deleteActivity", activityId }, now),
              one.after,
            )
          : before.reduce(
              (x, t) => act(x, { type: "recurrence", taskId: t.id, change: "deleteAll" }, now),
              one.after,
            );
        expect(d.applied ?? []).toEqual([]);
      }),
      { numRuns: 25 },
    );
    expect(emptied).toBeGreaterThan(3);
  }, 180_000);

  /** Three materias due soon, each with its own: more than the two a day the plan mixes. */
  const mixed = tight.map((s) => {
    const base = s.data.tasks.find((t) => t.kind === "deliverable");
    const tasks = ["mat", "his", "geo", "mat"].flatMap((activityId, i) =>
      base
        ? [
            {
              ...base,
              id: `m${i}`,
              activityId,
              units: [],
              exam: undefined,
              startAfter: undefined,
              estimateMinutes: 60 + 60 * i,
              minMinutes: 60,
            },
          ]
        : [],
    );
    return { now: s.now, data: refreshed({ ...s.data, tasks, plan: [] }, s.now) };
  });

  // PRs: #308
  it("la sugerencia de mezclar materias mejora de verdad el plan, y al aceptarla no se vuelve a hacer", () => {
    let suggested = 0;
    fc.assert(
      fc.property(mixed, ({ now, data }) => {
        const plan = settledPlan(data, now);
        const asked = decisions(plan.input, plan.result, { data, now });
        if (asked.recommendations.length === 0) return;
        suggested += 1;
        const d = act(data, { type: "relaxContext", until: endOfDay(TZ, now) }, now);
        const r = settledPlan(d, now);
        expect(decisions(r.input, r.result, { data: d, now }).recommendations).toEqual([]);
        // What fits nowhere stays short either way: it is no gain.
        const lack = (x: Refresh["result"]) =>
          x.status
            .filter((s) => !asked.impossible.includes(s.taskId))
            .reduce((n, s) => n + s.targetDeficit, 0);
        const soft = (x: Refresh["result"]) =>
          minutesOf(x.blocks.filter((b) => b.soft && !b.frozen));
        const [a, b] = [plan.result, refreshPlan(d, now).result];
        const reaches = !a.feasible && b.feasible;
        expect(reaches || lack(b) < lack(a) || soft(b) < soft(a)).toBe(true);
      }),
      { numRuns: 49 },
    );
    expect(suggested).toBeGreaterThan(0);
  }, 180_000);
});

// --- The cards of the Bandeja ---------------------------------------------------------------------

/** An account with something of every kind to ask: pins under an event, an event to move, a clash. */
const inbox = fc
  .record({
    s: fc.oneof(accounts, tight),
    n: fc.nat(99),
    gone: fc.boolean(),
    clash: fc.boolean(),
    behind: fc.boolean(),
  })
  .map(({ s, n, gone, clash, behind }) => {
    const { now } = s;
    const start = endOfDay(TZ, now) + 15 * HOUR;
    const flexible = { id: "flex", title: "Peluquería", start, end: start + HOUR, busy: true };
    const events: AppEvent[] = [...s.data.events, { ...flexible, flexible: true, source: "demo" }];
    let d = refreshed({ ...s.data, events }, now);
    const later = { start: start + 3 * HOUR, end: start + 4 * HOUR };
    d = act(d, { type: "moveEvent", eventId: "flex", ...later }, now);
    const blockIds = d.plan.filter((b) => b.start > now + DAY).map((b) => b.id);
    d = act(d, { type: "pinAll", blockIds: blockIds.slice(0, 3) }, now);
    const pin = at(d.pins ?? [], n);
    const over = { id: "encima", title: "Médico", start: pin?.start ?? 0, end: pin?.end ?? 0 };
    const more: AppEvent[] = pin ? [{ ...over, busy: true, source: "demo" }] : [];
    const left = d.events.filter((e) => !gone || e.id !== "flex");
    d = { ...d, events: [...left, ...more] };
    d = clash ? withClash(d, now, "choque") : refreshed(d, now);
    // Between a change and the next replan, the cards still count the plan the week shows.
    const lost = d.plan.find(
      (b) => b.taskId.startsWith("h") && b.start > now && b.start < endOfWeek(TZ, now),
    );
    return { now, data: behind ? { ...d, plan: d.plan.filter((b) => b !== lost) } : d };
  });

describe("las tarjetas de la Bandeja", () => {
  // PRs: #59, #120, #242, #300, #302, #308, #312
  it("hay una tarjeta por cada cosa que pregunta, y una sola para «No llegás a todo»", () => {
    const totals = { pins: 0, moved: 0, short: 0, choose: 0, answers: 0 };
    fc.assert(
      fc.property(inbox, ({ now, data }) => {
        const rows = inboxRows(data, now);
        const count = (detail: string) => rows.filter((x) => x.detail.startsWith(detail)).length;
        const events = data.events.filter((e) => e.busy && !e.allDay);
        // Only an event still in the calendar can be moved there.
        const moved = (data.movedEvents ?? []).filter((m) =>
          data.events.some((e) => e.id === m.eventId),
        ).length;
        expect(count("Para mover en tu calendario")).toBe(moved);
        const pins = (data.pins ?? []).filter(
          (p) => p.end > now && events.some((e) => e.id !== "flex" && overlaps(e, p)),
        ).length;
        expect(count("Fijado que choca")).toBe(pins);
        const answered = new Set(answers(data).map((a) => a.split("|").at(0)));
        const over = data.plan.filter((b) => b.end <= now && !answered.has(b.id)).length;
        expect(count("¿Cómo te fue?")).toBe(over);
        const short = shortRoutines(data, now);
        expect(count("Rutina que no entra")).toBe(short);
        const r = refreshPlan(data, now);
        const options = decisions(r.input, r.result, { data, now }).options.length;
        expect(count("Elegí cómo acomodarlo")).toBe(options > 0 ? 1 : 0);
        expect(count("Cambios para hoy")).toBe(data.proposals.length);
        totals.pins += pins;
        totals.moved += moved;
        totals.answers += over;
        totals.short += short;
        totals.choose += options > 1 ? 1 : 0;
      }),
      { numRuns: 37 },
    );
    expect(Math.min(...Object.values(totals))).toBeGreaterThan(0);
  }, 180_000);

  /** The routines with fewer blocks in the week (none missed here) than the sessions it asks. */
  function shortRoutines(d: AppData, now: number): number {
    const end = endOfWeek(TZ, now);
    return d.tasks.filter((t) => {
      const asks = routineWeek(d, now, d.plan, t)?.wanted;
      const have = d.plan.filter(
        (b) => b.taskId === t.id && b.start < end && b.start >= end - 7 * DAY,
      );
      return asks !== undefined && have.length < asks;
    }).length;
  }

  // PRs: #366
  it("si una rutina nueva le saca tiempo a una entrega que queda corta, hay una tarjeta que lo dice", () => {
    let told = 0;
    let quiet = 0;
    fc.assert(
      fc.property(tight, fc.integer({ min: 2, max: 7 }), ({ now, data }, sessionsPerWeek) => {
        const yoga = { type: "saveRoutine" as const, name: "Yoga", sessionMinutes: 90 };
        const d = act(data, { ...yoga, sessionsPerWeek }, now);
        const fresh = d.tasks.filter(
          (t) => t.kind === "habit" && !t.study && (t.createdAt ?? 0) > now - 7 * DAY,
        );
        const without = { ...d, tasks: d.tasks.filter((t) => !fresh.includes(t)) };
        const [was, is] = [refreshPlan(without, now).result, refreshPlan(d, now).result];
        const ahead = (r: Refresh["result"], id: string) =>
          minutesOf(r.blocks.filter((b) => b.taskId === id && b.end > now));
        const lost = d.tasks.filter((t) => {
          const lacks = is.status.find((x) => x.taskId === t.id)?.targetDeficit ?? 0;
          return t.kind === "deliverable" && lacks > 0 && ahead(was, t.id) - ahead(is, t.id) >= 15;
        });
        const rows = inboxRows(d, now).filter(
          (x) => x.detail === "Una rutina nueva le saca tiempo",
        );
        expect(rows.map((x) => x.title).sort()).toEqual(lost.map((t) => t.title).sort());
        if (lost.length > 0) told += 1;
        else quiet += 1;
      }),
      { numRuns: 33 },
    );
    expect(Math.min(told, quiet)).toBeGreaterThan(0);
  }, 180_000);

  // PRs: #351, #366
  it("«Entran N de M» de un silo de la semana cuenta los bloques que tiene el plan, y solo cuando no alcanzan", () => {
    let short = 0;
    fc.assert(
      fc.property(tight, ({ now, data }) => {
        const { result } = refreshPlan(data, now);
        const end = endOfWeek(TZ, now);
        for (const p of progress(data, now)) {
          const fit = siloWeekFit(data, now, p, result);
          const mine = data.plan.filter(
            (b) => b.taskId === p.task.id && b.end > now && b.start < end,
          );
          const lacks = result.status.find((x) => x.taskId === p.task.id)?.targetDeficit ?? 0;
          const ours = p.task.study || (p.task.kind === "deliverable" && p.deadline < end);
          const says = !!ours && lacks > 0 && minutesOf(mine) < p.remainingMinutes;
          expect([p.task.id, !!fit]).toEqual([p.task.id, says]);
          if (!fit) continue;
          short += 1;
          expect(fit.placed).toBe(minutesOf(mine));
          expect(fit.placed).toBeLessThan(fit.of);
          expect(fit.of).toBeLessThanOrEqual(p.remainingMinutes);
        }
      }),
      { numRuns: 33 },
    );
    expect(short).toBeGreaterThan(1);
  }, 180_000);
});
