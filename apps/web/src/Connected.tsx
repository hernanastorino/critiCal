import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { useCallback, useEffect, useRef, useState } from "react";
import { AutoLocate } from "./AutoLocate.js";
import { AutoTravel } from "./AutoTravel.js";
import { Loading } from "./components/Loading.js";
import { RoyLine } from "./components/Roy.js";
import { WeekSkeleton } from "./components/Skeleton.js";
import { reportRejected, type Tally, writePending } from "./flushLoop.js";
import { weekNo } from "./loadQueue.js";
import type { AppData } from "./model.js";
import { errorMessage, isNetworkFailure, reportError } from "./monitoring.js";
import { clearLocal, isOffline, type LocalState, readLocal, writeLocal } from "./offline.js";
import { weekStart } from "./planning.js";
import { firstSpan, Progressive, weekSpan, weeksLeft } from "./progressive.js";
import {
  type Chunk,
  diffData,
  loadData,
  loadFirst,
  loadSpan,
  mergeChunk,
  serverNow,
  syncGoogle,
  syncICloud,
} from "./remote.js";
import { SaveRefused } from "./SaveRefused.js";
import { SyncProvider } from "./SyncProvider.js";
import { StoreProvider } from "./store.js";
import { nothing, RETRY_MS, type SyncStatus } from "./syncShared.js";
import { hold, saving } from "./updates.js";

export { ACCESS_LOST, type SyncApi, SyncContext, type SyncStatus, useSync } from "./syncShared.js";

