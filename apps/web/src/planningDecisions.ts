import {
  ceilStep,
  floorStep,
  infeasibilityOptions,
  joinList,
  localParts,
  MINUTE,
  type PlanOption,
  type Recommendation,
  recommendations,
  type ScheduleInput,
  type ScheduleResult,
  type StartAfter,
  selfShort,
  type Task,
  targetOptions,
} from "./engine.js";
import { hours } from "./format.js";
import { type AppData, type AppTask, taskTotal, undoable } from "./model.js";
import { editedMinimum, improves } from "./need.js";
import { type PlanResult, type Refresh, refreshPlan } from "./planning.js";
import { minimumDone } from "./planningProgress.js";
import { inboxResult } from "./planningShortfall.js";
import { doneMinutes, endOfDay, endOfWeek } from "./planningUnits.js";

export interface Decisions {
  /** The options that help; each one's plan is worked out when this is first read. */
  readonly options: PlanOption[];
  /** Whether any option helps: stops at the first one, so counting the Bandeja is cheap. */
  readonly hasOptions: boolean;
  recommendations: Recommendation[];
  /** Tasks whose minimum does not fit even alone: the cause no cut elsewhere fixes. */
  impossible: string[];
  /** Of those, the ones no offered option fits: the Bandeja names only these as the cause. */
  readonly noFits: string[];
  /** Deliveries a routine made in the last week left short of what they had (SPEC §18 punto 26). */
  readonly displaced: Displaced[];
}

/** A delivery whose planned time a new routine took: what it had, what it has, and why. */
export interface Displaced {
  taskId: string;
  title: string;
  /** Minutes planned without the new routines, and with them. */
  was: number;
  planned: number;
  /** With them it does not even reach its minimum. */
  belowMinimum: boolean;
  routines: string[];
}

/** A routine counts as new for this long after it is made. */
export const NEW_ROUTINE_MS = 7 * 24 * 60 * MINUTE;

/** Gaps smaller than this are the planner's rounding, not time taken (a grid slot). */
const DISPLACED_MIN = 15;

/**
 * Deliveries a routine made in the last week took time from: the plan with those routines
 * against the plan without them. Only deliveries still short of their target are named (one
 * that has all it needs lost nothing that matters). A routine moves the rest of the week
 * without a word, so the Bandeja says it, as it does for what does not fit.
 */
export function displacedByRoutines(
  data: AppData,
  now: number,
  result: ScheduleResult,
): Displaced[] {
  const fresh = data.tasks.filter(
    (t) =>
      t.kind === "habit" &&
      !t.study &&
      t.status === "active" &&
      t.createdAt !== undefined &&
      t.createdAt > now - NEW_ROUTINE_MS &&
      data.activities.find((a) => a.id === t.activityId)?.kind === "rutina",
  );
  if (fresh.length === 0) return [];
  const without = refreshPlan(
    { ...data, tasks: data.tasks.filter((t) => !fresh.includes(t)) },
    now,
  ).result;
  const minutesOf = (r: ScheduleResult, id: string) =>
    r.blocks
      .filter((b) => b.taskId === id && b.end > now)
      .reduce((sum, b) => sum + (b.end - b.start) / MINUTE, 0);
  return result.status.flatMap((s) => {
    const task = data.tasks.find((t) => t.id === s.taskId);
    if (!task || task.kind === "habit" || s.targetDeficit <= 0) return [];
    const was = Math.round(minutesOf(without, s.taskId));
    const planned = Math.round(minutesOf(result, s.taskId));
    if (was - planned < DISPLACED_MIN) return [];
    return [
      {
        taskId: s.taskId,
        title: task.title,
        was,
        planned,
        belowMinimum: s.minDeficit > 0,
        routines: fresh.map((t) => t.title),
      },
    ];
  });
}

/**
 * The plan from `now` as the next refresh will find it. A first pass places blocks for the
 * rest of today that the next one holds frozen, and the engine tallies held blocks apart
 * from placed ones (tie-breaks, capacity), so the days after can come out different. Planning
 * again from those blocks until nothing new lands today makes the plan a fixed point:
 * the same data at the same `now` always gives the same plan (SPEC §5.7, «Estabilidad»).
 * Each pass only ever adds to what is held, so it stops after a few.
 */
