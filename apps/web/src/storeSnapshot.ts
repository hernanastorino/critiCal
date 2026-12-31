import type { AppData, AppTask, RemovedActivity } from "./model.js";
import { apply } from "./store.js";
import type { Action } from "./storeActions.js";

/**
 * Every change, plus one rule for the undo history: a task whose status changed by
 * anything other than a decision or its undo leaves the earlier decisions, so undo
 * never overrides it, even if it later returns to the same status.
 */
/** Reorganizations of the plan that «Deshacer» in the week can take back. */
export const VERSIONED: Partial<Record<Action["type"], string>> = {
  pin: "mover o fijar un bloque",
  unpin: "soltar un bloque",
  unpinAll: "soltar varios bloques",
  pinAll: "fijar varios bloques",
  replanWeek: "reacomodar la semana",
  override: "cambiar el plan de hoy",
  acceptProposal: "aceptar un cambio propuesto",
  rejectProposal: "rechazar un cambio propuesto",
  mealChoice: "mover o sacar una comida",
  relaxContext: "mezclar materias por hoy",
};

/** Plan versions kept for undo. */
export const PLAN_HISTORY = 20;

/** What an answer of the inbox may change, kept by the notice that offers «Deshacer». */
export interface Snapshot {
  /** Tasks put back one by one (what was added or edited since stays). */
  tasks?: AppTask[];
  /** Parts of the data as they were before the answer. */
  keys?: Partial<AppData>;
  /** The same parts right after the answer: what it touched is what differs from `keys`. */
  after?: { tasks?: AppTask[]; keys: Partial<AppData> };
  /** `keys` hold only the entries that changed: the rest of each list stays as it is now. */
  partial?: boolean;
}

/** The parts `keys` of `data` as they are now (a missing one stays missing). */
export function snapshotOf(
  data: AppData,
  keys: readonly (keyof AppData)[],
  tasks: readonly AppTask[] = [],
): Snapshot {
  return {
    tasks: [...tasks],
    keys: Object.fromEntries(keys.map((k) => [k, data[k]])) as Partial<AppData>,
  };
}

/** Fills in how the parts of `snap` stand right after the answer (`next` is the data then). */
export function settleSnapshot(snap: Snapshot, next: AppData): void {
  const ids = new Set((snap.tasks ?? []).map((t) => t.id));
  snap.after = {
    tasks: next.tasks.filter((t) => ids.has(t.id)),
    keys: Object.fromEntries(
      Object.keys(snap.keys ?? {}).map((k) => [k, next[k as keyof AppData]]),
    ),
  };
}

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const keyOf = (e: unknown) => {
  if (!e || typeof e !== "object") return JSON.stringify(e);
  if ("id" in e && typeof e.id === "string") return e.id;
  // An adjustment of a day: one per date (a meal moved that day has its `kind` too).
  if ("date" in e && typeof e.date === "string" && !("kind" in e)) return e.date;
  return JSON.stringify(e);
};

const DROP = Symbol("drop");

interface Entries<T> {
  b: Map<string, T>;
  a: Map<string, T>;
  c: Map<string, T>;
}

/** Entry `k` is gone now: back if the answer removed it, not if it went since. */
function goneNow<T>(k: string, { b, a }: Entries<T>): T | symbol {
  const was = b.get(k);
  return was !== undefined && !a.has(k) ? was : DROP;
}

/** Entry `k` was not there before: it goes if the answer added it and it is as it left it. */
function newOne<T>(k: string, { a, c }: Entries<T>): T | symbol {
  const cur = c.get(k) as T;
  return a.has(k) && same(cur, a.get(k)) ? DROP : cur;
}

const isRecord = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === "object" && !Array.isArray(x);

/** The fields of an entry that the answer changed (`was` against `mid`). */
function changedFields(was: Record<string, unknown>, mid: Record<string, unknown>): string[] {
  return [...new Set([...Object.keys(was), ...Object.keys(mid)])].filter(
    (f) => !same(was[f], mid[f]),
  );
}

