import type { Slot } from "./availability.js";
import type { Board, Prepared } from "./board.js";
import type { Eligibility } from "./eligibility.js";
import type { Fit } from "./fit.js";
import type { ScheduleInput } from "./scheduler.js";
import { localParts } from "./time.js";
import { type Activity, MINUTE } from "./types.js";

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

/** What placing a task needs from the pass of the plan it is part of. */
export interface Pass {
  input: ScheduleInput;
  board: Board;
  eligible: Eligibility;
  fit: Fit;
  activityById: ReadonlyMap<string, Activity>;
}

/** Places sessions of a task up to `goal` minutes; `guard`: keep the other minimums. */
export type Place = (p: Prepared, goal: number, guard: boolean) => void;

export function placerOf(pass: Pass, prepared: readonly Prepared[]): Place {
  const { input, board, eligible, fit } = pass;
  const candidates = candidatesOf(pass, scorerOf(pass, prepared));

  const assign = (p: Prepared, start: number, length: number) => {
    for (let j = start; j < start + length; j++) board.assign(j, p);
    fit.addDone(p, length * board.slotMinutes);
  };
  const unassign = (p: Prepared, start: number, length: number) => {
    for (let j = start; j < start + length; j++) board.unassign(j, p);
    fit.addDone(p, -length * board.slotMinutes);
  };

  /** The best slot for one length that keeps the other minimums (when guarded). */
  const takeLength = (p: Prepared, length: number, strict: boolean, way: Way): boolean => {
    for (const c of candidates(p, length, strict, way.urgent)) {
      assign(p, c.start, length);
      if (!way.guard || fit.minimumsFit()) return true;
      unassign(p, c.start, length);
    }
    return false;
  };
  const takeKeeping = (p: Prepared, lengths: number[], way: Way): boolean =>
    (input.allowFreeTime ? [true, false] : [true]).some((strict) =>
      lengths.some((length) => takeLength(p, length, strict, way)),
    );
  /** Nothing keeps every other minimum intact: take the best slot anyway. */
  const takeAnyway = (p: Prepared, lengths: number[]): boolean =>
    lengths.some((length) => {
      const c = candidates(p, length, false, true)[0];
      if (!c) return false;
      assign(p, c.start, length);
      return true;
    });

  return (p, goal, guard) => {
    // Tight tasks get pulled early; relaxed ones spread out.
    const free = eligible.freeFor(p, true);
    const urgent = guard && free - goal < 4 * p.chunkSlots * board.slotMinutes;
    for (let attempt = 0; attempt < 1000; attempt++) {
      const missing = goal - p.done.minutes;
      if (missing <= 0) return;
      const lengths = sessionLengths(p, missing, board.slotMinutes);
      const done = takeKeeping(p, lengths, { guard, urgent }) || (guard && takeAnyway(p, lengths));
      if (!done) return;
    }
  };
}

interface Way {
  guard: boolean;
  urgent: boolean;
}

/** The session lengths to try, in slots, longest first. */
function sessionLengths(p: Prepared, missing: number, slotMinutes: number): number[] {
  // A session is always whole: its last one is not cut to what is missing (unless the
  // task asks exact minutes: then the last one is as short as what is left).
  const whole = !!p.task.sessionMinutes && !p.task.exactMinutes;
  if (whole) return [p.chunkSlots];
  return range(Math.min(p.chunkSlots, Math.ceil(missing / slotMinutes)), 1);
}

function range(from: number, to: number): number[] {
  const out: number[] = [];
  for (let i = from; i >= to; i--) out.push(i);
  return out;
}

type Scorer = (p: Prepared, start: number, length: number, urgent: boolean) => number | null;

/** Whether the run of slots is free, contiguous and usable by the task. */
function isOpen(board: Board, mask: Uint8Array, start: number, length: number): boolean {
  for (let j = start; j < start + length; j++) {
    if (board.owner[j] !== null || mask[j] !== 1) return false;
    if (j > start && !board.contiguous(j - 1)) return false;
  }
  return true;
}