export function settledPlan(data: AppData, now: number): Refresh {
  let r = refreshPlan(data, now);
  for (let pass = 0; pass < MAX_SETTLE && !r.proposal; pass++) {
    const held = new Set(data.plan.map((b) => b.id));
    const today = endOfDay(data.settings.timezone, now);
    const fresh = r.plan.some((b) => b.end > now && b.start < today && !held.has(b.id));
    if (!fresh) break;
    data = { ...data, plan: r.plan };
    r = refreshPlan(data, now);
  }
  return r;
}

const MAX_SETTLE = 4;

/**
 * What choosing an option really gives: its changes applied to the user's data and the
 * plan worked out again, as the app does (routines of next week placed first, a routine
 * that fell behind not reported as missing). The engine's own preview knows neither, so a
 * card could promise «todavía faltaría tiempo» for a plan that fits, or the other way
 * round. A minimum named in a label is the one the screens then show, in their format.
 */
function simulated(
  from: { data: AppData; now: number },
  input: ScheduleInput,
  option: PlanOption,
): PlanOption {
  const after = applyOption(from.data, input, option, from.now);
  // The minimum the task keeps: the one the ficha, the form and «Repartir tiempo» show.
  const keptTask = after.tasks.find((t) => t.id === option.taskId);
  const kept = keptTask && editedMinimum(keptTask);
  const named =
    kept !== undefined && (option.kind === "lower-minimum" || option.kind === "minimum-viable")
      ? option.label.replace(/\(([^()]*)\)$| a (\d\S*)$/, (all: string) =>
          all.startsWith(" a ") ? ` a ${hours(kept)}` : `(${hours(kept)})`,
        )
      : option.label;
  // Planning again is what costs: only done when the card is drawn (or the option is
  // checked), not to count what waits in the Bandeja.
  let real: ScheduleResult | undefined;
  return {
    ...option,
    label: named,
    get result() {
      real ??= inboxResult(settledPlan(after, from.now).result);
      return real;
    },
  };
}

/** What a plan lacks of all it was asked. */
const lackOf = (r: ScheduleResult) => r.status.reduce((sum, s) => sum + s.targetDeficit, 0);

/**
 * With every minimum met, «Usar tiempo libre» promises more of the targets: with no free
 * time that helps, it would change nothing and is not offered.
 * «Quedarme con el mínimo» promises the targets are covered. When the cut cannot be made
 * in the tasks (with parts, what is left is measured by them, so a lower estimate changes
 * nothing), choosing it would only say «Listo» and leave the plan as it was: it is not
 * offered. Checked by the plan it really gives.
 */
function keepsItsPromise(
  input: ScheduleInput,
  result: ScheduleResult,
  option: PlanOption,
): boolean {
  if (option.kind === "use-free-time")
    return !result.feasible || lackOf(option.result) < lackOf(result);
  if (option.kind !== "minimum-only") return true;
  // Tasks with no minimum are not cut (cutting them to 0 is «No hacer»).
  const cuttable = new Set(input.tasks.filter((t) => t.minRemainingMinutes > 0).map((t) => t.id));
  const short = new Set(
    result.status
      .filter((s) => s.minDeficit === 0 && s.targetDeficit > 0 && cuttable.has(s.taskId))
      .map((s) => s.taskId),
  );
  return !option.result.status.some((s) => short.has(s.taskId) && s.targetDeficit > 0);
}

/** Ids of the options chosen that still stand (not undone, not archived). */
function takenOptions(data: AppData, now: number): Set<string> {
  const taken = new Set<string>();
  for (const d of data.applied ?? []) {
    if (d.at <= now - DECISIONS_SHOWN_MS) continue;
    const id = d.id.split("@").at(0) ?? "";
    // Free time never had tasks: it stands while the week it lent is not over.
    const stands =
      d.before.length === 0
        ? id === "use-free-time" && (data.freeTimeUntil ?? 0) > now
        : undoable(data, d).length > 0;
    if (stands) taken.add(id);
  }
  return taken;
}

/**
 * Whether an option contradicts a decision that still stands: free time and «quedarme con
 * el mínimo» are two ways out of the same shortfall (and not offered twice), and a lower
 * minimum, a smaller version and «No hacer» are three for the same task.
 */
