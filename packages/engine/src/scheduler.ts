import { Board, type Prepared } from "./board.js";
import { eligibilityOf } from "./eligibility.js";
import { fitOf } from "./fit.js";
import { placerOf } from "./placement.js";
import { blockLevel, blockUse, collectBlocks, markBlock, statuses } from "./status.js";
import { heldSlots, mealsOf, ownFrozen, surroundingsOf } from "./surroundings.js";
import { countWork, prepare } from "./tasks.js";
import type { TravelOptions } from "./travel.js";
import type {
  Activity,
  CalendarEvent,
  DayOverride,
  Interval,
  MealTime,
  PlanBlock,
  Settings,
  Task,
  TaskStatus,
} from "./types.js";

export { assignable } from "./fit.js";
export { ownFrozen } from "./surroundings.js";

export interface ScheduleInput {
  now: number;
  horizonEnd: number;
  settings: Settings;
  activities: readonly Activity[];
  tasks: readonly Task[];
  events: readonly CalendarEvent[];
  /** Blocks that must not move (in progress or already seen today). */
  frozen?: readonly PlanBlock[];
  /**
   * Work that ended before `now` and still counts for its day: it takes its task's per-day
   * cap (one routine session a day), nothing else, and places nothing.
   */
  pastWork?: readonly (Interval & { taskId: string })[];
  overrides?: readonly DayOverride[];
  travel?: TravelOptions;
  /** Let academic work use free time. */
  allowFreeTime?: boolean;
  /** Overrides settings.maxActivitiesPerDay. */
  maxActivitiesPerDay?: number;
}

export interface ScheduleResult {
  blocks: PlanBlock[];
  status: TaskStatus[];
  /** Every minimum fits. */
  feasible: boolean;
  unresolvedLocations: string[];
  /** Meals from `now` to the horizon, where the plan left room for them. */
  meals: MealTime[];
}

/** Whether two inputs are the same but for their tasks (every other field, by identity). */
function sameButTasks(a: ScheduleInput, b: ScheduleInput): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  keys.delete("tasks");
  for (const k of keys) {
    if (Reflect.get(a, k) !== Reflect.get(b, k)) return false;
  }
  return true;
}

/** What was found for a task, with the rest of the input it was found with. */
const aloneCache = new WeakMap<Task, { input: ScheduleInput; short: boolean }[]>();

/**
 * Whether the task's minimum does not fit even with all the time to itself, what
 * the others hold fixed included (as `scheduleAlone` counts it). The options
 * run `schedule` many times over inputs that differ in other tasks, not in this one, so
 * the answer is kept while the task and the rest of the input are the same objects.
 */
function fitsNowhere(input: ScheduleInput, task: Task): boolean {
  const kept = aloneCache.get(task) ?? [];
  const hit = kept.find((k) => sameButTasks(k.input, input));
  if (hit) return hit.short;
  const only = planOnce({ ...input, tasks: [task], frozen: ownFrozen(input, task.id) }, true);
  const short = only.result.status.some((s) => s.minDeficit > 0);
  kept.push({ input, short });
  // A few inputs per task are enough: the options reuse the plan's own.
  if (kept.length > 8) kept.shift();
  aloneCache.set(task, kept);
  return short;
}

interface Planned {
  result: ScheduleResult;
  /** The tasks whose minimum does not fit even with all the time to themselves. */
  impossible: ReadonlySet<string>;
  /** Those, and the routines that may fall behind: what they lack counts against nobody. */
  excused: ReadonlySet<string>;
}

/** What is missing of the minimums that count. */
const lackOf = ({ result, excused }: Planned): number =>
  result.status.reduce((sum, s) => sum + (excused.has(s.taskId) ? 0 : s.minDeficit), 0);

/**
 * The plan of an input. A task that fits nowhere stays short whatever it gets, but it can
 * take the room of a minimum that does fit: when one is short, the plan is made again with
 * those tasks after the minimums of the others, and kept if that leaves less missing.
 */
export function schedule(input: ScheduleInput): ScheduleResult {
  const plan = planOnce(input);
  // A routine keeps its turn: the sessions that do fit are worth having.
  const last = new Set(
    input.tasks.filter((t) => plan.impossible.has(t.id) && !t.fixedTarget).map((t) => t.id),
  );
  const lack = last.size > 0 ? lackOf(plan) : 0;
  if (lack === 0) return plan.result;
  const yielding = planOnce(input, false, last);
  return lackOf(yielding) < lack ? yielding.result : plan.result;
}

