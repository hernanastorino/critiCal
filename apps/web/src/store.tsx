import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { visibleEvents } from "./calendars.js";
import { demoData } from "./demo.js";
import { isTestDemo, pruebasData } from "./demoPruebas.js";
import { type ScheduleResult, zonedInstant } from "./engine.js";
import { asking, type InboxInputs, inboxCards } from "./inbox.js";
import type { AppData, CheckIn } from "./model.js";
import { unlocated } from "./places.js";
import {
  type Decisions,
  decisions,
  type EarlyTrip,
  earlyTrips,
  endOfWeek,
  missedMeals,
  nextWeekStart,
  pendingConfirmations,
  pinClashes,
  pinShortfall,
  type RoutineShort,
  type RoutineWeek,
  refreshPlan,
  routineShortfalls,
  routineWeek,
  weekStart,
} from "./planning.js";
import { type Action, type DistributiveOmit, reducer, withAfter } from "./reducer.js";
import { habitsAsRoutines, markLegacyStudy } from "./subjects.js";
import { hold } from "./updates.js";

export * from "./reducer.js";

const STORAGE_KEY = "critical.demo.v2";
/** Demos saved before the study mark: migrated once, on the first load. */
const LEGACY_STORAGE_KEY = "critical.demo.v1";

export function loadDemo(now: number): AppData {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (raw) return habitsAsRoutines(JSON.parse(raw) as AppData);
    const legacy = globalThis.localStorage?.getItem(LEGACY_STORAGE_KEY);
    if (legacy) {
      const data = habitsAsRoutines(markLegacyStudy(JSON.parse(legacy) as AppData));
      try {
        globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(data));
        // Only once the new copy is stored does the old one go.
        globalThis.localStorage?.removeItem(LEGACY_STORAGE_KEY);
      } catch {
        // Full storage: use the migrated data now and try again on the next load.
      }
      return data;
    }
  } catch {
    // Storage blocked or corrupt: start fresh.
  }
  return seedHistory(isTestDemo() ? pruebasData(now) : demoData(now), now);
}

/**
 * Plans the demo week from Monday morning, then catches up to `now` marking all
 * but the last two past blocks as done, so there is history and a short inbox.
 */
export function seedHistory(data: AppData, now: number): AppData {
  const tz = data.settings.timezone;
  const monday = zonedInstant(tz, weekStart(tz, now), 7 * 60);
  if (monday >= now) return data;
  const caught = reducer(reducer(data, { type: "refresh", now: monday }), { type: "refresh", now });
  const past = pendingConfirmations(caught, now).slice(0, -2);
  const checkIns: CheckIn[] = past.map((b) => ({
    id: `seed-${b.id}`,
    blockId: b.id,
    taskId: b.taskId,
    status: "done",
    minutesDone: (b.end - b.start) / 60_000,
    unitIds: [],
    createdAt: b.end,
  }));
  // Planned again with that history: the seed is already a fixed point of «refresh».
  return reducer({ ...caught, checkIns }, { type: "refresh", now });
}

/** Stores the demo; false if the browser refused (full or blocked storage). */
function saveDemo(data: AppData): boolean {
  try {
    // Reading `localStorage` itself throws where the browser blocks storage.
    const storage = globalThis.localStorage;
    if (!storage) return false;
    const json = JSON.stringify(data);
    try {
      storage.setItem(STORAGE_KEY, json);
      storage.removeItem(LEGACY_STORAGE_KEY);
      return true;
    } catch {
      // A not-yet-migrated old copy may be what fills the storage. The data in hand is
      // already migrated, so the old copy makes room; if even that is not enough, it
      // goes back, so there is always one stored copy.
      const old = storage.getItem(LEGACY_STORAGE_KEY);
      if (old === null) return false;
      storage.removeItem(LEGACY_STORAGE_KEY);
      try {
        storage.setItem(STORAGE_KEY, json);
        return true;
      } catch {
        storage.setItem(LEGACY_STORAGE_KEY, old);
        return false;
      }
    }
  } catch {
    return false;
  }
}

export function resetDemo(): void {
  try {
    globalThis.localStorage?.removeItem(STORAGE_KEY);
    globalThis.localStorage?.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // ignore
  }
}

interface Store {
  data: AppData;
  now: number;
  /** `onAfter` gets the data right after the action (to know what it touched). */
  dispatch: (a: DistributiveOmit<Action, "now">, onAfter?: (after: AppData) => void) => void;
  pending: ReturnType<typeof pendingConfirmations>;
  decisions: Decisions;
  /** The current plan's verdict (feasibility, per-task deficits). */
  result: ScheduleResult;
  /** Upcoming events whose place is unknown (only once a home is saved). */
  unlocated: ReturnType<typeof unlocated>;
  /** Minimums the upcoming pins put out of reach, and those pins. */
  pinShort: ReturnType<typeof pinShortfall>;
  /** Routines the week has no room for whole. */
  routineShort: RoutineShort[];
  /** Upcoming events whose trip begins before getting up. */
  earlyTrips: EarlyTrip[];
  /** What a routine's week (the one `weekAt` is in, default this one) holds: its count. */
  routineWeek: (taskId: string, weekAt?: number) => RoutineWeek | undefined;
  /** Upcoming pins a calendar event overlaps. */
  clashes: ReturnType<typeof pinClashes>;
  /** Meals of the coming week with no room near their time. */
  missedMeals: ReturnType<typeof missedMeals>;
  inboxCount: number;
  /** The Bandeja still asks about the plan (options or tasks that fit nowhere). */
  planAsks: boolean;
}

