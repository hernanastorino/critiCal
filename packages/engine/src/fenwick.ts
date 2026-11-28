/** Counts over positions 0..n-1 with point updates and range sums, in O(log n). */
export class Fenwick {
  private readonly tree: Int32Array;

  /** Every position starts with `value` (0 or 1) or with the given flags. */
  constructor(flags: ArrayLike<number>) {
    const n = flags.length;
    this.tree = new Int32Array(n + 1);
    for (let i = 1; i <= n; i++) {
      this.tree[i] = (this.tree[i] ?? 0) + (flags[i - 1] ?? 0);
      const parent = i + (i & -i);
      if (parent <= n) this.tree[parent] = (this.tree[parent] ?? 0) + (this.tree[i] ?? 0);
    }
  }

  add(position: number, delta: number): void {
    for (let i = position + 1; i < this.tree.length; i += i & -i) {
      this.tree[i] = (this.tree[i] ?? 0) + delta;
    }
  }

  /** The sum of positions [0, end). */
  prefix(end: number): number {
    let sum = 0;
    for (let i = end; i > 0; i -= i & -i) sum += this.tree[i] ?? 0;
    return sum;
  }

  /** The sum of positions [from, to). */
  range(from: number, to: number): number {
    return to <= from ? 0 : this.prefix(to) - this.prefix(from);
  }
}
