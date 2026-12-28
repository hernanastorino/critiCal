import { visibleEvents } from "./calendars.js";
import {
  type Interval,
  localParts,
  MINUTE,
  moveSpot,
  overlaps,
  type PlanBlock,
  type ScheduleInput,
  type ScheduleResult,
  schedule,
  zonedInstant,
} from "./engine.js";
import { withHolidays } from "./holidays.js";
import { withLateNight } from "./lateNight.js";
import type { AppData, AppEvent, Proposal } from "./model.js";
import { travelOptions } from "./places.js";
import {
  MEAL_OVER_STUDY,
  overridesFor,
  plannerEvents,
  travelIntervals,
  withMeals,
} from "./planningDay.js";
import { mealTimes } from "./planningMeals.js";
import {
  earliestStartOf,
  isRunning,
  keptDays,
  routineWorkBehind,
  toEngineTasks,
} from "./planningProgress.js";
import { bedInstant, lateRoutines, nextWeekRoutines, withMissing } from "./planningShortfall.js";
import { endOfDay, standingCheckIns } from "./planningUnits.js";

export {
  awakeUntil,
  type EarlyTrip,
  earlyTrips,
  earlyTripText,
  eventsUnder,
  MEAL_NAMES,
  MEAL_OVER_STUDY,
  type MealDuring,
  mealsDuring,
  mealsOf,
  onFixedOrTrip,
  placeClash,
  placeClashes,
  travelIntervals,
  wakingDay,
  withMeals,
} from "./planningDay.js";
export {
  applyOption,
  DECISIONS_SHOWN_MS,
  type Decisions,
  type Displaced,
  decisions,
  displacedByRoutines,
  NEW_ROUTINE_MS,
  onlyImpossibleLeft,
  routinesBack,
  settledPlan,
  startAfterAt,
} from "./planningDecisions.js";
export {
  freezeMeals,
  keepStartedMeals,
  type MealOffer,
  mealOffers,
  mealOutOfOrder,
  mealOverPin,
  mealTimes,
  missedMeals,
  runAt,
} from "./planningMeals.js";
export {
  archivedTasks,
  creationWeekCut,
  earliestStartOf,
  focusWeekAt,
  isRoutine,
  isRunning,
  maxPerDay,
  nextWeekStart,
  progress,
  REVIEW_DAYS_BEFORE,
  routineCapacity,
  routineDaysLeft,
  routineDone,
  routineSessions,
  routineWorkBehind,
  semesterLabel,
  sessionsThisWeek,
  shownTotal,
  siloCrowdedBy,
  siloWeekFit,
  splitPastSilos,
  type TaskProgress,
  toEngineTasks,
  weekEnding,
} from "./planningProgress.js";
export {
  inboxResult,
  type RoutineShort,
  type RoutineWeek,
  routineShortfalls,
  routineWeek,
} from "./planningShortfall.js";
export {
  blockStartOf,
  doneMinutes,
  endOfDay,
  endOfWeek,
  isUndoCopy,
  latestCheckIns,
  settleUnits,
  sleptBlockIds,
  standingCheckIns,
  weekDates,
  weekStart,
  withHandMarks,
  withOrphanMarks,
} from "./planningUnits.js";

const HORIZON_DAYS = 14;

/** Never plan further than this, even for far deadlines. */
const MAX_HORIZON_DAYS = 90;

export function scheduleInput(data: AppData, now: number, frozen: PlanBlock[]): ScheduleInput {
  const tasks = toEngineTasks(data, now);
  const behind = routineWorkBehind(data, now);
  // Reach the furthest deadline so its capacity (and slack) is complete.
  const horizonEnd = Math.min(
    now + MAX_HORIZON_DAYS * 1440 * MINUTE,
    Math.max(now + HORIZON_DAYS * 1440 * MINUTE, ...tasks.map((t) => t.deadline)),
  );
  return {
    now,
    horizonEnd,
    settings: withMeals(data.settings),
    activities: data.activities,
    tasks,
    events: plannerEvents(data),
    travel: travelOptions(data),
    frozen,
    ...(behind.length > 0 ? { pastWork: behind } : {}),
    overrides: overridesFor(data, now, now, horizonEnd),
    allowFreeTime: (data.freeTimeUntil ?? 0) > now,
    maxActivitiesPerDay: (data.relaxContextUntil ?? 0) > now ? Number.POSITIVE_INFINITY : undefined,
  };
}

export interface PlanResult extends ScheduleResult {
  /** What the Bandeja asks about, when it is not all of it (`inboxResult`). */
  inbox?: ScheduleResult;
}

export interface Refresh {
  plan: PlanBlock[];
  proposal?: Proposal;
  input: ScheduleInput;
  result: PlanResult;
}

/**
 * Re-plans from `now`. Past blocks stay as history. Today's upcoming blocks stay
 * put; if a new event clashes with one, the re-plan becomes a proposal instead.
 */
