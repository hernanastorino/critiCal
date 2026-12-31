import { mergeChunk } from "./data.js";
import { localParts, type PlanBlock, zonedInstant } from "./engine.js";
import { stripBidi } from "./limits.js";
import {
  type AppData,
  type AppTask,
  type CheckIn,
  newId,
  pruneApplied,
  type Unit,
} from "./model.js";
import { keepPast } from "./pastGuard.js";
import { rekeySpots } from "./places.js";
import {
  endOfDay,
  freezeMeals,
  isRunning,
  keepStartedMeals,
  latestCheckIns,
  routinesBack,
  sleptBlockIds,
  standingCheckIns,
  withHandMarks,
} from "./planning.js";
import { refresh } from "./refresh.js";
import { apply } from "./store.js";
import type { Action } from "./storeActions.js";
import { batched, saved, versioned } from "./storeHistory.js";

/** A silo the plan can still put blocks for: running and not past its deadline. */
export const isPlannable = (t: AppTask, now: number) =>
  isRunning(t, now) && (t.deadline === undefined || t.deadline > now);

/** When a silo is closed, dropped or overdue, its future blocks (and pins) leave the plan. */
export function withoutFutureBlocks(data: AppData, task: AppTask, now: number): AppData {
  if (isPlannable(task, now)) return data;
  const stays = (b: { taskId: string; start: number }) => b.taskId !== task.id || b.start <= now;
  return { ...data, plan: data.plan.filter(stays), pins: (data.pins ?? []).filter(stays) };
}

/** `reducer`, telling the action's `onAfter` (if any) how the data stands right after it. */
export function withAfter(data: AppData, action: Action): AppData {
  const next = reducer(data, action);
  (action as { onAfter?: (after: AppData) => void }).onAfter?.(next);
  return next;
}

/** Applies `action` and records a plan version for the ones that can be undone. */
/** The names a form saves, without direction-changing characters (see `stripBidi`). */
function cleanNames(a: Action): Action {
  const unit = (u: Unit): Unit =>
    u.title === stripBidi(u.title) ? u : { ...u, title: stripBidi(u.title) };
  switch (a.type) {
    case "saveTask": {
      const task = { ...a.task, title: stripBidi(a.task.title), units: a.task.units.map(unit) };
      const activity = a.activity && { ...a.activity, name: stripBidi(a.activity.name) };
      return { ...a, task, activity };
    }
    case "saveActivity":
      return { ...a, activity: { ...a.activity, name: stripBidi(a.activity.name) } };
    case "savePlace":
      return {
        ...a,
        place: {
          ...a.place,
          name: stripBidi(a.place.name),
          address: a.place.address === undefined ? undefined : stripBidi(a.place.address),
          aliases: a.place.aliases.map(stripBidi),
        },
      };
    case "saveRoutine":
    case "newSubject":
    case "saveSpot":
      return { ...a, name: stripBidi(a.name) };
    default:
      return a;
  }
}

/** Actions that put back data whole, as it was: the past comes with them. */
const PAST_COMES_BACK = new Set<Action["type"]>([
  "replace",
  "chunk",
  "restoreActivity",
  "restoreState",
  "undoPlan",
]);

export function reducer(data: AppData, input: Action): AppData {
  const next = reduce(data, input);
  // Nothing before now moves, whatever the action (SPEC §5, «El pasado no se recalcula»).
  return next === data || PAST_COMES_BACK.has(input.type) ? next : keepPast(data, next, input.now);
}

function reduce(data: AppData, input: Action): AppData {
  // Old weeks coming in are not an action of the person: no freeze, no replan, no undo.
  if (input.type === "chunk") return mergeChunk(data, input.chunk);
  if (input.type === "batch") return batched(data, input);
  const action = cleanNames(input);
  // Old keys are fixed before planning, so the plan sees the saved minutes; a routine a
  // decision took out for a week comes back when that week is over.
  // The meals of the days gone by are written before anything else changes (SPEC §5).
  const frozen = freezeMeals(data, action.now);
  const base = routinesBack(rekeySpots(withHandMarks(frozen)), action.now);
  const changed = rekeySpots(versioned(base, action, apply(base, action)));
  // Changing Mi semana keeps today's meals that had begun as they were (SPEC §5).
  const next = saved(
    base,
    action,
    action.type === "settings" && changed.settings !== base.settings
      ? withStartedMeals(base, changed, action.now)
      : changed,
  );
  // An action that changes nothing leaves the data as it came (the freeze waits).
  if (changed === base && frozen !== data)
    return routinesBack(rekeySpots(withHandMarks(data)), action.now);
  // Decisions themselves, and data that arrives whole (loaded, re-planned), already
  // carry their own history.
  const exempt = ["applyOption", "undoDecision", "replace", "refresh", "restoreState"].includes(
    action.type,
  );
  if (exempt || !next.applied?.length) return next;
  const before = new Map(base.tasks.map((t) => [t.id, t.status]));
  const moved = new Set(
    next.tasks.filter((t) => before.has(t.id) && before.get(t.id) !== t.status).map((t) => t.id),
  );
  if (moved.size === 0) return next;
  return { ...next, applied: pruneApplied(next.applied, (id) => moved.has(id)) };
}

