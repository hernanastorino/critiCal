import type { Board, Prepared } from "./board.js";
import type { Eligibility } from "./eligibility.js";
import { Fenwick } from "./fenwick.js";

/** Whether the minimums still pending fit, kept up to date as time is placed. */
export interface Fit {
  /** Adds placed minutes (or takes them back), keeping the tallies of what is pending. */
  addDone: (p: Prepared, delta: number) => void;
  minimumsFit: () => boolean;
}

interface Pending {
  p: Prepared;
  need: number;
}

const isComplex = (p: Prepared) => !!(p.task.avoid?.length || p.task.validHours);

/**
 * Which pending tasks may use each slot does not depend on the board: kept while the
 * same tasks are pending (it only changes when one reaches its minimum).
 */
function slotGrouper(board: Board, eligible: Eligibility) {
  let groupKeys: { signature: string; keys: string[]; lists: Map<string, number[]> } | undefined;
  return (pending: Prepared[]) => {
    const signature = pending.map((p) => p.index).join(",");
    if (groupKeys?.signature === signature) return groupKeys;
    const masks = pending.map((p) => eligible.mask(p, false));
    const lists = new Map<string, number[]>();
    const keys = board.slots.map((_s, i) => {
      const tasks: number[] = [];
      masks.forEach((m, t) => {
        if (m[i] === 1) tasks.push(t);
      });
      if (tasks.length === 0) return "";
      const key = tasks.join(",");
      if (!lists.has(key)) lists.set(key, tasks);
      return key;
    });
    groupKeys = { signature, keys, lists };
    return groupKeys;
  };
}

/** The free minutes of each group of slots with the same eligible tasks. */
function freeGroups(board: Board, keys: string[], lists: Map<string, number[]>) {
  const minutesOf = new Map<string, number>();
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i] as string;
    if (key !== "" && board.owner[i] === null) {
      minutesOf.set(key, (minutesOf.get(key) ?? 0) + board.slotMinutes);
    }
  }
  return [...minutesOf].map(([key, minutes]) => ({ tasks: lists.get(key) as number[], minutes }));
}

/** The cumulative check over deadline prefixes. */
function prefixesFit(eligible: Eligibility, pending: readonly Pending[]): boolean {
  let demand = 0;
  for (const x of pending) {
    demand += x.need;
    if (eligible.freeFor(x.p, false) < demand) return false;
  }
  return true;
}

/** `last`: the tasks whose minimums do not count as pending. */
export function fitOf(
  board: Board,
  prepared: readonly Prepared[],
  eligible: Eligibility,
  last: ReadonlySet<string>,
): Fit {
  const needOf = (p: Prepared) => (last.has(p.task.id) ? 0 : Math.max(0, p.min - p.done.minutes));
  // Tasks with the same id share what is placed: the tallies below need one owner each.
  const shared = new Set(prepared.map((p) => p.task.id)).size !== prepared.length;
  const needs = new Fenwick(prepared.map(needOf));
  let complexPending = prepared.filter((p) => needOf(p) > 0 && isComplex(p)).length;
  const addDone = (p: Prepared, delta: number) => {
    const before = needOf(p);
    p.done.minutes += delta;
    const after = needOf(p);
    if (before === after) return;
    needs.add(p.index, after - before);
    if (isComplex(p) && before > 0 !== after > 0) complexPending += after > 0 ? 1 : -1;
  };
  /** The pending task the last check found without room: most tries fail on the same one. */
  let witness = -1;
  const witnessFails = (): boolean => {
    const w = prepared[witness];
    return !!w && needOf(w) > 0 && eligible.freeFor(w, false) < needs.prefix(witness + 1);
  };
  /**
   * The cumulative check over deadline prefixes, when no pending task avoids times or has
   * valid hours. The task that failed last is tried first, in O(log n); only when it now
   * passes is every pending task walked.
   */
  const nestedFit = (): boolean => {
    if (witnessFails()) return false;
    let demand = 0;
    for (const p of prepared) {
      const need = needOf(p);
      if (need <= 0) continue;
      demand += need;
      if (eligible.freeFor(p, false) < demand) {
        witness = p.index;
        return false;
      }
    }
    return true;
  };
  const slotGroups = slotGrouper(board, eligible);
  const flowFit = (pending: readonly Pending[]): boolean => {
    const { keys, lists } = slotGroups(pending.map((x) => x.p));
    return assignable(
      pending.map((x) => x.need),
      freeGroups(board, keys, lists),
    );
  };
  /**
   * Whether every pending minimum can still get free slots it may use, all at once:
   * an exact assignment check (max flow from tasks to groups of slots with the same
   * eligible tasks), since days avoided by some tasks break the deadline nesting.
   */
  const minimumsFit = (): boolean => {
    if (complexPending === 0 && !shared) return nestedFit();
    const pending = prepared.map((p) => ({ p, need: needOf(p) })).filter((x) => x.need > 0);
    if (pending.length === 0) return true;
    // Without avoided times eligibility is nested by deadline, so the cumulative check
    // over deadline prefixes is already exact (and much cheaper than the flow).
    if (!pending.some((x) => isComplex(x.p))) return prefixesFit(eligible, pending);
    return flowFit(pending);
  };
  return { addDone, minimumsFit };
}

/**
 * Whether `needs` (minutes per task) fit in `groups` of slots, each usable by some of
 * the tasks: max flow source → task → group → sink (Edmonds–Karp on a tiny graph).
 */
export function assignable(
  needs: number[],
  groups: { tasks: number[]; minutes: number }[],
): boolean {
  const n = needs.length;
  const g = groups.length;
  const size = n + g + 2;
  const source = n + g;
  const sink = source + 1;
  // Residual capacities, row-major: cap[u * size + v].
  const cap = new Float64Array(size * size);
  needs.forEach((need, t) => {
    cap[source * size + t] = need;
  });
  groups.forEach((group, j) => {
    for (const t of group.tasks) cap[t * size + n + j] = Number.POSITIVE_INFINITY;
    cap[(n + j) * size + sink] = group.minutes;
  });
  let flow = 0;
  for (;;) {
    const prev = new Int32Array(size).fill(-1);
    prev[source] = source;
    const queue = [source];
    for (let q = 0; q < queue.length && prev[sink] === -1; q++) {
      const u = queue[q] as number;
      for (let v = 0; v < size; v++) {
        if (prev[v] === -1 && (cap[u * size + v] as number) > 0) {
          prev[v] = u;
          queue.push(v);
        }
      }
    }
    if (prev[sink] === -1) break;
    let push = Number.POSITIVE_INFINITY;
    for (let v = sink; v !== source; v = prev[v] as number) {
      push = Math.min(push, cap[(prev[v] as number) * size + v] as number);
    }
    for (let v = sink; v !== source; v = prev[v] as number) {
      const u = prev[v] as number;
      cap[u * size + v] = (cap[u * size + v] as number) - push;
      cap[v * size + u] = (cap[v * size + u] as number) + push;
    }
    flow += push;
  }
  return flow >= needs.reduce((a, b) => a + b, 0);
}