export const isPinned = (b: PlanBlock) => b.id.startsWith("pin:");

export const pinId = (taskId: string, start: number) => `pin:${taskId}@${start}`;

/** A block moved by hand to `start` (same length), pinned there. */
export function pinBlock(block: PlanBlock, start: number): PlanBlock {
  return {
    ...block,
    id: pinId(block.taskId, start),
    start,
    end: start + (block.end - block.start),
    frozen: undefined,
  };
}

/**
 * Upcoming pins that a calendar event now overlaps; they stay until the user acts. A
 * flexible event under a pin comes with `moveTo`, the free time closest to it, to
 * propose moving the event instead.
 */
export function pinClashes(
  data: AppData,
  now: number,
  planned?: ScheduleInput,
): { pin: PlanBlock; event: AppEvent; moveTo?: Interval }[] {
  const busy = visibleEvents(data).filter((e) => e.busy && !e.allDay);
  // Pins of paused, skipped or ended silos are not on the plan, so they cannot clash.
  const running = new Set(data.tasks.filter((t) => isRunning(t, now)).map((t) => t.id));
  const clashes = (data.pins ?? []).flatMap((pin) => {
    if (!running.has(pin.taskId)) return [];
    const event = pin.end > now ? busy.find((e) => overlaps(e, pin)) : undefined;
    return event ? [{ pin, event }] : [];
  });
  if (!clashes.some((c) => c.event.flexible && c.event.start > now)) return clashes;
  const input = planned ?? refreshPlan(data, now).input;
  return clashes.map((c) => {
    if (!c.event.flexible || c.event.start <= now) return c;
    const event = input.events.find((e) => e.id === c.event.id);
    const moveTo = event && moveSpot(input, event);
    return moveTo ? { ...c, moveTo } : c;
  });
}

/**
 * Minimums that the upcoming pins put out of reach: what each task misses with them,
 * beyond what it would miss if the plan were free to place those blocks itself.
 */
export function pinShortfall(
  data: AppData,
  now: number,
  withPins: ScheduleResult = refreshPlan(data, now).result,
) {
  const pins = (data.pins ?? []).filter((p) => p.start > now);
  if (pins.length === 0) return { pins, short: [] };
  const free = refreshPlan({ ...data, pins: (data.pins ?? []).filter((p) => p.start <= now) }, now)
    .result.status;
  const unpinned = new Map(free.map((s) => [s.taskId, s.minDeficit]));
  const short = withPins.status
    .map((s) => ({ taskId: s.taskId, minutes: s.minDeficit - (unpinned.get(s.taskId) ?? 0) }))
    .filter((s) => s.minutes > 0);
  return { pins, short };
}

/**
 * The blocks without the ones on top of another. Two writers (two devices, or one and the
 * server) that re-plan at once leave the blocks of both plans in the database: the one that
 * starts first stays, the same on every device, and the other is planned again.
 */
function apart(blocks: PlanBlock[], now: number): PlanBlock[] {
  const kept: PlanBlock[] = [];
  const order = (a: PlanBlock, b: PlanBlock) =>
    Number(b.start <= now) - Number(a.start <= now) || a.start - b.start || (a.id < b.id ? -1 : 1);
  for (const b of [...blocks].sort(order)) if (!kept.some((k) => overlaps(k, b))) kept.push(b);
  return kept.length === blocks.length ? blocks : kept;
}

