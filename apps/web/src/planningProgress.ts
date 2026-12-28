import { eventRole } from "./calendars.js";
import {
  addDays,
  effortRatio,
  localParts,
  MINUTE,
  type MinuteRange,
  type PlanBlock,
  type Task,
  weekdayOf,
  zonedInstant,
} from "./engine.js";
import { type AppData, type AppTask, taskTotal } from "./model.js";
import { pendingConfirmations, refreshPlan } from "./planning.js";
import { doneMinutes, endOfWeek, samples, standingCheckIns, weekStart } from "./planningUnits.js";
import { hiddenByHand, pastSubjectIds } from "./subjectTerm.js";

export interface TaskProgress {
  task: AppTask;
  totalMinutes: number;
  remainingMinutes: number;
  minRemainingMinutes: number;
  deadline: number;
  /** The learned effort ratio that adjusted the parts (only for tasks with parts). */
  ratio?: number;
}

/**
 * What a silo of the week holds when the plan cannot place all of it (SPEC §18 punto 19):
 * `placed` minutes of the task's blocks still ahead in the week, of the `of` the silo
 * shows. Only a weekly study silo or a delivery due inside that week, and only when the
 * plan is short of it (the same deficit that makes it «crítico» or offers options);
 * otherwise undefined: nothing to say when it all fits.
 */
export function siloWeekFit(
  data: AppData,
  now: number,
  p: TaskProgress,
  plan: {
    blocks: readonly PlanBlock[];
    status: readonly { taskId: string; targetDeficit: number }[];
  },
): { placed: number; of: number } | undefined {
  const tz = data.settings.timezone;
  const end = endOfWeek(tz, focusWeekAt(data, now));
  const weekly = p.task.kind === "habit" && !!p.task.study;
  if (!weekly && (p.task.kind === "habit" || p.deadline >= end)) return undefined;
  if (p.remainingMinutes <= 0) return undefined;
  const short = plan.status.find((s) => s.taskId === p.task.id)?.targetDeficit ?? 0;
  if (short <= 0) return undefined;
  // A silo made this week asks only the days that remain: the warning counts that part.
  const asked = p.remainingMinutes - creationWeekCut(p.task, p.totalMinutes, tz, now);
  if (asked <= 0) return undefined;
  const placed = plan.blocks
    .filter((b) => b.taskId === p.task.id && b.end > now && b.start < end)
    .reduce((sum, b) => sum + (b.end - b.start) / 60_000, 0);
  const rounded = Math.round(placed);
  return rounded < asked ? { placed: rounded, of: asked } : undefined;
}

/**
 * A delivery that will not fit in its plan, and the other delivery taking its hours: the one
 * with the most blocks before this one's deadline. Undefined when it fits, or when nobody
 * else is to blame (fixed events, the waking hours).
 */
export function siloCrowdedBy(
  data: AppData,
  now: number,
  taskId: string,
): { placed: number; of: number; by: string } | undefined {
  const { result } = refreshPlan(data, now);
  const p = progress(data, now, focusWeekAt(data, now)).find((x) => x.task.id === taskId);
  if (!p) return undefined;
  const fit = siloWeekFit(data, now, p, result);
  if (!fit) return undefined;
  const minutes = new Map<string, number>();
  for (const b of result.blocks) {
    if (b.taskId === taskId || b.end <= now || b.start >= p.deadline) continue;
    minutes.set(b.taskId, (minutes.get(b.taskId) ?? 0) + (b.end - b.start) / 60_000);
  }
  const top = [...minutes].sort((a, b) => b[1] - a[1]).at(0);
  const other = top && data.tasks.find((t) => t.id === top[0] && t.kind !== "habit");
  return other ? { ...fit, by: other.title } : undefined;
}

/**
 * Deliverables whose deadline passed before this week are "anteriores": they leave the
 * silos view once the week they were due in is over. Newest first.
 */
/** Tasks archived from a silo whose materia still exists (recovering one of a deleted materia would lead nowhere). */
export function archivedTasks(data: AppData): AppTask[] {
  return data.tasks.filter(
    (t) => t.status === "dropped" && data.activities.some((a) => a.id === t.activityId),
  );
}

export function splitPastSilos(items: TaskProgress[], tz: string, now: number) {
  const since = zonedInstant(tz, weekStart(tz, now), 0);
  const isPast = (p: TaskProgress) => p.task.kind !== "habit" && p.deadline < since;
  return {
    current: items.filter((p) => !isPast(p)),
    past: items.filter(isPast).sort((a, b) => b.deadline - a.deadline),
  };
}

