/**
 * Counts over positions 0..n-1 with point updates and range sums, in O(log n). Read and
 * written with `Atomics` on an `Int32Array` (as plain loads and adds): no indexed access.
 */
export class Fenwick {
  private readonly tree: Int32Array;

  /** The count of each position at the start (0 or 1 flags). */
  constructor(flags: readonly number[]) {
    const n = flags.length;
    this.tree = new Int32Array(n + 1);
    for (let i = 1; i <= n; i++) {
      Atomics.add(this.tree, i, flags.at(i - 1) ?? 0);
      const parent = i + (i & -i);
      if (parent <= n) Atomics.add(this.tree, parent, Atomics.load(this.tree, i));
    }
  }

  add(position: number, delta: number): void {
    for (let i = position + 1; i < this.tree.length; i += i & -i) {
      Atomics.add(this.tree, i, delta);
    }
  }

  /** The sum of positions [0, end). */
  prefix(end: number): number {
    let sum = 0;
    for (let i = end; i > 0; i -= i & -i) sum += Atomics.load(this.tree, i);
    return sum;
  }

  /** The sum of positions [from, to). */
  range(from: number, to: number): number {
    return to <= from ? 0 : this.prefix(to) - this.prefix(from);
  }
}