/**
 * Entry `k` was there before and is now: each field the answer changed goes back to what
 * it was, unless someone changed it again since (that one stays with the newer value).
 */
function stillThere<T>(k: string, { b, a, c }: Entries<T>): T {
  const was = b.get(k) as T;
  const mid = a.get(k);
  const cur = c.get(k) as T;
  if (mid === undefined) return cur;
  if (!isRecord(was) || !isRecord(mid) || !isRecord(cur)) {
    return !same(was, mid) && same(cur, mid) ? was : cur;
  }
  const out: Record<string, unknown> = { ...cur };
  for (const f of changedFields(was, mid).filter((x) => same(cur[x], mid[x]))) {
    if (was[f] === undefined) Reflect.deleteProperty(out, f);
    else out[f] = was[f];
  }
  return out as T;
}

const FIELD_NAMES: Record<string, string> = {
  title: "el nombre",
  name: "el nombre",
  activityId: "la materia",
  kind: "el tipo",
  deadline: "la fecha",
  status: "el estado",
  estimateMinutes: "el tiempo estimado",
  minMinutes: "el mínimo",
  priority: "la prioridad",
  units: "las partes",
  color: "el color",
  aliases: "los otros nombres",
  validHours: "los horarios",
  sessionsPerWeek: "las veces por semana",
  sessionMinutes: "el tiempo de cada vez",
};

/** What was edited since in the things of a list, by name, that «Deshacer» could not put back. */
function leftIn(was: unknown, mid: unknown, cur: unknown): string[] {
  const by = (list: unknown) =>
    new Map(Array.isArray(list) ? list.map((e) => [keyOf(e), e as unknown]) : []);
  const [b, a, c] = [by(was), by(mid), by(cur)];
  return [...b].flatMap(([k, w]) => {
    const [m, n] = [a.get(k), c.get(k)];
    if (!isRecord(w) || !isRecord(m) || !isRecord(n)) return [];
    const fields = changedFields(w, m).filter((f) => !same(n[f], w[f]));
    if (fields.length === 0) return [];
    const what = [...new Set(fields.map((f) => FIELD_NAMES[f] ?? "un dato"))].join(", ");
    return [`${what} de «${String(n.title ?? n.name ?? "").trim()}»`];
  });
}

/**
 * What an answer's «Deshacer» could not put back, as a list for the notice (empty: all).
 * Only silos and materias: a block or a pin is planned again, that is not left undone.
 */
export function leftAfterUndo(data: AppData, snap: Snapshot): string[] {
  const { after, keys = {}, tasks = [] } = snap;
  if (!after) return [];
  return [
    ...new Set([
      ...leftIn(keys.activities, after.keys.activities, data.activities),
      ...leftIn(keys.tasks, after.keys.tasks, data.tasks),
      ...leftIn(tasks, after.tasks, data.tasks),
    ]),
  ];
}

/** What stands for entry `k` once the answer is taken back (`DROP`: none). */
function pick<T>(k: string, e: Entries<T>, only?: ReadonlySet<string>): T | symbol {
  if (only && !only.has(k)) return e.c.has(k) ? (e.c.get(k) as T) : DROP;
  if (!e.c.has(k)) return goneNow(k, e);
  return e.b.has(k) ? stillThere(k, e) : newOne(k, e);
}

/**
 * `now` with what the answer changed taken back: what it removed comes back, what it
 * edited returns to its earlier version, what it added goes, and anything else (made or
 * edited since) stays. `only` limits it to those entries.
 */
