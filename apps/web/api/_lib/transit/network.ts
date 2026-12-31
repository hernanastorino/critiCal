// The two feeds as one searchable network, and the search itself: the earliest way to
// get between two points by bus with at most one transfer (SPEC §15, decided: direct or
// one transfer, stops within 900 m on foot, 5 min margin per transfer, 3 options).
import type { BusLeg, BusStop, Coords, Leg, TransitOption } from "../../../src/transit.js";
import { walkMinutes } from "./geo.js";
import {
  type Endpoint,
  HORIZON,
  lowerBound,
  MAX_OPTIONS,
  MAX_TRANSFER_M,
  type NetPattern,
  type NetStop,
  type Network,
  type Schedule,
  stopsNear,
  TRANSFER_MARGIN,
  TRANSFER_PENALTY,
} from "./net.js";

export {
  buildNetwork,
  type Endpoint,
  MAX_OPTIONS,
  MAX_STOPS_PER_END,
  MAX_TRANSFER_M,
  MAX_WALK_M,
  type Network,
  type Schedule,
  scheduleFor,
  stopsNear,
  TRANSFER_MARGIN,
} from "./net.js";

/** One bus ride of a journey: pattern `p` from index `i` to `j`, on the trip leaving at `dep`. */
interface Ride {
  p: number;
  i: number;
  j: number;
  dep: number;
}

interface Candidate {
  arrive: number;
  leave: number;
  /** The lines taken, in order (journeys with the same lines are the same option). */
  chain: string;
  inn: Endpoint;
  out: Endpoint;
  rides: Ride[];
  /** Walk between rides `n` and `n + 1`. */
  changes: { walk: number; meters: number }[];
}

export interface SearchInput {
  /** Only the earliest arrival matters (the bisection): prunes harder. */
  earliestOnly?: boolean;
  origin: Endpoint[];
  dest: Endpoint[];
  schedule: Schedule;
  /** Earliest minute (of the date's clock) the traveler can set off. */
  ready: number;
  /** Most transfers allowed: 0, 1 or 2 (one search round per bus taken). */
  maxTransfers: number;
}

interface Search {
  best: Candidate[];
  /** Earliest arrival among all journeys, or Infinity. */
  earliest: number;
}

/** First departure of pattern `p` that reaches index `i` at or after `at`, or null. */
function nextDep(net: Network, sched: Schedule, p: number, i: number, at: number): number | null {
  const deps = sched.deps[p] as Int32Array;
  const off = (net.patterns[p] as NetPattern).off[i] as number;
  const k = lowerBound(deps, at - off);
  return k < deps.length ? (deps[k] as number) : null;
}

/** Stops within walking distance of each stop, kept for as long as the network lives. */
const nearCache = new WeakMap<Network, Map<number, { stop: number; meters: number }[]>>();
/** Journeys arriving this much later than the earliest are not worth listing. */
const SLACK = 45;
const INF = 1 << 30;

/** How a stop is walked to: from stop `stop` (-1 is the origin). */
interface Walk {
  stop: number;
  walk: number;
  meters: number;
}

/** Where the next bus can be boarded: when, at each stop, and where from. */
interface Boarding {
  readyAt: Int32Array;
  from: Walk[];
  marked: number[];
}

const noBoarding = (nStops: number): Boarding => ({
  readyAt: new Int32Array(nStops).fill(INF),
  from: [],
  marked: [],
});

/** Keeps the earliest way of being ready to board at `stop`. */
function offer(b: Boarding, stop: number, t: number, via: Walk): void {
  if (t >= (b.readyAt[stop] as number)) return;
  if (b.readyAt[stop] === INF) b.marked.push(stop);
  b.readyAt[stop] = t;
  b.from[stop] = via;
}

/** Boarding at the stops walked to from the origin. */
function originBoarding(nStops: number, origin: Endpoint[], ready: number): Boarding {
  const b = noBoarding(nStops);
  for (const o of origin)
    offer(b, o.stop, ready + o.minutes, { stop: -1, walk: o.minutes, meters: o.meters });
  return b;
}

/** The stops within a transfer's walk of a stop (itself included). */
function nearby(net: Network): (s: number) => { stop: number; meters: number }[] {
  let near = nearCache.get(net);
  if (!near) {
    near = new Map();
    nearCache.set(net, near);
  }
  const cache = near;
  return (s) => {
    let list = cache.get(s);
    if (!list) {
      const here = net.stops[s] as NetStop;
      list = stopsNear(net, here, MAX_TRANSFER_M, 8).map((e) => ({
        stop: e.stop,
        meters: e.meters,
      }));
      if (!list.some((n) => n.stop === s)) list.push({ stop: s, meters: 0 });
      cache.set(s, list);
    }
    return list;
  };
}