/** Signed-in app: loads from Supabase, writes every change back, syncs calendars. */
export function Connected({
  client,
  session,
  children,
}: {
  client: SupabaseClient;
  session: Session;
  children: React.ReactNode;
}) {
  const uid = session.user?.id ?? "me";
  // The owner seeds the ids of imported tasks; the session always knows it, even for
  // an old local copy or before the user has a settings row.
  const owned = useCallback(
    (d: AppData): AppData => (session.user?.id && !d.owner ? { ...d, owner: session.user.id } : d),
    [session],
  );
  // Read through a ref: a new session object must not re-read the local copy.
  const ownedRef = useRef(owned);
  ownedRef.current = owned;
  // undefined while this device's copy is read (a few milliseconds).
  const [local, setLocal] = useState<LocalState | null | undefined>(undefined);
  const [data, setData] = useState<AppData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<SyncStatus>({ busy: false });
  // What the database holds as far as this device knows. Diffing against it (not the
  // previous screen state) also removes blocks the server re-planned meanwhile, and
  // whatever could not be written offline is simply still in the difference.
  const stored = useRef<AppData | null>(null);
  const latest = useRef<AppData | null>(null);
  // Counts local changes, so a server copy loaded meanwhile is known to be stale.
  const changes = useRef(0);
  // Puts a copy on screen (set by SyncProvider, which sits inside the store).
  const replace = useRef<((d: AppData) => void) | null>(null);
  // The history beyond the first weeks, coming in week by week; null once all of it is here.
  const progressive = useRef<Progressive | null>(null);
  // The weeks that came in, in order: a copy worked out from an older one adds the later ones.
  const arrived = useRef<Chunk[]>([]);
  // While true this device holds only part of the history: that is not worth keeping as its copy.
  const partial = useRef(false);
  // The server's clock when `stored` was last known to be up to date; null: the next reload loads everything.
  const syncedAt = useRef<number | null>(null);
  /** Keeps this device's copy, with the mark the next sync starts from. */
  const keep = useCallback(
    (uid: string, data: AppData, base: AppData | null) =>
      writeLocal(uid, { data, stored: base, syncedAt: syncedAt.current ?? undefined }),
    [],
  );
  // Starts that loading once the screen is there to receive it (set by the first load).
  const startRest = useRef<(() => void) | null>(null);
  // Puts rows of the other weeks on the screen (set by SyncProvider, like `replace`).
  const pour = useRef<((c: Chunk) => void) | null>(null);

  /** A whole copy came in, or the account leaves: the rest of the history is no longer asked for. */
  const endLoad = useCallback(() => {
    progressive.current?.cancel();
    progressive.current = null;
    partial.current = false;
    startRest.current = null;
    setStatus((s) => (s.loading ? { ...s, loading: 0 } : s));
  }, []);
  useEffect(
    () => () => {
      progressive.current?.cancel();
      progressive.current = null;
    },
    [],
  );

  const beginRest = useCallback(
    (tz: string, left: number[]) => {
      if (progressive.current) return;
      const p: Progressive = new Progressive({
        fetchWeek: (week) => loadSpan(client, weekSpan(tz, week)),
        apply: (chunk) => {
          // Both copies get the rows in one go, so the difference between them never
          // shows a week that has not come yet as deleted.
          arrived.current.push(chunk);
          if (stored.current) stored.current = mergeChunk(stored.current, chunk);
          if (latest.current) latest.current = mergeChunk(latest.current, chunk);
          pour.current?.(chunk);
        },
        onChange: () => {
          const remaining = p.remaining;
          setStatus((s) => (s.loading === remaining ? s : { ...s, loading: remaining }));
          if (remaining > 0 || progressive.current !== p) return;
          // Everything is here: now it is a copy worth keeping.
          progressive.current = null;
          partial.current = false;
          startRest.current = null;
          const [data, base] = [latest.current, stored.current];
          if (alive.current && data && base) void keep(uid, data, base);
        },
      });
      progressive.current = p;
      p.start(left, weekNo(weekStart(tz, Date.now())));
    },
    [client, uid, keep],
  );

  // Weeks that ran out of attempts get another go when the network is back.
  useEffect(() => {
    const again = () => progressive.current?.retryFailed();
    window.addEventListener("online", again);
    return () => {
      window.removeEventListener("online", again);
    };
  }, []);

  const pullCalendars = useCallback(async () => {
    setStatus((s) => ({ ...s, busy: true }));
    const [google, icloud] = await Promise.all([syncGoogle(client, session), syncICloud(client)]);
    const at = Date.now();
    setStatus((s) => ({ ...s, google: { ...google, at }, icloud: { ...icloud, at }, busy: false }));
  }, [client, session]);

  useEffect(() => {
    let cancelled = false;
    void readLocal(uid).then((found) => {
      if (cancelled) return;
      if (found) {
        const data = ownedRef.current(found.data);
        stored.current = found.stored;
        syncedAt.current = found.syncedAt ?? null;
        latest.current = data;
        setData(data);
        // Usable right away; SyncProvider refreshes it in the background.
        setStatus((s) => ({ ...s, busy: true }));
      }
      setLocal(found);
    });
    return () => {
      cancelled = true;
    };
  }, [uid]);

  useEffect(() => {
    // With a local copy the app is already usable; SyncProvider refreshes it.
    if (local !== null) return;
    let cancelled = false;
    void (async () => {
      try {
        // First sync stores the Google refresh token and imports events.
        await pullCalendars();
        // The small tables, every check-in and the weeks the planner reaches: enough to
        // open. The rest of the history follows week by week (SPEC «Carga progresiva»).
        // The mark comes before the load: what changes while it runs is asked for next time.
        const startedAt = await serverNow(client).catch(() => null);
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const first = await loadFirst(client, firstSpan(zone, Date.now()));
        const loaded = owned(first.data);
        syncedAt.current = startedAt;
        stored.current = loaded;
        latest.current = loaded;
        const tz = loaded.settings.timezone;
        const left = weeksLeft(tz, Date.now(), first.bounds);
        if (left.length) {
          partial.current = true;
          startRest.current = () => {
            beginRest(tz, left);
          };
        } else if (alive.current) void keep(uid, loaded, loaded);
        if (!cancelled) setData(loaded);
      } catch (e) {
        reportError(e);
        if (!cancelled) setError(errorMessage(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, pullCalendars, local, uid, owned, beginRest, keep]);

  // One flush at a time, so parents always land before children.
  const flushing = useRef<Promise<boolean> | null>(null);
  // A save still running when the account signs out must not put its copy back on the device.
  const alive = useRef(true);
  // Set by a caller that joins a save already running: its failure stays off the screen.
  const quietFlush = useRef(false);
  const seal = useCallback(() => {
    alive.current = false;
    // Signing out: no more weeks are asked for in this account's name.
    progressive.current?.cancel();
  }, []);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const pushTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /**
   * Shows what the database holds; false if this device changed something in the meantime
   * (that has to be written first). If the network fails, the next sync shows it.
   */
  const restoreFromServer = useCallback(async (): Promise<boolean> => {
    const before = changes.current;
    const fresh = owned(await loadData(client));
    if (!stored.current || !latest.current) return true;
    if (changes.current !== before) return false;
    endLoad();
    stored.current = fresh;
    latest.current = fresh;
    replace.current?.(fresh);
    if (alive.current) void keep(uid, fresh, fresh);
    return true;
  }, [client, uid, owned, endLoad, keep]);
  /** Writes what is pending; true once the database has everything this device has. */
  const flush = useCallback(
    (quiet = false): Promise<boolean> => {
      if (flushing.current) {
        if (quiet) quietFlush.current = true;
        return flushing.current;
      }
      quietFlush.current = quiet;
      const run = async () => {
        // Never finish synchronously: `flushing` must be set before it is cleared.
        await Promise.resolve();
        const tally: Tally = {
          wrote: false,
          rebased: false,
          rejected: 0,
          refusedShown: false,
          others: false,
          stuck: false,
        };
        try {
          const ctx = {
            client,
            uid,
            latest,
            stored,
            arrived,
            replace,
            partial,
            alive,
            setStatus,
            owned,
            restoreFromServer,
            keep,
          };
          if (!(await writePending(ctx, tally))) return false;
          setStatus((s) => (s.pending || s.offline ? { ...s, pending: false, offline: false } : s));
          hold("unsaved", false);
          reportRejected(setStatus, tally);
          if (tally.wrote) {
            // Mirror the new plan into Google once the burst of edits settles.
            clearTimeout(pushTimer.current);
            pushTimer.current = setTimeout(() => void syncGoogle(client, session), 5000);
          }
          return true;
        } catch (e) {
          if (isOffline(e)) setStatus((s) => ({ ...s, pending: true, offline: true }));
          else {
            reportError(e);
            if (!quietFlush.current) setError(errorMessage(e));
          }
          return false;
        } finally {
          flushing.current = null;
        }
      };
      // A reload for a new version waits until this lands.
      flushing.current = saving(run());
      return flushing.current;
    },
    [client, session, uid, owned, restoreFromServer, keep],
  );

  const onChange = useCallback(
    (_prev: AppData, next: AppData) => {
      // A week of history coming in is not a change of this device's: nothing to save.
      if (partial.current && stored.current && nothing(diffData(stored.current, next))) {
        latest.current = next;
        return;
      }
      changes.current++;
      latest.current = next;
      // Held from the start, so no reload for a new version slips in before the saves
      // report; stored nowhere, it stays held until a later save succeeds.
      hold("unsaved", true);
      const local =
        alive.current && !partial.current
          ? keep(uid, next, stored.current)
          : Promise.resolve(false);
      setStatus((s) => (s.pending ? s : { ...s, pending: true }));
      const remote = flush();
      void Promise.all([local, remote]).then(([l, r]) => {
        if (latest.current === next && (l || r)) hold("unsaved", false);
      });
    },
    [flush, uid, keep],
  );

  useEffect(() => {
    if (!status.offline) return;
    const retry = () => void flush();
    const id = setInterval(retry, RETRY_MS);
    window.addEventListener("online", retry);
    return () => {
      clearInterval(id);
      window.removeEventListener("online", retry);
    };
  }, [status.offline, flush]);

  if (error) {
    const offline = isNetworkFailure(error);
    return (
      <main className="login">
        <h1>{offline ? "Sin conexión" : "Algo falló"}</h1>
        <RoyLine anim="desarmado" big>
          {offline
            ? "No pude traer tu calendario: parece que se fue el internet. Revisalo y reintentá."
            : `No pude cargar tu calendario (${error}). Reintentá; si sigue igual, descartá lo de este dispositivo.`}
        </RoyLine>
        <button
          type="button"
          className="btn primary"
          onClick={() => {
            window.location.reload();
          }}
        >
          Reintentar
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            void (async () => {
              // Unsaved changes on this device are lost; the server's copy loads fresh.
              await clearLocal();
              window.location.reload();
            })();
          }}
        >
          Descartar lo de este dispositivo y recargar
        </button>
      </main>
    );
  }
  if (local === undefined) return <main className="login" />;
  if (!data) {
    return (
      <main className="login">
        <img src="/icon-192.png" alt="" />
        <Loading kind="sync" />
        <WeekSkeleton />
      </main>
    );
  }
  return (
    <StoreProvider initial={() => data} persist={false} onChange={onChange}>
      <SyncProvider
        client={client}
        status={status}
        pullCalendars={pullCalendars}
        setStatus={setStatus}
        refreshOnMount={local !== null}
        flush={flush}
        seal={seal}
        stored={stored}
        replace={replace}
        pour={pour}
        startRest={startRest}
        progressive={progressive}
        endLoad={endLoad}
        syncedAt={syncedAt}
        latest={latest}
        changes={changes}
        arrived={arrived}
        owned={owned}
      >
        <SaveRefused
          refused={status.rejected}
          others={status.rejectedOthers}
          stuck={status.stuck}
          lostAccess={status.lostAccess}
          onDismiss={() => {
            setStatus((s) => ({ ...s, rejected: 0, rejectedOthers: undefined, stuck: undefined }));
          }}
        />
        <AutoLocate client={client} flush={flush} />
        <AutoTravel />
        {children}
      </SyncProvider>
    </StoreProvider>
  );
}
