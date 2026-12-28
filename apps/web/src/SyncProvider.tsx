import type { SupabaseClient } from "@supabase/supabase-js";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { FAKE_GOOGLE_REFRESH, fakeProviders } from "./devAuth.js";
import { loadFresh } from "./fresh.js";
import { weekNo } from "./loadQueue.js";
import { mergeWithoutBaseline } from "./mergeWithoutBaseline.js";
import type { AppData } from "./model.js";
import { reportError } from "./monitoring.js";
import type { Progressive } from "./progressive.js";
import { type Chunk, connectFakeGoogle, diffData, signInWithGoogle, syncICloud } from "./remote.js";
import { useStore } from "./store.js";
import {
  nothing,
  RETRY_MS,
  type SyncApi,
  SyncContext,
  type SyncStatus,
  withArrived,
} from "./syncShared.js";

const SYNC_EVERY_MS = 5 * 60_000;

/** Re-pulls calendars every few minutes, when the app returns to the foreground, or on demand. */
export function SyncProvider({
  client,
  status,
  pullCalendars,
  setStatus,
  refreshOnMount,
  flush,
  seal,
  stored,
  replace,
  pour,
  startRest,
  progressive,
  endLoad,
  syncedAt,
  latest,
  changes,
  arrived,
  owned,
  children,
}: {
  client: SupabaseClient;
  status: SyncStatus;
  pullCalendars: () => Promise<void>;
  setStatus: React.Dispatch<React.SetStateAction<SyncStatus>>;
  /** Opened from the device cache: pull everything fresh right away. */
  refreshOnMount: boolean;
  flush: () => Promise<boolean>;
  seal: () => void;
  stored: React.MutableRefObject<AppData | null>;
  replace: React.MutableRefObject<((d: AppData) => void) | null>;
  pour: React.MutableRefObject<((c: Chunk) => void) | null>;
  startRest: React.MutableRefObject<(() => void) | null>;
  progressive: React.MutableRefObject<Progressive | null>;
  /** A whole copy of the history came in: the weeks still on their way are not needed. */
  endLoad: () => void;
  syncedAt: React.MutableRefObject<number | null>;
  latest: React.MutableRefObject<AppData | null>;
  changes: React.MutableRefObject<number>;
  arrived: React.RefObject<Chunk[]>;
  owned: (d: AppData) => AppData;
  children: React.ReactNode;
}) {
  const { dispatch } = useStore();
  replace.current = (d) => {
    dispatch({ type: "replace", data: d });
  };
  pour.current = (chunk) => {
    dispatch({ type: "chunk", chunk });
  };
  // The screen is there: the rest of the history can start coming in.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the refs are stable and this runs on mount only.
  useEffect(() => {
    startRest.current?.();
  }, []);

  /** Everything from the server replaces this device's copy (the server re-plans too). */
  const queue = useRef<Promise<void>>(Promise.resolve());
  const reloadOnce = useCallback(async () => {
    // Read before waiting: an edit made while queued writes finish must count too.
    const before = changes.current;
    await flush();
    if (!latest.current) return;
    // A device copy without its baseline (a damaged cache): what it lacks may have been
    // added elsewhere, so nothing is deleted. Its own records are written over the
    // database, and the merged result becomes both the copy and its baseline.
    if (stored.current === null) {
      await mergeWithoutBaseline({
        client,
        latest,
        stored,
        changes,
        before,
        owned,
        endLoad,
        dispatch,
        setStatus,
      });
      return;
    }
    // Changes still waiting (offline) must not be overwritten by the server's copy.
    if (!nothing(diffData(stored.current, latest.current))) return;
    const base = stored.current;
    const mark = arrived.current.length;
    const { data, at, whole } = await loadFresh(client, base, syncedAt.current);
    // The weeks of history that came in meanwhile are not in `base`.
    const fresh = owned(whole ? data : withArrived(data, arrived.current, mark));
    // An edit made while loading is not in `fresh`: keep it; the next sync reloads.
    if (changes.current !== before) return;
    // Only a whole copy makes the weeks still on their way unnecessary.
    if (whole) endLoad();
    syncedAt.current = at ?? syncedAt.current;
    stored.current = fresh;
    // Together with its baseline: until React shows it, another save or reload would take
    // the old copy for this device's changes and write it over the new one.
    latest.current = fresh;
    dispatch({ type: "replace", data: fresh });
  }, [
    client,
    dispatch,
    flush,
    stored,
    latest,
    changes,
    arrived,
    owned,
    setStatus,
    endLoad,
    syncedAt,
  ]);
  /**
   * One reload at a time (mount, interval, foreground can overlap): an older merge's
   * writes must never land after a newer one set the baseline. Each call waits for
   * the one before and then runs, so it sees what its caller just changed; a failed
   * one does not stop the next.
   */
  const reload = useCallback((): Promise<void> => {
    const run = queue.current.catch(() => undefined).then(reloadOnce);
    queue.current = run;
    return run;
  }, [reloadOnce]);

  // A merge without baseline that failed offline is retried here: `flush` cannot do
  // it (it never writes without a baseline).
  useEffect(() => {
    if (!status.offline || stored.current !== null) return;
    const retry = () => void reload().catch(reportError);
    const id = setInterval(retry, RETRY_MS);
    window.addEventListener("online", retry);
    return () => {
      clearInterval(id);
      window.removeEventListener("online", retry);
    };
  }, [status.offline, reload, stored]);

  const syncNow = useCallback(async () => {
    try {
      await pullCalendars();
      await reload();
    } catch (e) {
      console.warn("sync", e);
    }
  }, [pullCalendars, reload]);

  const started = useRef(false);
  useEffect(() => {
    if (!refreshOnMount || started.current) return;
    started.current = true;
    void (async () => {
      try {
        await pullCalendars();
        // Other devices and the server may have changed it.
        await reload();
      } catch (e) {
        console.warn("refresh", e);
        setStatus((s) => ({ ...s, busy: false }));
      }
    })();
  }, [refreshOnMount, pullCalendars, reload, setStatus]);

  useEffect(() => {
    const id = setInterval(() => void syncNow(), SYNC_EVERY_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void syncNow();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [syncNow]);

  const api = useMemo<SyncApi>(
    () => ({
      client,
      status,
      syncNow,
      refresh: reload,
      flush,
      seal,
      weekReady: (monday) => progressive.current?.ready(weekNo(monday)) ?? true,
      focusWeek: (monday) => progressive.current?.focus(weekNo(monday)),
      // In development with invented providers, "Reconectar" stays in the app.
      reconnectGoogle: fakeProviders
        ? () => void connectFakeGoogle(client, FAKE_GOOGLE_REFRESH).then(() => syncNow())
        : () => void signInWithGoogle(client),
      connectICloud: async (appleId, appPassword) => {
        setStatus((s) => ({ ...s, busy: true }));
        const r = await syncICloud(client, { action: "connect", appleId, appPassword });
        setStatus((s) => ({ ...s, icloud: { ...r, at: Date.now() }, busy: false }));
        if (r.connected) await reload();
        return r;
      },
      disconnectICloud: async () => {
        const r = await syncICloud(client, { action: "disconnect" });
        setStatus((s) => ({ ...s, icloud: { ...r, at: Date.now() } }));
        await reload();
      },
    }),
    [status, syncNow, flush, seal, client, setStatus, reload, progressive],
  );

  return <SyncContext.Provider value={api}>{children}</SyncContext.Provider>;
}
