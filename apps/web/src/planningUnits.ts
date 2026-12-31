import { standingAnswers } from "./checkInLog.js";
import { addDays, localParts, zonedInstant } from "./engine.js";
import type { AppData, CheckIn, Unit } from "./model.js";
import { omit } from "./omit.js";

export function weekStart(tz: string, instant: number): string {
  const { date, weekday } = localParts(tz, instant);
  return addDays(date, -((weekday + 6) % 7));
}

export function weekDates(tz: string, instant: number): string[] {
  const monday = weekStart(tz, instant);
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

export function endOfDay(tz: string, instant: number): number {
  return zonedInstant(tz, localParts(tz, instant).date, 1440);
}

export function endOfWeek(tz: string, instant: number): number {
  return zonedInstant(tz, addDays(weekStart(tz, instant), 7), 0);
}

/** The newest record of each block: by date, then by id (rows come back in any order). */
export function latestCheckIns(data: AppData): Map<string, CheckIn> {
  const last = new Map<string, CheckIn>();
  for (const c of data.checkIns) {
    const prev = last.get(c.blockId);
    if (!prev || c.createdAt > prev.createdAt || (c.createdAt === prev.createdAt && c.id > prev.id))
      last.set(c.blockId, c);
  }
  return last;
}

/**
 * The check-ins that count: the log only grows (SPEC §3), so a correction is a newer
 * check-in of the same block, and it is the one that stands. A «retired» one (an undo of
 * the first record) leaves the block with none.
 */
export function standingCheckIns(data: AppData): CheckIn[] {
  const last = latestCheckIns(data);
  return data.checkIns.filter((c) => last.get(c.blockId) === c && c.status !== "retired");
}

/**
 * A record that only repeats an earlier answer of its block, written by «Deshacer» (it
 * says so: `origin`), or that retires it: it is not a new answer, so it is not news (no
 * celebration). The same answer given again by hand is news.
 */
export function isUndoCopy(_data: AppData, c: CheckIn): boolean {
  return c.status === "retired" || c.origin === "undo" || c.origin === "slept";
}

/** The block's standing record says the user was asleep: closed by the app, not editable. */
export function sleptBlockIds(data: AppData): Set<string> {
  return new Set(standingCheckIns(data).flatMap((c) => (c.origin === "slept" ? [c.blockId] : [])));
}

/** The oldest standing record's date that declares each part, per task. */
function declaredBy(data: AppData): Map<string, Map<string, number>> {
  const declared = new Map<string, Map<string, number>>();
  // With the date of the answer itself, not of the copy that «Deshacer» wrote of it.
  for (const c of standingAnswers(data.checkIns)) {
    const mine = declared.get(c.taskId) ?? new Map<string, number>();
    for (const id of c.unitIds) {
      const at = mine.get(id);
      if (at === undefined || c.createdAt < at) mine.set(id, c.createdAt);
    }
    declared.set(c.taskId, mine);
  }
  return declared;
}

/**
 * Data from before `doneByHand` (a done part with the field unset) gets it as the migration
 * did: done and declared by no standing record means marked by hand. The dates stay as
 * they are. Returns `data` itself when there is nothing to say.
 */
export function withHandMarks(data: AppData): AppData {
  const declared = declaredBy(data);
  let moved = false;
  const tasks = data.tasks.map((t) => {
    if (!t.units.some((u) => u.doneAt !== undefined && u.doneByHand === undefined)) return t;
    moved = true;
    const mine = declared.get(t.id);
    return {
      ...t,
      units: t.units.map((u) =>
        u.doneAt !== undefined && u.doneByHand === undefined
          ? { ...u, doneByHand: !mine?.has(u.id) }
          : u,
      ),
    };
  });
  return moved ? { ...data, tasks } : data;
}

/**
 * A file's parts that say «done, not by hand» when no standing record of its own declares
 * them (a record corrected or edited out of the file): they would reopen on their own, so
 * they are read as marked by hand, the way a part with no field is. Returns `data` itself
 * when there is nothing to say.
 */
export function withOrphanMarks(data: AppData, around: AppData = data): AppData {
  const declared = declaredBy(data);
  // `around`: the same data with records made after the file, which also declare parts.
  const declaredAround = declaredBy(around);
  let moved = false;
  const orphan = (u: Unit, mine?: Map<string, number>, near?: Map<string, number>) =>
    u.doneAt !== undefined && u.doneByHand === false && !mine?.has(u.id) && !near?.has(u.id);
  const tasks = data.tasks.map((t) => {
    const mine = declared.get(t.id);
    const near = declaredAround.get(t.id);
    if (!t.units.some((u) => orphan(u, mine, near))) return t;
    moved = true;
    return {
      ...t,
      units: t.units.map((u) => (orphan(u, mine, near) ? { ...u, doneByHand: true } : u)),
    };
  });
  return moved ? { ...data, tasks } : data;
}

/**
 * The parts brought in line with what stands: a part is done when it was marked by hand
 * or when the standing record of some block declares it. Its date is the hand mark's, or
 * the oldest standing record's that declares it. Returns `data` itself when nothing
 * changes.
 */
export function settleUnits(data: AppData): AppData {
  const declared = declaredBy(withHandMarks(data));
  let moved = false;
  const tasks = withHandMarks(data).tasks.map((t) => {
    const mine = declared.get(t.id);
    let touched = false;
    const units = t.units.map((u) => {
      const record = mine?.get(u.id);
      const byHand = u.doneAt !== undefined && u.doneByHand === true;
      const doneAt = byHand ? u.doneAt : record;
      const doneByHand = byHand ? true : doneAt !== undefined ? false : undefined;
      if (doneAt === u.doneAt && doneByHand === u.doneByHand) return u;
      touched = true;
      return {
        ...omit(u, "doneAt", "doneByHand"),
        ...(doneAt !== undefined && { doneAt }),
        ...(doneByHand !== undefined && { doneByHand }),
      };
    });
    if (!touched) return t;
    moved = true;
    return { ...t, units };
  });
  return moved ? { ...data, tasks } : data;
}

/** When the block a check-in is about starts: the week it belongs to, not when it was logged. */
export function blockStartOf(data: AppData, c: CheckIn): number {
  return data.plan.find((b) => b.id === c.blockId)?.start ?? c.createdAt;
}

/** Minutes really worked on a task, from check-ins. */
export function doneMinutes(data: AppData, taskId: string, since = 0): number {
  return standingCheckIns(data)
    .filter((c) => c.taskId === taskId && (since <= 0 || blockStartOf(data, c) >= since))
    .reduce((sum, c) => sum + c.minutesDone, 0);
}

export function samples(data: AppData) {
  return standingCheckIns(data)
    .filter((c) => c.status !== "missed")
    .flatMap((c) => {
      const task = data.tasks.find((t) => t.id === c.taskId);
      // A record with no minutes says nothing about how long a part takes.
      if (!task || c.unitIds.length === 0 || c.minutesDone <= 0) return [];
      const estimated = task.units
        .filter((u) => c.unitIds.includes(u.id))
        .reduce((sum, u) => sum + u.estimateMinutes, 0);
      // Block time counts whole, break included (SPEC §18.17): a 60-minute block done is 60.
      return [
        {
          activityId: task.activityId,
          estimatedMinutes: estimated,
          actualMinutes: c.minutesDone,
        },
      ];
    });
}
