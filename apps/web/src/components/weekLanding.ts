import { dropTarget, nearestFree } from "../drag.js";
import { MINUTE, type PlanBlock, zonedInstant } from "../engine.js";
import type { AppData } from "../model.js";
import { type MoveBounds, moveBounds, moveRefusal } from "../moveBounds.js";
import { wakingDay } from "../planning.js";
import type { Frame } from "./weekGeometry.js";
import { type Drag, PAST_SAID } from "./weekModel.js";
import type { Item, MealBubble } from "./weekShared.js";

/** What the week shows, as needed to tell where something dragged or moved may land. */
export interface Board extends Frame {
  data: AppData;
  now: number;
  today: string;
  items: Item[];
  trips: { start: number; end: number }[];
}

interface Spot {
  date: string;
  minute: number;
}

/** The day columns as drawn now, to find the day and time under a finger. */
const columns = () =>
  [...document.querySelectorAll<HTMLElement>("[data-date]")].map((el) => {
    const r = el.getBoundingClientRect();
    return {
      date: el.dataset.date as string,
      left: r.left,
      right: r.right,
      top: r.top,
      bottom: r.bottom,
    };
  });

/** The slot under the finger in any day column, not yet moved off what is fixed. */
const slotUnder = (board: Board, x: number, y: number, minutes: number) =>
  dropTarget(
    columns(),
    x,
    y,
    board.startMin,
    board.endMin,
    minutes,
    board.data.settings.slotMinutes,
  );

/** The day column under `x`, if the finger is over one. */
export const dayUnder = (x: number) =>
  [...document.querySelectorAll<HTMLElement>("[data-date]")].find((el) => {
    const r = el.getBoundingClientRect();
    return x >= r.left && x < r.right;
  })?.dataset.date;

/** The study hours and deadline a block of `blockId` keeps on `date`, for drops and keys alike. */
const boundsOf = ({ data, now }: Board, date: string, blockId: string): MoveBounds =>
  moveBounds(
    data,
    now,
    date,
    data.tasks.find((t) => t.id === data.plan.find((b) => b.id === blockId)?.taskId),
  );

/** What is fixed on `date` (minutes of that day) and the window a block may take. */
export function landingLimits(board: Board, date: string, blockId: string) {
  const { data, now, tz, items, trips, startMin, endMin } = board;
  const slot = data.settings.slotMinutes;
  const midnight = zonedInstant(tz, date, 0);
  const toMinute = (t: number) => (t - midnight) / MINUTE;
  const span = (i: { start: number; end: number }) => ({
    start: toMinute(i.start),
    end: toMinute(i.end),
  });
  const underway = items
    .filter((i) => i.kind !== "event" && i.id !== blockId && i.start <= now && i.end > now)
    .map(span);
  const busy = items
    .filter((i) => i.kind === "event" && i.event.busy && !i.event.flexible)
    .map(span);
  // The time kept for trips is as fixed as the events: no block lands on it.
  for (const t of trips) busy.push(span(t));
  const bounds = boundsOf(board, date, blockId);
  const grid = Math.ceil(Math.max(startMin, bounds.from) / slot) * slot;
  const earliest = Math.max(grid, Math.floor(toMinute(now) / slot) * slot + slot);
  const latest = Math.min(endMin, bounds.to, bounds.deadline ?? Number.POSITIVE_INFINITY);
  // What only the hour rules out: the block under way and the time already gone.
  return { busy: [...busy, ...underway], earliest, latest, bounds, byHour: { busy, grid } };
}

/** The first minute of `date` that is not over yet, on the slot grid (today only matters). */
export function passedUntil({ data, now, tz }: Board, date: string) {
  const slot = data.settings.slotMinutes;
  return Math.floor((now - zonedInstant(tz, date, 0)) / MINUTE / slot) * slot + slot;
}

/**
 * Snapped landing slot under the finger, moved off what is fixed: busy events that are
 * not flexible, and blocks already under way. Plan blocks, pins and flexible events
 * are not in the way; they move around the block (or are offered to).
 */