function candidatesOf({ board, eligible }: Pass, score: Scorer) {
  return (p: Prepared, length: number, strict: boolean, urgent: boolean) => {
    const out: { start: number; score: number }[] = [];
    const mask = eligible.mask(p, strict);
    // A task whose slots are a range of positions has none to try outside it.
    const window = eligible.range(p) ?? { lo: 0, hi: board.slots.length };
    const last = Math.min(board.slots.length, window.hi);
    for (let i = window.lo; i + length <= last; i++) {
      if (!isOpen(board, mask, i, length)) continue;
      const s = score(p, i, length, urgent);
      if (s !== null) out.push({ start: i, score: s });
    }
    return out.sort((a, b) => a.score - b.score || a.start - b.start);
  };
}

function scorerOf(pass: Pass, prepared: readonly Prepared[]): Scorer {
  const { input, board, activityById } = pass;
  const { settings, now } = input;
  const { slotMinutes } = board;
  const maxActivities = input.maxActivitiesPerDay ?? settings.maxActivitiesPerDay;
  const academic = (activityId: string) => activityById.get(activityId)?.academic ?? true;
  const taskActivity = new Map(prepared.map((p) => [p.task.id, p.activity.id]));
  const activityOf = (taskId: string) => taskActivity.get(taskId);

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

  /** How many of the next slots, one way, hold the same activity without a gap. */
  const runFrom = (p: Prepared, from: number, step: 1 | -1): number => {
    let run = 0;
    // The pair of slots that must touch starts at `i` backwards, at `i - 1` forwards.
    const link = step === 1 ? -1 : 0;
    for (let i = from; i >= 0 && i < board.slots.length && board.contiguous(i + link); i += step) {
      const o = board.owner[i];
      if (!o || activityOf(o) !== p.activity.id) break;
      run++;
    }
    return run;
  };
  // Same-activity run including neighbours must respect the session cap.
  // Nor does the session cap sit under one whole session (see the day's cap below).
  const fitsSession = (p: Prepared, start: number, length: number): boolean => {
    const run = length + runFrom(p, start - 1, -1) + runFrom(p, start + length, 1);
    const cap = Math.max(p.activity.maxSessionMinutes, p.chunkSlots * slotMinutes);
    return run * slotMinutes <= cap;
  };
  // A session of 45 min on 30-min slots is two slots (60 min): the day's cap never sits
  // under one whole session, or a routine of 45 min could not be placed on any day.
  const fitsDay = (p: Prepared, date: string, length: number): boolean => {
    const perDay = p.task.maxPerDayMinutes;
    if (perDay === undefined) return true;
    const today = board.dayTask.get(`${p.task.id}|${date}`) ?? 0;
    return today + length * slotMinutes <= Math.max(perDay, p.chunkSlots * slotMinutes);
  };

  const neighbourScore = (p: Prepared, start: number, length: number): number => {
    const before = start > 0 && board.contiguous(start - 1) ? board.owner[start - 1] : null;
    const after = board.contiguous(start + length - 1) ? board.owner[start + length] : null;
    let s = 0;
    for (const n of [before, after]) {
      if (!n) continue;
      if (n === p.task.id) s += W.continuesTask;
      else if (activityOf(n) !== p.activity.id) s += W.contextSwitch;
    }
    return s;
  };
  const outsidePreferred = (p: Prepared, start: number, length: number): boolean => {
    const pref = p.activity.preferred;
    if (!pref) return false;
    const first = board.slots[start] as Slot;
    const last = board.slots[start + length - 1] as Slot;
    return first.minuteOfDay < pref.start || last.minuteOfDay + slotMinutes > pref.end;
  };
  // The slot's calendar date: after midnight `date` is still the wake-up day.
  const isReviewDay = (p: Prepared, instant: number): boolean =>
    !!p.task.reviewDates?.includes(localParts(settings.timezone, instant).date);

  return (p, start, length, urgent) => {
    const first = board.slots[start] as Slot;
    if (!fitsSession(p, start, length) || !fitsDay(p, first.date, length)) return null;
    const mix = mixScore(p, first.date);
    if (mix === null) return null;
    let s = (board.dayLoad.get(first.date) ?? 0) + mix;
    s += neighbourScore(p, start, length);
    if (outsidePreferred(p, start, length)) s += W.outsidePreferred;
    for (let i = start; i < start + length; i++) if (board.slots[i]?.soft) s += W.freeTime;
    if (isReviewDay(p, first.start)) s += W.reviewDay;
    const daysOut = (first.start - now) / (1440 * MINUTE);
    s += daysOut * (urgent ? W.perDayLaterUrgent : W.perDayLater);
    return s;
  };
}