export function refreshPlan(data: AppData, now: number): Refresh {
  const tz = data.settings.timezone;
  const todayEnd = endOfDay(tz, now);
  const active = new Set(data.tasks.filter((t) => isRunning(t, now)).map((t) => t.id));
  const busy = visibleEvents(data).filter((e) => e.busy && !e.allDay);
  const past = data.plan.filter((b) => b.end <= now);
  // The block in progress stays also when its task was just closed, archived or paused.
  const known = new Set(data.tasks.map((t) => t.id));
  const stays = (b: PlanBlock) => active.has(b.taskId) || (b.start <= now && known.has(b.taskId));
  const today = data.plan.filter((b) => b.end > now && b.start < todayEnd && stays(b));
  // Blocks the user placed by hand stay exactly where they are.
  const pins = (data.pins ?? []).filter((b) => b.end > now && stays(b));
  // One in progress stays also under a pin that lands on it.
  const covered = (b: PlanBlock) => b.start > now && pins.some((p) => overlaps(p, b));
  const loose = today.filter((b) => !isPinned(b) && !covered(b));
  const unpinned = apart(loose, now);
  // Days kept for another materia's exam count as taken, like a busy event (also for
  // blocks of tasks with nothing left to plan).
  const kept = keptDays(data, now);
  // By the task's current materia: a block keeps the one it was planned with.
  const activityOf = (b: PlanBlock) =>
    data.tasks.find((t) => t.id === b.taskId)?.activityId ?? b.activityId;
  const reserved = (b: PlanBlock) =>
    kept.some((k) => k.activityId !== activityOf(b) && overlaps(k.span, b));
  // A trip kept since (a new place, longer minutes) takes that time as an event does.
  const trips = travelIntervals(data);
  const clashes = (b: PlanBlock) =>
    busy.some((e) => overlaps(e, b)) || trips.some((t) => overlaps(t, b));
  // A meal of today on top of a block (moved there by hand, or with no room) takes
  // that time: the block is planned again, as a proposal since it is today (§5.7).
  const meals = mealTimes(data, now, now, todayEnd).flatMap((m) => (m.at ? [m.at] : []));
  const eats = (b: PlanBlock) => meals.some((m) => overlaps(m, b));
  // A block of today before its task can start (a «puedo empezar» set since) goes, as
  // a proposal since it is today (§5.7, §18.7).
  const tooEarly = (b: PlanBlock) => {
    const task = data.tasks.find((t) => t.id === b.taskId);
    const from = task && earliestStartOf(data, task);
    return from !== undefined && b.start < from;
  };
  // A later wake-up (a late night, or one set by hand) frees the blocks it now falls
  // before; they are planned again instead of staying put.
  const date = localParts(tz, now).date;
  const lateOverrides = withLateNight(data, now);
  const dayOverride = (
    data.preferences?.holidaysOff === false
      ? lateOverrides
      : withHolidays(lateOverrides, tz, now, now)
  ).find((o) => o.date === date);
  const routine = data.settings.week[dayOverride?.asWeekday ?? localParts(tz, now).weekday];
  // Work starts after the morning routine, as the planner counts it.
  const plannableAt =
    dayOverride?.wake === undefined
      ? undefined
      : zonedInstant(tz, date, dayOverride.wake) +
        Math.max(0, routine?.morningMinutes ?? 0) * MINUTE;
  // Going to bed earlier (set by hand) frees the blocks that now end after it.
  const bedAt = bedInstant(tz, date, dayOverride, routine);
  const afterBed = (b: PlanBlock) => b.start > now && bedAt !== undefined && b.end > bedAt;
  const displaced = (b: PlanBlock) =>
    afterBed(b) || (plannableAt !== undefined && b.start > now && b.start < plannableAt);
  // Displaced blocks are planned again anyway: never a conflict to ask about.
  const conflicts = unpinned.filter(
    (b) => !displaced(b) && (clashes(b) || reserved(b) || eats(b) || tooEarly(b)),
  );
  const keep = [...unpinned.filter((b) => !conflicts.includes(b) && !displaced(b)), ...pins];

  const input = scheduleInput(data, now, keep);
  const next = nextWeekRoutines(data, now, input, keep);
  // Their time is taken before the studies are placed; as another task's, so they do not
  // count as this week's sessions.
  const held = next.blocks.map((b) => ({ ...b, taskId: `${b.taskId}#next` }));
  const main = schedule({ ...input, frozen: [...keep, ...held] });
  const placed = main.blocks.filter((b) => !b.taskId.endsWith("#next"));
  const result = withMissing(
    lateRoutines(data, {
      ...main,
      blocks: [...placed, ...next.blocks].sort((a, b) => a.start - b.start),
    }),
    next.missing,
  );
  const plan = [...past, ...result.blocks.map((b) => ({ ...b, frozen: undefined }))];
  if (conflicts.length === 0) return { plan, input, result };

  const names = conflicts.map(
    (b) => data.tasks.find((t) => t.id === b.taskId)?.title ?? "un bloque",
  );
  return {
    plan: [
      ...past,
      ...keep,
      ...conflicts,
      // Until the proposal is answered, today stays as it was, displaced blocks included.
      // (past bedtime nothing stays: it would be studying while asleep).
      ...unpinned.filter((b) => displaced(b) && !afterBed(b)),
      // schedule() echoes frozen blocks, so pins on later days are already in keep.
      ...plan.filter((b) => b.start >= todayEnd && !keep.some((k) => k.id === b.id)),
    ],
    input,
    result,
    proposal: {
      id: `conflict@${now}`,
      message: conflicts.some(clashes)
        ? `Un evento nuevo pisa ${names.join(", ")}. ¿Reacomodo el día?`
        : conflicts.some(eats)
          ? `${MEAL_OVER_STUDY} ${names.join(", ")}. ¿Reacomodo el día?`
          : conflicts.some(tooEarly)
            ? `${names.join(", ")} todavía no se puede empezar. ¿Reacomodo el día?`
            : `Hoy quedó reservado para un parcial y tiene ${names.join(", ")}. ¿Reacomodo el día?`,
      plan,
      conflicts: conflicts.map((b) => b.id),
      createdAt: now,
    },
  };
}

/** Past blocks with no check-in yet. */
export function pendingConfirmations(data: AppData, now: number): PlanBlock[] {
  const answered = new Set(standingCheckIns(data).map((c) => c.blockId));
  return data.plan
    .filter((b) => b.end <= now && !answered.has(b.id))
    .sort((a, b) => a.start - b.start);
}
