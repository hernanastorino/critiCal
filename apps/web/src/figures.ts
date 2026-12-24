// Figures as typed in a form. Plain TypeScript, so the server functions read them too.

/** A plain non-negative figure as typed in a form («2», «1,5»): no letters, signs or exponents. */
export function isFigure(v: string): boolean {
  const parts = v.trim().split(/[.,]/);
  return parts.length <= 2 && parts.every((p) => /^\d+$/.test(p));
}

/** A whole number as typed («3»): no decimals, signs, letters or exponents. */
export const isWhole = (v: string) => /^\s*\d+\s*$/.test(v);

/** A whole number of minutes within [min, max] from a field, or undefined if not one. */
// «3,5» reads as 3.5; «0x10» or «1e2» are not figures.
export const clampMinutes = (v: string, min: number, max: number) => {
  if (!isFigure(v)) return undefined;
  const n = Math.round(Number(v.replace(",", ".")));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : undefined;
};
