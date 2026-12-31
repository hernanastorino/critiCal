import { type Dispatch, type RefObject, type SetStateAction, useRef } from "react";
import { type Board, landingFor } from "./weekLanding.js";
import { type Drag, LONG_PRESS_MS, PAST_SAID } from "./weekModel.js";
import type { MealBubble } from "./weekShared.js";

/** The press under way on a block or meal, and what it left behind. */
export interface Gesture {
  editing: boolean;
  drag: Drag | null;
  setDrag: Dispatch<SetStateAction<Drag | null>>;
  dragRef: RefObject<Drag | null>;
  pressTimer: RefObject<ReturnType<typeof setTimeout> | undefined>;
  /** The last long-press drop: the click right after it, on that block, is not a tap. */
  dropped: RefObject<{ ids: string[] }>;
}

/** A press on a block or meal: it drags at once while editing, after a long press otherwise. */
export function startPress(
  { editing, setDrag, dragRef, pressTimer, dropped }: Gesture,
  e: React.PointerEvent<HTMLElement>,
  id: string,
  minutes: number,
  meal?: MealBubble["meal"],
) {
  // A new press: an earlier drag's click is no longer coming.
  dropped.current = { ids: [] };
  const rect = e.currentTarget.getBoundingClientRect();
  const press: Drag = {
    id,
    meal,
    x0: e.clientX,
    y0: e.clientY,
    x: e.clientX,
    y: e.clientY,
    grab: e.clientY - rect.top,
    minutes,
    active: editing,
  };
  if (editing) e.currentTarget.setPointerCapture?.(e.pointerId);
  else {
    const el = e.currentTarget;
    const pointer = e.pointerId;
    clearTimeout(pressTimer.current);
    pressTimer.current = setTimeout(() => {
      const live = dragRef.current;
      if (live?.id !== id) return;
      el.setPointerCapture?.(pointer);
      navigator.vibrate?.(10);
      setDrag({ ...live, active: true });
    }, LONG_PRESS_MS);
  }
  setDrag(press);
}

/** The finger moves: a scroll before the long press fires, a drag after it. */
export function movePress(
  { setDrag, pressTimer }: Gesture,
  board: Board,
  e: React.PointerEvent<HTMLElement>,
  d: Drag,
) {
  const moved = Math.hypot(e.clientX - d.x0, e.clientY - d.y0);
  if (!d.active) {
    if (moved > 8) {
      clearTimeout(pressTimer.current);
      setDrag(null);
    }
    return;
  }
  const target = moved < 6 ? null : landingFor(board, d, e.clientX, e.clientY);
  setDrag({ ...d, x: e.clientX, y: e.clientY, target });
}

export function cancelPress({ setDrag, pressTimer }: Gesture) {
  clearTimeout(pressTimer.current);
  setDrag(null);
}

/**
 * The finger lifts from what was pressed: a tap (which `onClick` opens), a drag that went
 * nowhere (which opens it while editing) or a drop.
 */
export function releasePress(
  gesture: Gesture,
  e: React.PointerEvent<HTMLElement>,
  d: Drag,
  id: string,
  on: {
    open: () => void;
    /** Returns the new id when what was dropped changed it. */
    drop: (x: number, y: number) => string | null;
  },
) {
  const { editing, dropped } = gesture;
  cancelPress(gesture);
  if (!d.active) return; // a plain tap: onClick opens it
  if (!editing) dropped.current = { ids: [id] };
  if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 6) {
    if (editing) on.open();
    return;
  }
  const moved = on.drop(e.clientX, e.clientY);
  if (moved && !editing) dropped.current.ids.push(moved);
}

/** Whether this click only ends a long-press drag of `id`, so it is not a tap. */
export function endsDrag({ dropped }: Gesture, e: React.MouseEvent, id: string) {
  if (e.detail === 0 || !dropped.current.ids.includes(id)) return false;
  dropped.current = { ids: [] };
  return true;
}

/**
 * A meal that is over is not dragged (the past is not changed): a try to lift it (a long
 * press, or a drag while editing) says so instead of doing nothing.
 */
export function usePastPress(
  editing: boolean,
  refuse: (message: string) => void,
  toaster: { show: (message: string) => void },
) {
  const pastPress = useRef<{ x: number; y: number; said: boolean } | null>(null);
  const pastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const sayPast = () => {
    if (!pastPress.current || pastPress.current.said) return;
    pastPress.current.said = true;
    if (editing) refuse(PAST_SAID);
    else toaster.show("Esa comida ya pasó: el pasado no se cambia.");
  };
  const start = (e: React.PointerEvent<HTMLElement>) => {
    pastPress.current = { x: e.clientX, y: e.clientY, said: false };
    // Kept on the block while editing: a quick drag leaves it before the first move is seen,
    // and the press would end unsaid (a block under way, grabbed below «ahora»).
    if (editing && typeof e.currentTarget.setPointerCapture === "function")
      e.currentTarget.setPointerCapture(e.pointerId);
    clearTimeout(pastTimer.current);
    if (!editing) pastTimer.current = setTimeout(sayPast, LONG_PRESS_MS);
  };
  const move = (e: React.PointerEvent<HTMLElement>) => {
    const p = pastPress.current;
    if (!p) return;
    if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) {
      clearTimeout(pastTimer.current);
      // Moving a finger before the long press is a scroll; while editing it is a drag.
      if (editing) sayPast();
    }
  };
  const end = () => {
    clearTimeout(pastTimer.current);
    pastPress.current = null;
  };
  return { start, move, end };
}
