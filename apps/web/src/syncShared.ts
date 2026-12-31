import type { SupabaseClient } from "@supabase/supabase-js";
import { createContext, useContext } from "react";
import type { AppData } from "./model.js";
import { reportError } from "./monitoring.js";
import { isOffline } from "./offline.js";
import {
  applyWritesEach,
  type Chunk,
  mergeChunk,
  refusedTaskIds,
  revertTasks,
  type SyncResult,
  type Writes,
} from "./remote.js";

/** While offline, try writing again this often (and whenever the browser says it is online). */
export const RETRY_MS = 30_000;

export interface SyncStatus {
  google?: SyncResult & { at: number };
  icloud?: SyncResult & { at: number };
  busy: boolean;
  /** Changes made on this device that are not in the database yet. */
  pending?: boolean;
  offline?: boolean;
  /** Changes the database refused for good (invalid data): not saved, and said so. */
  rejected?: number;
  /** Other changes of the same save did get written (the notice may say so). */
  rejectedOthers?: boolean;
  /** The database refused a change and also its undo: the screen shows what it last confirmed. */
  stuck?: boolean;
  /** The database no longer accepts this account (the invitation was taken away). */
  lostAccess?: boolean;
  /** Weeks of history still on their way (or given up on) after the app opened. */
  loading?: number;
}

export interface SyncApi {
  client: SupabaseClient;
  status: SyncStatus;
  syncNow: () => Promise<void>;
  /** Reads what changed in the database since (the incremental reload), and puts it on screen. */
  refresh: () => Promise<void>;
  /** Writes pending changes now; false if they could not be written (offline). */
  /** `quiet`: a failure that is not the network's is reported but does not take over the screen. */
  flush: (quiet?: boolean) => Promise<boolean>;
  /** The account is leaving: no save still running may write this device's copy again. */
  seal: () => void;
  reconnectGoogle: () => void;
  connectICloud: (appleId: string, appPassword: string) => Promise<SyncResult>;
  disconnectICloud: () => Promise<void>;
  /** Whether the week starting on Monday `monday` is on the screen (it may still be on its way). */
  weekReady: (monday: string) => boolean;
  /** The week in view: it goes first among the weeks still to load. */
  focusWeek: (monday: string) => void;
}

export const SyncContext = createContext<SyncApi | null>(null);

/** Sync controls for the signed-in app; null in demo mode. */
export const useSync = () => useContext(SyncContext);

/** Fired when the database stops accepting the account: the invitation gate asks again. */
export const ACCESS_LOST = "critical:access-lost";

type Row = Record<string, unknown>;

/** Rows of a save that are not what the database refused (nor the tasks undone with it). */
function otherRows(
  writes: Writes,
  refused: { table: string; row: Row }[],
  tasks: string[],
): number {
  const mine = (table: string, row: Row) =>
    refused.some((r) => r.row === row) ||
    (table === "tasks" && tasks.includes(String(row.id))) ||
    (table === "task_units" && tasks.includes(String(row.task_id)));
  // The settings row (the ↶ history rides in it) and the plan's blocks (re-planned from the
  // rest) go along with every change: they are not «lo demás».
  const along = (table: string) => table === "settings" || table === "plan_blocks";
  const written = [...writes.upserts, ...writes.inserts].reduce(
    (n, w) => n + (along(w.table) ? 0 : w.rows.filter((row) => !mine(w.table, row)).length),
    0,
  );
  return written + writes.deletes.reduce((n, d) => n + (along(d.table) ? 0 : d.ids.length), 0);
}

/**
 * The database will never take a part of the save (a check, a type): the rest is written row
 * by row and what it refused is said and reported, or every later save would fail too. A task
 * with a refused part is undone whole (all or nothing, SPEC §18.25); if that undo is refused
 * too it is given up (`stuck`) and the screen goes back to what the database holds. Returns how
 * many it refused and whether anything else of the save was written.
 */
export async function saveRefused(
  client: SupabaseClient,
  before: AppData | null,
  after: AppData,
  writes: Writes,
  e: unknown,
): Promise<{ refused: number; others: boolean; stuck: boolean }> {
  const refused = await applyWritesEach(client, writes);
  const tasks = refusedTaskIds(refused);
  let stuck = false;
  if (before && tasks.length) {
    try {
      await revertTasks(client, before, after, tasks);
    } catch (err) {
      if (isOffline(err)) throw err;
      stuck = true;
      reportError(err, { where: "save-revert" });
    }
  }
  reportError(refused[0]?.error ?? e, { where: "save", table: refused[0]?.table ?? "" });
  return { refused: refused.length, others: otherRows(writes, refused, tasks) > 0, stuck };
}

/** `data` with the weeks of history that came in after `mark`. */
export const withArrived = (data: AppData, weeks: readonly Chunk[], mark: number): AppData =>
  weeks.slice(mark).reduce(mergeChunk, data);

export const nothing = (w: Writes) => !w.upserts.length && !w.inserts.length && !w.deletes.length;