/** Patterns to scan: each from the earliest of the marked stops it serves. */
function patternsFrom(net: Network, marked: number[]): Map<number, number> {
  const scan = new Map<number, number>();
  for (const s of marked) {
    for (let e = net.atIdx[s] as number; e < (net.atIdx[s + 1] as number); e++) {
      const p = net.atList[e * 2] as number;
      const i = net.atList[e * 2 + 1] as number;
      const seen = scan.get(p);
      if (seen === undefined || i < seen) scan.set(p, i);
    }
  }
  return scan;
}

/** What one round of the search reads and fills. */
interface Round {
  net: Network;
  schedule: Schedule;
  limit: number;
  cutoff: number;
  readyAt: Int32Array;
  /** Earliest arrival at each stop over all rounds. */
  best: Int32Array;
  /** Arrival at each stop by this round's ride. */
  here: Int32Array;
  rides: (Ride | undefined)[];
  reached: number[];
}

/** Records getting off at `s` when it improves on every earlier arrival. */
function alight(round: Round, s: number, a: number, ride: Ride): void {
  if (a >= (round.best[s] as number)) return;
  round.best[s] = a;
  if (round.here[s] === INF) round.reached.push(s);
  round.here[s] = a;
  round.rides[s] = ride;
}

/** Rides pattern `p` from index `i0`, changing to an earlier trip when one can be caught. */
function scanPattern(round: Round, p: number, i0: number): void {
  const { net, schedule, limit, cutoff, readyAt } = round;
  const pat = net.patterns[p] as NetPattern;
  let dep = -1;
  let boarded = 0;
  for (let j = i0; j < pat.seq.length; j++) {
    const s = pat.seq[j] as number;
    if (dep >= 0) {
      const a = dep + (pat.off[j] as number);
      if (a > limit || a >= cutoff) break;
      alight(round, s, a, { p, i: boarded, j, dep });
    }
    const r = readyAt[s] as number;
    if (r >= INF) continue;
    const d = nextDep(net, schedule, p, j, r);
    if (d != null && (dep < 0 || d < dep)) {
      dep = d;
      boarded = j;
    }
  }
}

/** Walk to stops where the next bus can be boarded, with the transfer margin. */
function transfers(nearOf: ReturnType<typeof nearby>, round: Round, nStops: number): Boarding {
  const next = noBoarding(nStops);
  for (const s of round.reached) {
    for (const n of nearOf(s)) {
      const walk = n.meters === 0 ? 0 : walkMinutes(n.meters);
      const t = (round.here[s] as number) + walk + TRANSFER_MARGIN;
      offer(next, n.stop, t, { stop: s, walk, meters: n.meters });
    }
  }
  return next;
}

/** The stops of this round that are at the destination, with their total arrival. */
function arrivals(round: Round, destAt: Map<number, Endpoint>) {
  return round.reached.flatMap((stop) => {
    const d = destAt.get(stop);
    return d ? [{ stop, total: (round.here[stop] as number) + d.minutes }] : [];
  });
}

/** Per round: the ride that reached each stop, and where each boarding came from. */
interface History {
  rideOf: (Ride | undefined)[][];
  boardFrom: Walk[][];
}

/** The rides and walks of the journey that gets off at `stop` in `round`, back to the origin. */
function journeyBack(
  net: Network,
  history: History,
  origin: Endpoint[],
  round: number,
  stop: number,
) {
  const rides: Ride[] = [];
  const changes: { walk: number; meters: number }[] = [];
  let s = stop;
  let inn: Endpoint | undefined;
  for (let k = round; k >= 0; k--) {
    const ride = (history.rideOf[k] as (Ride | undefined)[])[s] as Ride;
    rides.unshift(ride);
    const boarded = (net.patterns[ride.p] as NetPattern).seq[ride.i] as number;
    const via = (history.boardFrom[k] as Walk[])[boarded];
    if (!via) break;
    if (via.stop < 0) inn = origin.find((o) => o.stop === boarded);
    else {
      changes.unshift({ walk: via.walk, meters: via.meters });
      s = via.stop;
    }
  }
  return { rides, changes, inn };
}

