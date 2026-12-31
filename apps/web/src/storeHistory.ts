import type { PlanBlock } from "./engine.js";
import { clipName } from "./format.js";
import type { AppData, AppliedDecision, CheckIn, PlanInputs, PlanVersion } from "./model.js";
import { endOfDay } from "./planning.js";
import { refresh } from "./refresh.js";
import type { Action } from "./storeActions.js";
import { isPlannable, reducer } from "./storeRecords.js";
import {
  keyOf,
  PLAN_HISTORY,
  removedWith,
  type Snapshot,
  same,
  settleSnapshot,
  snapshotOf,
  VERSIONED,
} from "./storeSnapshot.js";
import { SAVED_PARTS } from "./storeUndo.js";

/** Keeps what the plan looked like before a reorganization, so it can be undone. */
type Move = NonNullable<AppData["movedEvents"]>[number];

export const sameMove = (a: Move, b: Move) =>
  a.eventId === b.eventId && a.start === b.start && a.end === b.end;

/**
 * The moved events after undoing `record`: the event goes back to the move this one
 * replaced (or its own time), but only while this decision's move still stands — not
 * if a later decision moved it again or the user put it back by hand.
 */
export function undoMove(moves: AppData["movedEvents"], record: AppliedDecision) {
  if (!record.movedEventId) return moves;
  const current = moves?.find((m) => m.eventId === record.movedEventId);
  // Older records without `move`: whatever stands for the event is theirs.
  const own = current && (!record.move || sameMove(current, record.move));
  if (!own) return moves;
  return [
    ...(moves ?? []).filter((m) => m !== current),
    ...(record.previousMove ? [record.previousMove] : []),
  ];
}

/** Whether a replan moved anything: the plan, the plans B waiting or their hold. */
export function replanChanged(before: AppData, after: AppData): boolean {
  // A rearrangement still waiting is asked again on every replan, with the time in its id.
  const asked = (p: AppData["proposals"][number]) =>
    p.id.startsWith("conflict@") ? { ...p, id: "", createdAt: 0 } : p;
  const view = (d: AppData) => [d.plan, d.proposals.map(asked), d.tentativeHoldUntil];
  return !same(view(before), view(after));
}

/** Whether what was decided about the plan (pins, days, meals, permissions) changed. */
function inputsChanged(before: AppData, after: AppData, now: number): boolean {
  const view = (d: AppData) => ({ ...inputsOf(d, now), today: [], proposals: [] });
  return !same(view(before), view(after));
}

/** What the plan looked like before an action, to put back with «Deshacer». */
function planVersion(data: AppData, now: number, label: string, full?: string): PlanVersion {
  // `label` is cut for the screen; a reader hears the whole one (`fullLabel`).
  return {
    at: now,
    label,
    ...(full !== undefined && full !== label && { fullLabel: full }),
    ...inputsOf(data, now),
  };
}

/** The plan's inputs as `data` has them (today's blocks: those of `now`'s day not started yet). */
export function inputsOf(data: AppData, now: number): PlanInputs {
  return {
    pins: data.pins ?? [],
    today: data.plan.filter(
      (b) => b.start >= now && b.start < endOfDay(data.settings.timezone, now),
    ),
    overrides: data.overrides,
    proposals: data.proposals,
    mealChoices: data.mealChoices ?? [],
    freeTimeUntil: data.freeTimeUntil,
    tentativeHoldUntil: data.tentativeHoldUntil,
    relaxContextUntil: data.relaxContextUntil,
  };
}

/** The version goes on the history with the inputs as the change left them (`after`). */
function pushVersion(data: AppData, next: AppData, v: PlanVersion): AppData {
  const owners = ownersBefore(data, next);
  const version = { ...v, ...(owners && { owners }), after: inputsOf(next, v.at) };
  return { ...next, planHistory: [...(data.planHistory ?? []), version].slice(-PLAN_HISTORY) };
}

