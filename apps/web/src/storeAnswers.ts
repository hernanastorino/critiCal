import { DEFAULTS, detectedRole } from "./calendars.js";
import { answersByBlock, sameAnswer } from "./checkInLog.js";
import { mergeChunk } from "./data.js";
import { type Activity, localParts } from "./engine.js";
import { UNIT_MINUTES_MAX, UNIT_MINUTES_MIN } from "./limits.js";
import { type AppData, type AppliedDecision, type AppTask, type CheckIn, newId } from "./model.js";
import { omit } from "./omit.js";
import { rekeySpots } from "./places.js";
import {
  applyOption,
  decisions,
  endOfDay,
  latestCheckIns,
  refreshPlan,
  sleptBlockIds,
  standingCheckIns,
} from "./planning.js";
import { refresh } from "./refresh.js";
import type { Action } from "./storeActions.js";
import { aheadBack, batched } from "./storeHistory.js";
import {
  reopenUnits,
  settleSlept,
  stampAfter,
  withoutFutureBlocks,
  withRecord,
} from "./storeRecords.js";
import { same } from "./storeSnapshot.js";
import { decisionBack, undoVersion, versionOfToday } from "./storeUndo.js";
import { sameName } from "./subjects.js";

/** The data after `action`, planned again where it changes the plan. */
export type ActionOf<T extends Action["type"]> = Extract<Action, { type: T }>;

export function onRefresh(data: AppData, action: ActionOf<"refresh">): AppData {
  const now = action.now;
  return refresh(data, now);
}

export function onChunk(data: AppData, action: ActionOf<"chunk">): AppData {
  return mergeChunk(data, action.chunk);
}

export function onBatch(data: AppData, action: ActionOf<"batch">): AppData {
  return batched(data, action);
}

export function onReplace(_data: AppData, action: ActionOf<"replace">): AppData {
  const now = action.now;
  return action.settled ? rekeySpots(action.data) : refresh(rekeySpots(action.data), now);
}

export function onCheckIn(data: AppData, action: ActionOf<"checkIn">): AppData {
  const now = action.now;

  const id = action.checkIn.id ?? newId();
  if (data.checkIns.some((c) => c.id === id)) return data;
  // A block closed as «dormías» is not answered or corrected.
  if (sleptBlockIds(data).has(action.checkIn.blockId)) return data;
  // The answer it already has changes nothing (given again after an undo, it is news).
  const stands = latestCheckIns(data).get(action.checkIn.blockId);
  if (stands && !stands.origin && sameAnswer(stands, action.checkIn)) return data;
  const checkIn: CheckIn = {
    ...action.checkIn,
    id,
    createdAt: stampAfter(data, action.checkIn.blockId, now),
  };
  return refresh(withRecord(data, checkIn), now);
}

export function onUndoCheckIn(data: AppData, action: ActionOf<"undoCheckIn">): AppData {
  const now = action.now;

  // It must still be the answer that stands, so a repeated «Deshacer» does nothing more. A
  // copy written by an earlier undo stands for the answer it brought back.
  const gone = data.checkIns.find((c) => c.id === action.id);
  const answers = gone && answersByBlock(data.checkIns).get(gone.blockId);
  if (!gone || answers?.at(-1) !== gone || gone.origin === "slept") return data;
  const before = answers.at(-2);
  // The log only grows: undoing writes the earlier answer again, or retires the block's
  // first one. Either way what stands is derived from the records.
  const back: CheckIn = {
    ...(before ?? { ...gone, status: "retired", minutesDone: 0, unitIds: [] }),
    id: newId(),
    origin: "undo",
    createdAt: stampAfter(data, gone.blockId, now),
  };
  const undone = refresh(withRecord(data, back), now);
  // The plan is not a function of the answers alone (today's blocks stay where they were
  // put): if nothing moved it since the answer, it goes back exactly as it was.
  const { plans } = action;
  // Its own entry in the undo history goes too: the answer is already back.
  const history = data.planHistory?.filter((v) => v.checkIn !== action.id);
  const clean =
    history?.length === data.planHistory?.length ? undone : { ...undone, planHistory: history };
  return plans && same(data.plan, plans.after) ? { ...clean, plan: plans.before } : clean;
}