function mergeBack<T>(
  now: T[],
  before: T[],
  after: T[],
  only?: ReadonlySet<string>,
  partial = false,
): T[] {
  const by = (list: T[]) => new Map(list.map((e) => [keyOf(e), e]));
  const entries = { b: by(before), a: by(after), c: by(now) };
  // The whole list: what there was before keeps its order; what is new since goes after.
  // Only some entries (`only`, `partial`): what stands keeps its order, what comes back goes where it was.
  const keys =
    only || partial
      ? [...entries.c.keys()]
      : [...new Set([...entries.b.keys(), ...entries.c.keys()])];
  if (only || partial) {
    [...entries.b.keys()].forEach((k, i) => {
      if (!entries.c.has(k)) keys.splice(Math.min(i, keys.length), 0, k);
    });
  }
  return keys.map((k) => pick(k, entries, only)).filter((e): e is T => e !== DROP);
}

type Records = AppData["checkIns"];

/**
 * The records never go: those the answer removed (with their silo) come back once their
 * silo is back and the block has none; those it added are taken back with a new record.
 */
function restoreRecords(data: AppData, old: Records, mine: Records, now: number): AppData {
  const added = mine.filter((c) => !old.some((o) => o.id === c.id));
  const gone = old.filter((o) => !mine.some((c) => c.id === o.id));
  const tasks = new Set(data.tasks.map((t) => t.id));
  const blocks = new Set(data.checkIns.map((c) => c.blockId));
  let out = {
    ...data,
    checkIns: [
      ...data.checkIns,
      ...gone.filter((c) => tasks.has(c.taskId) && !blocks.has(c.blockId)),
    ],
  };
  for (const c of added.reverse()) out = apply(out, { type: "undoCheckIn", id: c.id, now });
  return out;
}

/** One saved part with what the action changed in it put back. */
function restorePart(cur: unknown, was: unknown, mid: unknown, partial: Snapshot["partial"]) {
  if (!Array.isArray(was) && !Array.isArray(mid)) return same(cur, mid) ? was : cur;
  const list = Array.isArray(cur) ? cur : [];
  const merged = mergeBack(
    list,
    (was as unknown[]) ?? [],
    (mid as unknown[]) ?? [],
    undefined,
    partial,
  );
  // A part that was missing stays missing while it has nothing in it.
  return merged.length === 0 && was === undefined ? undefined : merged;
}

/** The whole of `data` with the parts of `snap` put back (see `restoreState`). */
export function restoreSnapshot(data: AppData, snap: Snapshot, now: number): AppData {
  const after = snap.after;
  // The answer made no change (or its result is not known): nothing to take back.
  if (!after) return data;
  const next: Record<string, unknown> = { ...data };
  const was = (snap.keys ?? {}) as Record<string, unknown>;
  const mid = after.keys as Record<string, unknown>;
  for (const k of Object.keys(was).filter((x) => x !== "checkIns")) {
    const cur = (data as unknown as Record<string, unknown>)[k];
    next[k] = restorePart(cur, was[k], mid[k], snap.partial);
  }
  if (snap.tasks?.length) {
    const only = new Set(snap.tasks.map((t) => t.id));
    next.tasks = mergeBack(next.tasks as AppTask[], snap.tasks, after.tasks ?? [], only);
  }
  const out = next as unknown as AppData;
  const old = was.checkIns as Records | undefined;
  return old ? restoreRecords(out, old, (mid.checkIns as Records | undefined) ?? [], now) : out;
}

/** Everything that goes when the activity `id` is deleted (to put it back on undo). */
export function removedWith(data: AppData, id: string): RemovedActivity | undefined {
  const activity = data.activities.find((a) => a.id === id);
  if (!activity) return undefined;
  const tasks = data.tasks.filter((t) => t.activityId === id);
  const ids = new Set(tasks.map((t) => t.id));
  return {
    activity,
    index: data.activities.indexOf(activity),
    tasks,
    taskIndexes: tasks.map((t) => data.tasks.indexOf(t)),
    checkIns: data.checkIns.filter((c) => ids.has(c.taskId)),
    pins: (data.pins ?? []).filter((b) => ids.has(b.taskId)),
    blocks: data.plan.filter((b) => ids.has(b.taskId)),
    splits: data.routineSplits?.filter((s) => s.from === id || s.routine === id),
  };
}
