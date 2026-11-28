import type { AppData } from "./model.js";

/**
 * The loads of a backup that the header's «Deshacer» can take back, newest last (the toast has
 * the same button). Each load is one entry with its own picture of the data before it (SPEC §14),
 * so two loads in a row take two ↶. An entry is the last undoable action only while nothing
 * versioned came after it: a later change goes first, and once taken back the load is the last
 * one again.
 */
interface Entry {
  before: AppData;
  last: unknown;
  extras: Promise<() => Promise<void>> | null;
}
const stack: Entry[] = [];

/** Remembers `before`, replaced by `after` (what the import stored). */
export function rememberImport(before: AppData, after: AppData): void {
  stack.push({ before, last: after.planHistory?.at(-1), extras: null });
}

/** The way back of what the import wrote to the database; it waits for the writes to finish. */
export function rememberImportExtras(undo: Promise<() => Promise<void>>): void {
  const top = stack.at(-1);
  if (top) top.extras = undo;
}

/** The database writes of the load just taken back, put right once by `undoImportExtras`. */
let taken: Promise<() => Promise<void>> | null = null;

/** The ↶ or the notice takes back the newest load: its entry goes, its database writes wait. */
export function takeBackImport(): void {
  taken = stack.pop()?.extras ?? null;
}

/** Takes back what the import wrote to the database, once (the ↶ and the notice both call it). */
export async function undoImportExtras(): Promise<void> {
  const pending = taken;
  taken = null;
  if (!pending) return;
  try {
    await (await pending)();
  } catch (e) {
    // The screen is already back; what the database kept is put right by the next sync.
    console.warn("No se pudo deshacer todo en la cuenta", e);
  }
}

/** Forgets every load (signing out empties the ↶, SPEC §14). */
export function forgetImport(): void {
  stack.length = 0;
  taken = null;
}

/** What the header would undo as the import: the data before it, if it is still the last change. */
export function importToUndo(data: AppData): AppData | null {
  const top = stack.at(-1);
  if (!top || top.last !== data.planHistory?.at(-1)) return null;
  return top.before.owner === data.owner ? top.before : null;
}
