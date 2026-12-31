import { createContext, useContext, useState } from "react";

/**
 * What was typed in a form (Ajustes, the editor of a silo or entrega) and not saved yet.
 * Closing the sheet unmounts the form, so the text waits here; it is mirrored to this
 * device's `localStorage` (under the account: `critical.drafts:<userId>`, the demo has its
 * own) so a reload, or coming back later, brings the form back as it was (SPEC §14, §18.21).
 * Drafts are of the device: they never reach the database nor a backup. They die when it is
 * saved or discarded, and with the account signing out (`clearDrafts`).
 */
/** What was typed, with what it was compared to when the form was last saved. */
interface Entry {
  value: unknown;
  base: unknown;
  page?: string;
}
/** The screen of Ajustes a form lives on (set by Ajustes around each one), to know whose draft it is. */
export const DraftPage = createContext<string | null>(null);
const STORE = "critical.drafts";
/** The shape of what is stored: a draft of an older shape is dropped without a word. */
export const DRAFTS_FORMAT = 2;
/** The editor of a silo or entrega keeps its draft under this prefix, apart from Ajustes'. */
export const SHEET_PREFIX = "sheet:";

/** Whose drafts these are: the account's id, or `demo`. */
let scope = "demo";

const storeKey = () => `${STORE}:${scope}`;
const pageKey = () => `critical.settingsPage:${scope}`;

/** Which form of Lugares is open: kept so what is typed in it finds it again, nothing typed by itself. */
const OPEN_PLACE = ["places:editing", "places:from"];
/** A key of Ajustes whose draft is something typed and not saved. */
const isTyped = (key: string) => !key.startsWith(SHEET_PREFIX) && !OPEN_PLACE.includes(key);

const isEntry = (e: unknown): e is Entry =>
  typeof e === "object" && e !== null && !Array.isArray(e) && "value" in e && "base" in e;

/** The drafts as stored, if they are of the current format and whole; otherwise none. */
function parse(raw: string | null | undefined): Map<string, Entry> {
  try {
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (
      parsed &&
      typeof parsed === "object" &&
      (parsed as { format?: unknown }).format === DRAFTS_FORMAT
    ) {
      const list = (parsed as { drafts?: unknown }).drafts;
      if (list && typeof list === "object" && !Array.isArray(list)) {
        return new Map(Object.entries(list).filter(([, e]) => isEntry(e)));
      }
    }
  } catch {
    // Corrupt: no drafts, nothing breaks.
  }
  return new Map();
}

function load(): Map<string, Entry> {
  try {
    return parse(globalThis.localStorage?.getItem(storeKey()));
  } catch {
    // Storage blocked: no drafts, nothing breaks.
    return new Map();
  }
}
const drafts = load();

function persist(): void {
  try {
    if (drafts.size === 0) globalThis.localStorage?.removeItem(storeKey());
    else {
      const stored = { format: DRAFTS_FORMAT, drafts: Object.fromEntries(drafts) };
      globalThis.localStorage?.setItem(storeKey(), JSON.stringify(stored));
    }
  } catch {
    // Full or blocked: the draft still lives in memory.
  }
}

/**
 * Whose drafts are shown from now on (the signed-in account's id, `demo` for the demos).
 * Another account's drafts stay on the device under its own key, untouched.
 */
export function setDraftScope(next: string): void {
  if (next === scope) return;
  scope = next;
  const loaded = load();
  drafts.clear();
  for (const [k, e] of loaded) drafts.set(k, e);
}

/** Forgets the drafts of what no longer exists: `prefix` + id (+ more) for an id `exists` denies. */
export function dropStaleDrafts(prefix: string, exists: (id: string) => boolean): void {
  let changed = false;
  for (const k of [...drafts.keys()]) {
    if (!k.startsWith(prefix)) continue;
    const id = k.slice(prefix.length).split(":").at(0) ?? "";
    if (!exists(id)) {
      drafts.delete(k);
      changed = true;
    }
  }
  if (changed) persist();
}

/** Forgets every draft (a different account, a reset demo). */
export function clearDrafts(): void {
  drafts.clear();
  persist();
  rememberSettingsPage(null);
}

/** Forgets every draft whose key starts with `prefix` (what was typed for something now deleted). */
export function dropDrafts(prefix: string): void {
  for (const k of [...drafts.keys()]) if (k.startsWith(prefix)) drafts.delete(k);
  persist();
}