/** The materia that each block had, for the blocks the change left with another one. */
function ownersBefore(data: AppData, next: AppData): Record<string, string> | undefined {
  const now = new Map(next.plan.map((b) => [b.id, b.activityId]));
  const moved = data.plan.filter((b) => now.has(b.id) && now.get(b.id) !== b.activityId);
  return moved.length > 0 ? Object.fromEntries(moved.map((b) => [b.id, b.activityId])) : undefined;
}

const ENDS = new Set(["deleteAll", "endFromToday"]);

export const GONE_KEYS = ["tasks", "checkIns", "plan", "pins", "applied", "activities"] as const;

/** A routine deleted or ended from today: its version keeps it as it was, to put back. */
function silo(data: AppData, action: Extract<Action, { type: "recurrence" }>, next: AppData) {
  const task = data.tasks.find((t) => t.id === action.taskId);
  if (!task) return next;
  const snap = snapshotOf(data, GONE_KEYS, [task]);
  settleSnapshot(snap, next);
  const label = `eliminar ${clipName(task.title, 24)}`;
  return pushVersion(data, next, {
    ...planVersion(data, action.now, label, `eliminar ${task.title.trim()}`),
    gone: { taskId: task.id, snap },
  });
}

/** The entry of a deleted activity: what went with it, to put it back. */
function activityRemoved(
  data: AppData,
  action: Extract<Action, { type: "deleteActivity" }>,
  next: AppData,
): AppData {
  const removed = removedWith(data, action.activityId);
  if (!removed) return next;
  const label = `eliminar ${clipName(removed.activity.name, 24)}`;
  const full = `eliminar ${removed.activity.name.trim()}`;
  return pushVersion(data, next, { ...planVersion(data, action.now, label, full), removed });
}

export function versioned(data: AppData, action: Action, next: AppData): AppData {
  if (next === data) return next;
  if (action.type === "deleteActivity") return activityRemoved(data, action, next);
  if (action.type === "recurrence" && ENDS.has(action.change)) return silo(data, action, next);
  if (action.type === "checkIn") return answered(data, action, next);
  if (action.type === "logProgress") return logged(data, action, next);
  if (action.type === "applyOption") return chosen(data, action, next);
  return labelled(data, action, next);
}

/** The entry of an action that only needs its label. */
function labelled(data: AppData, action: Action, next: AppData): AppData {
  const own = action.type === "override" || action.type === "mealChoice" ? action.label : undefined;
  const label = own ?? VERSIONED[action.type];
  if (!label) return archiving(data, action, edited(data, action, next));
  // What changed nothing (a replan, the same hours again, a meal left where it was) has
  // nothing to undo.
  const leaves = action.type === "mealChoice" && own;
  if (!replanChanged(data, next) && (leaves || !inputsChanged(data, next, action.now))) return next;
  return pushVersion(data, next, planVersion(data, action.now, label));
}

/** What an answer to a block is called in «Deshacer: …» (none for a retired one). */
function answerLabel(status: CheckIn["status"]): string | undefined {
  if (status === "done") return "marcar Hecho";
  if (status === "missed") return "marcar No hecho";
  return status === "partial" ? "anotar una parte" : undefined;
}

/** An answer to a block (Hecho, No hecho, a part) leaves its own «Deshacer» in the header. */
function answered(data: AppData, action: Extract<Action, { type: "checkIn" }>, next: AppData) {
  const made = next.checkIns.find((c) => !data.checkIns.some((d) => d.id === c.id));
  const label = made && answerLabel(made.status);
  if (!made || !label) return next;
  return pushVersion(data, next, { ...planVersion(data, action.now, label), checkIn: made.id });
}

/** Progress logged on a silo leaves its own «Deshacer»: its records and parts go back as they were. */
function logged(data: AppData, action: Extract<Action, { type: "logProgress" }>, next: AppData) {
  const task = data.tasks.find((t) => t.id === action.taskId);
  const now = next.tasks.find((t) => t.id === action.taskId);
  if (!task || !now) return next;
  const mine = (d: AppData) => d.checkIns.filter((c) => c.taskId === task.id);
  const snap: Snapshot = {
    tasks: [task],
    keys: { checkIns: mine(data) },
    after: { tasks: [now], keys: { checkIns: mine(next) } },
  };
  // Nothing was written (the silo or its parts did not change): nothing to take back.
  if (same(snap.keys, snap.after?.keys) && same(task.units, now.units)) return next;
  return pushVersion(data, next, {
    ...planVersion(data, action.now, "registrar avance"),
    logged: { taskId: task.id, snap },
  });
}

