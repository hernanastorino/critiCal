import { buildSlots, placeMeals, type Slot } from "./availability.js";
import { Fenwick } from "./fenwick.js";
import { addDays, localParts, weekdayOf } from "./time.js";
import { type TravelOptions, travelBuffers } from "./travel.js";
import {
  type Activity,
  type CalendarEvent,
  type DayOverride,
  type Interval,
  type Level,
  type MealTime,
  MINUTE,
  type PlanBlock,
  type Settings,
  type Task,
  type TaskStatus,
} from "./types.js";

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

// Scoring weights, in "minutes of badness".
const W = {
  newActivityOnDay: 60,
  sameActivityOnDay: -30,
  contextSwitch: 45,
  continuesTask: -20,
  outsidePreferred: 40,
  freeTime: 120,
  perDayLater: 10,
  perDayLaterUrgent: 120,
  /** Pull towards an exam's review days, enough to beat several days of "later". */
  reviewDay: -90,
};

interface Prepared {
  /** Position in the sorted list: the key of its eligibility masks. */
  index: number;
  task: Task;
  activity: Activity;
  /** Minimum minutes still to place. */
  min: number;
  /** Target minutes still to place (≥ min). */
  target: number;
  frozenMinutes: number;
  chunkSlots: number;
  /** Minutes placed so far (shared by the tasks that have the same id). */
  done: { minutes: number };
}

class Board {
  readonly owner: (string | null)[];
  readonly dayLoad = new Map<string, number>();
  readonly dayActivities = new Map<string, Map<string, number>>();
  readonly dayTask = new Map<string, number>();
  /**
   * Free slots (all of them / those outside free time), counted by position: how much room
   * is left in a range of slots in O(log n) instead of walking it.
   */
  readonly freeAll: Fenwick;
  readonly freeHard: Fenwick;
  /** Slots, all of them / those outside free time, up to each position (never change). */
  readonly totalAll: Int32Array;
  readonly totalHard: Int32Array;
  /** Whether starts and ends only grow: then a task's time window is a range of positions. */
  readonly ordered: boolean;

  constructor(
    readonly slots: Slot[],
    readonly slotMinutes: number,
  ) {
    this.owner = slots.map(() => null);
    this.freeAll = new Fenwick(slots.map(() => 1));
    this.freeHard = new Fenwick(slots.map((s) => (s.soft ? 0 : 1)));
    this.totalAll = new Int32Array(slots.length + 1);
    this.totalHard = new Int32Array(slots.length + 1);
    let ordered = true;
    slots.forEach((s, i) => {
      this.totalAll[i + 1] = (this.totalAll[i] ?? 0) + 1;
      this.totalHard[i + 1] = (this.totalHard[i] ?? 0) + (s.soft ? 0 : 1);
      const prev = slots[i - 1];
      if (prev && !(prev.start <= s.start && prev.end <= s.end)) ordered = false;
    });
    this.ordered = ordered;
  }