/**
 * "2.º cuatrimestre 2026": January–July is the first, August–December the second, so
 * the year in the title is always the year of the dates below it.
 */
export function semesterLabel(tz: string, instant: number) {
  const [y, m] = localParts(tz, instant).date.split("-").map(Number) as [number, number];
  return m <= 7 ? `1.er cuatrimestre ${y}` : `2.º cuatrimestre ${y}`;
}

/**
 * Active, not paused or skipped this week, and not waiting in the Bandeja to be accepted
 * (SPEC §18.14): the planner works on it.
 */
export const isRunning = (task: AppTask, now: number) =>
  task.status === "active" && !task.needsReview && !task.paused && !((task.skipUntil ?? 0) > now);

/**
 * The sessions a habit asks of the week `now` is in. One made mid-week asks the share of
 * the days left, counting the day it was made: 3 a week made on Saturday leave 2 of 7
 * days, so 1 session. Rounded up, so a routine never starts with nothing to do, and it
 * never asks more than a day holds (the daily cap is sessions per week over 7, rounded
 * up). From the next week on, all of them. Study silos and habits from before the
 * creation date was kept ask the whole week.
 */
export function sessionsThisWeek(task: AppTask, tz: string, now: number): number {
  const full = task.sessionsPerWeek ?? 0;
  const made = task.createdAt;
  if (made === undefined || task.study) return full;
  if (made < zonedInstant(tz, weekStart(tz, now), 0) || made >= endOfWeek(tz, now)) return full;
  const daysLeft = 7 - ((localParts(tz, made).weekday + 6) % 7);
  return Math.min(full, Math.ceil((full * daysLeft) / 7));
}

/**
 * Minutes of a weekly study silo that the days left of its first week cannot ask (SPEC §18
 * punto 26): made on a Saturday, it asks the share of the days that remain, as a routine's
 * sessions do (`sessionsThisWeek`). Only the plan and its warnings use it: what the silo
 * shows as assigned does not change. 0 for any other task.
 */
export function creationWeekCut(task: AppTask, totalMinutes: number, tz: string, now: number) {
  const made = task.createdAt;
  if (made === undefined || task.kind !== "habit" || !task.study) return 0;
  if (made < zonedInstant(tz, weekStart(tz, now), 0) || made >= endOfWeek(tz, now)) return 0;
  const daysLeft = 7 - ((localParts(tz, made).weekday + 6) % 7);
  return totalMinutes - Math.min(totalMinutes, Math.ceil((totalMinutes * daysLeft) / 7));
}

/** Whether the week `weekAt` is in has a day or less left: advice for it comes too late. */
export const weekEnding = (tz: string, now: number, weekAt = now) =>
  endOfWeek(tz, weekAt) - now < 24 * 60 * MINUTE;

/**
 * The days of the week of `weekAt` a routine can still be done: from `now` (today counts
 * only while a whole session still fits in its valid hours) or from Monday of a later
 * week, to Sunday. A day the routine does not go («No ese día») or whose franja is shorter
 * than a session does not count.
 */
export function routineDaysLeft(data: AppData, task: AppTask, now: number, weekAt = now): number {
  const tz = data.settings.timezone;
  const hoursOf = data.activities.find((a) => a.id === task.activityId)?.validHours;
  const from = Math.max(now, zonedInstant(tz, weekStart(tz, weekAt), 0));
  const end = endOfWeek(tz, weekAt);
  const today = localParts(tz, from);
  let count = 0;
  for (let day = today.date; zonedInstant(tz, day, 0) < end; day = addDays(day, 1)) {
    const own = hoursOf?.days?.[weekdayOf(day)];
    if (own === null) continue;
    const range = own ?? hoursOf?.all ?? { start: 0, end: 24 * 60 };
    const at = day === today.date ? today : undefined;
    if (dayHolds(data, range, task.sessionMinutes ?? 0, at)) count += 1;
  }
  return count;
}

/**
 * Whether a franja still holds a whole session: for today (`at`), from now on and only
 * before the free-time hours (a session that would only fit there is not done).
 */
function dayHolds(
  data: AppData,
  range: MinuteRange,
  session: number,
  at?: { weekday: number; minuteOfDay: number },
): boolean {
  if (!at) return range.start + session <= range.end;
  const free = data.settings.week[at.weekday]?.freeFrom ?? 24 * 60;
  return Math.max(range.start, at.minuteOfDay) + session <= Math.min(range.end, free);
}