export function landing(board: Board, x: number, y: number, minutes: number, blockId: string) {
  const slot = board.data.settings.slotMinutes;
  const spot = slotUnder(board, x, y, minutes);
  if (!spot) return null;
  const { busy, earliest, latest } = landingLimits(board, spot.date, blockId);
  const minute = nearestFree(spot.minute, minutes, busy, slot, earliest, latest);
  return minute === null ? null : { date: spot.date, minute };
}

/**
 * The earliest and latest start for a meal of `minutes` on `date`, whole within that
 * day's waking hours (as «Mover a…» asks) and, today, not before now.
 */
export function mealRange(board: Board, date: string, minutes: number) {
  const { data, now, tz, today } = board;
  const slot = data.settings.slotMinutes;
  const { wake, bed } = wakingDay(data, now, date);
  const sinceMidnight = (now - zonedInstant(tz, date, 0)) / MINUTE;
  const from = date === today ? Math.ceil(sinceMidnight / slot) * slot : 0;
  // On the slot grid, as the blocks are; off it only when that leaves no room at all.
  const snapped = {
    earliest: Math.max(Math.ceil(wake / slot) * slot, from),
    latest: Math.floor((bed - minutes) / slot) * slot,
  };
  return snapped.latest >= snapped.earliest
    ? snapped
    : { earliest: Math.max(wake, from), latest: bed - minutes };
}

/** The slot of the meal's own day under the finger, before the waking hours and now clamp it. */
export function mealSpot(
  { data, startMin, endMin }: Board,
  meal: MealBubble["meal"],
  x: number,
  y: number,
  grab: number,
) {
  const over = dayUnder(x);
  if (over && over !== meal.date) return null;
  const col = document.querySelector<HTMLElement>(`[data-date="${meal.date}"]`);
  if (!col) return null;
  const r = col.getBoundingClientRect();
  const minutes = (meal.at.end - meal.at.start) / MINUTE;
  return dropTarget(
    [{ date: meal.date, left: r.left, right: r.right, top: r.top, bottom: r.bottom }],
    r.left + 1,
    y - grab,
    startMin,
    endMin,
    minutes,
    data.settings.slotMinutes,
  );
}

/** Where a meal dragged by the finger lands: its own day only, snapped, within the waking hours. */
export function mealLanding(
  board: Board,
  meal: MealBubble["meal"],
  x: number,
  y: number,
  grab: number,
) {
  const spot = mealSpot(board, meal, x, y, grab);
  if (!spot) return null;
  const minutes = (meal.at.end - meal.at.start) / MINUTE;
  const { earliest, latest } = mealRange(board, meal.date, minutes);
  if (latest < earliest) return null;
  return { date: meal.date, minute: Math.min(latest, Math.max(earliest, spot.minute)) };
}

/** Where `d` would land with the finger at (`x`, `y`). */
export const landingFor = (board: Board, d: Drag, x: number, y: number) =>
  d.meal
    ? mealLanding(board, d.meal, x, y, d.grab)
    : landing(board, x, y - d.grab, d.minutes, d.id);

/** Dropped on an hour of today that is over, and it would stay where it was (or find no room). */
export function droppedOnPast(
  board: Board,
  block: PlanBlock,
  d: Drag,
  x: number,
  y: number,
  target: Spot | null,
) {
  const spot = slotUnder(board, x, y - d.grab, d.minutes);
  if (!spot || spot.date !== board.today || spot.minute >= passedUntil(board, board.today))
    return false;
  return !target || zonedInstant(board.tz, target.date, target.minute) === block.start;
}

/**
 * Why a block cannot land on the day under `x`: the same reasons a key move gives (after
 * the deadline, outside the study hours), else that nothing fixed leaves room.
 * Nothing when it is not over a day.
 */
export function whyNotHere(board: Board, x: number, y: number, minutes: number, blockId: string) {
  const date = dayUnder(x);
  if (!date) return null;
  if (date < board.today) return PAST_SAID;
  const spot = slotUnder(board, x, y, minutes);
  const bounds = spot ? boundsOf(board, spot.date, blockId) : null;
  return (
    (bounds && spot ? moveRefusal(bounds, spot.minute, minutes) : null) ??
    "No hay un hueco libre ahí: probá otra hora u otro día"
  );
}
