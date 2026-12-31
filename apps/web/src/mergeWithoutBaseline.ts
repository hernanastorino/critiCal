import type { SupabaseClient } from "@supabase/supabase-js";
import type { Dispatch, SetStateAction } from "react";
import { applyWrites, diffData } from "./data.js";
import type { AppData } from "./model.js";
import { reportError } from "./monitoring.js";
import { isOffline } from "./offline.js";
import { loadData } from "./remote.js";
import type { Action } from "./store.js";
import type { SyncStatus } from "./syncShared.js";
import { hold } from "./updates.js";

// A device copy without its baseline (a damaged cache): what it lacks may have been
// added elsewhere, so nothing is deleted. Its own records are written over the
// database, and the merged result becomes both the copy and its baseline.
export async function mergeWithoutBaseline({
  client,
  latest,
  stored,
  changes,
  before,
  owned,
  endLoad,
  dispatch,
  setStatus,
}: {
  client: SupabaseClient;
  latest: { current: AppData | null };
  stored: { current: AppData | null };
  changes: { current: number };
  /** The count of changes when the reload began. */
  before: number;
  owned: (d: AppData) => AppData;
  endLoad: () => void;
  dispatch: (a: Omit<Extract<Action, { type: "replace" }>, "now">) => void;
  setStatus: Dispatch<SetStateAction<SyncStatus>>;
}): Promise<void> {
  try {
    const server = owned(await loadData(client));
    await applyWrites(client, { ...diffData(server, latest.current as AppData), deletes: [] });
    const merged = owned(await loadData(client));
    // An edit made meanwhile is not in `merged`: try again on the next sync.
    if (changes.current !== before) return;
    endLoad();
    stored.current = merged;
    latest.current = merged;
    dispatch({ type: "replace", data: merged });
    setStatus((s) => (s.pending || s.offline ? { ...s, pending: false, offline: false } : s));
    hold("unsaved", false);
  } catch (e) {
    // Offline: the retry below tries the merge again; anything else is reported.
    if (isOffline(e)) setStatus((s) => ({ ...s, pending: true, offline: true }));
    else reportError(e);
  }
}
