import type { Slot } from "./availability.js";
import type { Board, Prepared } from "./board.js";
import type { ScheduleInput } from "./scheduler.js";
import { weekdayOf } from "./time.js";
import type { Task } from "./types.js";

export interface Range {
  lo: number;
  hi: number;
}

/** Which slots each task may use, and how much of them is still free. */
export interface Eligibility {
  at: (p: Prepared, i: number, strict: boolean) => boolean;
  slot: (p: Prepared, s: Slot, strict: boolean) => boolean;
  mask: (p: Prepared, strict: boolean) => Uint8Array;
  range: (p: Prepared) => Range | null;
  /** Free slots `p` may use now, in minutes. */
  freeFor: (p: Prepared, strict: boolean) => number;
}

export function eligibilityOf(input: ScheduleInput, board: Board): Eligibility {
  const { now } = input;
  const { slotMinutes } = board;
  const usesFreeTime = (p: Prepared, strict: boolean): boolean =>
    !p.activity.academic || (!strict && !!input.allowFreeTime);
  const eligibleSlot = (p: Prepared, slot: Slot, strict: boolean): boolean =>
    slot.start >= Math.max(now, p.task.earliestStart ?? now) &&
    slot.end <= p.task.deadline &&
    !(p.task.avoid ?? []).some((a) => slot.start < a.end && slot.end > a.start) &&
    insideHours(p.task, slot, slotMinutes) &&
    (!slot.soft || usesFreeTime(p, strict));

  /**
   * The slots a task may use, as a range of positions, when that is all its rules are (a
   * time window and the free-time rule: no avoided times or valid hours) and the slots are
   * in order: then the room left for it is a range sum, not a walk over every slot.
   */
  const ranges: (Range | null | undefined)[] = [];
  const rangeOf = (p: Prepared): Range | null => {
    let r = ranges[p.index];
    if (r === undefined) {
      r = positionsOf(board, p.task, now);
      ranges[p.index] = r;
    }
    return r;
  };

  // Whether a task may use a slot depends on neither the board nor the other tasks, and
  // it is asked for every slot of every task at every try: worked out once per task.
  const masks: (Uint8Array | undefined)[] = [];
  const maskOf = (p: Prepared, strict: boolean): Uint8Array => {
    const key = p.index * 2 + (strict ? 1 : 0);
    let mask = masks[key];
    if (!mask) {
      const r = rangeOf(p);
      // A range of positions (outside free time for an academic task): no slot is asked.
      mask = r
        ? rangeMask(board, r, usesFreeTime(p, strict))
        : Uint8Array.from(board.slots, (slot) => (eligibleSlot(p, slot, strict) ? 1 : 0));
      masks[key] = mask;
    }
    return mask;
  };

  const freeFor = (p: Prepared, strict: boolean): number => {
    const r = rangeOf(p);
    if (r) {
      const tree = usesFreeTime(p, strict) ? board.freeAll : board.freeHard;
      return tree.range(r.lo, r.hi) * slotMinutes;
    }
    return freeInMask(board, maskOf(p, strict));
  };

  return {
    at: (p, i, strict) => maskOf(p, strict)[i] === 1,
    slot: eligibleSlot,
    mask: maskOf,
    range: rangeOf,
    freeFor,
  };
}

function positionsOf(board: Board, task: Task, now: number): Range | null {
  const from = Math.max(now, task.earliestStart ?? now);
  const simple = !task.avoid?.length && !task.validHours;
  if (!board.ordered || !simple || Number.isNaN(from) || Number.isNaN(task.deadline)) return null;
  return { lo: board.firstStartFrom(from), hi: board.firstEndAfter(task.deadline) };
}

function rangeMask(board: Board, r: Range, all: boolean): Uint8Array {
  const mask = new Uint8Array(board.slots.length);
  for (let i = r.lo; i < r.hi; i++) {
    if (all || !(board.slots[i] as Slot).soft) mask[i] = 1;
  }
  return mask;
}

function freeInMask(board: Board, mask: Uint8Array): number {
  let free = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 1 && board.owner[i] === null) free += board.slotMinutes;
  }
  return free;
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
