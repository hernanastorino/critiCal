import {
  createContext,
  createElement,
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
import { saveDemo } from "./demoStorage.js";
import { type ScheduleResult, zonedInstant } from "./engine.js";
import { asking, type InboxInputs, inboxCards } from "./inbox.js";
import type { AppData, RemovedActivity } from "./model.js";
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
} from "./planning.js";
import type { Action } from "./storeActions.js";
import {
  type ActionOf,
  onAcceptProposal,
  onApplyOption,
  onBatch,
  onCalendarRole,
  onCheckIn,
  onChunk,
  onLogProgress,
  onOverride,
  onRefresh,
  onRejectProposal,
  onRelaxContext,
  onReplace,
  onResetDetected,
  onSaveTask,
  onUnarchive,
  onUndoCheckIn,
  onUndoDecision,
} from "./storeAnswers.js";
import {
  onAssignSubject,
  onClassOf,
  onClassTitle,
  onCountTravel,
  onDeletePlace,
  onDropSpotAddress,
  onEventTravelMinutes,
  onForgetSpot,
  onForgetTravelTime,
  onKeepSpot,
  onLocate,
  onMealChoice,
  onMergeActivity,
  onMoveEvent,
  onNewSubject,
  onRestorePlace,
  onRestoreSpot,
  onReview,
  onSavePlace,
  onSaveRoutine,
  onSaveSpot,
  onSortActivity,
  onSpotMinutes,
  onSpots,
  onTravelTime,
  onTripMinutes,
  onTripMode,
  onUndoPlan,
  onUnmoveEvent,
  onWeeklyStudy,
} from "./storePlaceActions.js";
import {
  onDeleteActivity,
  onForgetHistory,
  onKeepSplit,
  onPin,
  onPinAll,
  onPreferences,
  onRecurrence,
  onReplanWeek,
  onRestoreActivity,
  onRestoreState,
  onSaveActivity,
  onSettings,
  onSubjectShown,
  onUnpin,
  onUnpinAll,
} from "./storePlanActions.js";
import { reducer, withAfter } from "./storeRecords.js";
import { hold } from "./updates.js";

export { loadDemo, resetDemo, seedHistory } from "./demoStorage.js";
export type { Action, RecurrenceChange } from "./storeActions.js";
export { GONE_KEYS, replanChanged } from "./storeHistory.js";
export { reducer } from "./storeRecords.js";

export {
  leftAfterUndo,
  PLAN_HISTORY,
  removedWith,
  type Snapshot,
  settleSnapshot,
  snapshotOf,
} from "./storeSnapshot.js";

export type { RemovedActivity };

/** What each action does to the data. */
const HANDLERS: { [T in Action["type"]]: (data: AppData, action: ActionOf<T>) => AppData } = {
  refresh: onRefresh,
  chunk: onChunk,
  batch: onBatch,
  replace: onReplace,
  checkIn: onCheckIn,
  undoCheckIn: onUndoCheckIn,
  unarchive: onUnarchive,
  saveTask: onSaveTask,
  override: onOverride,
  acceptProposal: onAcceptProposal,
  rejectProposal: onRejectProposal,
  applyOption: onApplyOption,
  undoDecision: onUndoDecision,
  resetDetected: onResetDetected,
  relaxContext: onRelaxContext,
  calendarRole: onCalendarRole,
  logProgress: onLogProgress,
  pin: onPin,
  pinAll: onPinAll,
  recurrence: onRecurrence,
  unpin: onUnpin,
  unpinAll: onUnpinAll,
  replanWeek: onReplanWeek,
  settings: onSettings,
  preferences: onPreferences,
  keepSplit: onKeepSplit,
  subjectShown: onSubjectShown,
  saveActivity: onSaveActivity,
  deleteActivity: onDeleteActivity,
  restoreState: onRestoreState,
  forgetHistory: onForgetHistory,
  restoreActivity: onRestoreActivity,
  savePlace: onSavePlace,
  deletePlace: onDeletePlace,
  restorePlace: onRestorePlace,
  travelTime: onTravelTime,
  forgetTravelTime: onForgetTravelTime,
  classTitle: onClassTitle,
  classOf: onClassOf,
  sortActivity: onSortActivity,
  mergeActivity: onMergeActivity,
  assignSubject: onAssignSubject,
  newSubject: onNewSubject,
  weeklyStudy: onWeeklyStudy,
  saveRoutine: onSaveRoutine,
  spots: onSpots,
  spotMinutes: onSpotMinutes,
  saveSpot: onSaveSpot,
  moveEvent: onMoveEvent,
  unmoveEvent: onUnmoveEvent,
  undoPlan: onUndoPlan,
  mealChoice: onMealChoice,
  dropSpotAddress: onDropSpotAddress,
  eventTravelMinutes: onEventTravelMinutes,
  tripMode: onTripMode,
  tripMinutes: onTripMinutes,
  restoreSpot: onRestoreSpot,
  forgetSpot: onForgetSpot,
  keepSpot: onKeepSpot,
  countTravel: onCountTravel,
  locate: onLocate,
  review: onReview,
};

export function apply(data: AppData, action: Action): AppData {
  const handler = HANDLERS[action.type] as (data: AppData, action: Action) => AppData;
  return handler(data, action);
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

export type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

const StoreContext = createContext<Store | null>(null);

export function useNow(intervalMs = 60_000, fixed?: number): number {
  const [now, setNow] = useState(() => fixed ?? Date.now());
  useEffect(() => {
    if (fixed !== undefined) return;
    const id = setInterval(() => {
      setNow(Date.now());
    }, intervalMs);
    return () => {
      clearInterval(id);
    };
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
  useEffect(
    () => () => {
      hold("demo", false);
    },
    [],
  );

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
    return () => {
      clearTimeout(id);
    };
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

  // No JSX here: the server functions import this file too, and Vercel compiles only their .ts.
  return createElement(StoreContext.Provider, { value: store }, children);
}

export function useStore(): Store {
  const s = useContext(StoreContext);
  if (!s) throw new Error("useStore outside StoreProvider");
  return s;
}
