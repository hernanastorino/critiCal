import type { Slot } from "./availability.js";
import { Fenwick } from "./fenwick.js";
import type { Activity, Task } from "./types.js";

export interface Prepared {
  /** Position in the sorted list: the key of its eligibility masks. */
  index: number;
  task: Task;
  activity: Activity;
  /** Minimum minutes still to place. */
  min: number;
  /** Target minutes still to place (≥ min). */
  target: number;
  frozenMinutes: number;
  chunkSlots: number;
  /** Minutes placed so far (shared by the tasks that have the same id). */
  done: { minutes: number };
}

export class Board {
  readonly owner: (string | null)[];
  readonly dayLoad = new Map<string, number>();
  readonly dayActivities = new Map<string, Map<string, number>>();
  readonly dayTask = new Map<string, number>();
  /**
   * Free slots (all of them / those outside free time), counted by position: how much room
   * is left in a range of slots in O(log n) instead of walking it.
   */
  readonly freeAll: Fenwick;
  readonly freeHard: Fenwick;
  /** Slots, all of them / those outside free time, up to each position (never change). */
  readonly totalAll: Int32Array;
  readonly totalHard: Int32Array;
  /** Whether starts and ends only grow: then a task's time window is a range of positions. */
  readonly ordered: boolean;

  constructor(
    readonly slots: Slot[],
    readonly slotMinutes: number,
  ) {
    this.owner = slots.map(() => null);
    this.freeAll = new Fenwick(slots.map(() => 1));
    this.freeHard = new Fenwick(slots.map((s) => (s.soft ? 0 : 1)));
    this.totalAll = new Int32Array(slots.length + 1);
    this.totalHard = new Int32Array(slots.length + 1);
    let ordered = true;
    slots.forEach((s, i) => {
      this.totalAll[i + 1] = (this.totalAll[i] ?? 0) + 1;
      this.totalHard[i + 1] = (this.totalHard[i] ?? 0) + (s.soft ? 0 : 1);
      const prev = slots[i - 1];
      if (prev && !(prev.start <= s.start && prev.end <= s.end)) ordered = false;
    });
    this.ordered = ordered;
  }

  /** The first position whose slot starts at or after `t` (slots are ordered). */
  firstStartFrom(t: number): number {
    let lo = 0;
    let hi = this.slots.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((this.slots[mid] as Slot).start >= t) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  /** The first position whose slot ends after `t`: the slots before it end by `t`. */
  firstEndAfter(t: number): number {
    let lo = 0;
    let hi = this.slots.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((this.slots[mid] as Slot).end > t) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  private take(i: number, delta: number): void {
    this.freeAll.add(i, delta);
    if (!(this.slots[i] as Slot).soft) this.freeHard.add(i, delta);
  }

  contiguous(i: number): boolean {
    const a = this.slots[i];
    const b = this.slots[i + 1];
    return !!a && !!b && a.end === b.start;
  }

  assign(i: number, p: Prepared): void {
    const slot = this.slots[i] as Slot;
    if (this.owner[i] === null) this.take(i, -1);
    this.owner[i] = p.task.id;
    this.count(slot.date, p.task.id, p.activity.id, this.slotMinutes);
  }

  /** Adds work already behind to its task's tally for the day (its per-day cap only). */
  countTask(date: string, taskId: string, minutes: number): void {
    const key = `${taskId}|${date}`;
    this.dayTask.set(key, (this.dayTask.get(key) ?? 0) + minutes);
  }

  /** Adds work to a day's tallies (also used for frozen blocks, which own no slot). */
  count(date: string, taskId: string, activityId: string, minutes: number): void {
    this.dayLoad.set(date, (this.dayLoad.get(date) ?? 0) + minutes);
    const acts = this.dayActivities.get(date) ?? new Map<string, number>();
    acts.set(activityId, (acts.get(activityId) ?? 0) + minutes / this.slotMinutes);
    this.dayActivities.set(date, acts);
    const key = `${taskId}|${date}`;
    this.dayTask.set(key, (this.dayTask.get(key) ?? 0) + minutes);
  }

  unassign(i: number, p: Prepared): void {
    const slot = this.slots[i] as Slot;
    if (this.owner[i] !== null) this.take(i, 1);
    this.owner[i] = null;
    this.dayLoad.set(slot.date, (this.dayLoad.get(slot.date) ?? 0) - this.slotMinutes);
    const acts = this.dayActivities.get(slot.date) as Map<string, number>;
    const left = (acts.get(p.activity.id) ?? 1) - 1;
    if (left === 0) acts.delete(p.activity.id);
    else acts.set(p.activity.id, left);
    const key = `${p.task.id}|${slot.date}`;
    this.dayTask.set(key, (this.dayTask.get(key) ?? 0) - this.slotMinutes);
  }
}