/** `changed` with today's meals that had begun as they were, planned around them. */
function withStartedMeals(before: AppData, changed: AppData, now: number): AppData {
  const kept = keepStartedMeals(before, changed, now);
  return kept === changed ? changed : refresh(kept, now);
}

/** The parts among `ids` that were done, taken back to not done. */
export function reopenUnits(units: Unit[], ids: readonly string[] = []) {
  const back = new Set(ids.filter((id) => units.some((u) => u.id === id && u.doneAt)));
  return {
    ids: back,
    units: back.size
      ? units.map((u) => (back.has(u.id) ? { ...u, doneAt: undefined, doneByHand: undefined } : u))
      : units,
  };
}

/** A record is always newer than the block's earlier ones, whatever the clock says. */
export function stampAfter(data: AppData, blockId: string, now: number): number {
  const last = latestCheckIns(data).get(blockId);
  return last ? Math.max(now, last.createdAt + 1) : now;
}

/**
 * Adds a record to the log. The parts follow from the records that stand and from the hand
 * marks (`settleUnits`, run by `refresh`): a part a correction no longer declares is open
 * again unless it was marked by hand. Records are never edited.
 */
export function withRecord(data: AppData, record: CheckIn): AppData {
  return { ...data, checkIns: [...data.checkIns, record] };
}

/**
 * «Dormías» (SPEC «El pasado no se recalcula»): when the user says they woke up at `wake`,
 * today's blocks that started before it, are over and have no record are closed with a new
 * «no hecho» record (`origin: 'slept'`). If the wake-up moves earlier, the «dormías» of blocks
 * that no longer start before it are retired with an undo record. The log only grows.
 */
export function settleSlept(data: AppData, now: number): AppData {
  const tz = data.settings.timezone;
  const date = localParts(tz, now).date;
  const wake = data.overrides.find((o) => o.date === date)?.wake;
  const wakeAt = wake === undefined ? undefined : zonedInstant(tz, date, wake);
  const dayStart = zonedInstant(tz, date, 0);
  const todays = data.plan.filter((b) => b.start >= dayStart && b.start < endOfDay(tz, now));
  const asleep = sleptBlockIds(data);
  const standing = new Set(standingCheckIns(data).map((c) => c.blockId));
  const record = (
    b: PlanBlock,
    status: "retired" | "missed",
    origin: "undo" | "slept",
  ): CheckIn => ({
    id: newId(),
    blockId: b.id,
    taskId: b.taskId,
    status,
    minutesDone: 0,
    unitIds: [],
    origin,
    createdAt: stampAfter(data, b.id, now),
  });
  const awake = (b: PlanBlock) => wakeAt === undefined || b.start >= wakeAt;
  const added = [
    ...todays.filter((b) => asleep.has(b.id) && awake(b)).map((b) => record(b, "retired", "undo")),
    ...todays
      .filter((b) => !asleep.has(b.id) && !awake(b) && !standing.has(b.id) && b.end <= now)
      .map((b) => record(b, "missed", "slept")),
  ];
  return added.length ? { ...data, checkIns: [...data.checkIns, ...added] } : data;
}

/** Where a meal eaten during an event was, if it is a real stretch of the day (minutes). */
export function mealSpan(span?: {
  start: number;
  end: number;
}): { start: number; end: number } | undefined {
  if (!span || !Number.isFinite(span.start) || !Number.isFinite(span.end)) return undefined;
  const start = Math.max(0, Math.min(2880, Math.round(span.start)));
  const end = Math.max(0, Math.min(2880, Math.round(span.end)));
  return end > start ? { start, end } : undefined;
}