export function onUnarchive(data: AppData, action: ActionOf<"unarchive">): AppData {
  const now = action.now;

  if (!data.tasks.some((t) => t.id === action.taskId && t.status === "dropped")) return data;
  return aheadBack(
    data,
    refresh(
      {
        ...data,
        tasks: data.tasks.map((t) =>
          // An active task has no end. `autoDroppedAt` stays: it tells the import that
          // the person wants it although its event is gone.
          t.id === action.taskId ? { ...t, status: action.status, endedAt: undefined } : t,
        ),
      },
      now,
    ),
    action.taskId,
    now,
  );
}

export function onSaveTask(data: AppData, action: ActionOf<"saveTask">): AppData {
  const now = action.now;
  const before = data.tasks.find((t) => t.id === action.task.id);
  // A second tap on «Agregar» (a new id, the same new materia) does not add it twice.
  if (!before && addsTwice(data, action.activity)) return data;
  const task = taskToSave(action, before);
  const tasks = before
    ? data.tasks.map((t) => (t.id === task.id ? task : t))
    : [...data.tasks, task];
  const activities = withEdited(data.activities, action.activity);
  return refresh(withoutFutureBlocks({ ...data, tasks, activities }, task, now), now);
}

/** A new materia with the name of one there already is. */
const addsTwice = (data: AppData, added: Activity | undefined): boolean =>
  !!added &&
  !data.activities.some((a) => a.id === added.id) &&
  data.activities.some((a) => sameName(a.name, added.name ?? ""));

/** The task as it is stored, from what the form says and what it was. */
function taskToSave(action: ActionOf<"saveTask">, before: AppTask | undefined): AppTask {
  // A date the user sets on a task that follows an event is kept against the import.
  const synced =
    before?.sourceEventId && before.deadline !== action.task.deadline
      ? {
          ...action.task,
          deadlineSyncedFrom: before.deadlineSyncedFrom ?? before.deadline,
        }
      : action.task;
  // A new habit remembers when it was made: its first week asks only the days left.
  const made =
    !before && synced.kind === "habit" && synced.createdAt === undefined
      ? { ...synced, createdAt: action.now }
      : synced;
  // A routine and its silo carry one name.
  const routineName =
    action.activity?.kind === "rutina" && made.kind === "habit" ? action.activity.name : made.title;
  return routineName === made.title ? made : { ...made, title: routineName };
}

// A routine's hours are edited with its task: that activity is replaced, a new one added.
function withEdited(activities: Activity[], edited: Activity | undefined): Activity[] {
  if (!edited) return activities;
  return activities.some((a) => a.id === edited.id)
    ? activities.map((a) => (a.id === edited.id ? edited : a))
    : [...activities, edited];
}

export function onOverride(data: AppData, action: ActionOf<"override">): AppData {
  const now = action.now;

  const { override } = action;
  const at = data.overrides.findIndex((o) => o.date === override.date);
  const overrides = at < 0 ? [...data.overrides, override] : data.overrides.with(at, override);
  const next = { ...data, overrides };
  const today = localParts(data.settings.timezone, now).date;
  return refresh(action.override.date === today ? settleSlept(next, now) : next, now);
}

export function onAcceptProposal(data: AppData, action: ActionOf<"acceptProposal">): AppData {
  const now = action.now;

  const p = data.proposals.find((x) => x.id === action.id);
  if (!p) return data;
  const proposals = data.proposals.filter((x) => x.id !== p.id);
  return refresh({ ...data, plan: p.plan, proposals }, now);
}

export function onRejectProposal(data: AppData, action: ActionOf<"rejectProposal">): AppData {
  const now = action.now;

  const p = data.proposals.find((x) => x.id === action.id);
  if (!p) return data;
  return refresh(
    {
      ...data,
      plan: data.plan.filter((b) => !p.conflicts.includes(b.id)),
      proposals: data.proposals.filter((x) => x.id !== p.id),
      // No to a plan B or to a rearrangement: today keeps its blocks for the rest of the
      // day, or the next refresh would apply what was just turned down.
      tentativeHoldUntil: endOfDay(data.settings.timezone, now),
    },
    now,
  );
}

export function onApplyOption(data: AppData, action: ActionOf<"applyOption">): AppData {
  const now = action.now;
  const r = refreshPlan(data, now);
  const option = decisions(r.input, r.result, { data, now }).options.find(
    (o) => o.id === action.optionId,
  );
  if (!option) return data;
  const applied = applyOption(data, r.input, option, now);
  // «Repartir tiempo» hands over the task as the person left it: the decision is the same.
  const given = action.task;
  const next = given
    ? { ...applied, tasks: applied.tasks.map((t) => (t.id === given.id ? given : t)) }
    : applied;
  const record = decisionRecord(data, next, option, now);
  const planned = refresh({ ...next, applied: [...(data.applied ?? []), record] }, now);
  if (option.kind !== "use-free-time") return planned;
  return rememberAdded(data, planned, record.id);
}

