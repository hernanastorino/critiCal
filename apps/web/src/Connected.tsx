import type { Session, SupabaseClient } from "@supabase/supabase-js";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Loading } from "./components/Loading.js";
import { RoyLine } from "./components/Roy.js";
import { WeekSkeleton } from "./components/Skeleton.js";
import { FAKE_GOOGLE_REFRESH, fakeProviders } from "./devAuth.js";
import { loadFresh } from "./fresh.js";
import { SPOT_TEXT_MAX } from "./limits.js";
import { weekNo } from "./loadQueue.js";
import type { AppData } from "./model.js";
import { errorMessage, isNetworkFailure, reportError } from "./monitoring.js";
import { clearLocal, isOffline, type LocalState, readLocal, writeLocal } from "./offline.js";
import { home, missingPairs } from "./places.js";
import { weekStart } from "./planning.js";
import { firstSpan, Progressive, weekSpan, weeksLeft } from "./progressive.js";
import {
  applyWrites,
  applyWritesEach,
  type Chunk,
  computeTravel,
  connectFakeGoogle,
  diffData,
  isLostAccess,
  isMissingParent,
  isPermanent,
  loadData,
  loadFirst,
  loadSpan,
  mergeChunk,
  refusedTaskIds,
  revertTasks,
  SPOTS_PER_CALL,
  type SyncResult,
  serverNow,
  signInWithGoogle,
  syncGoogle,
  syncICloud,
  timeSpots,
  type Writes,
  withoutDeleted,
} from "./remote.js";
import { StoreProvider, useStore } from "./store.js";
import { hold, saving } from "./updates.js";