const StoreContext = createContext<Store | null>(null);

export function useNow(intervalMs = 60_000, fixed?: number): number {
  const [now, setNow] = useState(() => fixed ?? Date.now());
  useEffect(() => {
    if (fixed !== undefined) return;
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs, fixed]);
  return now;
}

/** Holds the app data and what is derived from it (plan verdict, inbox, clashes). */
export function StoreProvider({
  initial,
  fixedNow,
  persist = true,
  onChange,
  children,
}: {
  initial: (now: number) => AppData;
  fixedNow?: number;
  /** Save to this browser (demo mode). */
  persist?: boolean;
  /** Called after every change with the previous and new data (remote mode). */
  onChange?: (prev: AppData, next: AppData) => void;
  children: ReactNode;
}) {
  const now = useNow(60_000, fixedNow);
  // The unrefreshed seed is the baseline for persistence, so whatever the first
  // refresh adds (imported tasks and activities, the plan) gets written too.
  const [seed] = useState(() => initial(now));
  const [data, raw] = useReducer(withAfter, seed, (s) => reducer(s, { type: "refresh", now }));
  useEffect(() => {
    raw({ type: "refresh", now });
  }, [now]);
  const previous = useRef(seed);
  // A layout effect runs right after the commit, so the saves start before any repaint
  // or task freeze that could let a reload for a new version in first.
  useLayoutEffect(() => {
    // A demo edit the browser refused to store lives only in memory: no reload then.
    if (persist) hold("demo", !saveDemo(data));
    if (onChange && previous.current !== data) onChange(previous.current, data);
    // Its saves are registered now, so a reload for a new version can wait for them.
    hold("edit", false);
    previous.current = data;
  }, [data, persist, onChange]);
  // Leaving the demo (signing in instead) discards it, and with it what it was holding.
  useEffect(() => () => hold("demo", false), []);

  // The decisions replan once per option (~35 ms each in the demo): they are worked out
  // when something asks (the Bandeja) or, for the counter, right after the paint, never
  // inside the render a tap waits for.
  const plan = useMemo(() => {
    const r = refreshPlan(data, now);
    let cached: Decisions | undefined;
    return {
      r,
      peek: () => cached,
      get: () => {
        cached ??= decisions(r.input, r.result, { data, now });
        return cached;
      },
    };
  }, [data, now]);
  const counted = useRef<InboxInputs["asked"] | null>(null);
  // Whether the Bandeja asks about the plan, as last worked out (Silos reads it, never the decisions).
  const planAsks = useRef(false);
  const [settled, setSettled] = useState(plan);
  useEffect(() => {
    if (plan.peek()) {
      setSettled(plan);
      return;
    }
    const id = setTimeout(() => {
      plan.get();
      setSettled(plan);
    }, 0);
    return () => clearTimeout(id);
  }, [plan]);

  const store = useMemo<Store>(() => {
    const r = plan.r;
    const pending = pendingConfirmations(data, now);
    // Until the decisions of this plan are known the count of the last ones stays; only
    // the very first render (nothing to keep) works them out at once.
    const asked =
      (settled === plan ? plan.get() : plan.peek()) ??
      (counted.current === null ? plan.get() : undefined);
    if (asked) planAsks.current = asked.hasOptions || asked.impossible.length > 0;
    if (asked)
      counted.current = {
        choose: asked.hasOptions,
        recommendations: asked.recommendations,
        displaced: asked.displaced,
      };
    // Signed in, the server times event addresses by itself; the demo has no server.
    const where = unlocated(data, visibleEvents(data), now).map((u) =>
      persist ? { ...u, lookup: false } : u,
    );
    const pinShort = pinShortfall(data, now, r.result);
    // The plan the Semana shows (the saved one), not a new calculation: every screen counts
    // the same blocks.
    const routineShort = routineShortfalls(data, now, data.plan, r.input);
    const clashes = pinClashes(data, now, r.input);
    const meals = missedMeals(data, now);
    const early = earlyTrips(data, now);
    return {
      data,
      now,
      dispatch: (a, onAfter) => {
        // Until the effect above hands it to a save, the edit lives only in memory. An
        // action that changes nothing runs no effect, so the hold also lapses.
        hold("edit", true, 1000);
        raw(Object.assign({ ...a, now: fixedNow ?? Date.now() }, { onAfter }) as Action);
      },
      pending,
      get decisions() {
        return plan.get();
      },
      result: r.result,
      planAsks: planAsks.current,
      unlocated: where,
      pinShort,
      routineShort,
      earlyTrips: early,
      routineWeek: (taskId, weekAt = now) => {
        const task = data.tasks.find((t) => t.id === taskId);
        // Only the week under way and the next one are planned: a past week has no plan to count.
        const tz = data.settings.timezone;
        const inPlan = weekAt < endOfWeek(tz, zonedInstant(tz, nextWeekStart(tz, now), 0));
        return task && inPlan
          ? routineWeek(data, now, data.plan, task, undefined, weekAt)
          : undefined;
      },
      clashes,
      missedMeals: meals,
      inboxCount: asking(
        inboxCards({
          data,
          now,
          pending,
          unlocated: where,
          pinShort,
          routineShort,
          earlyTrips: early,
          clashes,
          missedMeals: meals,
          asked: counted.current ?? { choose: false, recommendations: [] },
        }),
      ).length,
    };
  }, [data, now, fixedNow, persist, plan, settled]);

  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

export function useStore(): Store {
  const s = useContext(StoreContext);
  if (!s) throw new Error("useStore outside StoreProvider");
  return s;
}
