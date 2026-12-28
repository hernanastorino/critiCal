import { normalize } from "./calendars.js";
import { localParts, overlaps, type PlanBlock } from "./engine.js";
import {
  type AppData,
  type AppliedDecision,
  type AppTask,
  type PlanVersion,
  pruneApplied,
  type RemovedActivity,
  undoable,
} from "./model.js";
import { refresh } from "./refresh.js";
import { apply } from "./store.js";
import { inputsOf, sameMove, undoMove } from "./storeHistory.js";
import { isPlannable, settleSlept } from "./storeRecords.js";
import { restoreSnapshot, type Snapshot, same } from "./storeSnapshot.js";

/** Whether an undo version keeps the address `key` in its saved spots. */
export function historyHasSpot(v: PlanVersion, key: string): boolean {
  const has = (list: unknown) =>
    Array.isArray(list) && list.some((s: { key?: string }) => s.key === key);
  return (v.saved ?? []).some((p) => p.part === "spots" && (has(p.before) || has(p.after)));
}

/** A part of the data that a save changes and «Deshacer» puts back (read and written by hand). */
interface SavedPart {
  id: string;
  get: (d: AppData) => unknown;
  set: (d: AppData, v: unknown) => AppData;
}

const savedPart = <T>(
  id: string,
  get: (d: AppData) => T,
  set: (d: AppData, v: T) => AppData,
): SavedPart => ({ id, get, set: (d, v) => set(d, v as T) });

export const SAVED_PARTS: readonly SavedPart[] = [
  savedPart(
    "settings",
    (d) => d.settings,
    (d, settings) => ({ ...d, settings }),
  ),
  savedPart(
    "mealRuns",
    (d) => d.mealRuns,
    (d, mealRuns) => ({ ...d, mealRuns }),
  ),
  savedPart(
    "places",
    (d) => d.places,
    (d, places) => ({ ...d, places }),
  ),
  savedPart(
    "travelTimes",
    (d) => d.travelTimes,
    (d, travelTimes) => ({ ...d, travelTimes }),
  ),
  savedPart(
    "spots",
    (d) => d.spots,
    (d, spots) => ({ ...d, spots }),
  ),
  savedPart(
    "eventTravel",
    (d) => d.eventTravel,
    (d, eventTravel) => ({ ...d, eventTravel }),
  ),
  savedPart(
    "tripModes",
    (d) => d.tripModes,
    (d, tripModes) => ({ ...d, tripModes }),
  ),
  savedPart(
    "tripMinutes",
    (d) => d.tripMinutes,
    (d, tripMinutes) => ({ ...d, tripMinutes }),
  ),
];

/** The saved parts that put back what a save changed, unless it was changed again since. */
function putSavedBack(data: AppData, saved: NonNullable<PlanVersion["saved"]>): AppData {
  return saved.reduce((d, s) => {
    const part = SAVED_PARTS.find((p) => p.id === s.part);
    return part && same(part.get(d), s.after) ? part.set(d, s.before) : d;
  }, data);
}

/** The inputs a version keeps, that go back one by one. */
const INPUT_KEYS = [
  "pins",
  "overrides",
  "proposals",
  "mealChoices",
  "freeTimeUntil",
  "relaxContextUntil",
  "tentativeHoldUntil",
] as const;

/**
 * The plan's inputs of `v` that go back: each one only while it stands as the change left
 * it. What was decided elsewhere since (a «Usar tiempo libre», a pin…) is not undone by
 * taking back an older entry.
 */
function inputsBack(start: AppData, v: PlanVersion): Partial<AppData> {
  const now = inputsOf(start, v.at);
  const after = v.after;
  const stands = (k: string) => !after || same(Reflect.get(now, k), Reflect.get(after, k));
  // Versions from before meals were kept do not say: the choices stay as they are.
  return Object.fromEntries(
    INPUT_KEYS.filter((k) => stands(k) && (k !== "mealChoices" || v.mealChoices)).map((k) => [
      k,
      Reflect.get(v, k),
    ]),
  );
}

/** Today's blocks go back only while nothing else moved them since (not the ones that started). */
function todayStands(start: AppData, v: PlanVersion, at: number): boolean {
  const ahead = (blocks: PlanBlock[]) => blocks.filter((b) => b.start > at);
  return !v.after || same(ahead(inputsOf(start, v.at).today), ahead(v.after.today));
}

/** `list` with `x` where it was (`index`; at the end when that is not known). */
const putBack = <T>(list: T[], x: T, index = list.length): T[] => list.toSpliced(index, 0, x);