// Today's blocks stay where they are once planned, so the ones this decision added
// (in free time) are remembered: undoing it takes them out again.
function rememberAdded(data: AppData, planned: AppData, recordId: string): AppData {
  const had = new Set(data.plan.map((b) => b.id));
  const addedBlocks = planned.plan.filter((b) => !had.has(b.id)).map((b) => b.id);
  if (addedBlocks.length === 0) return planned;
  return {
    ...planned,
    applied: planned.applied?.map((d) => (d.id === recordId ? { ...d, addedBlocks } : d)),
  };
}

type Option = ReturnType<typeof decisions>["options"][number];

/** Whether a field that undoing the decision restores moved. */
function decisionTouched(t: AppTask, n: AppTask): boolean {
  return [
    n.minMinutes !== t.minMinutes,
    n.estimateMinutes !== t.estimateMinutes,
    n.status !== t.status,
    n.skipUntil !== t.skipUntil,
    JSON.stringify(n.startAfter) !== JSON.stringify(t.startAfter),
    n.units.some((u, i) => !!u.skipped !== !!t.units[i]?.skipped),
  ].some(Boolean);
}

/** What the decision did, to be able to undo it. */
function decisionRecord(
  data: AppData,
  next: AppData,
  option: Option,
  now: number,
): AppliedDecision {
  // Only tasks whose undoable fields really moved, so undo cannot clobber later edits.
  const changed = data.tasks.filter((t) => {
    const n = next.tasks.find((x) => x.id === t.id);
    return !!n && decisionTouched(t, n);
  });
  const dropped = changed
    .filter(
      (t) => t.status !== "dropped" && next.tasks.find((x) => x.id === t.id)?.status === "dropped",
    )
    .map((t) => t.id);
  // Units this decision left out: undo brings back only these.
  const skippedUnits = next.tasks.flatMap((n) => {
    const t = data.tasks.find((x) => x.id === n.id);
    return n.units
      .filter((u) => u.skipped && !t?.units.find((o) => o.id === u.id)?.skipped)
      .map((u) => u.id);
  });
  const record: AppliedDecision = {
    id: `${option.id}@${now}`,
    label: option.label,
    at: now,
    before: changed,
    ...(dropped.length ? { dropped } : {}),
    ...(skippedUnits.length ? { skippedUnits } : {}),
    after: Object.fromEntries(
      changed.map((t) => [t.id, next.tasks.find((x) => x.id === t.id)?.status ?? t.status]),
    ),
    afterMinutes: Object.fromEntries(
      changed.map((t) => {
        const n = next.tasks.find((x) => x.id === t.id) ?? t;
        return [t.id, { min: n.minMinutes, estimate: n.estimateMinutes }];
      }),
    ),
    freeTimeUntil: data.freeTimeUntil,
    ...skippedRoutines(changed, next),
    ...startedEarlier(next, option),
    ...movedEvent(data, next, option),
  };
  return record;
}

// Routines this decision took out, and until when: undo brings them back.
function skippedRoutines(changed: AppTask[], next: AppData) {
  const skipped = changed.flatMap((t) => {
    const until = next.tasks.find((x) => x.id === t.id)?.skipUntil;
    return until !== undefined && until !== t.skipUntil ? [[t.id, until] as const] : [];
  });
  return skipped.length ? { skipUntil: Object.fromEntries(skipped) } : {};
}

function startedEarlier(next: AppData, option: Option) {
  if (option.kind !== "start-earlier" || !option.taskId) return {};
  const set = next.tasks.find((x) => x.id === option.taskId)?.startAfter;
  return set ? { startAfter: { [option.taskId]: set } } : {};
}

function movedEvent(data: AppData, next: AppData, option: Option) {
  if (option.kind !== "move-event" || !option.eventId) return {};
  const previousMove = data.movedEvents?.find((m) => m.eventId === option.eventId);
  const move = next.movedEvents?.find((m) => m.eventId === option.eventId);
  return {
    movedEventId: option.eventId,
    ...(previousMove ? { previousMove } : {}),
    ...(move ? { move } : {}),
  };
}