function opposed(option: PlanOption, taken: ReadonlySet<string>): boolean {
  // «Un poco de todo» taken stands until undone: it is not offered again (§5.6).
  if (option.kind === "proportional") return taken.has(option.id);
  if (option.kind === "use-free-time" || option.kind === "minimum-only") {
    const other = option.kind === "use-free-time" ? "minimum-only" : "use-free-time";
    return taken.has(option.id) || taken.has(other);
  }
  if (!option.taskId) return false;
  const own = ["lower-minimum", "minimum-viable", "drop"];
  return own.some((k) => k !== option.kind && taken.has(`${k}:${option.taskId}`));
}

/**
 * «Mezclá más materias por hoy»: what the button really does (the plan worked out again
 * as the app does, with the rule relaxed until tonight) against the plan now. The minutes
 * are what that plan gains, without the tasks that fit nowhere anyway (they stay short
 * either way and would inflate it); once it is applied there is nothing left to suggest.
 */
function relaxRecommendations(
  from: { data: AppData; now: number },
  result: ScheduleResult,
  impossible: readonly string[],
): Recommendation[] {
  const { data, now } = from;
  if ((data.relaxContextUntil ?? 0) > now) return [];
  const until = endOfDay(data.settings.timezone, now);
  const relaxedData = { ...data, relaxContextUntil: until };
  const { input, result: planned } = refreshPlan(relaxedData, now);
  const relaxed = inboxResult(planned);
  const free = (r: ScheduleResult) =>
    r.blocks
      .filter((b) => b.soft && !b.frozen)
      .reduce((sum, b) => sum + (b.end - b.start) / MINUTE, 0);
  const lack = (r: ScheduleResult) =>
    r.status
      .filter((s) => !impossible.includes(s.taskId))
      .reduce((sum, s) => sum + s.targetDeficit, 0);
  const savedFree = Math.round(free(result) - free(relaxed));
  const savedDeficit = Math.round(lack(result) - lack(relaxed));
  const fixes = !result.feasible && relaxed.feasible;
  const reasons = [
    ...(fixes ? ["llegás a todos los mínimos"] : []),
    ...(savedFree > 0 ? [`te ahorrás ${hours(savedFree)} de tiempo libre`] : []),
    ...(savedDeficit > 0 ? [`cubrís ${hours(savedDeficit)} más`] : []),
  ];
  if (reasons.length === 0) return [];
  return [
    {
      id: "relax-context",
      message: `Si mezclás más materias por día, ${joinList(reasons)}.`,
      input,
      result: relaxed,
    },
  ];
}

export function decisions(
  input: ScheduleInput,
  planned: PlanResult,
  /** With the user's data, the options are checked to do what they say. */
  from?: { data: AppData; now: number },
): Decisions {
  const result = inboxResult(planned);
  const impossible = result.feasible ? [] : selfShort(input, result);
  const offered = result.feasible
    ? targetOptions(input, result)
    : infeasibilityOptions(input, result, impossible);
  if (!from) {
    return {
      options: offered,
      hasOptions: offered.length > 0,
      recommendations: recommendations(input, result),
      impossible,
      noFits: impossible,
      displaced: [],
    };
  }
  // Each is the plan it really gives: one that reaches no minimum the plan did not is no way
  // out. That plan is only worked out when asked: to know whether there is any option it
  // stops at the first that helps, and the list is filtered when the Bandeja draws it.
  const taken = takenOptions(from.data, from.now);
  const tried = offered.filter((o) => !opposed(o, taken)).map((o) => simulated(from, input, o));
  const helps = (o: PlanOption) =>
    keepsItsPromise(input, result, o) &&
    (result.feasible ||
      (improves(result, o.result) && cutsItsOwn(impossible, o) && solvesWithoutRoutine(input, o)));
  let kept: PlanOption[] | undefined;
  let suggested: Recommendation[] | undefined;
  let moved: Displaced[] | undefined;
  return {
    get displaced() {
      moved ??= displacedByRoutines(from.data, from.now, result);
      return moved;
    },
    get options() {
      kept ??= tried.filter(helps);
      return kept;
    },
    get hasOptions() {
      return kept ? kept.length > 0 : tried.some(helps);
    },
    get recommendations() {
      suggested ??= relaxRecommendations(from, result, impossible);
      return suggested;
    },
    impossible,
    get noFits() {
      const offered = this.options;
      return impossible.filter((id) => !offered.some((o) => reaches(o, id)));
    },
  };
}