const NONE: ReadonlySet<string> = new Set();

/**
 * The tasks whose minimum does not fit even with all the time to themselves. They are
 * reported on their own: they must not make the others' time critical (they could use it,
 * but no cut would make them fit).
 */
function impossibleOf(input: ScheduleInput, prepared: readonly Prepared[]): Set<string> {
  const short = prepared.filter((p) => p.min > p.done.minutes && fitsNowhere(input, p.task));
  return new Set(short.map((p) => p.task.id));
}

/**
 * One pass of the plan. `alone`: the check of a task that fits nowhere, which runs the plan
 * with that task by itself and must not look for more of them. `last`: the tasks whose
 * minimums are placed after all the others, and until then do not count as pending.
 */
function planOnce(input: ScheduleInput, alone = false, last = NONE): Planned {
  const { settings, frozen = [], overrides = [] } = input;
  const activityById = new Map(input.activities.map((a) => [a.id, a]));

  const around = surroundingsOf(input);
  const board = new Board(around.slots, settings.slotMinutes);
  // Frozen work still counts towards each day's subject cap and per-task cap.
  // Counted slot by slot so a block that crosses wake-up time is split between days.
  const overrideByDate = new Map(overrides.map((o) => [o.date, o]));
  countWork(board, input, overrideByDate);

  const prepared = prepare(input, activityById);

  const eligible = eligibilityOf(input, board);
  const fit = fitOf(board, prepared, eligible, last);
  const place = placerOf({ input, board, eligible, fit, activityById }, prepared);

  const yields = (p: Prepared) => last.has(p.task.id);
  const order = [...prepared.filter((p) => !yields(p)), ...prepared.filter(yields)];
  for (const p of order) place(p, p.min, true);
  for (const p of prepared) place(p, p.target, false);

  // The check of a task by itself only asks whether its minimum was reached.
  if (alone) return aloneResult(prepared);

  const blocks = collectBlocks(board);
  const impossible = impossibleOf(input, prepared);
  // What does not count against the others: a task that fits nowhere, and a routine that
  // may fall behind.
  const excused = new Set([
    ...impossible,
    ...prepared.filter((p) => p.task.forgiving).map((p) => p.task.id),
  ]);
  const held = heldSlots(input, around.busy, excused);
  const status = statuses(prepared, board, eligible, settings, excused, held);
  setLevels(blocks, frozen, prepared, status, settings, excused, blockUse(board, eligible));

  const result = {
    blocks,
    status,
    feasible: status.every((s) => s.minDeficit === 0),
    unresolvedLocations: around.unresolved,
    meals: mealsOf(around, input),
  };
  return { result, impossible, excused };
}

function aloneResult(prepared: readonly Prepared[]): Planned {
  const status = prepared.map((p) => ({
    taskId: p.task.id,
    scheduledMinutes: p.done.minutes + p.frozenMinutes,
    minDeficit: Math.max(0, p.min - p.done.minutes),
    targetDeficit: Math.max(0, p.target - p.done.minutes),
    slack: 0,
    level: "ok" as const,
  }));
  const result = { blocks: [], status, feasible: false, unresolvedLocations: [], meals: [] };
  return { result, impossible: NONE, excused: NONE };
}

/** Levels the planned blocks and adds the frozen ones, all in order. */
function setLevels(
  blocks: PlanBlock[],
  frozen: readonly PlanBlock[],
  prepared: Prepared[],
  status: readonly TaskStatus[],
  settings: Settings,
  excused: ReadonlySet<string>,
  couldUse: (p: Prepared, block: PlanBlock) => boolean,
): void {
  const statusById = new Map(status.map((s) => [s.taskId, s]));
  const levelOf = (b: PlanBlock) =>
    blockLevel(b, prepared, statusById, settings, couldUse, excused);
  for (const b of blocks) markBlock(b, levelOf(b), prepared, settings.timezone);
  // Frozen blocks keep their time, not the level they had when planned: a decision
  // since (a lower minimum) may have taken them out of danger.
  const nowLevel = (b: PlanBlock) => (statusById.has(b.taskId) ? levelOf({ ...b }) : b.level);
  blocks.push(...frozen.map((b) => ({ ...b, frozen: true, level: nowLevel(b) })));
  blocks.sort((a, b) => a.start - b.start);
}