/** Whether a task is a routine: a habit of an activity that is a «rutina». */
export const isRoutine = (data: AppData, task: AppTask) =>
  task.kind === "habit" &&
  !task.study &&
  data.activities.find((a) => a.id === task.activityId)?.kind === "rutina";

/**
 * What a routine can hold in the week `weekAt` is in (SPEC §5.8): the sessions already
 * done plus the lesser of what is missing and the days it can still go, never more than
 * one a day. Any week, not only the one it was made in.
 */
export function routineCapacity(data: AppData, task: AppTask, now: number, weekAt = now): number {
  const full = task.sessionsPerWeek ?? 0;
  if ((task.sessionMinutes ?? 0) <= 0) return full;
  const done = Math.min(full, routineDone(data, task, now, weekAt));
  return done + Math.min(full - done, routineDaysLeft(data, task, now, weekAt));
}

/**
 * The sessions a routine asks of the week `weekAt` is in: all of them, but in the week it
 * was made, only what its days left can hold (it never starts with a complaint about days
 * that went by before it existed).
 */
export function routineSessions(data: AppData, task: AppTask, now: number, weekAt = now): number {
  const tz = data.settings.timezone;
  const made = task.createdAt;
  const inWeek =
    made !== undefined &&
    made >= zonedInstant(tz, weekStart(tz, weekAt), 0) &&
    made < endOfWeek(tz, weekAt);
  return inWeek ? routineCapacity(data, task, now, weekAt) : (task.sessionsPerWeek ?? 0);
}

/** A routine that is running and asks sessions of some length. */
export const runsAsRoutine = (data: AppData, task: AppTask, now: number) =>
  isRoutine(data, task) && (task.sessionMinutes ?? 0) > 0 && isRunning(task, now);

/**
 * The sessions of the week `weekAt` is in that are behind: checked ones and the past
 * blocks not yet answered (planned and over).
 */
export function routineDone(data: AppData, task: AppTask, now: number, weekAt = now): number {
  const tz = data.settings.timezone;
  const session = task.sessionMinutes ?? 0;
  const monday = zonedInstant(tz, weekStart(tz, weekAt), 0);
  const end = endOfWeek(tz, weekAt);
  const checked = session > 0 ? Math.floor(doneMinutes(data, task.id, monday) / session) : 0;
  const over = pendingConfirmations(data, now).filter(
    (b) => b.taskId === task.id && b.start >= monday && b.start < end,
  ).length;
  return checked + over;
}

/** The sessions a weekly habit asks of the week `weekAt` is in. */
const sessionsOf = (data: AppData, task: AppTask, now: number, weekAt: number) =>
  isRoutine(data, task)
    ? routineSessions(data, task, now, weekAt)
    : sessionsThisWeek(task, data.settings.timezone, weekAt);

/** Monday of next week (the one the weekly planning always works on). */
export function nextWeekStart(tz: string, now: number): string {
  return addDays(weekStart(tz, now), 7);
}

/**
 * An instant inside the week silos and widget show: the current one until the user has
 * planned the next (`settings.weekPlannedFor`), and the next one from then on.
 */
export function focusWeekAt(data: AppData, now: number): number {
  const tz = data.settings.timezone;
  const next = nextWeekStart(tz, now);
  return data.settings.weekPlannedFor === next ? zonedInstant(tz, next, 720) : now;
}

/** Parts' minutes adjusted by the learned ratio, never above the estimate (what the plan reserves). */
const scaled = (task: AppTask, minutes: number, ratio: number) =>
  Math.min(taskTotal(task), Math.round(minutes * ratio));

/**
 * Minutes of a routine's blocks of the week `weekAt` is in that are over and not answered
 * yet: like `routineDone`, they count as done until the user says otherwise (SPEC §5.8),
 * so the plan does not ask the same session again each time a block ends. A «No lo hice»
 * gives the session back. 0 for anything that is not a routine.
 */
function unansweredMinutes(data: AppData, task: AppTask, now: number, weekAt: number): number {
  if (!isRoutine(data, task)) return 0;
  const tz = data.settings.timezone;
  const monday = zonedInstant(tz, weekStart(tz, weekAt), 0);
  const end = endOfWeek(tz, weekAt);
  return pendingConfirmations(data, now)
    .filter((b) => b.taskId === task.id && b.start >= monday && b.start < end)
    .reduce((sum, b) => sum + (b.end - b.start) / MINUTE, 0);
}