/**
 * «No hacer» a routine is never the half way out: a routine behind is not counted as missing
 * (`forgiving`), so dropping it only frees some time for the others. It is offered when that
 * is enough for the plan to reach every minimum, not when the card would still say «faltaría».
 */
function solvesWithoutRoutine(input: ScheduleInput, option: PlanOption): boolean {
  if (option.kind !== "drop") return true;
  const task = input.tasks.find((t) => t.id === option.taskId);
  return !task?.forgiving || option.result.feasible;
}

/** Whether the plan an option gives meets the minimum of a task (it is not short in it). */
function reaches(option: PlanOption, taskId: string): boolean {
  if (option.kind === "drop") return false;
  const s = option.result.status.find((x) => x.taskId === taskId);
  return s !== undefined && s.minDeficit === 0;
}

/**
 * An option about a task that fits nowhere (a smaller version, an earlier start) is only
 * a way out if the task then fits: otherwise its card would promise «llegás a todo menos»
 * that very task. Same for the rest: what only leaves a task short is no way out.
 */
function cutsItsOwn(impossible: readonly string[], option: PlanOption): boolean {
  if (
    option.kind === "drop" ||
    option.kind === "start-earlier" ||
    !option.taskId ||
    !impossible.includes(option.taskId)
  )
    return true;
  return reaches(option, option.taskId);
}

/** Whether an option reaches every minimum but those of tasks that fit nowhere anyway. */
export function onlyImpossibleLeft(option: PlanOption, impossible: readonly string[]): boolean {
  const short = option.result.status.filter((s) => s.minDeficit > 0);
  return short.length > 0 && short.every((s) => impossible.includes(s.taskId));
}

/** The «puedo empezar» an earlier start becomes: a date, or right away. */
export function startAfterAt(tz: string, at: number | undefined, now: number): StartAfter {
  if (at === undefined || at <= now) return { now: true };
  // The engine offers starts of local days, so this is the day it tested.
  return { date: localParts(tz, at).date };
}

/** Decisions shown in the inbox this long; older ones are archived (kept, not listed). */
export const DECISIONS_SHOWN_MS = 7 * 86_400_000;

/**
 * Routines an older decision dropped for good come back: a decision about a routine
 * holds for the week it was made in. One made this week becomes a skip until the week
 * ends; one from an earlier week just comes back. A routine the user ended themself
 * (`endedAt`) is left alone. Same data back when nothing changes.
 */
export function routinesBack(data: AppData, now: number): AppData {
  const tz = data.settings.timezone;
  const until = new Map<string, number>();
  for (const d of data.applied ?? []) {
    for (const id of d.dropped ?? []) {
      // The latest decision about it is the one that counts.
      until.set(id, Math.max(until.get(id) ?? 0, endOfWeek(tz, d.at)));
    }
  }
  if (until.size === 0) return data;
  let changed = false;
  const tasks = data.tasks.map((t) => {
    const end = until.get(t.id);
    if (end === undefined || t.kind !== "habit" || t.status !== "dropped" || t.endedAt) return t;
    changed = true;
    return { ...t, status: "active" as const, ...(end > now ? { skipUntil: end } : {}) };
  });
  if (!changed) return data;
  // Those records are settled: they no longer say the routine is dropped.
  const applied = data.applied?.map((d) => {
    const back = d.dropped?.filter((id) => {
      const t = tasks.find((x) => x.id === id);
      return t?.kind === "habit" && until.has(id);
    });
    if (!back?.length) return d;
    const rest = d.dropped?.filter((id) => !back.includes(id)) ?? [];
    const after = d.after && { ...d.after };
    for (const id of back) if (after?.[id] === "dropped") after[id] = "active";
    return {
      ...d,
      ...(after ? { after } : {}),
      dropped: rest.length ? rest : undefined,
      skipUntil: {
        ...d.skipUntil,
        ...Object.fromEntries(back.map((id) => [id, endOfWeek(tz, d.at)])),
      },
    };
  });
  return { ...data, tasks, applied };
}