/** Forgets the draft of the editor of this task, if that is the one kept (the task is gone). */
export function dropEditorDraftOf(taskId: string): void {
  const kept = readSheetDraft<{ taskId: string | null }>("editor");
  if (kept?.taskId === taskId) writeSheetDraft("editor", null);
}

/** Whether the editor of a task opened from Rutinas waits with something typed. */
function preferencesEditorDrafted(): boolean {
  return readSheetDraft<{ origin: string }>("editor")?.origin === "preferences";
}

/** Whether something typed on this screen of Ajustes waits unsaved (a draft of unknown screen counts). */
export function hasPageDrafts(page: string): boolean {
  for (const [k, e] of drafts) if (isTyped(k) && (!e.page || e.page === page)) return true;
  return false;
}

/** Forgets what was typed on this screen of Ajustes only (leaving it with «Descartar»). */
export function clearPageDrafts(page: string): void {
  for (const [k, e] of [...drafts]) {
    if (!k.startsWith(SHEET_PREFIX) && (!e.page || e.page === page)) drafts.delete(k);
  }
  persist();
}

/** Whether something typed in Ajustes waits unsaved. */
export function hasSettingsDrafts(): boolean {
  for (const k of drafts.keys()) if (isTyped(k)) return true;
  return preferencesEditorDrafted();
}

/** Which screen of Ajustes is open (`null`: its list), for a reload to bring it back. */
export function rememberSettingsPage(page: string | null): void {
  try {
    if (page) globalThis.localStorage?.setItem(pageKey(), page);
    else globalThis.localStorage?.removeItem(pageKey());
  } catch {
    // Blocked storage: the reload lands on the list.
  }
}

/** Ajustes as a reload should find it: open (on its screen) when something waits unsaved. */
export function settingsToRestore(): string | true | false {
  if (!hasSettingsDrafts()) return false;
  try {
    return globalThis.localStorage?.getItem(pageKey()) || true;
  } catch {
    return true;
  }
}

/** Forgets what was typed in Ajustes only (closing it with «Descartar»). */
export function clearSettingsDrafts(): void {
  for (const k of [...drafts.keys()]) if (!k.startsWith(SHEET_PREFIX)) drafts.delete(k);
  if (preferencesEditorDrafted()) drafts.delete(`${SHEET_PREFIX}editor`);
  persist();
}

/** Forgets the open form of a place when nothing was typed in it: the list comes back. */
export function closeIdlePlace(): void {
  const open = drafts.get("places:editing")?.value as { id: string } | undefined;
  if (open && !drafts.has(`place:${open.id}`)) dropDrafts("places:");
}

/** A stored draft of a sheet's form, if any. */
export function readSheetDraft<T>(key: string): T | null {
  return drafts.has(SHEET_PREFIX + key) ? (drafts.get(SHEET_PREFIX + key)?.value as T) : null;
}

/** Keeps (`value`) or, with `null`, forgets a sheet's draft. */
export function writeSheetDraft(key: string, value: unknown): void {
  if (value === null) drafts.delete(SHEET_PREFIX + key);
  else drafts.set(SHEET_PREFIX + key, { value, base: null });
  persist();
}

/**
 * Like `useState`, but the value outlives the form. `dirty` is whether it differs from
 * `initial`; saving sets it back to what was saved and it goes clean.
 */
export function useDraft<T>(key: string, initial: () => T) {
  const page = useContext(DraftPage) ?? undefined;
  const [base, setBase] = useState<T>(() =>
    drafts.has(key) ? (drafts.get(key)?.base as T) : initial(),
  );
  const [value, setValue] = useState<T>(() =>
    drafts.has(key) ? (drafts.get(key)?.value as T) : base,
  );
  const set = (next: T) => {
    // Back to what it was compared to: nothing is pending, so nothing is kept.
    if (JSON.stringify(next) === JSON.stringify(base)) drafts.delete(key);
    else drafts.set(key, { value: next, base, page });
    persist();
    setValue(next);
  };
  /** After saving: what is shown is now what is stored. */
  const saved = (next: T) => {
    drafts.delete(key);
    persist();
    setBase(next);
    setValue(next);
  };
  const dirty = JSON.stringify(value) !== JSON.stringify(base);
  return [value, set, saved, dirty] as const;
}
