// The two feeds as one network: its stops, the departures of a date and what is near a point.
import type { BusStop, Coords, DayType } from "../../../src/transit.js";
import type { Feed, Source } from "./feed.js";
import { haversine, walkMinutes } from "./geo.js";

/** Farthest a stop can be and still be walked to from the origin or to the destination. */
export const MAX_WALK_M = 900;
/** Candidate stops kept at each end (the nearest). */
export const MAX_STOPS_PER_END = 14;
/** Longest walk between two stops to change bus. */
export const MAX_TRANSFER_M = 250;
/** Extra minutes kept at every transfer, on top of the walk. */
export const TRANSFER_MARGIN = 5;
/** Options returned. */
export const MAX_OPTIONS = 3;
/** Each transfer counts as this many minutes when ranking (not when reporting times). */
export const TRANSFER_PENALTY = 4;
/** How far ahead of the ready time a journey may end. */
export const HORIZON = 300;

export interface NetStop extends BusStop {
  src: Source;
}

export interface NetPattern {
  src: Source;
  head: string;
  line: string;
  company: string | null;
  seq: Int32Array;
  off: Int32Array;
}

interface Dep {
  p: number;
  d: DayType;
  from: number | null;
  to: number | null;
  t: number[];
}

export interface Network {
  stops: NetStop[];
  patterns: NetPattern[];
  /** CSR: for stop s, entries `[pattern, indexInPattern]` at `atIdx[s]..atIdx[s+1]`. */
  atIdx: Int32Array;
  atList: Int32Array;
  deps: Dep[];
  grid: Map<number, number[]>;
  versions: Record<string, string>;
}

const CELL = 0.005;
const cellKey = (lat: number, lon: number) =>
  Math.floor(lat / CELL) * 100_000 + Math.floor(lon / CELL);

type Parts = Pick<Network, "stops" | "patterns" | "deps">;

/** Appends one feed, shifting its stop and pattern indexes past the ones already there. */
function addFeed({ stops, patterns, deps }: Parts, feed: Feed): void {
  const stopBase = stops.length;
  for (const s of feed.stops) stops.push({ ...s, src: feed.source });
  const patBase = patterns.length;
  for (const p of feed.patterns) {
    const route = feed.routes[p.route];
    patterns.push({
      src: feed.source,
      line: route?.line ?? "?",
      head: route?.head ?? "",
      company: route?.company ?? null,
      seq: Int32Array.from(p.seq, (i) => i + stopBase),
      off: Int32Array.from(p.off),
    });
  }
  for (const d of feed.deps) deps.push({ ...d, p: d.p + patBase });
}

/** The CSR index of the patterns that pass through each stop. */
function patternsByStop(nStops: number, patterns: NetPattern[]) {
  const count = new Int32Array(nStops + 1);
  for (const p of patterns) for (const s of p.seq) count[s + 1] = (count[s + 1] ?? 0) + 1;
  for (let i = 1; i < count.length; i++) count[i] = (count[i] ?? 0) + (count[i - 1] ?? 0);
  const fill = count.slice();
  const atList = new Int32Array((count[nStops] ?? 0) * 2);
  patterns.forEach((p, pi) => {
    p.seq.forEach((s, i) => {
      const at = (fill[s] ?? 0) * 2;
      fill[s] = (fill[s] ?? 0) + 1;
      atList[at] = pi;
      atList[at + 1] = i;
    });
  });
  return { atIdx: count, atList };
}

/** Stops by the cell of the map they are in. */
function gridOf(stops: NetStop[]): Map<number, number[]> {
  const grid = new Map<number, number[]>();
  stops.forEach((s, i) => {
    const k = cellKey(s.lat, s.lon);
    const cell = grid.get(k);
    if (cell) cell.push(i);
    else grid.set(k, [i]);
  });
  return grid;
}

/** Joins feeds (each keeps its own stops: the sources' ids are unrelated). */
export function buildNetwork(feeds: Feed[]): Network {
  const parts: Parts = { stops: [], patterns: [], deps: [] };
  const versions: Record<string, string> = {};
  for (const feed of feeds) {
    versions[feed.source] = feed.version;
    addFeed(parts, feed);
  }
  return {
    ...parts,
    ...patternsByStop(parts.stops.length, parts.patterns),
    grid: gridOf(parts.stops),
    versions,
  };
}

const yyyymmdd = (date: string) => Number(date.replaceAll("-", ""));

/** Departures per pattern for one date, in that date's clock (sorted). */
export interface Schedule {
  deps: Int32Array[];
}

const within = (d: Dep, on: number) =>
  (d.from == null || d.from <= on) && (d.to == null || d.to >= on);

/**
 * Yesterday's trips still running after midnight: they leave late, or reach their last
 * stop after it. A negative departure still works: stop passes add the offset.
 */
function addOvernight(list: number[], d: Dep, last: number): void {
  for (const t of d.t) if (t + last >= 1440) list.push(t - 1440);
}

/**
 * The departures that run on `date`: that day's own (service clock as is) and the day
 * before's that run past midnight (1440 earlier). `today` and `yesterday` are the
 * day types the schedules are read for.
 */
export function scheduleFor(
  net: Network,
  date: string,
  today: DayType,
  yesterday: DayType,
  previousDate: string,
): Schedule {
  const day = yyyymmdd(date);
  const before = yyyymmdd(previousDate);
  const lists: number[][] = net.patterns.map(() => []);
  for (const d of net.deps) {
    const list = lists[d.p];
    if (!list) continue;
    if (d.d === today && within(d, day)) for (const t of d.t) list.push(t);
    if (d.d === yesterday && within(d, before))
      addOvernight(list, d, net.patterns[d.p]?.off.at(-1) ?? 0);
  }
  return { deps: lists.map((l) => Int32Array.from(l.sort((a, b) => a - b))) };
}

/** Index of the first value ≥ x in a sorted array, or its length. */
export function lowerBound(a: Int32Array, x: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((a[mid] as number) < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export interface Endpoint {
  stop: number;
  minutes: number;
  meters: number;
  /** True when `minutes` came from a walking route, not the estimate. */
  routed: boolean;
}

/** The stops nearest to a point within `MAX_WALK_M`, nearest first. */
export function stopsNear(
  net: Network,
  at: Coords,
  maxM = MAX_WALK_M,
  limit = MAX_STOPS_PER_END,
): Endpoint[] {
  const dLat = Math.ceil(maxM / 111_000 / CELL);
  const dLon = Math.ceil(maxM / 91_000 / CELL);
  const found: Endpoint[] = [];
  const baseLat = Math.floor(at.lat / CELL);
  const baseLon = Math.floor(at.lon / CELL);
  for (let i = -dLat; i <= dLat; i++) {
    for (let j = -dLon; j <= dLon; j++) {
      for (const s of net.grid.get((baseLat + i) * 100_000 + baseLon + j) ?? []) {
        const stop = net.stops[s] as NetStop;
        const meters = haversine(at, stop);
        if (meters <= maxM)
          found.push({ stop: s, meters, minutes: walkMinutes(meters), routed: false });
      }
    }
  }
  return found.sort((a, b) => a.meters - b.meters).slice(0, limit);
}