export function onUndoDecision(data: AppData, action: ActionOf<"undoDecision">): AppData {
  const now = action.now;

  const v = versionOfToday(data, now, (x) => x.decision === action.id);
  if (v) return undoVersion(data, v, now);
  const back = decisionBack(data, action.id);
  return back === data ? data : refresh(back, now);
}

export function onResetDetected(data: AppData, action: ActionOf<"resetDetected">): AppData {
  const now = action.now;

  // Detected tasks go back to their category's default hours.
  const tasks = data.tasks.map((t) => {
    if (!t.sourceEventId || (action.taskId && t.id !== action.taskId)) return t;
    const role = detectedRole(data, t);
    if (!role) return t;
    const d = data.preferences?.importDefaults?.[role] ?? DEFAULTS[role];
    // Resetting hours keeps dropped or done tasks as they are; only an explicit
    // single-task reset brings one back.
    return {
      ...t,
      estimateMinutes: d.estimate,
      minMinutes: d.min,
      ...(action.taskId ? { status: "active" as const, endedAt: undefined } : {}),
    };
  });
  return refresh({ ...data, tasks }, now);
}

export function onRelaxContext(data: AppData, action: ActionOf<"relaxContext">): AppData {
  const now = action.now;
  return refresh({ ...data, relaxContextUntil: action.until }, now);
}

export function onCalendarRole(data: AppData, action: ActionOf<"calendarRole">): AppData {
  const now = action.now;

  const calendars = (data.calendars ?? []).map((c) =>
    c.id === action.calendarId ? { ...c, role: action.role } : c,
  );
  return refresh({ ...data, calendars }, now);
}

export function onLogProgress(data: AppData, action: ActionOf<"logProgress">): AppData {
  const now = action.now;
  const task = data.tasks.find((t) => t.id === action.taskId);
  if (!task) return data;
  let units = withTopics(task, action);
  const marked = new Set(action.unitIds ?? []);
  const newlyDone = units.filter((u) => !u.doneAt && marked.has(u.id)).map((u) => u.id);
  // Marked here and declared by the record this makes just below: not by hand.
  units = units.map((u) =>
    marked.has(u.id) && !u.doneAt ? { ...u, doneAt: now, doneByHand: false } : u,
  );
  const reopened = reopenUnits(units, action.reopenUnitIds);
  units = reopened.units;
  const next = withoutDeclared(
    { ...data, tasks: data.tasks.map((t) => (t.id === task.id ? { ...t, units } : t)) },
    task.id,
    reopened.ids,
    now,
  );
  const checkIns =
    action.minutes > 0 || newlyDone.length > 0
      ? [...next.checkIns, manualRecord(task.id, action.minutes, newlyDone, now)]
      : next.checkIns;
  return refresh({ ...next, checkIns }, now);
}

/** The parts of the task; one without any gets the topics the person counted. */
function withTopics(task: AppTask, action: ActionOf<"logProgress">): AppTask["units"] {
  const now = action.now;
  if (task.units.length > 0 || !action.topics || action.topics <= 0) return task.units;
  // Never a part of 0 min (it would not plan), nor above what a backup takes.
  const each = Math.min(
    UNIT_MINUTES_MAX,
    Math.max(UNIT_MINUTES_MIN, Math.round(task.estimateMinutes / action.topics)),
  );
  return Array.from({ length: action.topics }, (_, i) => ({
    id: newId(),
    title: `Tema ${i + 1}`,
    estimateMinutes: each,
    ...(i < (action.topicsDone ?? 0) && { doneAt: now, doneByHand: true }),
  }));
}

// A part a standing record declares is taken back with a correction of that record
// (the log only grows), so after a reload it is still open.
function withoutDeclared(data: AppData, taskId: string, ids: Set<string>, now: number): AppData {
  let next = data;
  for (const c of standingCheckIns(data)) {
    if (c.taskId !== taskId || !c.unitIds.some((id) => ids.has(id))) continue;
    const answer = omit(c, "origin");
    next = withRecord(next, {
      ...answer,
      id: newId(),
      unitIds: c.unitIds.filter((id) => !ids.has(id)),
      createdAt: stampAfter(next, c.blockId, now),
    });
  }
  return next;
}

/** The record of time noted by hand, outside any block. */
const manualRecord = (
  taskId: string,
  minutes: number,
  unitIds: string[],
  now: number,
): CheckIn => ({
  id: newId(),
  blockId: `manual@${now}`,
  taskId,
  status: "done" as const,
  minutesDone: Math.max(0, Math.round(minutes)),
  unitIds,
  createdAt: now,
});