/** «Elegir» in the Bandeja leaves its decision in the history: undoing it takes that one back. */
function chosen(data: AppData, action: Extract<Action, { type: "applyOption" }>, next: AppData) {
  const made = next.applied?.find((d) => !data.applied?.some((o) => o.id === d.id));
  if (!made) return next;
  const label = clipName(made.label, 40);
  return pushVersion(data, next, {
    ...planVersion(data, action.now, label, made.label.trim()),
    decision: made.id,
  });
}

/** What an answer or edit is called in «Deshacer: …» (none: it is not an action to undo). */
function editLabel(data: AppData, action: Action, clip = true): string | undefined {
  const name = (s: string | undefined) => (clip ? clipName(s ?? "", 24) : (s ?? "").trim());
  const task = (id: string) => name(data.tasks.find((t) => t.id === id)?.title);
  const activity = (id: string) => name(data.activities.find((a) => a.id === id)?.name);
  return savingLabel(action, name, task) ?? sortingLabel(action, name, task, activity);
}

/** The label of an edit that saves or creates something (see `editLabel`). */
function savingLabel(
  action: Action,
  name: (s: string | undefined) => string,
  task: (id: string) => string,
): string | undefined {
  switch (action.type) {
    case "saveTask":
      return `guardar ${name(action.task.title)}`;
    case "saveActivity":
      return `guardar ${name(action.activity.name)}`;
    case "saveRoutine":
      return `crear ${name(action.name)}`;
    case "newSubject":
      return `crear ${name(action.name)}`;
    case "review":
      return `${action.keep ? "aceptar" : "ignorar"} ${task(action.taskId)}`;
    default:
      return undefined;
  }
}

/** The label of an edit that sorts, assigns or changes a setting (see `editLabel`). */
function sortingLabel(
  action: Action,
  name: (s: string | undefined) => string,
  task: (id: string) => string,
  activity: (id: string) => string,
): string | undefined {
  switch (action.type) {
    case "classTitle":
    case "classOf":
      return `clasificar ${name(action.title)}`;
    case "sortActivity":
      return `clasificar ${activity(action.activityId)}`;
    case "mergeActivity":
      return `juntar ${activity(action.activityId)}`;
    case "assignSubject":
      return `asignar materia a ${task(action.taskId)}`;
    case "weeklyStudy":
      return `cambiar estudio semanal de ${activity(action.activityId)}`;
    case "unarchive":
      return `recuperar ${task(action.taskId)}`;
    case "subjectShown":
      return `${action.shown ? "volver a mostrar" : "pasar a anteriores"} ${activity(action.activityId)}`;
    default:
      return settingLabel(action, task);
  }
}

/** The label of an edit that changes a setting or an event (see `editLabel`). */
function settingLabel(action: Action, task: (id: string) => string): string | undefined {
  switch (action.type) {
    case "resetDetected":
      return "volver a lo detectado";
    case "preferences":
      return "guardar Preferencias";
    case "calendarRole":
      return "cambiar un calendario";
    case "recurrence":
      return `${action.change === "resume" ? "retomar" : "pausar"} ${task(action.taskId)}`;
    case "moveEvent":
    case "unmoveEvent":
      return "mover un evento";
    default:
      return undefined;
  }
}

/** Actions of the history that edit what is not a plan input: kept apart from the answer's snapshot. */
const PLAN_PARTS = new Set<string>([
  "plan",
  "planHistory",
  "pins",
  "overrides",
  "proposals",
  "mealChoices",
  "freeTimeUntil",
  "relaxContextUntil",
  "tentativeHoldUntil",
  "events",
  "tentativeSeen",
  "mealRuns",
  "mealsFrozenThrough",
]);