/** A deleted materia or rutina back, with everything of it (still to be planned). */
export function activityBack(data: AppData, removed: RemovedActivity, now: number): AppData {
  const { activity, index, tasks, taskIndexes, checkIns, pins, blocks = [] } = removed;
  // Back only once, and never over something made since with the same id.
  if (data.activities.some((a) => a.id === activity.id)) return data;
  const have = new Set(data.tasks.map((t) => t.id));
  const back = tasks.filter((t) => !have.has(t.id));
  const ids = new Set(back.map((t) => t.id));
  const checked = new Set(data.checkIns.map((c) => c.blockId));
  return {
    ...data,
    // Its place in the history of «Deshacer» is taken: it is back already.
    planHistory: data.planHistory?.filter((v) => v.removed?.activity.id !== activity.id),
    removedSubjects: data.removedSubjects?.filter((n) => n !== normalize(activity.name)),
    activities: [...data.activities.slice(0, index), activity, ...data.activities.slice(index)],
    tasks: back.reduce(
      (list, t) => putBack(list, t, taskIndexes?.at(tasks.indexOf(t))),
      data.tasks,
    ),
    checkIns: [
      ...data.checkIns,
      ...checkIns.filter((c) => ids.has(c.taskId) && !checked.has(c.blockId)),
    ],
    // The blocks already started come back (the ones ahead are planned again).
    plan: [
      ...data.plan,
      ...blocks.filter(
        (b) => ids.has(b.taskId) && b.start <= now && !data.plan.some((p) => p.id === b.id),
      ),
    ],
    // A pinned block that is still ahead goes back to where it was pinned.
    pins: [...(data.pins ?? []), ...pins.filter((b) => ids.has(b.taskId) && b.start > now)],
    ...(removed.splits?.length && {
      routineSplits: [...(data.routineSplits ?? []), ...removed.splits],
    }),
  };
}

/** The minutes a decision cut from a task, back on top of whatever changed since. */
function minutesBack(t: AppTask, old: AppTask, record: AppliedDecision) {
  const after = record.afterMinutes?.[t.id];
  if (!after) return { minMinutes: old.minMinutes, estimateMinutes: old.estimateMinutes };
  return {
    minMinutes: Math.max(0, t.minMinutes + old.minMinutes - after.min),
    estimateMinutes: Math.max(0, t.estimateMinutes + old.estimateMinutes - after.estimate),
  };
}

/** The task `t` without what the decision `record` did to it (`old`: how it was before). */
function taskBack(t: AppTask, old: AppTask, record: AppliedDecision): AppTask {
  const until = record.skipUntil?.[t.id];
  const startAfter = record.startAfter?.[t.id];
  return {
    ...t,
    ...minutesBack(t, old, record),
    status: old.status,
    // A routine taken out for the week comes back, unless it was skipped again since.
    ...(until !== undefined && t.skipUntil === until && { skipUntil: old.skipUntil }),
    // An earlier start comes back unless the rule was changed since.
    ...(startAfter && same(t.startAfter, startAfter) && { startAfter: old.startAfter }),
    // Units this decision left out come back; ones a later decision left out
    // stay out (whatever was done since stays done).
    units: t.units.map((u) =>
      record.skippedUnits?.includes(u.id) ? { ...u, skipped: undefined } : u,
    ),
  };
}

/** Takes the decision `id` back: its tasks, its move and its free time (still to be planned). */
export function decisionBack(data: AppData, id: string): AppData {
  const record = data.applied?.find((d) => d.id === id);
  if (!record) return data;
  // Deleted silos stay deleted and silos dropped since stay dropped.
  const restore = new Map(undoable(data, record).map((b) => [b.id, b]));
  const added = new Set(record.addedBlocks);
  // A later move of the same event that replaced this one now replaces what
  // this one replaced, so undoing it never brings back an undone move.
  const relinked = (d: AppliedDecision) =>
    record.move && d.previousMove && sameMove(d.previousMove, record.move)
      ? { ...d, previousMove: record.previousMove }
      : d;
  return {
    ...data,
    // Its place in the history of «Deshacer» is taken: it is back already.
    planHistory: data.planHistory?.filter((v) => v.decision !== record.id),
    tasks: data.tasks.map((t) => {
      const old = restore.get(t.id);
      return old ? taskBack(t, old, record) : t;
    }),
    movedEvents: undoMove(data.movedEvents, record),
    // Only the decision that lent the free time takes it back: undoing another one
    // (a «No hacer») leaves a later «Usar tiempo libre» as it is.
    freeTimeUntil: record.id.startsWith("use-free-time@")
      ? record.freeTimeUntil
      : data.freeTimeUntil,
    plan: data.plan.filter((b) => !added.has(b.id)),
    applied: data.applied?.filter((d) => d !== record).map(relinked),
  };
}

/** The entry of the history that `mine` picks, if it was left today (its plan is still today's). */
export function versionOfToday(data: AppData, now: number, mine: (v: PlanVersion) => boolean) {
  const day = (at: number) => localParts(data.settings.timezone, at).date;
  return data.planHistory?.findLast((v) => mine(v) && day(v.at) === day(now));
}

