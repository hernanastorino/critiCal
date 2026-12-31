import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSync } from "../Connected.js";
import { localParts, zonedInstant } from "../engine.js";
import { deadlineMaxYear } from "../limits.js";
import { weekDates } from "../planning.js";
import { useSwipe } from "./useSwipe.js";
import { DAY_MS, type Drag, PAST_SAID, weekRange } from "./weekModel.js";
import type { MoveSaid } from "./weekMoves.js";
import type { Bubble, Item, MealBubble } from "./weekShared.js";

/** Which week is shown, counted from this one, and the day the inbox sent us to. */
export function useWeekOffset(day: string | undefined, tz: string, now: number) {
  /** Weeks between this one and the week of `date` (weeks start as `weekDates` says). */
  const weekOffset = (date: string) =>
    Math.round(
      (zonedInstant(tz, weekDates(tz, zonedInstant(tz, date, 720))[0] as string, 720) -
        zonedInstant(tz, weekDates(tz, now)[0] as string, 720)) /
        (7 * DAY_MS),
    );
  /** «2 – 8 nov» for the week of `date`. */
  const weekLabel = (date: string) => {
    const w = weekDates(tz, zonedInstant(tz, date, 720));
    return weekRange(
      tz,
      zonedInstant(tz, w[0] as string, 720),
      zonedInstant(tz, w[6] as string, 720),
      w,
      localParts(tz, now).date,
    ).label;
  };
  /** The weeks the app takes: its years run 2000 to the last one a deadline may fall in, as everywhere else. */
  const inRange = (o: number) => {
    const year = Number(localParts(tz, now + o * 7 * DAY_MS).date.slice(0, 4));
    return year >= 2000 && year <= deadlineMaxYear(now);
  };
  // Opens on the week of `day`.
  const [offset, setOffset] = useState(() => (day ? weekOffset(day) : 0));
  // A week chosen with «›» or «‹» does not change by itself: when the clock crosses into a new
  // week (Sunday midnight), `offset` (counted from this week) moves back to stay on it. Looking
  // at this week (0), the screen goes on to the new one.
  const thisMonday = weekDates(tz, now)[0] as string;
  const [seenMonday, setSeenMonday] = useState(thisMonday);
  if (seenMonday !== thisMonday) {
    const passed = Math.round(
      (zonedInstant(tz, thisMonday, 720) - zonedInstant(tz, seenMonday, 720)) / (7 * DAY_MS),
    );
    setSeenMonday(thisMonday);
    setOffset((o) => (o === 0 ? 0 : o - passed));
  }
  // The day the inbox sent us to: marked and focused, so it is the one to look at.
  const dayRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (day) dayRef.current?.focus({ preventScroll: true });
  }, [day]);
  return { offset, setOffset, weekOffset, weekLabel, inRange, dayRef };
}

/** The block just moved or pinned, which has a new id: it takes the focus once it is drawn. */
export function useFocusBlock() {
  const [focusId, setFocusId] = useState<string | null>(null);
  const toFocus = useRef<HTMLButtonElement>(null);
  // In an effect and not as it is drawn: until then the bubble that pinned it still covers it.
  // Once: kept, it would pull the focus back on every render (the clock ticks each minute).
  useEffect(() => {
    if (!toFocus.current) return;
    toFocus.current.focus();
    setFocusId(null);
  });
  return { focusId, setFocusId, toFocus };
}

export function useDragState() {
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  useLayoutEffect(() => {
    dragRef.current = drag;
  }, [drag]);
  const pressTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** The last long-press drop: the click right after it, on that block, is not a tap. */
  const dropped = useRef<{ ids: string[] }>({ ids: [] });
  return { drag, setDrag, dragRef, pressTimer, dropped };
}

/** The week's grid, which a swipe turns to the next or previous week. */
export function useWeekSwipe(
  enabled: boolean,
  setOffset: (next: (o: number) => number) => void,
  inRange: (o: number) => boolean,
) {
  const weekRef = useRef<HTMLDivElement>(null);
  useSwipe(weekRef, {
    enabled,
    onNext: () => {
      setOffset((o) => (inRange(o + 1) ? o + 1 : o));
    },
    onPrev: () => {
      setOffset((o) => (inRange(o - 1) ? o - 1 : o));
    },
  });
  return weekRef;
}