/** The parts of the data the change touched, each with only the entries it changed. */
function touched(
  data: AppData,
  next: AppData,
  skip: ReadonlySet<string> = new Set(),
): Snapshot | undefined {
  const keys = [...new Set([...Object.keys(data), ...Object.keys(next)])]
    .filter((k) => !PLAN_PARTS.has(k) && !skip.has(k))
    .filter((k) => Reflect.get(data, k) !== Reflect.get(next, k))
    .filter((k) => !same(Reflect.get(data, k), Reflect.get(next, k)));
  if (keys.length === 0) return undefined;
  // Only the entries that changed, unless one went: then the whole list, to put it back in place.
  const slim = (list: unknown, other: unknown, whole: boolean) => {
    if (!Array.isArray(list) || !Array.isArray(other)) return list;
    const there = new Map(other.map((e) => [keyOf(e), e]));
    if (whole && list.some((e) => !there.has(keyOf(e)))) return list;
    return list.filter((e) => !same(e, there.get(keyOf(e))));
  };
  const parts = (from: AppData, to: AppData, whole: boolean) =>
    Object.fromEntries(
      keys.map((k) => [k, slim(Reflect.get(from, k), Reflect.get(to, k), whole)]),
    ) as Partial<AppData>;
  return {
    keys: parts(data, next, true),
    after: { keys: parts(next, data, false) },
    partial: true,
  };
}

/** The blocks of `plan` that start after `now`, as «id|start|end» (what tells one plan from another). */
const aheadKey = (plan: readonly PlanBlock[], now: number) =>
  plan
    .filter((b) => b.start > now)
    .map((b) => `${b.id}|${b.start}|${b.end}`)
    .sort()
    .join();

/** Archiving a silo keeps the plan ahead as it was, so recovering it can put it back as it was. */
function archiving(data: AppData, action: Action, next: AppData): AppData {
  if (action.type !== "saveTask") return next;
  const id = action.task.id;
  const was = data.tasks.find((t) => t.id === id);
  const is = next.tasks.find((t) => t.id === id);
  const last = next.planHistory?.at(-1);
  if (!was || was.status === "dropped" || is?.status !== "dropped") return next;
  if (!last || !next.planHistory || next.planHistory === data.planHistory) return next;
  const now = action.now;
  const archived = {
    taskId: id,
    before: data.plan.filter((b) => b.start > now),
    after: next.plan
      .filter((b) => b.start > now)
      .map((b): [string, number, number] => [b.id, b.start, b.end]),
    pins: (data.pins ?? []).filter((p) => p.taskId === id && p.start > now),
  };
  return { ...next, planHistory: [...next.planHistory.slice(0, -1), { ...last, archived }] };
}

/**
 * `back` (the silo `taskId` recovered and the plan made again) with the plan ahead as it was
 * when it was archived, while nothing else moved since. When the plan ahead is not the one
 * that archiving left (time went by, something else changed) it stays as it was made again
 * with the silo inside: «Reacomodar semana» places it.
 */
export function aheadBack(data: AppData, back: AppData, taskId: string, now: number): AppData {
  const mine = (v: PlanVersion) => v.archived?.taskId === taskId;
  const v = data.planHistory?.filter(mine).at(-1);
  if (!v?.archived) return back;
  const left = data.planHistory?.filter((x) => x !== v);
  const clean = { ...back, planHistory: left?.length ? left : undefined };
  const { before, after, pins } = v.archived;
  const task = back.tasks.find((t) => t.id === taskId);
  const key = after
    .filter(([, start]) => start > now)
    .map(([id, start, end]) => `${id}|${start}|${end}`)
    .sort()
    .join();
  if (!task || !isPlannable(task, now) || key !== aheadKey(data.plan, now)) return clean;
  const have = new Set((back.pins ?? []).map((p) => p.id));
  return refresh(
    {
      ...clean,
      plan: [
        ...back.plan.filter((b) => b.start <= now),
        ...before.filter((b) => b.start > now),
      ].sort((a, b) => a.start - b.start),
      pins: [...(back.pins ?? []), ...pins.filter((p) => p.start > now && !have.has(p.id))],
    },
    now,
  );
}