/**
 * A routine's blocks that already ended, in the last day, and were not marked as not done:
 * they take that day's session (one a day, SPEC §5.8), so no other one is planned the same
 * day. Only a «No lo hice» frees the day, and then another session goes in if it still fits.
 */
export function routineWorkBehind(data: AppData, now: number): PlanBlock[] {
  const missed = new Set(
    standingCheckIns(data).flatMap((c) => (c.status === "missed" ? [c.blockId] : [])),
  );
  return data.plan.filter((b) => {
    if (b.end > now || b.end <= now - 1440 * MINUTE || missed.has(b.id)) return false;
    const task = data.tasks.find((t) => t.id === b.taskId);
    return !!task && isRoutine(data, task);
  });
}

/**
 * What counts toward a delivery's minimum is what lowers «Faltan»: with parts, the parts done
 * (by hand or by a record; minutes logged without parts move neither); without, the minutes
 * logged.
 */
export const minimumDone = (task: AppTask, logged: number): number =>
  task.units.length > 0
    ? task.units.filter((u) => !u.skipped && u.doneAt).reduce((n, u) => n + u.estimateMinutes, 0)
    : logged;

/**
 * What is left of each active task: its unmarked parts adjusted by the materia's learned
 * effort ratio (what the plan reserves, so «Faltan» and the calendar agree), or its estimate
 * minus what was logged. `weekAt`: an instant of the week the weekly habits are counted in (default `now`).
 */
export function progress(data: AppData, now: number, weekAt = now): TaskProgress[] {
  const effort = samples(data);
  // A materia in «Anteriores» (SPEC §18, «Materias anteriores») no longer asks its weekly
  // study; one sent there by hand is not taken anymore, so its entregas still ahead go too
  // (the ones already due stay, as history in Silos › «Ver anteriores»).
  const past = pastSubjectIds(data, now);
  const gone = (t: AppTask) =>
    past.has(t.activityId) &&
    (t.kind === "habit" || ((t.deadline ?? 0) > now && hiddenByHand(data, t.activityId, now)));
  return data.tasks
    .filter((t) => isRunning(t, now) && !(past.size > 0 && gone(t)))
    .map((task) =>
      task.kind === "habit"
        ? habitProgress(data, task, now, weekAt)
        : deliverableProgress(data, effort, task, now),
    );
}

/** A weekly habit's minutes of the week of `weekAt`. */
function habitProgress(data: AppData, task: AppTask, now: number, weekAt: number): TaskProgress {
  const tz = data.settings.timezone;
  const total = habitTotal(data, task, now, weekAt);
  const since = zonedInstant(tz, weekStart(tz, weekAt), 0);
  const left = Math.max(
    0,
    total - doneMinutes(data, task.id, since) - unansweredMinutes(data, task, now, weekAt),
  );
  return {
    task,
    totalMinutes: total,
    remainingMinutes: left,
    minRemainingMinutes: Math.min(left, task.minMinutes || total),
    deadline: endOfWeek(tz, weekAt),
  };
}

// A weekly study silo whose total was split by hand (SPEC §18.18) keeps those minutes,
// not the whole sessions that hold them.
// Saved before the exact total existed (estimate 0): its weekly hours are the minimum.
function habitTotal(data: AppData, task: AppTask, now: number, weekAt: number): number {
  if (task.study && task.estimateMinutes > 0) return task.estimateMinutes;
  if (task.study && task.minMinutes > 0) return task.minMinutes;
  return sessionsOf(data, task, now, weekAt) * (task.sessionMinutes ?? 0);
}

/** The minutes left in the parts still unmarked (left out ones are neither done nor missing). */
const unmarkedMinutes = (task: AppTask): number =>
  task.units.filter((u) => !u.skipped && !u.doneAt).reduce((sum, u) => sum + u.estimateMinutes, 0);

function deliverableProgress(
  data: AppData,
  effort: ReturnType<typeof samples>,
  task: AppTask,
  now: number,
): TaskProgress {
  // Hours and check-ins are both block time, break included (SPEC §18.17).
  const done = doneMinutes(data, task.id);
  const total = taskTotal(task);
  const parts = task.units.length > 0;
  // With parts, what is left is the parts still unmarked; the minutes logged already
  // marked them, so they are not taken off again. Without parts, the estimate minus
  // what was logged.
  const remaining = parts ? Math.min(total, unmarkedMinutes(task)) : Math.max(0, total - done);
  const doneMin = minimumDone(task, done);
  const ratio = parts ? effortRatio(effort, task.activityId) : undefined;
  const left = ratio === undefined ? remaining : scaled(task, remaining, ratio);
  return {
    task,
    totalMinutes: total,
    remainingMinutes: left,
    // As the planner takes it: never above what it reserves.
    minRemainingMinutes: Math.min(left, Math.max(0, task.minMinutes - doneMin)),
    deadline: task.deadline ?? endOfWeek(data.settings.timezone, now),
    ratio,
  };
}