/** What a version took away or decided, back: a materia, an answer, a decision of the Bandeja. */
function versionBack(data: AppData, v: PlanVersion, now: number): AppData {
  if (v.removed) {
    // What had not begun when it was deleted never took place.
    const blocks = v.removed.blocks?.filter((b) => b.start <= v.at);
    return activityBack(data, { ...v.removed, blocks }, now);
  }
  if (v.checkIn) return apply(data, { type: "undoCheckIn", id: v.checkIn, now });
  return v.decision ? decisionBack(data, v.decision) : data;
}

/** `after` without what was left of the tasks that taking back their creation removed. */
function withoutGone(before: AppData, after: AppData): AppData {
  const have = new Set(after.tasks.map((t) => t.id));
  const gone = new Set(before.tasks.filter((t) => !have.has(t.id)).map((t) => t.id));
  if (gone.size === 0) return after;
  const stays = (x: { taskId: string }) => !gone.has(x.taskId);
  return {
    ...after,
    plan: after.plan.filter(stays),
    pins: after.pins?.filter(stays),
    checkIns: after.checkIns.filter(stays),
    applied: pruneApplied(after.applied, (id) => gone.has(id)),
  };
}

/** The blocks that had begun, as they go once `v` is taken back (`data`: the rest already is). */
function begunBack(start: AppData, data: AppData, v: PlanVersion, now: number): PlanBlock[] {
  const had = new Set(start.plan.map((b) => b.id));
  const stayed = data.plan.filter((b) => b.start <= now && had.has(b.id));
  // Only what had begun by the change comes back, and not over what took its time and is over;
  // what took it and is still in progress gives way.
  const since = stayed.filter((b) => b.start >= v.at);
  const over = since.filter((b) => b.end <= now);
  const came = data.plan.filter(
    (b) => b.start <= v.at && !had.has(b.id) && !over.some((o) => overlaps(o, b)),
  );
  const inPlan = (list: PlanBlock[] | undefined, b: PlanBlock) =>
    !!list?.some((x) => x.id === b.id);
  // Put by the change itself to start this very moment: it has not begun yet.
  const starting = (b: PlanBlock) =>
    b.start === now && inPlan(v.after?.today, b) && !inPlan(v.today, b);
  const gives = (b: PlanBlock) =>
    starting(b) || (since.includes(b) && b.end > now && came.some((c) => overlaps(c, b)));
  const begun = [...stayed.filter((b) => !gives(b)), ...came];
  return begun.sort((a, b) => a.start - b.start).map(ownerBack(start, data, v));
}

/** A block with the materia it had before `v`, if its silo went back to it (not when moved since). */
function ownerBack(start: AppData, data: AppData, v: PlanVersion) {
  const owner = (d: AppData) => new Map(d.tasks.map((t) => [t.id, t.activityId]));
  const [was, is] = [owner(start), owner(data)];
  return (b: PlanBlock): PlanBlock => {
    const activityId = v.owners?.[b.id];
    return activityId && was.get(b.taskId) !== is.get(b.taskId) ? { ...b, activityId } : b;
  };
}

/** Takes back the last version of the undo history (`only`: that one, if it is still the last). */
export function undoPlan(start: AppData, only: PlanVersion | undefined, now: number): AppData {
  const v = start.planHistory?.at(-1);
  return !v || (only !== undefined && v !== only) ? start : undoVersion(start, v, now);
}

/** The entries a version puts back one by one, if it keeps some. */
const snapOf = (v: PlanVersion): Snapshot | undefined => (v.gone ?? v.logged ?? v.edit)?.snap;

/** Takes back the version `v` of the undo history: only what stands as it left it. */
export function undoVersion(start: AppData, v: PlanVersion, now: number): AppData {
  // A deleted materia or rutina comes back with its silos; what a save changed goes back.
  const restored = versionBack(start, v, now);
  const back = v.saved ? putSavedBack(restored, v.saved) : restored;
  const snap = snapOf(v);
  const data = withoutGone(start, snap ? restoreSnapshot(back, snap, now) : back);
  // What already started stays; today's blocks ahead and the inputs come back.
  const begun = begunBack(start, data, v, now);
  // A task deleted since then does not come back with its blocks.
  // Nor does one that is closed, dropped or past its deadline.
  const live = new Set(data.tasks.filter((t) => isPlannable(t, now)).map((t) => t.id));
  const inputs = inputsBack(start, v);
  const ahead = todayStands(start, v, now)
    ? v.today.filter((b) => b.start > now && live.has(b.taskId))
    : data.plan.filter((b) => b.start > now);
  // The wake-up goes back with the day: what it closed as «dormías» is open again.
  return refresh(
    settleSlept(
      {
        ...data,
        plan: [...begun, ...ahead],
        ...inputs,
        ...(inputs.pins && { pins: v.pins.filter((b) => live.has(b.taskId)) }),
        planHistory: start.planHistory?.filter((x) => x !== v),
      },
      now,
    ),
    now,
  );
}
