import type { Slot } from "./availability.js";
import type { Board, Prepared } from "./board.js";
import type { Eligibility, Range } from "./eligibility.js";
import { localParts } from "./time.js";
import { type Level, MINUTE, type PlanBlock, type Settings, type TaskStatus } from "./types.js";

export function collectBlocks(board: Board): PlanBlock[] {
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

type Room = (p: Prepared, skip: boolean, range: Range | null) => { own: number; capacity: number };

/**
 * A task's own room and the room of every task so far, walking each slot (the general
 * case: avoided times and valid hours make a task's slots no range of positions).
 */
function walkRoom(
  board: Board,
  eligible: Pick<Eligibility, "at" | "slot">,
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

export function statuses(
  prepared: Prepared[],
  board: Board,
  eligible: Pick<Eligibility, "at" | "slot" | "range">,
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

export function blockLevel(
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

/** Its level, and whether it is a review day before an exam. */
export function markBlock(
  b: PlanBlock,
  level: PlanBlock["level"],
  prepared: Prepared[],
  timezone: string,
): void {
  b.level = level;
  if (isReviewBlock(prepared, b, timezone)) b.review = true;
}

/** Whether `p` could take any of the block's time if it were skipped. */
export function blockUse(board: Board, eligible: Eligibility) {
  const { slotMinutes } = board;
  const slotAt = new Map(board.slots.map((s, i) => [s.start, i]));
  return (p: Prepared, block: PlanBlock): boolean => {
    for (let t = block.start; t < block.end; t += slotMinutes * MINUTE) {
      const at = slotAt.get(t) ?? -1;
      const slot = board.slots[at];
      if (!slot || !eligible.at(p, at, false)) continue;
      const perDay = p.task.maxPerDayMinutes;
      const today = board.dayTask.get(`${p.task.id}|${slot.date}`) ?? 0;
      if (perDay === undefined || today + slotMinutes <= perDay) return true;
    }
    return false;
  };
}
