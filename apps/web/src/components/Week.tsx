import { useEffect, useRef, useState } from "react";
import { localParts, zonedInstant } from "../engine.js";
import { weekDates } from "../planning.js";
import { useStore } from "../store.js";
import { BlockSheet } from "./BlockSheet.js";
import { FirstSteps } from "./FirstSteps.js";
import { CriticalIcon } from "./icons.js";
import type { PageId } from "./Settings.js";
import { useToast } from "./Toast.js";
import { useEditEscape } from "./useEditEscape.js";
import {
  DayHeads,
  dayColumn,
  dragLoupe,
  dragMarksOf,
  Guides,
  HourAxis,
  hourLines,
} from "./weekGrid.js";
import { EditBanner, WeekHeader } from "./weekHeader.js";
import {
  useBubbles,
  useDragState,
  useFocusBlock,
  usePinnedSummary,
  useReplan,
  useSpoken,
  useWeekOffset,
  useWeekSwipe,
  useWeekSync,
} from "./weekHooks.js";
import { useWeekItems } from "./weekItems.js";
import { criticalSummary, DAY_MS, type Drag, weekRange } from "./weekModel.js";
import { pinAt } from "./weekMoves.js";
import { useWeekNotices } from "./weekNotices.js";
import { BlockBubbleLayer, MealBubbleLayer } from "./weekOverlays.js";
import type { PillContext } from "./weekPills.js";
import { usePastPress } from "./weekPress.js";

export { shortTitle } from "./weekPills.js";
export { type Item, MEAL_ORDER_SAID } from "./weekShared.js";

/** The week grid's class names, by what it is doing. */
function weekClass(ready: boolean, critical: boolean, editing: boolean, drag: Drag | null) {
  return `week${ready ? "" : " unloaded"}${critical ? " critical-mode" : ""}${editing ? " editing" : ""}${drag?.active ? " dragging-on" : ""}`;
}

/** iOS scrolls on touchmove unless told not to; a live drag owns the finger. */
function useHoldScroll(
  weekRef: React.RefObject<HTMLDivElement | null>,
  dragRef: React.RefObject<Drag | null>,
  pressTimer: React.RefObject<ReturnType<typeof setTimeout> | undefined>,
  replanTimer: React.RefObject<ReturnType<typeof setTimeout> | undefined>,
) {
  useEffect(() => {
    const el = weekRef.current;
    const hold = (e: TouchEvent) => {
      if (dragRef.current?.active) e.preventDefault();
    };
    el?.addEventListener("touchmove", hold, { passive: false });
    return () => {
      el?.removeEventListener("touchmove", hold);
      clearTimeout(pressTimer.current);
      clearTimeout(replanTimer.current);
    };
  }, [weekRef, dragRef, pressTimer, replanTimer]);
}