/** The journey as a candidate option, or null when it is not one worth listing. */
function candidateOf(
  net: Network,
  journey: ReturnType<typeof journeyBack>,
  out: Endpoint,
  limit: number,
): Candidate | null {
  const { rides, changes, inn } = journey;
  const patternOf = (r: Ride) => net.patterns[r.p] as NetPattern;
  const last = rides[rides.length - 1] as Ride;
  const arrive = last.dep + (patternOf(last).off[last.j] as number) + out.minutes;
  const firstRide = rides[0] as Ride;
  const first = patternOf(firstRide);
  if (!inn || arrive > limit) return null;
  // Changing onto the same line again is not a transfer worth making.
  const ls = rides.map((r) => `${patternOf(r).src}${patternOf(r).line}`);
  if (ls.some((l, i) => i > 0 && l === ls[i - 1])) return null;
  return {
    arrive,
    leave: firstRide.dep + (first.off[firstRide.i] as number) - inn.minutes,
    chain: ls.join(">"),
    inn,
    out,
    rides,
    changes,
  };
}

/** Of the journeys with the same lines, the one that arrives first, then leaves latest. */
function keepBest(byChain: Map<string, Candidate>, c: Candidate): void {
  const old = byChain.get(c.chain);
  if (!old || c.arrive < old.arrive || (c.arrive === old.arrive && c.leave > old.leave))
    byChain.set(c.chain, c);
}

/**
 * Earliest arrival by rounds, one per bus taken (RAPTOR): round k holds, for every stop,
 * the earliest a traveler can get off at it on their k-th bus. Allowing one more transfer
 * is one more round, not another nested loop.
 */
export function search(net: Network, input: SearchInput): Search {
  const { origin, dest, schedule, ready, earliestOnly, maxTransfers } = input;
  const nStops = net.stops.length;
  const limit = ready + HORIZON;
  const nearOf = nearby(net);
  const destAt = new Map<number, Endpoint>();
  for (const d of dest) destAt.set(d.stop, d);

  const rounds = maxTransfers + 1;
  const history: History = { rideOf: [], boardFrom: [] };
  let boarding = originBoarding(nStops, origin, ready);

  let bestDest = INF;
  const best = new Int32Array(nStops).fill(INF);
  const found: { round: number; stop: number }[] = [];
  for (let k = 0; k < rounds && boarding.marked.length; k++) {
    history.boardFrom.push(boarding.from);
    const round: Round = {
      net,
      schedule,
      limit,
      cutoff: earliestOnly ? bestDest : bestDest + SLACK,
      readyAt: boarding.readyAt,
      best,
      here: new Int32Array(nStops).fill(INF),
      rides: [],
      reached: [],
    };
    for (const [p, i0] of patternsFrom(net, boarding.marked)) scanPattern(round, p, i0);
    history.rideOf.push(round.rides);
    for (const { stop, total } of arrivals(round, destAt)) {
      bestDest = Math.min(bestDest, total);
      found.push({ round: k, stop });
    }
    boarding = k + 1 < rounds ? transfers(nearOf, round, nStops) : noBoarding(nStops);
  }

  // Rebuild each journey that ends at a destination stop, back through the rounds.
  const bestByChain = new Map<string, Candidate>();
  let earliest = Number.POSITIVE_INFINITY;
  for (const { round, stop } of found) {
    const journey = journeyBack(net, history, origin, round, stop);
    const c = candidateOf(net, journey, destAt.get(stop) as Endpoint, limit);
    if (!c) continue;
    earliest = Math.min(earliest, c.arrive);
    keepBest(bestByChain, c);
  }
  const list = [...bestByChain.values()].sort((x, y) => score(x) - score(y) || y.leave - x.leave);
  return { best: list, earliest };
}

const score = (c: Candidate) => c.arrive + (c.rides.length - 1) * TRANSFER_PENALTY;

function stopOf(net: Network, i: number): BusStop {
  const s = net.stops[i] as NetStop;
  return { id: `${s.src}:${s.id}`, name: s.name, lat: s.lat, lon: s.lon };
}