/** Turns an engine option back into changes to the user's tasks. */
export function applyOption(
  data: AppData,
  input: ScheduleInput,
  option: PlanOption,
  now: number,
): AppData {
  if (option.kind === "use-free-time")
    return { ...data, freeTimeUntil: endOfWeek(data.settings.timezone, now) };
  if (option.kind === "move-event" && option.eventId && option.moveTo) {
    const event = data.events.find((e) => e.id === option.eventId);
    if (!event) return data;
    // Planned at the new time until the calendar shows it moved (or the user undoes it).
    const move = { eventId: event.id, from: event.start, ...option.moveTo };
    return {
      ...data,
      movedEvents: [...(data.movedEvents ?? []).filter((m) => m.eventId !== event.id), move],
    };
  }
  const before = new Map(input.tasks.map((t) => [t.id, t]));
  const after = new Map(option.input.tasks.map((t) => [t.id, t]));
  const tasks = data.tasks.map((task) => {
    const old = before.get(task.id);
    if (!old) return task;
    const next = after.get(task.id);
    // A routine is left out for this week only: next week the plan places it again.
    if (!next && task.kind === "habit")
      return { ...task, skipUntil: endOfWeek(data.settings.timezone, now) };
    if (!next) return { ...task, status: "dropped" as const };
    const out = new Set(option.kind === "prioritize" ? (option.unitIds ?? []) : []);
    return {
      ...task,
      ...(option.kind === "start-earlier" && option.taskId === task.id
        ? { startAfter: startAfterAt(data.settings.timezone, option.startAt, now) }
        : {}),
      ...minutesAfter(data, task, old, next, option.kind),
      units: out.size
        ? task.units.map((u) => (out.has(u.id) ? { ...u, skipped: true } : u))
        : task.units,
    };
  });
  return { ...data, tasks };
}

/**
 * The figures a kind of option changes, in whole study minutes (the engine cuts block
 * time): a lower minimum or a share of the minimums change only `minMinutes`;
 * «quedarme con el mínimo» only the estimate; a smaller version both. Never 0 (that is «No hacer»),
 * never above what the task had, and what the option does not name is left as it is.
 */
function minutesAfter(
  data: AppData,
  task: AppTask,
  old: Task,
  next: Task,
  kind: PlanOption["kind"],
): Partial<Pick<AppTask, "minMinutes" | "estimateMinutes">> {
  if (kind === "minimum-only") return estimateAfter(task, old, next);
  if (kind !== "lower-minimum" && kind !== "minimum-viable" && kind !== "proportional") return {};
  if (next.minRemainingMinutes >= old.minRemainingMinutes) return {};
  return {
    minMinutes: minimumAfter(data, task, next),
    ...(kind === "minimum-viable" ? estimateAfter(task, old, next) : {}),
  };
}

/**
 * The estimate goes down by the study time the option takes off what is left (what is
 * left is measured from it, with parts capped by it): «quedarme con el mínimo», and a
 * smaller version, which is the whole delivery then.
 */
function estimateAfter(task: AppTask, old: Task, next: Task) {
  const cut = Math.round(old.remainingMinutes - next.remainingMinutes);
  // Quarter hours (as the sliders): the hours up, never above what the task had.
  // From the total (with parts, their sum: the estimate is not hours any part holds).
  const total = Math.round(taskTotal(task));
  const left = Math.max(1, total - cut);
  return cut > 0 ? { estimateMinutes: Math.min(total, ceilStep(left)) } : {};
}

/** The stored minimum that leaves what the option previewed (what was done counts in it). */
function minimumAfter(data: AppData, task: AppTask, next: Task): number {
  const done = task.kind === "habit" ? 0 : Math.ceil(minimumDone(task, doneMinutes(data, task.id)));
  // Quarter hours (as the sliders): the minimum down.
  const exact = Math.round(next.minRemainingMinutes) + done;
  const minimum = floorStep(exact) || exact;
  const cap = task.minMinutes > 0 ? Math.round(task.minMinutes) : minimum;
  return Math.max(1, Math.min(cap, minimum));
}