/** The week view: the plan and the calendar day by day, with drag-and-drop to pin blocks. */
export function Week({
  day,
  onSettings,
}: {
  day?: string;
  /** Opens Ajustes, on one of its screens if given. */
  onSettings: (page?: PageId) => void;
}) {
  const { data, now, result, pinShort, clashes, dispatch } = useStore();
  const tz = data.settings.timezone;
  const week = useWeekOffset(day, tz, now);
  const { offset, setOffset, inRange, dayRef } = week;
  const [editing, setEditing] = useState(false);
  useEditEscape(editing, () => {
    setEditing(false);
  });
  const { focusId, setFocusId, toFocus } = useFocusBlock();
  const { drag, setDrag, dragRef, pressTimer, dropped } = useDragState();
  const weekRef = useWeekSwipe(!editing && !drag?.active, setOffset, inRange);
  const replan = useReplan(data.planHistory?.at(-1));
  const titleRef = useRef<HTMLHeadingElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  useHoldScroll(weekRef, dragRef, pressTimer, replan.replanTimer);
  const toaster = useToast();
  const { spoken, setSpoken, setMoveSaid } = useSpoken(data.pins);
  const [critical, setCritical] = useState(false);
  const bubbles = useBubbles(offset, titleRef);
  const { bubble, setBubble, mealBubble, setMealBubble, open, setOpen } = bubbles;
  const { flash, refuse, watch, latestRef, sayMeal } = useWeekNotices({
    toaster,
    data,
    pinShort,
    clashes,
    dispatch,
    titleRef,
  });

  const dates = weekDates(tz, now + offset * 7 * DAY_MS);
  const today = localParts(tz, now).date;
  const monday = dates[0] as string;
  const weekReady = useWeekSync(monday);
  const rangeEnd = zonedInstant(tz, dates[6] as string, 720);
  // Another year's week says which one, so it is never mistaken for this one.
  const range = weekRange(tz, zonedInstant(tz, monday, 720), rangeEnd, dates, today);
  const { meals, startMin, endMin, trips, sleptIds, items, skipped } = useWeekItems(
    data,
    now,
    tz,
    monday,
    editing,
  );
  const span = endMin - startMin;
  usePinnedSummary(criticalSummary(critical, data, now, result.status), toaster.setPinned);
  const past = usePastPress(editing, refuse, toaster);

  const ctx: PillContext = {
    data,
    now,
    tz,
    today,
    dates,
    startMin,
    endMin,
    meals,
    items,
    trips,
    skipped,
    sleptIds,
    editing,
    drag,
    setDrag,
    dragRef,
    pressTimer,
    dropped,
    past,
    bubble,
    mealBubble,
    openBubble: bubbles.openBubble,
    openMeal: bubbles.openMeal,
    focusId,
    toFocus,
    pinShort,
    dispatch,
    toaster,
    refuse,
    sayMeal,
    watch,
    latestRef,
    setFocusId,
    setMoveSaid,
  };
  const dragMarks = dragMarksOf(ctx);
  const toSettings = () => {
    onSettings();
  };

  return (
    <div className="week-wrap">
      <WeekHeader
        week={week}
        range={range}
        dates={dates}
        titleRef={titleRef}
        editing={editing}
        onEdit={() => {
          setEditing(!editing);
          setBubble(null);
        }}
        editRef={editRef}
        replan={replan}
        spoken={spoken}
        setSpoken={setSpoken}
        flash={flash}
        undoRef={undoRef}
        onSettings={toSettings}
      />

      <FirstSteps
        onSettings={(page) => {
          onSettings(page);
        }}
      />
      {editing && (
        <EditBanner
          onDone={() => {
            setEditing(false);
            // The banner goes with its button: focus returns to the edit toggle.
            requestAnimationFrame(() => editRef.current?.focus());
          }}
        />
      )}
      <div
        ref={weekRef}
        aria-busy={!weekReady || undefined}
        className={weekClass(weekReady, critical, editing, drag)}
        data-testid="week"
        style={hourLines(startMin, span)}
      >
        <div />
        <DayHeads dates={dates} tz={tz} today={today} day={day} dayRef={dayRef} />
        <HourAxis startMin={startMin} endMin={endMin} dragMarks={dragMarks} />
        {dates.map((d) => dayColumn(ctx, d))}
        <Guides marks={dragMarks} startMin={startMin} span={span} />
      </div>
      {dragLoupe(ctx)}

      <button
        type="button"
        className={`fab${critical ? " on" : ""}`}
        aria-label="Camino crítico"
        title="Camino crítico"
        aria-pressed={critical}
        onClick={() => {
          setCritical(!critical);
          setBubble(null);
        }}
      >
        <CriticalIcon />
      </button>

      {bubble && (
        <BlockBubbleLayer
          bubble={bubble}
          setBubble={setBubble}
          setOpen={setOpen}
          setFocusId={setFocusId}
          pinAt={(block, start) => pinAt(ctx, block, start)}
          watch={watch}
          flash={flash}
          toaster={toaster}
        />
      )}
      {mealBubble && (
        <MealBubbleLayer
          bubble={mealBubble}
          setMealBubble={setMealBubble}
          sayMeal={sayMeal}
          onSettings={onSettings}
        />
      )}
      {open && (
        <BlockSheet
          item={open}
          onClose={() => {
            setOpen(null);
          }}
          returnTo={bubbles.returnTo}
        />
      )}
    </div>
  );
}