const SYNC_EVERY_MS = 5 * 60_000;
/** While offline, try writing again this often (and whenever the browser says it is online). */
const RETRY_MS = 30_000;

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
async function saveRefused(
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
const withArrived = (data: AppData, weeks: readonly Chunk[], mark: number): AppData =>
  weeks.slice(mark).reduce(mergeChunk, data);

const nothing = (w: Writes) => !w.upserts.length && !w.inserts.length && !w.deletes.length;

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
    readLocal(uid).then((found) => {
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
    (async () => {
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
        let wrote = false;
        let rebased = false;
        let rejected = 0;
        // The screen still shows what the database refused.
        let refusedShown = false;
        let others = false;
        let stuck = false;
        try {
          for (;;) {
            const target = latest.current;
            if (!target) break;
            // Nothing to compare with yet: the database may lack these changes, so this
            // is not a save (and must not release the unsaved hold).
            if (stored.current === null) return false;
            const writes = diffData(stored.current, target);
            const mark = arrived.current.length;
            if (nothing(writes)) {
              // What the database refused goes back to how it was on screen (SPEC §14):
              // everything it took is saved, so its copy is exactly what this device should
              // show. An edit made while reading it is written too, and then read again.
              if (!refusedShown || (await restoreFromServer().catch(() => true))) break;
              continue;
            }
            try {
              await applyWrites(client, writes);
            } catch (e) {
              // Another device deleted a task or subject this copy still writes to: drop
              // them here too and retry once. The baseline stays, so only this device's
              // own pending changes are written; the server's copy just says what is gone,
              // and the next reload brings everything else.
              if (!rebased && isMissingParent(e)) {
                rebased = true;
                const server = owned(await loadData(client));
                const pruned = withoutDeleted(stored.current, server, latest.current ?? target);
                if (pruned !== (latest.current ?? target)) {
                  latest.current = pruned;
                  replace.current?.(pruned);
                  continue;
                }
              }
              // The invitation was taken away: nothing more is written, and the app asks again.
              if (isLostAccess(e)) {
                setStatus((s) => ({ ...s, lostAccess: true }));
                window.dispatchEvent(new Event(ACCESS_LOST));
                return false;
              }
              if (!isPermanent(e)) throw e;
              const r = await saveRefused(client, stored.current, target, writes, e);
              rejected += r.refused;
              refusedShown = true;
              others ||= r.others;
              stuck ||= r.stuck;
            }
            stored.current = withArrived(target, arrived.current, mark);
            wrote = true;
            if (alive.current && !partial.current)
              void keep(uid, latest.current ?? target, stored.current);
          }
          setStatus((s) => (s.pending || s.offline ? { ...s, pending: false, offline: false } : s));
          hold("unsaved", false);
          if (rejected > 0)
            setStatus((s) => ({
              ...s,
              rejected: (s.rejected ?? 0) + rejected,
              rejectedOthers: others || undefined,
              stuck: stuck || undefined,
            }));
          if (wrote) {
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
          onClick={async () => {
            // Unsaved changes on this device are lost; the server's copy loads fresh.
            await clearLocal();
            window.location.reload();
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

/** Says that a change was not saved because the database refused it (and lets it go). */
function SaveRefused({
  refused,
  others,
  stuck,
  lostAccess,
  onDismiss,
}: {
  refused?: number;
  others?: boolean;
  stuck?: boolean;
  lostAccess?: boolean;
  onDismiss: () => void;
}) {
  if (lostAccess) {
    return createPortal(
      <div className="notices over">
        <div className="notice error" role="alert">
          <RoyLine anim="desarmado">Tu cuenta ya no tiene acceso a critiCal.</RoyLine>
        </div>
      </div>,
      document.body,
    );
  }
  if (!refused) return null;
  const what =
    refused === 1 ? "un cambio: tiene datos que" : `${refused} cambios: tienen datos que`;
  return createPortal(
    <div className="notices over">
      <div className="notice error" role="alert">
        <RoyLine anim="desarmado">
          {stuck
            ? "No pude guardar ni deshacer este cambio; recargá cuando vuelva la conexión."
            : `No se pudo guardar ${what} la base no acepta, así que volvió a como estaba.${others ? " Lo demás sí se guardó." : ""} Ya avisamos del error.`}
        </RoyLine>
        <button type="button" className="btn small" onClick={onDismiss}>
          Entendido
        </button>
      </div>
    </div>,
    document.body,
  );
}

/** Re-pulls calendars every few minutes, when the app returns to the foreground, or on demand. */
function SyncProvider({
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
      try {
        const server = owned(await loadData(client));
        await applyWrites(client, { ...diffData(server, latest.current), deletes: [] });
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
    (async () => {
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
    const id = setInterval(syncNow, SYNC_EVERY_MS);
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

/** Answers that mean the server cannot time any address: the inbox asks instead. */
const FINAL = new Set(["server_not_configured", "no_home", "home_not_located", "bad_request"]);
/** After a passing failure (offline, geocoder busy), wait this long before trying again. */
const LOOKUP_COOLDOWN_MS = 60_000;
/** Passing failures before an address is given up and asked about instead. */
const LOOKUP_TRIES = 3;

/**
 * Times upcoming events' addresses from home in the background, a few at a time, so
 * the inbox only asks about the ones that cannot be found. Nothing becomes a place.
 * An address with no answer yet is looked up again (after forgetting it, or with a new
 * home); answers for a home that changed meanwhile are dropped.
 */
function AutoLocate({ client, flush }: { client: SupabaseClient; flush: () => Promise<boolean> }) {
  const { data, unlocated, dispatch } = useStore();
  const at = home(data);
  const homeKey = at ? `${at.id}|${at.address ?? ""}|${at.lat ?? ""},${at.lon ?? ""}` : "";
  const currentHome = useRef(homeKey);
  // Set on commit, so a lookup never compares with a render React threw away.
  useLayoutEffect(() => {
    currentHome.current = homeKey;
  }, [homeKey]);
  const inFlight = useRef(new Set<string>());
  const coolUntil = useRef(new Map<string, number>());
  const failures = useRef(new Map<string, number>());
  // A new home starts every address afresh.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `homeKey` is the trigger.
  useLayoutEffect(() => {
    failures.current.clear();
    coolUntil.current.clear();
  }, [homeKey]);
  const running = useRef(false);
  // Bumped when a lookup ends, so the next batch starts even if nothing else changed.
  const [round, setRound] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` only re-runs the effect.
  useEffect(() => {
    if (running.current) return;
    const now = Date.now();
    const batch = unlocated
      .filter(
        (u) =>
          u.lookup && !inFlight.current.has(u.key) && (coolUntil.current.get(u.key) ?? 0) <= now,
      )
      .slice(0, SPOTS_PER_CALL);
    if (batch.length === 0) return;
    // The server refuses a whole call over one very long address: those are answered
    // here as not found, and the rest still go.
    const refused = batch.filter((u) => u.text.length > SPOT_TEXT_MAX);
    if (refused.length) {
      dispatch({
        type: "spots",
        results: refused.map((u) => ({ text: u.text, minutes: null })),
      });
      return;
    }
    const asked = homeKey;
    for (const u of batch) inFlight.current.add(u.key);
    const texts = batch.map((u) => u.text);
    running.current = true;
    /** Waits a while before the next try; only failed lookups count towards giving up. */
    const cool = (lookupFailed: boolean) => {
      // After a few failed lookups the inbox asks instead of "calculating" for ever.
      const exhausted = batch.filter((u) => {
        if (!lookupFailed) return false;
        const n = (failures.current.get(u.key) ?? 0) + 1;
        failures.current.set(u.key, n);
        return n >= LOOKUP_TRIES;
      });
      if (exhausted.length) {
        // That episode is over: if the address is forgotten later, it gets fresh tries.
        for (const u of exhausted) failures.current.delete(u.key);
        dispatch({
          type: "spots",
          results: exhausted.map((u) => ({ text: u.text, minutes: null })),
        });
      }
      for (const u of batch) coolUntil.current.set(u.key, Date.now() + LOOKUP_COOLDOWN_MS);
      setTimeout(() => {
        setRound((r) => r + 1);
      }, LOOKUP_COOLDOWN_MS);
    };
    void (async () => {
      try {
        // The server reads the home from the database: a home just saved must be there.
        // A save that did not go through is not the address's fault.
        if (!(await flush())) {
          cool(false);
          return;
        }
        const r = await timeSpots(
          client,
          batch.map((u) => ({ text: u.text, pin: u.event.pin })),
        );
        // Timed from a home that is no longer this one: ask again for the current one.
        if (currentHome.current !== asked) return;
        if (r.ok && r.spots) {
          for (const u of batch) failures.current.delete(u.key);
          dispatch({ type: "spots", results: r.spots });
        } else if (r.error && FINAL.has(r.error))
          dispatch({ type: "spots", results: texts.map((text) => ({ text, minutes: null })) });
        else cool(true);
      } finally {
        for (const u of batch) inFlight.current.delete(u.key);
        running.current = false;
        setRound((n) => n + 1);
      }
    })();
  }, [unlocated, client, dispatch, flush, homeKey, round]);
  return null;
}

/**
 * Driving times on demand: when the plan makes a trip between two saved places whose
 * time is not known, it is looked up in the background, that trip only. Nothing is
 * worked out for combinations of places nobody travels. A trip that could not be timed
 * is not asked again until its places change (or the app is opened again).
 */
function AutoTravel() {
  const sync = useSync();
  const { data, now } = useStore();
  // The trips change with the data, and at most once an hour with the clock.
  const hour = Math.floor(now / 3_600_000);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `hour` stands for `now`.
  const missing = useMemo(() => missingPairs(data, now), [data, hour]);
  const places = data.places;
  const keyOf = useCallback(
    (p: { from: string; to: string }) => {
      const where = (id: string) => {
        const place = places?.find((x) => x.id === id);
        return `${id}|${place?.address ?? ""}|${place?.lat ?? ""},${place?.lon ?? ""}`;
      };
      return `${where(p.from)}>${where(p.to)}`;
    },
    [places],
  );
  const tried = useRef(new Set<string>());
  const running = useRef(false);
  const [round, setRound] = useState(0);
  const offline = !!sync?.status.offline;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` only re-runs the effect.
  useEffect(() => {
    if (!sync || running.current || offline) return;
    const batch = missing.filter((p) => !tried.current.has(keyOf(p)));
    if (batch.length === 0) return;
    const keys = batch.map(keyOf);
    for (const k of keys) tried.current.add(k);
    running.current = true;
    void (async () => {
      try {
        // The server reads places from the database: one just saved must be there.
        if (!(await sync.flush(true))) {
          for (const k of keys) tried.current.delete(k);
          return;
        }
        const r = await computeTravel(sync.client, batch);
        if (r.ok && (r.pairs ?? 0) > 0) await sync.syncNow();
      } finally {
        running.current = false;
        setRound((n) => n + 1);
      }
    })();
  }, [missing, keyOf, sync, offline, round]);
  return null;
}