/**
 * The total a silo shows next to what is left. With parts, «faltan» is the parts still
 * unmarked at the learned ratio (capped by the estimate), so the total is all the parts at
 * that ratio (same cap): an estimate above their sum would read as hours no part holds.
 */
export function shownTotal(p: TaskProgress): number {
  if (p.task.kind === "habit" || p.task.units.length === 0) return p.totalMinutes;
  const parts = p.task.units
    .filter((u) => !u.skipped)
    .reduce((sum, u) => sum + u.estimateMinutes, 0);
  return Math.max(p.remainingMinutes, Math.min(p.totalMinutes, Math.round(parts * (p.ratio ?? 1))));
}

/**
 * Weighed units still to study, in planner minutes. They are scaled so together with
 * the rest they never exceed what is left of the task (capped by its estimate), so
 * leaving some out never takes the time of the ones kept.
 */
function weighedUnits(p: TaskProgress, ratio: number, remaining: number) {
  if (!p.task.units.some((u) => u.weight !== undefined)) return undefined;
  const open = p.task.units.filter((u) => !u.doneAt && !u.skipped);
  const raw = (u: (typeof open)[number]) => u.estimateMinutes * ratio;
  const total = open.reduce((sum, u) => sum + raw(u), 0);
  const left = remaining;
  const scale = total > left && total > 0 ? left / total : 1;
  return open
    .filter((u) => u.weight !== undefined)
    .map((u) => ({
      id: u.id,
      title: u.title,
      // Like what is left: the learned effort ratio.
      minutes: Math.floor(raw(u) * scale),
      weight: u.weight as number,
    }));
}

/** Days before an exam its review sessions should fall on. */
export const REVIEW_DAYS_BEFORE = [7, 3, 1];

/** The exam's local date and its review dates still ahead. */
function examDays(tz: string, deadline: number, now: number) {
  const date = localParts(tz, deadline).date;
  const today = localParts(tz, now).date;
  const reviews = REVIEW_DAYS_BEFORE.map((d) => addDays(date, -d)).filter((d) => d >= today);
  return { date, reviews };
}

/** Days kept for one materia's exam: everything else stays away from them. */
export function keptDays(data: AppData, now: number) {
  const tz = data.settings.timezone;
  return data.tasks
    .filter((t) => t.exam && t.dayBeforeOnly && t.deadline && t.deadline > now && isRunning(t, now))
    .map((t) => {
      const before = addDays(examDays(tz, t.deadline as number, now).date, -1);
      return {
        activityId: t.activityId,
        span: { start: zonedInstant(tz, before, 0), end: zonedInstant(tz, before, 1440) },
      };
    });
}

/**
 * The first instant a deliverable can be worked on (§18.7): its own «puedo empezar»,
 * else its materia's; a date counts from that day's start, «N días antes» from the start
 * of that day before the deadline. Undefined: from now.
 */
export function earliestStartOf(data: AppData, task: AppTask): number | undefined {
  if (task.kind === "habit") return undefined;
  const rule = task.startAfter ?? data.activities.find((a) => a.id === task.activityId)?.startAfter;
  if (!rule || "now" in rule) return undefined;
  const tz = data.settings.timezone;
  if ("date" in rule) return zonedInstant(tz, rule.date, 0);
  if (task.deadline === undefined) return undefined;
  const day = localParts(tz, task.deadline).date;
  return zonedInstant(tz, addDays(day, -Math.max(0, Math.round(rule.daysBefore))), 0);
}

/**
 * A weekly silo spreads its sessions one a day; more sessions than days in a week
 * (running 8 times) need two on some days, so the daily cap grows to fit them.
 */
export function maxPerDay(task: AppTask): number | undefined {
  if (task.maxPerDayMinutes !== undefined || task.kind !== "habit") return task.maxPerDayMinutes;
  if (task.sessionMinutes === undefined) return undefined;
  return task.sessionMinutes * Math.max(1, Math.ceil((task.sessionsPerWeek ?? 0) / 7));
}