/** A found journey as the legs the app shows. */
export function toOption(net: Network, c: Candidate): TransitOption {
  const legs: Leg[] = [];
  const ride = (r: Ride, wait: number): BusLeg => {
    const pat = net.patterns[r.p] as NetPattern;
    return {
      kind: "bus",
      line: pat.line,
      headsign: pat.head,
      company: pat.company,
      source: pat.src,
      board: stopOf(net, pat.seq[r.i] as number),
      alight: stopOf(net, pat.seq[r.j] as number),
      boardMin: r.dep + (pat.off[r.i] as number),
      alightMin: r.dep + (pat.off[r.j] as number),
      stops: r.j - r.i,
      waitMinutes: wait,
      theoretical: true,
    };
  };
  let previous: BusLeg | undefined;
  c.rides.forEach((r, n) => {
    const change = c.changes[n - 1];
    const leg = ride(r, 0);
    if (previous && change) {
      // Waiting is what is left of the gap once the walk is taken out.
      leg.waitMinutes = leg.boardMin - previous.alightMin - change.walk;
      if (change.walk > 0)
        legs.push({
          kind: "walk",
          minutes: change.walk,
          meters: Math.round(change.meters),
          source: "estimate",
          from: previous.alight,
          to: leg.board,
        });
    } else {
      legs.push({
        kind: "walk",
        minutes: c.inn.minutes,
        meters: Math.round(c.inn.meters),
        source: c.inn.routed ? "route" : "estimate",
        to: leg.board,
      });
    }
    legs.push(leg);
    previous = leg;
  });
  legs.push({
    kind: "walk",
    minutes: c.out.minutes,
    meters: Math.round(c.out.meters),
    source: c.out.routed ? "route" : "estimate",
    from: previous?.alight,
  });
  const buses = legs.filter((l): l is BusLeg => l.kind === "bus");
  const walk = legs.reduce((n, l) => n + (l.kind === "walk" ? l.minutes : 0), 0);
  const ridden = buses.reduce((n, l) => n + (l.alightMin - l.boardMin), 0);
  const wait = buses.reduce((n, l) => n + l.waitMinutes, 0);
  return {
    leaveMin: c.leave,
    arriveMin: c.arrive,
    totalMinutes: c.arrive - c.leave,
    walkMinutes: walk,
    waitMinutes: wait,
    rideMinutes: ridden,
    transfers: buses.length - 1,
    legs,
    theoretical: buses.some((l) => l.theoretical),
  };
}

export interface PlanInput {
  from: Coords;
  to: Coords;
  mode: "arrive" | "depart";
  /** Minutes of the date's clock: the arrival deadline or the departure time. */
  at: number;
  schedule: Schedule;
  /** Most transfers (0–2). Default 1. */
  maxTransfers?: number;
  /** Walking times from the routing service, by stop index, replacing the estimate. */
  routedIn?: Map<number, number>;
  routedOut?: Map<number, number>;
}

/** Candidate stops at both ends (so the caller can ask for their real walking times). */
export function endpoints(net: Network, from: Coords, to: Coords) {
  return { origin: stopsNear(net, from), dest: stopsNear(net, to) };
}

const withRouted = (list: Endpoint[], routed?: Map<number, number>): Endpoint[] =>
  routed
    ? list.map((e) => {
        const minutes = routed.get(e.stop);
        return minutes == null
          ? e
          : { ...e, minutes: Math.max(1, Math.ceil(minutes)), routed: true };
      })
    : list;

/** The best options between two points allowing `maxTransfers` (default 1), or none. */
export function plan(
  net: Network,
  input: PlanInput,
  ends = endpoints(net, input.from, input.to),
): TransitOption[] {
  const origin = withRouted(ends.origin, input.routedIn);
  const dest = withRouted(ends.dest, input.routedOut);
  if (!origin.length || !dest.length) return [];
  const maxTransfers = Math.min(2, Math.max(0, input.maxTransfers ?? 1));
  const run = (ready: number, earliestOnly = false) =>
    search(net, { origin, dest, schedule: input.schedule, ready, earliestOnly, maxTransfers });
  let found: Candidate[];
  if (input.mode === "depart") {
    found = run(input.at).best;
  } else {
    // The earliest arrival never gets better by leaving later, so the latest ready time
    // that still arrives in time can be found by bisection.
    let lo = input.at - HORIZON;
    let hi = input.at;
    if (run(lo, true).earliest > input.at) return [];
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (run(mid, true).earliest <= input.at) lo = mid;
      else hi = mid - 1;
    }
    found = run(lo).best.filter((c) => c.arrive <= input.at);
  }
  return found.slice(0, MAX_OPTIONS).map((c) => toOption(net, c));
}

export interface AutoPlan {
  options: TransitOption[];
  /** Transfers the options were searched with. */
  maxTransfers: number;
  /** True when nothing was found with the one asked for and a second transfer was allowed. */
  raised: boolean;
}

/**
 * `plan`, raising the limit on its own: with `maxTransfers` omitted it starts at 1 and,
 * if no bus gets there, tries again with 2 (the far-off university). An explicit limit is
 * kept as asked.
 */
export function planAuto(
  net: Network,
  input: PlanInput,
  ends = endpoints(net, input.from, input.to),
): AutoPlan {
  const explicit = input.maxTransfers;
  const first = Math.min(2, Math.max(0, explicit ?? 1));
  const options = plan(net, { ...input, maxTransfers: first }, ends);
  if (options.length || explicit !== undefined || first >= 2)
    return { options, maxTransfers: first, raised: false };
  const retry = plan(net, { ...input, maxTransfers: 2 }, ends);
  // `raised` says the options needed the second change, so only when there are any.
  return { options: retry, maxTransfers: 2, raised: retry.length > 0 };
}