  /** The first position whose slot starts at or after `t` (slots are ordered). */
  firstStartFrom(t: number): number {
    let lo = 0;
    let hi = this.slots.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((this.slots[mid] as Slot).start >= t) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  /** The first position whose slot ends after `t`: the slots before it end by `t`. */
  firstEndAfter(t: number): number {
    let lo = 0;
    let hi = this.slots.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((this.slots[mid] as Slot).end > t) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  private take(i: number, delta: number): void {
    this.freeAll.add(i, delta);
    if (!(this.slots[i] as Slot).soft) this.freeHard.add(i, delta);
  }

  contiguous(i: number): boolean {
    const a = this.slots[i];
    const b = this.slots[i + 1];
    return !!a && !!b && a.end === b.start;
  }

  assign(i: number, p: Prepared): void {
    const slot = this.slots[i] as Slot;
    if (this.owner[i] === null) this.take(i, -1);
    this.owner[i] = p.task.id;
    this.count(slot.date, p.task.id, p.activity.id, this.slotMinutes);
  }

  /** Adds work already behind to its task's tally for the day (its per-day cap only). */
  countTask(date: string, taskId: string, minutes: number): void {
    const key = `${taskId}|${date}`;
    this.dayTask.set(key, (this.dayTask.get(key) ?? 0) + minutes);
  }

  /** Adds work to a day's tallies (also used for frozen blocks, which own no slot). */
  count(date: string, taskId: string, activityId: string, minutes: number): void {
    this.dayLoad.set(date, (this.dayLoad.get(date) ?? 0) + minutes);
    const acts = this.dayActivities.get(date) ?? new Map<string, number>();
    acts.set(activityId, (acts.get(activityId) ?? 0) + minutes / this.slotMinutes);
    this.dayActivities.set(date, acts);
    const key = `${taskId}|${date}`;
    this.dayTask.set(key, (this.dayTask.get(key) ?? 0) + minutes);
  }

  unassign(i: number, p: Prepared): void {
    const slot = this.slots[i] as Slot;
    if (this.owner[i] !== null) this.take(i, 1);
    this.owner[i] = null;
    this.dayLoad.set(slot.date, (this.dayLoad.get(slot.date) ?? 0) - this.slotMinutes);
    const acts = this.dayActivities.get(slot.date) as Map<string, number>;
    const left = (acts.get(p.activity.id) ?? 1) - 1;
    if (left === 0) acts.delete(p.activity.id);
    else acts.set(p.activity.id, left);
    const key = `${p.task.id}|${slot.date}`;
    this.dayTask.set(key, (this.dayTask.get(key) ?? 0) - this.slotMinutes);
  }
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

const NOTHING_FROZEN: readonly PlanBlock[] = [];

/** The frozen blocks of one task (the same list for every task with none: it is a cache key). */
export function ownFrozen(input: ScheduleInput, taskId: string): readonly PlanBlock[] {
  const own = (input.frozen ?? []).filter((b) => b.taskId === taskId);
  return own.length > 0 ? own : NOTHING_FROZEN;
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

/** What the events, travel and frozen blocks leave free: it does not depend on the tasks. */
interface Surroundings {
  input: ScheduleInput;
  busy: Interval[];
  unresolved: string[];
  slots: Slot[];
  meals?: MealTime[];
}

/** The meals of an input, worked out once for its surroundings (a copy of the list each time). */
function mealsOf(around: Surroundings, input: ScheduleInput): MealTime[] {
  if (!around.meals) {
    around.meals = placeMeals(
      input.settings,
      input.overrides ?? [],
      input.now,
      input.horizonEnd,
      around.busy,
      input.events,
    );
  }
  return around.meals.slice();
}

/** Whether two inputs leave the same time free (the tasks and caps do not matter). */
function sameSurroundings(a: ScheduleInput, b: ScheduleInput): boolean {
  return (
    a.settings === b.settings &&
    a.overrides === b.overrides &&
    a.frozen === b.frozen &&
    a.travel === b.travel &&
    a.now === b.now &&
    a.horizonEnd === b.horizonEnd &&
    a.events === b.events
  );
}

const surroundingsCache = new WeakMap<readonly CalendarEvent[], Surroundings[]>();

/**
 * The fixed times, free slots and meals of an input. The options run `schedule` many times
 * over inputs that differ in their tasks only, so they are kept while the rest of the
 * input is made of the same objects.
 */
function surroundingsOf(input: ScheduleInput): Surroundings {
  const kept = surroundingsCache.get(input.events) ?? [];
  const hit = kept.find((k) => sameSurroundings(k.input, input));
  if (hit) return hit;
  const travel = input.travel
    ? travelBuffers(input.events, input.travel)
    : { busy: [], unresolved: [] };
  const busy: Interval[] = [
    ...input.events.filter((e) => e.busy && !e.allDay),
    ...travel.busy,
    ...(input.frozen ?? []),
  ];
  const slots = buildSlots(
    input.settings,
    input.overrides ?? [],
    input.now,
    input.horizonEnd,
    busy,
    input.events,
  );
  const made = { input, busy, unresolved: travel.unresolved, slots };
  kept.push(made);
  if (kept.length > 8) kept.shift();
  surroundingsCache.set(input.events, kept);
  return made;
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

/** Work already placed or done, on each day's subject cap and per-task cap. */
function countWork(
  board: Board,
  input: ScheduleInput,
  overrideByDate: Map<string, DayOverride>,
): void {
  const { settings } = input;
  const { slotMinutes } = settings;
  for (const b of input.frozen ?? []) {
    for (let t = b.start; t < b.end; t += slotMinutes * MINUTE) {
      const piece = Math.min(slotMinutes, (b.end - t) / MINUTE);
      board.count(logicalDate(settings, overrideByDate, t), b.taskId, b.activityId, piece);
    }
  }

  // Work already behind (before `now`) only counts toward its task's cap for that day.
  for (const b of input.pastWork ?? []) {
    for (let t = b.start; t < b.end; t += slotMinutes * MINUTE) {
      const piece = Math.min(slotMinutes, (b.end - t) / MINUTE);
      board.countTask(logicalDate(settings, overrideByDate, t), b.taskId, piece);
    }
  }
}

/** What a task asks of the plan, in whole slots, without what it already holds frozen. */
function prepareTask(
  input: ScheduleInput,
  task: Task,
  activity: Activity,
  done: Prepared["done"],
): Prepared {
  const { slotMinutes } = input.settings;
  const frozenMinutes = ownFrozen(input, task.id).reduce(
    (sum, b) => sum + (b.end - b.start) / MINUTE,
    0,
  );
  const chunkMinutes = task.sessionMinutes ?? activity.minBlockMinutes;
  // Sessions land on whole slots (45 min on 30-min slots take 60): what a task asks is
  // counted in those, or its last session would be left out for 15 minutes.
  const chunkSlots = Math.max(
    1,
    (task.sessionMinutes ? Math.ceil : Math.round)(chunkMinutes / slotMinutes),
  );
  const whole = task.sessionMinutes ? chunkSlots * slotMinutes : 0;
  const inSlots = (m: number) => {
    if (task.exactMinutes) return Math.ceil(m / slotMinutes) * slotMinutes;
    return whole > 0 && whole !== chunkMinutes ? Math.ceil(m / chunkMinutes) * whole : m;
  };
  const min = Math.max(0, inSlots(task.minRemainingMinutes) - frozenMinutes);
  const target = Math.max(min, inSlots(task.remainingMinutes) - frozenMinutes);
  return {
    index: 0,
    task,
    activity,
    min,
    target,
    frozenMinutes,
    chunkSlots,
    done,
  };
}

/** The tasks in the order they are placed. Those with the same id share what is placed. */
function prepare(input: ScheduleInput, activityById: ReadonlyMap<string, Activity>): Prepared[] {
  const counters = new Map<string, Prepared["done"]>();
  const prepared = input.tasks.map((task) => {
    const done = counters.get(task.id) ?? { minutes: 0 };
    counters.set(task.id, done);
    const activity = activityById.get(task.activityId);
    if (!activity)
      throw new Error(`Task ${task.id} references unknown activity ${task.activityId}`);
    return prepareTask(input, task, activity, done);
  });
  prepared.sort((a, b) => a.task.deadline - b.task.deadline || b.task.priority - a.task.priority);
  prepared.forEach((p, i) => {
    p.index = i;
  });
  return prepared;
}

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
 * Time a forgiven routine holds frozen is still free for the minimums of the others, as
 * when it is placed: the studies go first and the routine takes what is left.
 * Only for the tasks that could use those slots (hours, dates and days they allow).
 */
function heldSlots(
  input: ScheduleInput,
  busy: readonly Interval[],
  excused: ReadonlySet<string>,
): Slot[] {
  const held = (input.frozen ?? []).filter((b) => excused.has(b.taskId));
  if (held.length === 0) return [];
  return buildSlots(
    input.settings,
    input.overrides ?? [],
    input.now,
    input.horizonEnd,
    busy.filter((b) => !held.some((h) => h === b)),
    input.events,
  ).filter((s) => held.some((b) => s.start >= b.start && s.end <= b.end));
}

/** Its level, and whether it is a review day before an exam. */
function markBlock(
  b: PlanBlock,
  level: PlanBlock["level"],
  prepared: Prepared[],
  timezone: string,
): void {
  b.level = level;
  if (isReviewBlock(prepared, b, timezone)) b.review = true;
}

/**
 * One pass of the plan. `alone`: the check of a task that fits nowhere, which runs the plan
 * with that task by itself and must not look for more of them. `last`: the tasks whose
 * minimums are placed after all the others, and until then do not count as pending.
 */
function planOnce(input: ScheduleInput, alone = false, last = NONE): Planned {
  const { settings, now, frozen = [], overrides = [] } = input;
  const slotMinutes = settings.slotMinutes;
  const activityById = new Map(input.activities.map((a) => [a.id, a]));
  const maxActivities = input.maxActivitiesPerDay ?? settings.maxActivitiesPerDay;

  const around = surroundingsOf(input);
  const { busy } = around;
  const travel = { unresolved: around.unresolved };
  const board = new Board(around.slots, slotMinutes);
  // Frozen work still counts towards each day's subject cap and per-task cap.
  // Counted slot by slot so a block that crosses wake-up time is split between days.
  const overrideByDate = new Map(overrides.map((o) => [o.date, o]));
  countWork(board, input, overrideByDate);

  const prepared = prepare(input, activityById);

  const eligibleSlot = (p: Prepared, slot: Slot, strict: boolean): boolean =>
    slot.start >= Math.max(now, p.task.earliestStart ?? now) &&
    slot.end <= p.task.deadline &&
    !(p.task.avoid ?? []).some((a) => slot.start < a.end && slot.end > a.start) &&
    insideHours(p.task, slot, slotMinutes) &&
    (!slot.soft || !p.activity.academic || (!strict && !!input.allowFreeTime));

  // Whether a task may use a slot depends on neither the board nor the other tasks, and
  // it is asked for every slot of every task at every try: worked out once per task.
  const masks: (Uint8Array | undefined)[] = [];
  const maskOf = (p: Prepared, strict: boolean): Uint8Array => {
    const key = p.index * 2 + (strict ? 1 : 0);
    let mask = masks[key];
    if (!mask) {
      const r = rangeOf(p);
      if (r) {
        // A range of positions (outside free time for an academic task): no slot is asked.
        mask = new Uint8Array(board.slots.length);
        const all = !p.activity.academic || (!strict && !!input.allowFreeTime);
        for (let i = r.lo; i < r.hi; i++) {
          if (all || !(board.slots[i] as Slot).soft) mask[i] = 1;
        }
      } else {
        mask = Uint8Array.from(board.slots, (slot) => (eligibleSlot(p, slot, strict) ? 1 : 0));
      }
      masks[key] = mask;
    }
    return mask;
  };
  const eligible = (p: Prepared, i: number, strict: boolean): boolean => maskOf(p, strict)[i] === 1;

  /**
   * The slots a task may use, as a range of positions, when that is all its rules are (a
   * time window and the free-time rule: no avoided times or valid hours) and the slots are
   * in order: then the room left for it is a range sum, not a walk over every slot.
   */
  const ranges: ({ lo: number; hi: number } | null | undefined)[] = [];
  const rangeOf = (p: Prepared): { lo: number; hi: number } | null => {
    let r = ranges[p.index];
    if (r === undefined) {
      const from = Math.max(now, p.task.earliestStart ?? now);
      const simple = !p.task.avoid?.length && !p.task.validHours;
      r =
        board.ordered && simple && !Number.isNaN(from) && !Number.isNaN(p.task.deadline)
          ? { lo: board.firstStartFrom(from), hi: board.firstEndAfter(p.task.deadline) }
          : null;
      ranges[p.index] = r;
    }
    return r;
  };
  /** Free slots `p` may use now, in minutes. */
  const freeFor = (p: Prepared, strict: boolean): number => {
    const r = rangeOf(p);
    if (r) {
      const all = !p.activity.academic || (!strict && !!input.allowFreeTime);
      return (all ? board.freeAll : board.freeHard).range(r.lo, r.hi) * slotMinutes;
    }
    const mask = maskOf(p, strict);
    let free = 0;
    for (let i = 0; i < mask.length; i++) {
      if (mask[i] === 1 && board.owner[i] === null) free += slotMinutes;
    }
    return free;
  };

  /**
   * Which pending tasks may use each slot does not depend on the board: kept while the
   * same tasks are pending (it only changes when one reaches its minimum).
   */
  let groupKeys: { signature: string; keys: string[]; lists: Map<string, number[]> } | undefined;
  const slotGroups = (pending: Prepared[]) => {
    const signature = pending.map((p) => p.index).join(",");
    if (groupKeys?.signature === signature) return groupKeys;
    const masks = pending.map((p) => maskOf(p, false));
    const lists = new Map<string, number[]>();
    const keys = board.slots.map((_s, i) => {
      const tasks: number[] = [];
      masks.forEach((m, t) => {
        if (m[i] === 1) tasks.push(t);
      });
      if (tasks.length === 0) return "";
      const key = tasks.join(",");
      if (!lists.has(key)) lists.set(key, tasks);
      return key;
    });
    groupKeys = { signature, keys, lists };
    return groupKeys;
  };
  const needOf = (p: Prepared) => (last.has(p.task.id) ? 0 : Math.max(0, p.min - p.done.minutes));
  const isComplex = (p: Prepared) => !!(p.task.avoid?.length || p.task.validHours);
  // Tasks with the same id share what is placed: the tallies below need one owner each.
  const shared = new Set(prepared.map((p) => p.task.id)).size !== prepared.length;
  const needs = new Fenwick(prepared.map(needOf));
  let complexPending = prepared.filter((p) => needOf(p) > 0 && isComplex(p)).length;
  /** Adds placed minutes (or takes them back), keeping the tallies of what is pending. */
  const addDone = (p: Prepared, delta: number) => {
    const before = needOf(p);
    p.done.minutes += delta;
    const after = needOf(p);
    if (before === after) return;
    needs.add(p.index, after - before);
    if (isComplex(p) && before > 0 !== after > 0) complexPending += after > 0 ? 1 : -1;
  };
  /** The pending task the last check found without room: most tries fail on the same one. */
  let witness = -1;
  /**
   * The cumulative check over deadline prefixes, when no pending task avoids times or has
   * valid hours. The task that failed last is tried first, in O(log n); only when it now
   * passes is every pending task walked.
   */
  const nestedFit = (): boolean => {
    const w = prepared[witness];
    if (w && needOf(w) > 0 && freeFor(w, false) < needs.prefix(witness + 1)) return false;
    let demand = 0;
    for (const p of prepared) {
      const need = needOf(p);
      if (need <= 0) continue;
      demand += need;
      if (freeFor(p, false) < demand) {
        witness = p.index;
        return false;
      }
    }
    return true;
  };
  /**
   * Whether every pending minimum can still get free slots it may use, all at once:
   * an exact assignment check (max flow from tasks to groups of slots with the same
   * eligible tasks), since days avoided by some tasks break the deadline nesting.
   */
  const minimumsFit = (): boolean => {
    if (complexPending === 0 && !shared) return nestedFit();
    const pending: { p: Prepared; need: number }[] = [];
    let complex = false;
    for (const p of prepared) {
      const need = needOf(p);
      if (need <= 0) continue;
      pending.push({ p, need });
      if (p.task.avoid?.length || p.task.validHours) complex = true;
    }
    if (pending.length === 0) return true;
    // Without avoided times eligibility is nested by deadline, so the cumulative check
    // over deadline prefixes is already exact (and much cheaper than the flow).
    if (!complex) {
      let demand = 0;
      for (const x of pending) {
        demand += x.need;
        if (freeFor(x.p, false) < demand) return false;
      }
      return true;
    }
    const { keys, lists } = slotGroups(pending.map((x) => x.p));
    const minutesOf = new Map<string, number>();
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i] as string;
      if (key !== "" && board.owner[i] === null) {
        minutesOf.set(key, (minutesOf.get(key) ?? 0) + slotMinutes);
      }
    }
    const groups = [...minutesOf].map(([key, minutes]) => ({
      tasks: lists.get(key) as number[],
      minutes,
    }));
    return assignable(
      pending.map((x) => x.need),
      groups,
    );
  };

  const academic = (activityId: string) => activityById.get(activityId)?.academic ?? true;

  /**
   * Mixing activities on one day: the cap counts distinct materias (§5.4), so routines
   * (gym, running…) neither count towards it nor are limited by it. Null: over the cap.
   */
  const mixScore = (p: Prepared, date: string): number | null => {
    const acts = board.dayActivities.get(date);
    if (acts?.has(p.activity.id)) return W.sameActivityOnDay;
    // The daily subject cap is firm; `recommendations` proposes relaxing it.
    if (p.activity.academic && acts) {
      let materias = 0;
      for (const id of acts.keys()) if (academic(id)) materias++;
      if (materias >= maxActivities) return null;
    }
    return W.newActivityOnDay;
  };

  const score = (p: Prepared, start: number, length: number, urgent: boolean): number | null => {
    const first = board.slots[start] as Slot;
    const last = board.slots[start + length - 1] as Slot;
    // Same-activity run including neighbours must respect the session cap.
    let run = length;
    for (let i = start - 1; i >= 0 && board.contiguous(i); i--) {
      const o = board.owner[i];
      if (!o || activityOf(o) !== p.activity.id) break;
      run++;
    }
    for (let i = start + length; i < board.slots.length && board.contiguous(i - 1); i++) {
      const o = board.owner[i];
      if (!o || activityOf(o) !== p.activity.id) break;
      run++;
    }
    // Nor does the session cap sit under one whole session (see the day's cap below).
    const sessionCap = Math.max(p.activity.maxSessionMinutes, p.chunkSlots * slotMinutes);
    if (run * slotMinutes > sessionCap) return null;
    const perDay = p.task.maxPerDayMinutes;
    const today = perDay === undefined ? 0 : (board.dayTask.get(`${p.task.id}|${first.date}`) ?? 0);
    // A session of 45 min on 30-min slots is two slots (60 min): the day's cap never sits
    // under one whole session, or a routine of 45 min could not be placed on any day.
    const dayCap = perDay === undefined ? undefined : Math.max(perDay, p.chunkSlots * slotMinutes);
    if (dayCap !== undefined && today + length * slotMinutes > dayCap) return null;

    const mix = mixScore(p, first.date);
    if (mix === null) return null;
    let s = (board.dayLoad.get(first.date) ?? 0) + mix;
    const before = start > 0 && board.contiguous(start - 1) ? board.owner[start - 1] : null;
    const after = board.contiguous(start + length - 1) ? board.owner[start + length] : null;
    for (const n of [before, after]) {
      if (!n) continue;
      if (n === p.task.id) s += W.continuesTask;
      else if (activityOf(n) !== p.activity.id) s += W.contextSwitch;
    }
    const pref = p.activity.preferred;
    if (pref && (first.minuteOfDay < pref.start || last.minuteOfDay + slotMinutes > pref.end)) {
      s += W.outsidePreferred;
    }
    for (let i = start; i < start + length; i++) if (board.slots[i]?.soft) s += W.freeTime;
    // The slot's calendar date: after midnight `date` is still the wake-up day.
    if (p.task.reviewDates?.includes(localParts(settings.timezone, first.start).date)) {
      s += W.reviewDay;
    }
    const daysOut = (first.start - now) / (1440 * MINUTE);
    s += daysOut * (urgent ? W.perDayLaterUrgent : W.perDayLater);
    return s;
  };

  const taskActivity = new Map(prepared.map((p) => [p.task.id, p.activity.id]));
  const activityOf = (taskId: string) => taskActivity.get(taskId);

  const candidates = (p: Prepared, length: number, strict: boolean, urgent: boolean) => {
    const out: { start: number; score: number }[] = [];
    const mask = maskOf(p, strict);
    // A task whose slots are a range of positions has none to try outside it.
    const window = rangeOf(p);
    const last = Math.min(board.slots.length, window ? window.hi : board.slots.length);
    for (let i = window ? window.lo : 0; i + length <= last; i++) {
      let ok = true;
      for (let j = i; j < i + length; j++) {
        if (board.owner[j] !== null || mask[j] !== 1) ok = false;
        else if (j > i && !board.contiguous(j - 1)) ok = false;
        if (!ok) break;
      }
      if (!ok) continue;
      const s = score(p, i, length, urgent);
      if (s !== null) out.push({ start: i, score: s });
    }
    return out.sort((a, b) => a.score - b.score || a.start - b.start);
  };

  const place = (p: Prepared, goal: number, guard: boolean) => {
    // Tight tasks get pulled early; relaxed ones spread out.
    const free = freeFor(p, true);
    const urgent = guard && free - goal < 4 * p.chunkSlots * slotMinutes;
    for (let attempt = 0; attempt < 1000; attempt++) {
      const missing = goal - p.done.minutes;
      if (missing <= 0) return;
      // A session is always whole: its last one is not cut to what is missing (unless the
      // task asks exact minutes: then the last one is as short as what is left).
      const whole = !!p.task.sessionMinutes && !p.task.exactMinutes;
      const wanted = whole
        ? p.chunkSlots
        : Math.min(p.chunkSlots, Math.ceil(missing / slotMinutes));
      let done = false;
      const lengths = whole ? [wanted] : range(wanted, 1);
      for (const strict of input.allowFreeTime ? [true, false] : [true]) {
        for (const length of lengths) {
          for (const c of candidates(p, length, strict, urgent)) {
            for (let j = c.start; j < c.start + length; j++) board.assign(j, p);
            addDone(p, length * slotMinutes);
            if (!guard || minimumsFit()) {
              done = true;
              break;
            }
            for (let j = c.start; j < c.start + length; j++) board.unassign(j, p);
            addDone(p, -length * slotMinutes);
          }
          if (done) break;
        }
        if (done) break;
      }
      if (!done && guard) {
        // Nothing keeps every other minimum intact: take the best slot anyway.
        for (const length of lengths) {
          const c = candidates(p, length, false, true)[0];
          if (!c) continue;
          for (let j = c.start; j < c.start + length; j++) board.assign(j, p);
          addDone(p, length * slotMinutes);
          done = true;
          break;
        }
      }
      if (!done) return;
    }
  };

  const yields = (p: Prepared) => last.has(p.task.id);
  const order = [...prepared.filter((p) => !yields(p)), ...prepared.filter(yields)];
  for (const p of order) place(p, p.min, true);
  for (const p of prepared) place(p, p.target, false);

  // The check of a task by itself only asks whether its minimum was reached.
  if (alone) {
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

  const blocks = collectBlocks(board);
  const impossible = impossibleOf(input, prepared);
  // What does not count against the others: a task that fits nowhere, and a routine that
  // may fall behind.
  const excused = new Set([
    ...impossible,
    ...prepared.filter((p) => p.task.forgiving).map((p) => p.task.id),
  ]);
  const held = heldSlots(input, busy, excused);
  const status = statuses(
    prepared,
    board,
    { at: eligible, slot: eligibleSlot, range: rangeOf },
    settings,
    excused,
    held,
  );
  const statusById = new Map(status.map((s) => [s.taskId, s]));
  const slotAt = new Map(board.slots.map((s, i) => [s.start, i]));
  /** Whether `p` could take any of the block's time if it were skipped. */
  const couldUse = (p: Prepared, block: PlanBlock): boolean => {
    for (let t = block.start; t < block.end; t += slotMinutes * MINUTE) {
      const at = slotAt.get(t) ?? -1;
      const slot = board.slots[at];
      if (!slot || !eligible(p, at, false)) continue;
      const perDay = p.task.maxPerDayMinutes;
      const today = board.dayTask.get(`${p.task.id}|${slot.date}`) ?? 0;
      if (perDay === undefined || today + slotMinutes <= perDay) return true;
    }
    return false;
  };
  const levelOf = (b: PlanBlock) =>
    blockLevel(b, prepared, statusById, settings, couldUse, excused);
  for (const b of blocks) markBlock(b, levelOf(b), prepared, settings.timezone);
  // Frozen blocks keep their time, not the level they had when planned: a decision
  // since (a lower minimum) may have taken them out of danger.
  const nowLevel = (b: PlanBlock) => (statusById.has(b.taskId) ? levelOf({ ...b }) : b.level);
  blocks.push(...frozen.map((b) => ({ ...b, frozen: true, level: nowLevel(b) })));
  blocks.sort((a, b) => a.start - b.start);

  const result = {
    blocks,
    status,
    feasible: status.every((s) => s.minDeficit === 0),
    unresolvedLocations: travel.unresolved,
    meals: mealsOf(around, input),
  };
  return { result, impossible, excused };
}

/**
 * Whether a slot is inside the task's valid hours of its day (always, with none set). The
 * day is the one it is planned as: a holiday that borrows Sunday's routine uses Sunday's.
 */
function insideHours(task: Task, slot: Slot, slotMinutes: number): boolean {
  const hours = task.validHours;
  if (!hours) return true;
  const own = hours.days?.[slot.weekday ?? weekdayOf(slot.date)];
  // «No ese día»: the routine does not go on this day.
  if (own === null) return false;
  const range = own ?? hours.all;
  return !range || (slot.minuteOfDay >= range.start && slot.minuteOfDay + slotMinutes <= range.end);
}

/** The wake-up date an instant belongs to (after-midnight time counts for the day before). */
function logicalDate(
  settings: Settings,
  overrides: Map<string, DayOverride>,
  instant: number,
): string {
  const p = localParts(settings.timezone, instant);
  const override = overrides.get(p.date);
  // A holiday planned as a Sunday also wakes up on Sunday's time.
  const wake = override?.wake ?? settings.week[override?.asWeekday ?? p.weekday]?.wake ?? 0;
  return p.minuteOfDay < wake ? addDays(p.date, -1) : p.date;
}

function range(from: number, to: number): number[] {
  const out: number[] = [];
  for (let i = from; i >= to; i--) out.push(i);
  return out;
}

function collectBlocks(board: Board): PlanBlock[] {
  const blocks: PlanBlock[] = [];
  board.slots.forEach((slot, i) => {
    const taskId = board.owner[i];
    if (!taskId) return;
    const prev = blocks[blocks.length - 1];
    if (prev && prev.taskId === taskId && prev.end === slot.start) {
      prev.end = slot.end;
      prev.soft = prev.soft || slot.soft;
    } else {
      blocks.push({
        id: `${taskId}@${slot.start}`,
        taskId,
        activityId: "",
        start: slot.start,
        end: slot.end,
        soft: slot.soft,
      });
    }
  });
  return blocks;
}

/**
 * Whether `needs` (minutes per task) fit in `groups` of slots, each usable by some of
 * the tasks: max flow source → task → group → sink (Edmonds–Karp on a tiny graph).
 */
export function assignable(
  needs: number[],
  groups: { tasks: number[]; minutes: number }[],
): boolean {
  const n = needs.length;
  const g = groups.length;
  const size = n + g + 2;
  const source = n + g;
  const sink = source + 1;
  // Residual capacities, row-major: cap[u * size + v].
  const cap = new Float64Array(size * size);
  needs.forEach((need, t) => {
    cap[source * size + t] = need;
  });
  groups.forEach((group, j) => {
    for (const t of group.tasks) cap[t * size + n + j] = Number.POSITIVE_INFINITY;
    cap[(n + j) * size + sink] = group.minutes;
  });
  let flow = 0;
  for (;;) {
    const prev = new Int32Array(size).fill(-1);
    prev[source] = source;
    const queue = [source];
    for (let q = 0; q < queue.length && prev[sink] === -1; q++) {
      const u = queue[q] as number;
      for (let v = 0; v < size; v++) {
        if (prev[v] === -1 && (cap[u * size + v] as number) > 0) {
          prev[v] = u;
          queue.push(v);
        }
      }
    }
    if (prev[sink] === -1) break;
    let push = Number.POSITIVE_INFINITY;
    for (let v = sink; v !== source; v = prev[v] as number) {
      push = Math.min(push, cap[(prev[v] as number) * size + v] as number);
    }
    for (let v = sink; v !== source; v = prev[v] as number) {
      const u = prev[v] as number;
      cap[u * size + v] = (cap[u * size + v] as number) - push;
      cap[v * size + u] = (cap[v * size + u] as number) + push;
    }
    flow += push;
  }
  return flow >= needs.reduce((a, b) => a + b, 0);
}

type Range = { lo: number; hi: number };
type Room = (p: Prepared, skip: boolean, range: Range | null) => { own: number; capacity: number };

/**
 * A task's own room and the room of every task so far, walking each slot (the general
 * case: avoided times and valid hours make a task's slots no range of positions).
 */
function walkRoom(
  board: Board,
  eligible: {
    at: (p: Prepared, i: number, strict: boolean) => boolean;
    slot: (p: Prepared, s: Slot, strict: boolean) => boolean;
  },
  slotMinutes: number,
  held: readonly Slot[],
): Room {
  let capacity = 0;
  const counted = board.slots.map(() => false);
  const heldCounted = held.map(() => false);
  return (p, skip) => {
    let own = 0;
    // The time a forgiven routine holds frozen is free for the minimums of the others, as
    // when it is placed after them: counted for the tasks that could use it.
    held.forEach((s, i) => {
      if (!eligible.slot(p, s, true)) return;
      own += slotMinutes;
      if (!skip && !heldCounted[i]) {
        heldCounted[i] = true;
        capacity += slotMinutes;
      }
    });
    board.slots.forEach((_s, i) => {
      if (!eligible.at(p, i, true)) return;
      own += slotMinutes;
      if (!skip && !counted[i]) {
        counted[i] = true;
        capacity += slotMinutes;
      }
    });
    return { own, capacity };
  };
}

/** Where the next slot not yet counted is, from a position on (union–find, path halving). */
function nextOpen(next: Int32Array, from: number): number {
  let i = from;
  while ((next[i] as number) !== i) {
    const up = next[next[i] as number] as number;
    next[i] = up;
    i = up;
  }
  return i;
}

/**
 * The same room when every task's slots are a range of positions (outside free time for
 * the academic ones): its own is a count over the range, and each slot is counted once
 * for all the tasks, jumping over the ones already counted.
 */
function rangeRoom(board: Board, slotMinutes: number): Room {
  const n = board.slots.length;
  const nextAll = Int32Array.from({ length: n + 1 }, (_v, i) => i);
  const nextHard = Int32Array.from({ length: n + 1 }, (_v, i) =>
    i < n && (board.slots[i] as Slot).soft ? i + 1 : i,
  );
  let capacity = 0;
  return (p, skip, range) => {
    const { lo, hi } = range as Range;
    const all = !p.activity.academic;
    const total = all ? board.totalAll : board.totalHard;
    const own = hi > lo ? ((total[hi] as number) - (total[lo] as number)) * slotMinutes : 0;
    if (skip) return { own, capacity };
    const next = all ? nextAll : nextHard;
    for (let i = nextOpen(next, lo); i < hi; i = nextOpen(next, i + 1)) {
      nextAll[i] = i + 1;
      nextHard[i] = i + 1;
      capacity += slotMinutes;
    }
    return { own, capacity };
  };
}

function statuses(
  prepared: Prepared[],
  board: Board,
  eligible: {
    at: (p: Prepared, i: number, strict: boolean) => boolean;
    slot: (p: Prepared, s: Slot, strict: boolean) => boolean;
    range: (p: Prepared) => Range | null;
  },
  settings: Settings,
  impossible: ReadonlySet<string>,
  held: readonly Slot[] = [],
): TaskStatus[] {
  // Slack: capacity before each deadline (free + planned slots, strict rules) minus
  // the minimums due by then, in deadline order.
  // Capacity is every slot some task of the deadline prefix may use (avoided days make
  // eligibility not nested), and a task's own slots bound its slack too.
  let demand = 0;
  const ranges = prepared.map(eligible.range);
  const room =
    held.length === 0 && ranges.every((r) => r !== null)
      ? rangeRoom(board, settings.slotMinutes)
      : walkRoom(board, eligible, settings.slotMinutes, held);
  return prepared.map((p, at) => {
    const skip = impossible.has(p.task.id);
    if (!skip) demand += p.min;
    const { own, capacity } = room(p, skip, ranges[at] ?? null);
    const scheduled = p.done.minutes;
    const slack = Math.min(capacity - demand, own - p.min);
    const minDeficit = Math.max(0, p.min - scheduled);
    const chunk = p.chunkSlots * settings.slotMinutes;
    const level: Level =
      minDeficit > 0 || slack < chunk
        ? "critical"
        : slack < settings.warnSlackMinutes
          ? "warn"
          : "ok";
    return {
      taskId: p.task.id,
      scheduledMinutes: scheduled + p.frozenMinutes,
      minDeficit,
      targetDeficit: Math.max(0, p.target - scheduled),
      slack,
      level,
    };
  });
}

/** A block on one of its task's review dates (a week, three days, one day before an exam). */
function isReviewBlock(prepared: Prepared[], block: PlanBlock, timezone: string): boolean {
  const own = prepared.find((p) => p.task.id === block.taskId);
  return !!own?.task.reviewDates?.includes(localParts(timezone, block.start).date);
}

function blockLevel(
  block: PlanBlock,
  prepared: Prepared[],
  status: Map<string, TaskStatus>,
  settings: Settings,
  couldUse: (p: Prepared, block: PlanBlock) => boolean,
  impossible: ReadonlySet<string>,
): Level {
  const own = prepared.find((p) => p.task.id === block.taskId) as Prepared;
  block.activityId = own.activity.id;
  const length = (block.end - block.start) / MINUTE;
  // Losing this block's time hurts every task due after it starts.
  let minSlack = Number.POSITIVE_INFINITY;
  for (const p of prepared) {
    if (p.task.deadline <= block.start || p.min === 0 || impossible.has(p.task.id)) continue;
    minSlack = Math.min(minSlack, (status.get(p.task.id) as TaskStatus).slack);
  }
  const ownStatus = status.get(block.taskId) as TaskStatus;
  // If some minimum already does not fit, every block before its deadline that it
  // could use is needed. Time it could not take (its once-a-day routine already ran
  // that day, a free-time evening for study) does not make the block critical.
  const shortAfter = prepared.some(
    (p) =>
      p.task.deadline > block.start &&
      !impossible.has(p.task.id) &&
      (status.get(p.task.id) as TaskStatus).minDeficit > 0 &&
      couldUse(p, block),
  );
  if (shortAfter || ownStatus.minDeficit > 0 || (own.min > 0 && minSlack < length))
    return "critical";
  if (minSlack < settings.warnSlackMinutes) return "warn";
  return "ok";
}
