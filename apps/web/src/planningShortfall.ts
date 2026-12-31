import {
  type DayOverride,
  localParts,
  MINUTE,
  type PlanBlock,
  type ScheduleInput,
  type ScheduleResult,
  schedule,
  scheduleAlone,
  zonedInstant,
} from "./engine.js";
import type { AppData, AppTask } from "./model.js";
import type { PlanResult } from "./planning.js";
import {
  nextWeekStart,
  routineCapacity,
  routineDone,
  routineSessions,
  runsAsRoutine,
  toEngineTasks,
} from "./planningProgress.js";
import { endOfWeek, weekStart } from "./planningUnits.js";
import { pastSubjectIds } from "./subjectTerm.js";

/** What a routine's week holds (SPEC §18 punto 13): the one count every screen reads. */
export interface RoutineWeek {
  taskId: string;
  activityId: string;
  name: string;
  /** Sessions the week asks (done, plus what is missing within the days that can still hold one). */
  wanted: number;
  /** Done (checked, or planned and already over). */
  done: number;
  /** Still planned from now to the end of that week. */
  planned: number;
  /** `done + planned`, never above `wanted`: what the week really holds. */
  placed: number;
  /** It is the week after the one under way, not this one. */
  next: boolean;
  /**
   * Why it falls short, when it does and the plan is known: `own` it would not fit with
   * nothing else to do (the days or its franja do not hold it), `others` the other tasks
   * take the room.
   */
  reason?: "own" | "others";
}

/** A routine whose week has no room for all its sessions: `placed` of `wanted` go in. */
export type RoutineShort = RoutineWeek;

/**
 * The count of one routine in the week `weekAt` is in: done, planned and what fits. With
 * the plan's `input`, a short week of the current week also says whether it would fit
 * with nothing else to do (the same «alone» plan the options use).
 */
export function routineWeek(
  data: AppData,
  now: number,
  blocks: readonly PlanBlock[],
  task: AppTask,
  input?: ScheduleInput,
  weekAt = now,
): RoutineWeek | undefined {
  const activity = data.activities.find((a) => a.id === task.activityId);
  if (!activity || !runsAsRoutine(data, task, now)) return undefined;
  const tz = data.settings.timezone;
  const wanted = routineSessions(data, task, now, weekAt);
  // The whole week as the grid shows it: sessions done, past blocks not yet answered
  // (planned and over) and the blocks still planned.
  const done = routineDone(data, task, now, weekAt);
  const planned = plannedIn(data, blocks, task, now, weekAt);
  const week: RoutineWeek = {
    taskId: task.id,
    activityId: activity.id,
    name: activity.name,
    wanted,
    done,
    planned,
    placed: Math.min(wanted, done + planned),
    next: weekAt >= endOfWeek(tz, now),
  };
  const reason =
    week.placed < wanted ? shortReason(data, now, week, task, input, weekAt) : undefined;
  return reason ? { ...week, reason } : week;
}

/** The blocks of a task still planned from `now` in the week `weekAt` is in. */
function plannedIn(
  data: AppData,
  blocks: readonly PlanBlock[],
  task: AppTask,
  now: number,
  weekAt: number,
): number {
  const tz = data.settings.timezone;
  const monday = zonedInstant(tz, weekStart(tz, weekAt), 0);
  const end = endOfWeek(tz, weekAt);
  return blocks.filter(
    (b) => b.taskId === task.id && b.end > now && b.start >= monday && b.start < end,
  ).length;
}

/** Why a routine's week falls short: it would not fit even alone (`own`), or others take the room. */
function shortReason(
  data: AppData,
  now: number,
  week: RoutineWeek,
  task: AppTask,
  input: ScheduleInput | undefined,
  weekAt: number,
): "own" | "others" | undefined {
  // The days (or the franja) do not hold them: it would not fit with nothing else to do.
  if (routineCapacity(data, task, now, weekAt) < week.wanted) return "own";
  if (!input || weekAt !== now) return undefined;
  const alone = plannedIn(data, scheduleAlone(input, task.id).blocks, task, now, weekAt);
  return week.done + alone < week.wanted ? "own" : "others";
}

/**
 * Routines that do not fit whole in the week under way: what the plan really placed for
 * the rest of the week, against the sessions it asks. Paused and skipped ones are not
 * running, so they never show.
 */
export function routineShortfalls(
  data: AppData,
  now: number,
  blocks: readonly PlanBlock[],
  input?: ScheduleInput,
): RoutineShort[] {
  return data.tasks.flatMap((task) => {
    const week = routineWeek(data, now, blocks, task, input);
    return week && week.placed < week.wanted ? [week] : [];
  });
}

/**
 * The routines of the week after this one (SPEC §5.8): the plan always has this week and
 * the whole next one, Monday to Sunday, whatever the day. A routine is not left to what
 * the studies leave free: its next-week sessions are placed first, around the events
 * and what is already fixed for today, within its valid hours, its excluded days and its
 * daily cap, and the main plan then works around them. Past days are never touched.
 * `missing` is what could not be placed (target minutes by routine): it is reported with
 * the rest of what does not fit.
 */