/** What the replan button shows, and the replan under way. */
export function useReplan<V>(lastVersion: V | undefined) {
  const [replanning, setReplanning] = useState(false);
  const [replanned, setReplanned] = useState(false);
  const replanRef = useRef<HTMLButtonElement>(null);
  /**
   * A replan under way: the undo version it started from, and whether one came out of it
   * (the store adds a version only when the replan moved something).
   */
  const replanWatch = useRef<{ from: V | undefined; changed: boolean } | null>(null);
  useEffect(() => {
    const w = replanWatch.current;
    if (w && lastVersion !== w.from) w.changed = true;
  }, [lastVersion]);
  const replanTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  return {
    replanning,
    setReplanning,
    replanned,
    setReplanned,
    replanRef,
    replanWatch,
    replanTimer,
  };
}

/** What only screen readers are told, and a keyboard move waiting to be told. */
export function useSpoken(pins: { id: string; start: number }[] | undefined) {
  /** Said only to screen readers: the replan button shows its result itself. */
  const [spoken, setSpoken] = useState("");
  /** A keyboard move, said once the store shows it (the reducer may refuse a time just gone). */
  const [moveSaid, setMoveSaid] = useState<MoveSaid | null>(null);
  useEffect(() => {
    if (!moveSaid) return;
    if (pins?.some((p) => p.id === moveSaid.id && p.start === moveSaid.start)) {
      setSpoken(moveSaid.text);
      setMoveSaid(null);
      return;
    }
    // Still not there a moment later: the reducer refused it.
    const refused = setTimeout(() => {
      setSpoken(`No se pudo mover. ${PAST_SAID}`);
      setMoveSaid(null);
    }, 1000);
    return () => {
      clearTimeout(refused);
    };
  }, [moveSaid, pins]);
  return { spoken, setSpoken, setMoveSaid };
}

/** The block and meal bubbles and the detail sheet. */
export function useBubbles(offset: number, titleRef: React.RefObject<HTMLHeadingElement | null>) {
  const [bubble, setBubble] = useState<Bubble | null>(null);
  /** The block whose bubble is open: its detail sheet gives focus back to it. */
  const bubbleFrom = useRef<HTMLElement | null>(null);
  const openBubble = (e: React.MouseEvent<HTMLElement>, item: Item) => {
    bubbleFrom.current = e.currentTarget;
    setBubble({ item, x: e.clientX, y: e.clientY });
  };
  const [mealBubble, setMealBubble] = useState<MealBubble | null>(null);
  const openMeal = (
    e: React.MouseEvent | React.PointerEvent,
    meal: MealBubble["meal"],
    skipped?: boolean,
  ) => {
    bubbleFrom.current = e.currentTarget as HTMLElement;
    setBubble(null);
    setMealBubble({ meal, x: e.clientX, y: e.clientY, ...(skipped ? { skipped } : {}) });
  };
  const [open, setOpen] = useState<Item | null>(null);
  // Another week has other blocks: a bubble left open would be about one that is gone.
  const bubbleOpen = useRef(false);
  bubbleOpen.current = !!bubble || !!mealBubble;
  // biome-ignore lint/correctness/useExhaustiveDependencies: closes when the week changes
  useEffect(() => {
    if (!bubbleOpen.current) return;
    setBubble(null);
    setMealBubble(null);
    // The block it was about is gone with the week: the title keeps the focus.
    requestAnimationFrame(() => titleRef.current?.focus());
  }, [offset]);
  // The bubble that opened the sheet is gone by then: back to its block.
  // If replanning took the block away («Soltar»), to the title: always there.
  const returnTo = () => (bubbleFrom.current?.isConnected ? bubbleFrom.current : titleRef.current);
  return {
    bubble,
    setBubble,
    openBubble,
    mealBubble,
    setMealBubble,
    openMeal,
    open,
    setOpen,
    returnTo,
  };
}

/**
 * A week far from now may still be on its way (SPEC «Carga progresiva»): looking at it
 * puts it first in line, and until its rows are in the week shows grey, not empty.
 */
export function useWeekSync(monday: string) {
  const sync = useSync();
  const weekReady = sync?.weekReady(monday) ?? true;
  const focusWeek = useRef(sync?.focusWeek);
  focusWeek.current = sync?.focusWeek;
  const loading = !!sync?.status.loading;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `loading` re-sends the week once the queue exists.
  useEffect(() => {
    focusWeek.current?.(monday);
  }, [monday, loading]);
  return weekReady;
}

/** Keeps the critical summary among the app's notices. By its text: a new node would loop. */
export function usePinnedSummary(
  summary: string,
  setPinned: (node: React.ReactElement | null) => void,
) {
  useEffect(() => {
    setPinned(
      summary ? (
        <div className={`snack${summary.startsWith("No llegás") ? " short" : ""}`}>{summary}</div>
      ) : null,
    );
    return () => {
      setPinned(null);
    };
  }, [summary, setPinned]);
}
