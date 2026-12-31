import type { CSSProperties } from "react";
import { zonedInstant } from "../engine.js";
import { lanes } from "../lanes.js";
import { type Item, type MealBubble, mealKey } from "./weekShared.js";

/** The hours a day column spans, in minutes of its day. */
export interface Frame {
  tz: string;
  startMin: number;
  endMin: number;
}

/** What is drawn in a day column: what the lanes and the tap areas are worked out from. */
export interface Drawn extends Frame {
  meals: MealBubble["meal"][];
  items: Item[];
}

interface Lane {
  col: number;
  cols: number;
}
interface Gap {
  up: number;
  down: number;
}
interface Span {
  key: string;
  start: number;
  end: number;
}
type Group = Lane & { spans: Span[] };

const edges = ({ tz, startMin, endMin }: Frame, date: string) => ({
  top: zonedInstant(tz, date, startMin),
  bottom: zonedInstant(tz, date, endMin),
});

/** The invisible tap area (styles.css) stops halfway to the neighbour above and below. */
function gapStyle(gap: Gap | undefined, height: number): CSSProperties {
  if (!gap) return {};
  return {
    ["--gap-up" as string]: Math.min(gap.up / height, 100),
    ["--gap-down" as string]: Math.min(gap.down / height, 100),
  };
}

/** Overlapping blocks share the column side by side, narrower, never on top. */
function laneStyle(lane: Lane | undefined): CSSProperties {
  if (!lane || !(lane.cols > 1)) return {};
  return {
    left: `${4 + (lane.col * 92) / lane.cols}%`,
    width: `calc(${92 / lane.cols}% - 2px)`,
    transform: "none",
  };
}

export function position(
  frame: Frame,
  date: string,
  item: { start: number; end: number },
  lane?: Lane,
  gap?: Gap,
): CSSProperties | null {
  const { top, bottom } = edges(frame, date);
  const s = Math.max(item.start, top);
  const e = Math.min(item.end, bottom);
  if (e <= s) return null;
  return {
    top: `${((s - top) / (bottom - top)) * 100}%`,
    height: `${((e - s) / (bottom - top)) * 100}%`,
    ...gapStyle(gap, e - s),
    ...laneStyle(lane),
  };
}

/** One list per lane, sorted by start: the blocks of a lane never overlap in time. */
function laneGroups(view: Drawn, date: string, lane: Map<string, Lane>): Group[] {
  const { top, bottom } = edges(view, date);
  const byLane = new Map<string, Group>();
  const add = (key: string, at: { start: number; end: number }) => {
    const start = Math.max(at.start, top);
    const end = Math.min(at.end, bottom);
    if (end <= start) return;
    const col = lane.get(key)?.col ?? 0;
    const cols = lane.get(key)?.cols ?? 1;
    const id = `${col}/${cols}`;
    const group = byLane.get(id);
    if (group) group.spans.push({ key, start, end });
    else byLane.set(id, { col, cols, spans: [{ key, start, end }] });
  };
  for (const m of view.meals) add(`m:${mealKey(m)}`, m.at);
  for (const i of view.items) add(`i:${i.id}`, i);
  const groups = [...byLane.values()];
  for (const g of groups) g.spans.sort((x, y) => x.start - y.start);
  return groups;
}

/** Index of the last span of `spans` that starts at or before `at` (-1 when none). */
function lastAtOrBefore(spans: Span[], at: number) {
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const probe = spans.at(mid);
    if (probe && probe.start <= at) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** Free time above and below `cur` before the nearest span of `other`. */
function gapIn(other: Span[], cur: Span): Gap {
  const at = lastAtOrBefore(other, cur.start);
  const here = other.at(at)?.key === cur.key;
  const prev = at - (here ? 1 : 0) >= 0 ? other.at(at - (here ? 1 : 0)) : undefined;
  const next = other.at(at + 1);
  return {
    up: prev ? Math.max(0, cur.start - prev.end) : Number.POSITIVE_INFINITY,
    down: next ? Math.max(0, next.start - cur.end) : Number.POSITIVE_INFINITY,
  };
}

/** Columns share some width unless one ends where (or before) the other starts. */
const share = (x: Lane, y: Lane) =>
  x.col * y.cols < (y.col + 1) * x.cols && y.col * x.cols < (x.col + 1) * y.cols;

/** Free time around `cur` before the nearest block of any of the `near` lanes. */
function nearestGap(near: Group[], cur: Span): Gap {
  let up = Number.POSITIVE_INFINITY;
  let down = Number.POSITIVE_INFINITY;
  for (const g of near) {
    const gap = gapIn(g.spans, cur);
    up = Math.min(up, gap.up);
    down = Math.min(down, gap.down);
  }
  return { up, down };
}

/**
 * Free time above and below each block before the nearest one it shares width with: its own
 * column, but also a block of another column count (a half-width block next to a full-width
 * one), or the full one would take the tap of the half one under it.
 */
export function dayGaps(view: Drawn, date: string, lane: Map<string, Lane>) {
  const groups = laneGroups(view, date, lane);
  const out = new Map<string, Gap>();
  for (const own of groups) {
    const near = groups.filter((g) => share(own, g));
    for (const cur of own.spans) out.set(cur.key, nearestGap(near, cur));
  }
  return out;
}

export function dayLanes(view: Drawn, date: string) {
  const { top, bottom } = edges(view, date);
  const clip = (key: string, at: { start: number; end: number }) => ({
    key,
    start: Math.max(at.start, top),
    end: Math.min(at.end, bottom),
  });
  return lanes([
    ...view.meals.map((m) => clip(`m:${mealKey(m)}`, m.at)),
    ...view.items.map((i) => clip(`i:${i.id}`, i)),
  ]);
}