/** An answer or edit leaves its own «Deshacer»: it takes back only the entries it changed. */
export function edited(data: AppData, action: Action, next: AppData) {
  const label = editLabel(data, action);
  const snap = label ? touched(data, next) : undefined;
  if (!label || !snap) return next;
  const full = editLabel(data, action, false);
  return pushVersion(data, next, {
    ...planVersion(data, action.now, label, full),
    edit: { snap },
  });
}

type Labels = {
  [T in Action["type"]]?: (
    data: AppData,
    action: Extract<Action, { type: T }>,
  ) => string | undefined;
};

const SAVE_LABELS: Labels = {
  settings: (data, action) => settingsLabel(data.settings, action.settings),
  savePlace: () => "guardar un lugar",
  travelTime: () => "cambiar minutos en auto",
  forgetTravelTime: () => "cambiar minutos en auto",
  spotMinutes: (_data, action) => action.label ?? "cambiar minutos de una dirección",
  forgetSpot: () => "olvidar una dirección",
  keepSpot: () => "dejar los minutos de una dirección",
  countTravel: () => "volver a contar un traslado",
  deletePlace: (data, action) => {
    const place = data.places?.find((p) => p.id === action.placeId);
    return place ? `borrar ${clipName(place.name, 24)}` : undefined;
  },
  // `tripMinutes` is a calculation (the bus's answer), not an action of the person.
  eventTravelMinutes: () => "ajustar un traslado",
  tripMode: () => "ajustar un traslado",
  saveSpot: () => "guardar un lugar",
};

function settingsLabel(a: AppData["settings"], b: AppData["settings"]): string | undefined {
  if (!same(a.week, b.week)) return "guardar Mi semana";
  const rules = [
    a.slotMinutes !== b.slotMinutes,
    a.travelMarginMinutes !== b.travelMarginMinutes,
    a.maxActivitiesPerDay !== b.maxActivitiesPerDay,
    a.warnSlackMinutes !== b.warnSlackMinutes,
  ];
  return rules.some(Boolean) ? "guardar Reglas" : undefined;
}

/** What a save is called in «Deshacer: …», from what it changed (none: not worth undoing). */
function saveLabel(data: AppData, action: Action): string | undefined {
  const label = SAVE_LABELS[action.type] as
    | ((data: AppData, action: Action) => string | undefined)
    | undefined;
  return label?.(data, action);
}

/**
 * Several actions of one tap leave one entry in the ↶: the steps run in order, and the
 * entry holds what the whole tap changed (saved parts and edited entries), so undoing it
 * leaves everything as it was before the tap.
 */
export function batched(data: AppData, action: Extract<Action, { type: "batch" }>): AppData {
  const end = action.actions.reduce(
    (d, step) => reducer(d, { ...step, now: action.now } as Action),
    data,
  );
  const next: AppData = { ...end, planHistory: data.planHistory };
  const label = clipName(action.label, 40);
  const parts = SAVED_PARTS.map((p) => ({ part: p.id, before: p.get(data), after: p.get(next) }));
  const changed = parts.filter((p) => !same(p.before, p.after));
  const snap = touched(data, next, new Set(SAVED_PARTS.map((p) => p.id)));
  if (changed.length === 0 && !snap) return next;
  return pushVersion(data, next, {
    ...planVersion(data, action.now, label, action.label.trim()),
    ...(changed.length > 0 && { saved: changed }),
    ...(snap && { edit: { snap } }),
  });
}

/** Records a save in the undo history, with the parts it changed. */
export function saved(data: AppData, action: Action, next: AppData): AppData {
  const label = next === data ? undefined : saveLabel(data, action);
  if (!label) return next;
  const parts = SAVED_PARTS.map((p) => ({ part: p.id, before: p.get(data), after: p.get(next) }));
  const changed = parts.filter((p) => !same(p.before, p.after));
  if (changed.length === 0) return next;
  return pushVersion(data, next, { ...planVersion(data, action.now, label), saved: changed });
}
