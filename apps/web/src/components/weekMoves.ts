import type { Dispatch, RefObject, SetStateAction } from "react";
import { keyboardLanding } from "../drag.js";
import { localParts, MINUTE, overlaps, type PlanBlock, zonedInstant } from "../engine.js";
import { time, weekdayShort } from "../format.js";
import type { PlanVersion } from "../model.js";
import { moveRefusal, pinRefusal } from "../moveBounds.js";
import { isPinned, mealOutOfOrder, mealOverPin, pinId, wakingDay } from "../planning.js";
import type { useStore } from "../store.js";
import type { useToast } from "./Toast.js";
import {
  type Board,
  dayUnder,
  droppedOnPast,
  landing,
  landingLimits,
  mealLanding,
  mealRange,
  mealSpot,
  passedUntil,
  whyNotHere,
} from "./weekLanding.js";
import { type Drag, PAST_SAID, titleOf, titleOfTask, UNDERWAY_SAID } from "./weekModel.js";
import { awakeSaid, MEAL_ORDER_SAID, type MealBubble, mealKey, mealName } from "./weekShared.js";

type Store = ReturnType<typeof useStore>;

/** A pin just made, as watched once the store shows it. */
export interface PinWatch {
  id: string;
  before: Map<string, number>;
  undo: () => void;
  note?: string;
  flexible?: string;
}

/** A keyboard move, said once the store shows it. */
export interface MoveSaid {
  id: string;
  start: number;
  text: string;
}

/** What moving a block or a meal needs: the board, and where to say and keep the result. */
export interface Mover extends Board {
  dates: string[];
  pinShort: Store["pinShort"];
  dispatch: Store["dispatch"];
  toaster: ReturnType<typeof useToast>;
  refuse: (message: string) => void;
  sayMeal: (said: string, at?: number) => void;
  watch: RefObject<PinWatch | null>;
  latestRef: RefObject<PlanVersion | undefined>;
  setFocusId: Dispatch<SetStateAction<string | null>>;
  setMoveSaid: Dispatch<SetStateAction<MoveSaid | null>>;
}

/** Takes a pin back, leaving the plan as it was before it. */
function undoPin(
  { dispatch, toaster, latestRef }: Mover,
  block: PlanBlock,
  moved: string,
  versionBefore: PlanVersion | undefined,
  freed: PlanBlock[],
) {
  toaster.clear();
  // The pin saved a version of the plan: taking that one back leaves the plan and the
  // history as they were (a «soltar» would add one more change to undo).
  const saved = latestRef.current;
  if (saved && saved !== versionBefore) dispatch({ type: "undoPlan", only: saved });
  // The pins it freed come back with the plan as it was.
  else if (freed.length > 0) dispatch({ type: "undoPlan" });
  // A block placed by the plan goes back to the plan; a pinned one to its old spot.
  else if (isPinned(block)) dispatch({ type: "pin", blockId: moved, start: block.start });
  else dispatch({ type: "unpin", blockId: moved });
}

/** Which pins a new one gave back to the plan, to say it. */
function freedNote({ data }: Mover, freed: PlanBlock[]) {
  return freed.length > 0
    ? `${freed.map((p) => titleOfTask(data, p.taskId)).join(", ")} ${freed.length > 1 ? "volvieron" : "volvió"} al plan`
    : undefined;
}

/** Pins `block` at `start`, offering to put it back if that breaks a minimum. */
export function pinAt(mover: Mover, block: PlanBlock, start: number) {
  const { data, now, items } = mover;
  const moved = pinId(block.taskId, start);
  const spot = { start, end: start + (block.end - block.start) };
  // What it lands on that is not fixed: other pins go back to the plan, and a
  // flexible event is offered to move in the inbox.
  const freed = (data.pins ?? []).filter(
    (p) => p.id !== block.id && p.start > now && overlaps(p, spot),
  );
  const flexible = items.find(
    (i) => i.kind === "event" && i.event.busy && i.event.flexible && overlaps(i, spot),
  );
  const versionBefore = data.planHistory?.at(-1);
  mover.watch.current = {
    id: moved,
    before: new Map(mover.pinShort.short.map((s) => [s.taskId, s.minutes])),
    note: freedNote(mover, freed),
    flexible: flexible?.kind === "event" ? flexible.event.title : undefined,
    undo: () => {
      undoPin(mover, block, moved, versionBefore, freed);
    },
  };
  mover.dispatch({ type: "pin", blockId: block.id, start });
  return moved;
}

/** Why a block cannot go to `start` of `day` at all: gone, or off the screen. */
function outOfView({ today, dates, now }: Mover, day: string, start: number) {
  if (day < today) return PAST_SAID;
  if (!dates.includes(day)) return "Fuera de la semana que se ve";
  return start <= now ? PAST_SAID : null;
}

type Limits = ReturnType<typeof landingLimits>;
interface Search {
  target: number;
  minutes: number;
  latest: number;
  sameDay: boolean;
}

/** The slot an arrow key lands on among those not `taken`, from `earliest` on. */
function keySlot(
  { data, now, tz }: Mover,
  b: PlanBlock,
  day: string,
  at: Search,
  taken: Limits["busy"],
  earliest: number,
) {
  return keyboardLanding(
    at.target,
    at.minutes,
    taken,
    data.settings.slotMinutes,
    earliest,
    at.latest,
    at.sameDay,
    // The meals that give way to the block must not end up on top of it.
    (m) => !mealOverPin(data, now, b, zonedInstant(tz, day, m)),
  );
}

/**
 * Why no slot is left: the same search without the hour gone, and without the block under
 * way, says which of the two it is.
 */