export function toEngineTasks(data: AppData, now: number): Task[] {
  const effort = samples(data);
  const tz = data.settings.timezone;
  const kept = keptDays(data, now);
  // What the planner reserves is what the screens show as «Faltan» (progress applies the
  // materia's learned effort ratio), so they cannot diverge.
  const cut = (p: TaskProgress) => creationWeekCut(p.task, p.totalMinutes, tz, now);
  const planned = (p: TaskProgress) => Math.max(0, p.remainingMinutes - cut(p));
  const plannedMin = (p: TaskProgress) => Math.max(0, p.minRemainingMinutes - cut(p));
  return progress(data, now)
    .filter((p) => p.deadline > now && (planned(p) > 0 || plannedMin(p) > 0))
    .map((p) => plannerTask(data, p, { now, effort, kept, planned, plannedMin }));
}

/** A weekly silo with its total reserves exactly that: the last session is shorter. */
const exactTotal = (t: AppTask): true | undefined =>
  (t.study && t.kind === "habit" && t.minMinutes > 0) || undefined;

/** Whether the task is a routine's habit (undefined, not false, when it is not). */
const isForgiving = (data: AppData, t: AppTask): true | undefined =>
  (t.kind === "habit" && data.activities.find((a) => a.id === t.activityId)?.kind === "rutina") ||
  undefined;

// An entrega can be handed in smaller: half its minimum, never below an hour
// (study time, planned as block time like the rest).
const mvpOf = (data: AppData, p: TaskProgress): number | undefined =>
  p.task.kind === "deliverable" && !isExam(data, p.task) && p.minRemainingMinutes > 60
    ? Math.max(60, Math.ceil(p.minRemainingMinutes / 2))
    : undefined;

function plannerTask(
  data: AppData,
  p: TaskProgress,
  ctx: {
    now: number;
    effort: ReturnType<typeof samples>;
    kept: ReturnType<typeof keptDays>;
    planned: (p: TaskProgress) => number;
    plannedMin: (p: TaskProgress) => number;
  },
) {
  const { now, effort, kept, planned, plannedMin } = ctx;
  const tz = data.settings.timezone;
  return {
    id: p.task.id,
    activityId: p.task.activityId,
    title: p.task.title,
    deadline: p.deadline,
    remainingMinutes: Math.ceil(planned(p)),
    minRemainingMinutes: Math.ceil(Math.min(planned(p), plannedMin(p))),
    sessionMinutes: p.task.sessionMinutes,
    // A weekly study silo with its total reserves exactly that: the last session is shorter.
    exactMinutes: exactTotal(p.task),
    maxPerDayMinutes: maxPerDay(p.task),
    priority: p.task.priority,
    earliestStart: earliestStartOf(data, p.task),
    // An entrega can be handed in smaller.
    mvpMinutes: mvpOf(data, p),
    // Exams with weighed units can leave the lightest ones out; a unit with no weight
    // is of unknown importance, so it is never offered to leave out.
    units: weighedUnits(p, effortRatio(effort, p.task.activityId), planned(p)),
    reviewDates:
      p.task.exam && p.task.deadline ? examDays(tz, p.task.deadline, now).reviews : undefined,
    avoid: kept.filter((day) => day.activityId !== p.task.activityId).map((day) => day.span),
    // A weekly silo's target is its sessions: options can lower only its minimum.
    fixedTarget: p.task.kind === "habit" || undefined,
    // A routine behind is not a minimum missing for the others (lateRoutines forgives it).
    forgiving: isForgiving(data, p.task),
    validHours: data.activities.find((x) => x.id === p.task.activityId)?.validHours,
  };
}

/** Titles of exams (not entregas): no "smaller version" of those. */
const EXAM = /(?<![\p{L}\p{N}])(parcial(es)?|ex[aá]men(es)?|pruebas?|final(es)?)(?![\p{L}\p{N}])/iu;

/** An exam has no smaller version to hand in: by its title or its calendar event. */
function isExam(data: AppData, task: AppTask): boolean {
  const event = task.sourceEventId && data.events.find((e) => e.id === task.sourceEventId);
  const role = event ? eventRole(data, event) : undefined;
  if (task.exam || role === "parcial") return true;
  // From an entrega or presentación, "final" is the last one, not an exam.
  const title =
    role === "entrega" || role === "presentacion"
      ? task.title.replace(/(?<![\p{L}\p{N}])final(es)?(?![\p{L}\p{N}])/giu, "")
      : task.title;
  return EXAM.test(title);
}