export function nextWeekRoutines(
  data: AppData,
  now: number,
  input: ScheduleInput,
  keep: PlanBlock[],
): { blocks: PlanBlock[]; missing: Map<string, number> } {
  const none = { blocks: [], missing: new Map<string, number>() };
  const tz = data.settings.timezone;
  const monday = zonedInstant(tz, nextWeekStart(tz, now), 0);
  // The «Anteriores» are worked out on the whole data: with the habits alone, a materia whose
  // evaluations are all behind would read as new.
  const past = pastSubjectIds(data, monday + 720 * MINUTE);
  const habits = new Set(
    data.tasks.filter((t) => t.kind === "habit" && !past.has(t.activityId)).map((t) => t.id),
  );
  if (habits.size === 0) return none;
  // Counted as the first moment of that week: a routine left out «this week only» is back.
  // Its blocks already in the plan are a guess being made again, not sessions over: seen
  // from Monday noon they would read as done and unanswered.
  const weekData = {
    ...data,
    tasks: data.tasks.filter((t) => habits.has(t.id)),
    plan: data.plan.filter((b) => b.start < monday),
  };
  const tasks = toEngineTasks(weekData, monday + 720 * MINUTE).map((t) => ({
    ...t,
    earliestStart: Math.max(t.earliestStart ?? 0, monday),
  }));
  if (tasks.length === 0) return none;
  // What is fixed for today only takes room: a routine's block of today is not one of
  // next week's sessions.
  const taken = keep.map((b) => (habits.has(b.taskId) ? { ...b, taskId: `${b.taskId}#now` } : b));
  const second = schedule({
    ...input,
    horizonEnd: endOfWeek(tz, monday),
    tasks,
    frozen: taken,
  });
  const have = new Set(keep.map((b) => b.id));
  const blocks = second.blocks.filter(
    (b) => habits.has(b.taskId) && b.start >= monday && !have.has(b.id),
  );
  const missing = new Map(
    second.status.filter((s) => s.targetDeficit > 0).map((s) => [s.taskId, s.targetDeficit]),
  );
  return { blocks, missing };
}

const fits = (status: ScheduleResult["status"]) => status.every((s) => s.minDeficit === 0);

/**
 * What the next week's routines could not place counts as missing, like anything that does
 * not fit. One that asks nothing more of this week has no status yet: it gets one.
 */
export function withMissing(result: ScheduleResult, missing: Map<string, number>): PlanResult {
  // A routine that fell behind is not reported as missing, so it is not why the plan fails
  // to fit either: it fits when no minimum is left short, this week or the next.
  if (missing.size === 0) return { ...result, feasible: fits(result.status) };
  const lacking = (s: ScheduleResult["status"][number]) => {
    const m = missing.get(s.taskId) ?? 0;
    return m > 0
      ? {
          ...s,
          minDeficit: s.minDeficit + m,
          targetDeficit: s.targetDeficit + m,
          level: "critical" as const,
        }
      : s;
  };
  const known = new Set(result.status.map((s) => s.taskId));
  const none = { scheduledMinutes: 0, minDeficit: 0, targetDeficit: 0, slack: 0 };
  const added = [...missing.keys()]
    .filter((taskId) => !known.has(taskId))
    .map((taskId) => lacking({ taskId, ...none, level: "ok" }));
  const own = result.status.map(lacking);
  const status = [...own, ...added];
  const inbox = { ...result, status: own, feasible: result.feasible || fits(own) };
  return { ...result, status, feasible: fits(status), inbox };
}

/**
 * The plan as the Bandeja asks about it: while this week fits, what only next week's
 * routines lack is not asked until that week comes (SPEC §5).
 */
export const inboxResult = (result: PlanResult): ScheduleResult => result.inbox ?? result;

/** When today's bedtime is, if an override sets it (as the planner reads it: at or before waking is after midnight). */
export function bedInstant(
  tz: string,
  date: string,
  override: DayOverride | undefined,
  routine: { wake: number } | undefined,
): number | undefined {
  if (override?.bed === undefined) return undefined;
  const wake = override.wake ?? routine?.wake ?? 0;
  return zonedInstant(tz, date, override.bed <= wake ? override.bed + 1440 : override.bed);
}

/**
 * A routine that fell behind in the week under way plans the sessions that fit in what is
 * left of it; one that would only fit in the free-time hours of its day (late, after
 * «freeFrom») is not done. What does not fit is not reported as missing: the Bandeja says
 * how many fit (SPEC §18 punto 13). Its sessions are never red: a routine is not a
 * deadline. The next week asks for all.
 */
export function lateRoutines(data: AppData, result: ScheduleResult): ScheduleResult {
  const late = new Set(
    data.tasks
      .filter(
        (t) =>
          t.kind === "habit" &&
          data.activities.find((a) => a.id === t.activityId)?.kind === "rutina",
      )
      .map((t) => t.id),
  );
  const tz = data.settings.timezone;
  const inFreeTime = (b: PlanBlock) => {
    const at = localParts(tz, b.start);
    return at.minuteOfDay >= (data.settings.week[at.weekday]?.freeFrom ?? 24 * 60);
  };
  const critical = result.blocks.filter((b) => late.has(b.taskId) && b.level === "critical");
  const dropped = critical.filter(inFreeTime);
  const short = result.status.some((s) => late.has(s.taskId) && s.minDeficit > 0);
  if (critical.length === 0 && !short) return result;
  return {
    ...result,
    blocks: result.blocks
      .filter((b) => !dropped.includes(b))
      .map((b) => (critical.includes(b) ? { ...b, level: "ok" as const } : b)),
    status: result.status.map((s) =>
      late.has(s.taskId) ? { ...s, minDeficit: 0, targetDeficit: 0, level: "ok" as const } : s,
    ),
  };
}