function noSlotSaid(mover: Mover, b: PlanBlock, day: string, at: Search, { busy, byHour }: Limits) {
  const fits = (taken: Limits["busy"]) => keySlot(mover, b, day, at, taken, byHour.grid) !== null;
  if (!fits(byHour.busy)) return "Ahí hay algo fijo o una comida y no queda un hueco libre";
  return fits(busy) ? PAST_SAID : UNDERWAY_SAID;
}

/** Whether `start` is off the screen or over, saying why. */
function refusedOutright(mover: Mover, day: string, start: number) {
  const out = outOfView(mover, day, start);
  if (out) mover.refuse(out);
  return !!out;
}

/** Pins `b` where an arrow key takes it, keeping what a drop respects; says why when it cannot. */
export function keyMove(mover: Mover, b: PlanBlock, step: number) {
  const { data, now, tz, today, refuse } = mover;
  const start = b.start + step;
  const day = localParts(tz, start).date;
  if (refusedOutright(mover, day, start)) return;
  const minutes = (b.end - b.start) / MINUTE;
  const limits = landingLimits(mover, day, b.id);
  const target = (start - zonedInstant(tz, day, 0)) / MINUTE;
  if (day === today && target < passedUntil(mover, day)) {
    refuse(PAST_SAID);
    return;
  }
  const sameDay = day === localParts(tz, b.start).date;
  // Within its day the exact slot is the only candidate, so its refusal says why.
  const why = sameDay ? moveRefusal(limits.bounds, target, minutes) : null;
  if (why) {
    refuse(why);
    return;
  }
  const search = { target, minutes, latest: limits.latest, sameDay };
  const minute = keySlot(mover, b, day, search, limits.busy, limits.earliest);
  if (minute === null) {
    refuse(
      moveRefusal(limits.bounds, target, minutes) ?? noSlotSaid(mover, b, day, search, limits),
    );
    return;
  }
  const at = zonedInstant(tz, day, minute);
  const no = pinRefusal(data, now, b, at);
  if (no) {
    refuse(no);
    return;
  }
  const pin = pinAt(mover, b, at);
  mover.setFocusId(pin);
  mover.setMoveSaid({
    id: pin,
    start: at,
    text: `${titleOf(data, b)} movido a ${weekdayShort(tz, at)} ${time(tz, at)}`,
  });
}

/** Where a dropped meal lands, saying why when it is nowhere it may go. */
function mealDropSpot(mover: Mover, m: MealBubble["meal"], d: Drag, x: number, y: number) {
  const { today, refuse } = mover;
  const spot = mealSpot(mover, m, x, y, d.grab);
  if (spot && m.date === today && spot.minute < passedUntil(mover, today)) {
    refuse(PAST_SAID);
    return null;
  }
  const target = mealLanding(mover, m, x, y, d.grab);
  if (!target) {
    const over = dayUnder(x);
    if (over && over !== m.date) refuse("Una comida se mueve solo dentro de su día");
  }
  return target;
}

/** Moves a meal to where it lands, that day only; its id when it moved. */
export function dropMeal(mover: Mover, m: MealBubble["meal"], d: Drag, x: number, y: number) {
  const { data, now, tz } = mover;
  if (!m.kind) return null;
  const target = mealDropSpot(mover, m, d, x, y);
  if (!target) return null;
  const start = zonedInstant(tz, target.date, target.minute);
  if (start === m.at.start) return null;
  const length = (m.at.end - m.at.start) / MINUTE;
  if (mealOutOfOrder(data, now, m.date, m.kind, target.minute, length)) {
    mover.refuse(MEAL_ORDER_SAID);
    return null;
  }
  mover.dispatch({ type: "mealChoice", date: m.date, kind: m.kind, start: target.minute });
  mover.sayMeal(`${mealName(m)} a las ${time(tz, start)}, solo ese día`);
  return mealKey(m);
}

/** Moves a meal `step` slots with the keyboard, within its day. */
export function keyStepMeal(
  mover: Mover,
  m: MealBubble["meal"],
  kind: NonNullable<MealBubble["meal"]["kind"]>,
  step: number,
) {
  const { data, now, tz, today, refuse } = mover;
  const slot = data.settings.slotMinutes;
  const length = (m.at.end - m.at.start) / MINUTE;
  const { earliest, latest } = mealRange(mover, m.date, length);
  const minute = (m.at.start - zonedInstant(tz, m.date, 0)) / MINUTE + step * slot;
  if (m.date === today && minute < passedUntil(mover, today)) {
    refuse(PAST_SAID);
    return;
  }
  if (minute < earliest || minute > latest) {
    refuse(awakeSaid(wakingDay(data, now, m.date), length));
    return;
  }
  if (mealOutOfOrder(data, now, m.date, kind, minute, length)) {
    refuse(MEAL_ORDER_SAID);
    return;
  }
  mover.dispatch({ type: "mealChoice", date: m.date, kind, start: minute });
  mover.sayMeal(`${mealName(m)} a las ${time(tz, zonedInstant(tz, m.date, minute))}, solo ese día`);
}

/** Pins the block where it lands; returns the pinned block's new id. */
export function drop(mover: Mover, block: PlanBlock, d: Drag, x: number, y: number) {
  const { data, now, tz, refuse } = mover;
  const target = landing(mover, x, y - d.grab, d.minutes, block.id);
  if (droppedOnPast(mover, block, d, x, y, target)) {
    refuse(PAST_SAID);
    return null;
  }
  if (!target) {
    const why = whyNotHere(mover, x, y - d.grab, d.minutes, block.id);
    if (why) refuse(why);
    return null;
  }
  const start = zonedInstant(tz, target.date, target.minute);
  // A routine that does not go there goes back to its place, with the reason.
  const no = pinRefusal(data, now, block, start);
  if (no) {
    refuse(no);
    return null;
  }
  return pinAt(mover, block, start);
}
