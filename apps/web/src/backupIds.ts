// A backup from another account or the demo, imported into an account: every row gets a new
// uuid (the database keys rows by id, and another account's, or text ids, would clash or be
// refused), and every reference between them is rewritten to follow.
import type { PlanBlock } from "./engine.js";
import { isUuid } from "./limits.js";
import { type AppData, type AppliedDecision, type AppTask, newId, type Proposal } from "./model.js";

/** The ids the database stores as uuids (the rest of the ids are text anyway). */
const rowIds = (d: AppData): unknown[] => [
  ...d.activities.map((a) => a.id),
  ...d.tasks.flatMap((t) => [t.id, ...t.units.map((u) => u.id)]),
  ...d.checkIns.map((c) => c.id),
  ...(d.places ?? []).map((p) => p.id),
];

/**
 * Whether importing `d` into the account `account` needs new ids: the file is from another
 * owner (or the demo), or has ids that are not uuids. A file of this same account keeps its
 * ids, so importing one's own backup again does not duplicate anything.
 */
export const needsNewIds = (d: AppData, account: string): boolean =>
  d.owner !== account || !rowIds(d).every(isUuid);

/** Gives `d`'s rows their new ids, and rewrites what refers to them. */
function rewriters(d: AppData, fresh: () => string) {
  const made = new Map<string, string>();
  const id = (old: string): string => {
    const known = made.get(old);
    if (known !== undefined) return known;
    const next = fresh();
    made.set(old, next);
    return next;
  };
  // The database hands rows back ordered by id (materias, tareas, lugares): the new ids go in
  // the order of the file, so the lists read the same in the account it is loaded in, now and
  // after reloading it.
  for (const list of [d.activities, d.tasks, d.places ?? [], d.checkIns]) {
    const pool = list.map(() => fresh()).sort();
    list.forEach((x, i) => {
      if (!made.has(x.id)) made.set(x.id, pool.at(i) ?? fresh());
    });
  }
  const taskIds = new Set(d.tasks.map((t) => t.id));
  /** Block ids are `taskId@start`: they follow their task. Any other id stays. */
  const block = (old: string): string => {
    const at = old.indexOf("@");
    const task = old.slice(0, at);
    return at > 0 && taskIds.has(task) ? `${id(task)}${old.slice(at)}` : old;
  };
  const task = (t: AppTask): AppTask => ({
    ...t,
    id: id(t.id),
    activityId: id(t.activityId),
    units: t.units.map((u) => ({ ...u, id: id(u.id) })),
  });
  const placed = (b: PlanBlock): PlanBlock => ({
    ...b,
    id: block(b.id),
    taskId: id(b.taskId),
    activityId: id(b.activityId),
  });
  const proposal = (p: Proposal): Proposal => ({
    ...p,
    plan: p.plan.map(placed),
    conflicts: p.conflicts.map(block),
  });
  return { id, block, task, placed, proposal };
}

type Rewrite = ReturnType<typeof rewriters>;

function rekeyDecision(a: AppliedDecision, { id, block, task }: Rewrite): AppliedDecision {
  const rekey = <T>(r: Record<string, T>) =>
    Object.fromEntries(Object.entries(r).map(([k, v]) => [id(k), v]));
  return {
    ...a,
    before: a.before.map(task),
    ...(a.dropped && { dropped: a.dropped.map(id) }),
    ...(a.after && { after: rekey(a.after) }),
    ...(a.afterMinutes && { afterMinutes: rekey(a.afterMinutes) }),
    ...(a.addedBlocks && { addedBlocks: a.addedBlocks.map(block) }),
    ...(a.skippedUnits && { skippedUnits: a.skippedUnits.map(id) }),
    ...(a.skipUntil && { skipUntil: rekey(a.skipUntil) }),
    ...(a.startAfter && { startAfter: rekey(a.startAfter) }),
  };
}

/** The optional lists about places and trips, rewritten (only the ones the file has). */
const rekeyTrips = (d: AppData, { id }: Rewrite) => ({
  ...(d.places && { places: d.places.map((p) => ({ ...p, id: id(p.id) })) }),
  ...(d.mealRuns && {
    mealRuns: d.mealRuns.map((r) => ({ ...r, placeId: r.placeId && id(r.placeId) })),
  }),
  ...(d.travelTimes && {
    travelTimes: d.travelTimes.map((t) => ({ ...t, from: id(t.from), to: id(t.to) })),
  }),
  ...(d.busRoutes && {
    busRoutes: d.busRoutes.map((r) => ({
      ...r,
      from_place: id(r.from_place),
      to_place: id(r.to_place),
    })),
  }),
});

/** The optional history of decisions, choices and plans, rewritten. */
const rekeyHistory = (d: AppData, w: Rewrite) => ({
  ...(d.applied && { applied: d.applied.map((a) => rekeyDecision(a, w)) }),
  ...(d.subjectChoices && {
    subjectChoices: d.subjectChoices.map((c) => ({ ...c, id: w.id(c.id) })),
  }),
  ...(d.routineSplits && {
    routineSplits: d.routineSplits.map((r) => ({ routine: w.id(r.routine), from: w.id(r.from) })),
  }),
  ...(d.planHistory && {
    planHistory: d.planHistory.map((v) => ({
      ...v,
      pins: v.pins.map(w.placed),
      today: v.today.map(w.placed),
      proposals: v.proposals.map(w.proposal),
    })),
  }),
});

/** `d` with a new id for every row and every reference between them rewritten. */
export function withNewIds(d: AppData, fresh: () => string = newId): AppData {
  const w = rewriters(d, fresh);
  const { id, block, task, placed, proposal } = w;
  return {
    ...d,
    activities: d.activities.map((a) => ({ ...a, id: id(a.id) })),
    tasks: d.tasks.map(task),
    checkIns: d.checkIns.map((c) => ({
      ...c,
      id: id(c.id),
      blockId: block(c.blockId),
      taskId: id(c.taskId),
      unitIds: c.unitIds.map(id),
    })),
    plan: d.plan.map(placed),
    proposals: d.proposals.map(proposal),
    ...(d.pins && { pins: d.pins.map(placed) }),
    ...rekeyTrips(d, w),
    ...rekeyHistory(d, w),
  };
}
