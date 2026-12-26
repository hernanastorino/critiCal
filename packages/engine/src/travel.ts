import { type CalendarEvent, type Interval, MINUTE } from "./types.js";

export interface TravelOptions {
  home: string;
  /** Maps an event location to a known place id, or undefined if unknown. */
  resolvePlace: (location: string) => string | undefined;
  /** Driving minutes between two places, or undefined if unknown. */
  travelMinutes: (from: string, to: string) => number | undefined;
  /**
   * Door-to-door minutes of a trip between home and this event by another means (the bus,
   * with its wait), when known: `there` is home → event, `back` event → home. It replaces
   * the driving minutes of that leg; without a figure for `back` the way back is taken to
   * be as long as the way there. Never called inside the engine for the network: the app
   * hands it the saved figure.
   */
  tripMinutes?: (event: CalendarEvent, leg: "there" | "back") => number | undefined;
  marginMinutes: number;
  /** A gap longer than this sends you home between events. */
  returnHomeAfterMinutes: number;
}

export interface TravelResult {
  busy: Interval[];
  /** Events whose location could not be resolved. */
  unresolved: string[];
}

interface Stop {
  event: CalendarEvent;
  /** Its place, if it is a known one. */
  place: string | undefined;
}

/**
 * The located events that decide the trips, in order. One that ends inside an earlier one
 * changes no trip: you leave when the longest ends.
 */
function stopsOf(events: readonly CalendarEvent[], opts: TravelOptions, unresolved: string[]) {
  const located = events
    .flatMap((event) =>
      event.busy && !event.allDay && event.location ? [{ event, location: event.location }] : [],
    )
    .sort((a, b) => a.event.start - b.event.start);
  const stops: Stop[] = [];
  let outUntil = Number.NEGATIVE_INFINITY;
  for (const { event, location } of located) {
    const place = opts.resolvePlace(location);
    if (!place) unresolved.push(event.id);
    else if (event.end < outUntil) continue;
    else outUntil = event.end;
    stops.push({ event, place });
  }
  return stops;
}

/** The place of a neighbouring event close enough in time to go straight from one to the other. */
const near = (stop: Stop | undefined, gap: number, opts: TravelOptions): string | undefined =>
  gap <= opts.returnHomeAfterMinutes * MINUTE ? stop?.place : undefined;

/** The trip to an event, if there is one. */
function tripThere(
  event: CalendarEvent,
  place: string,
  prev: Stop | undefined,
  opts: TravelOptions,
) {
  const prevEnd = prev?.event.end ?? Number.NEGATIVE_INFINITY;
  const from = near(prev, event.start - prevEnd, opts);
  const origin = from ?? opts.home;
  // An event that starts before the previous one ends leaves no time to go from one to
  // the other: no trip is reserved inside the class (the event's card warns of the clash).
  if (origin === place || (from && event.start < prevEnd)) return [];
  // Only a trip from home has a figure of its own: from another place it is unknown.
  const own = origin === opts.home ? opts.tripMinutes?.(event, "there") : undefined;
  const minutes = own ?? opts.travelMinutes(origin, place);
  // A known 0 min is no trip at all: the margin is for getting somewhere, not for staying.
  if (minutes === 0) return [];
  const before = (minutes ?? 0) + opts.marginMinutes;
  return [{ start: event.start - before * MINUTE, end: event.start }];
}

/** The way back home after an event, unless it goes straight on to the next. */
function tripBack(
  event: CalendarEvent,
  place: string,
  next: Stop | undefined,
  opts: TravelOptions,
) {
  const nextStart = next?.event.start ?? Number.POSITIVE_INFINITY;
  if (place === opts.home || near(next, nextStart - event.end, opts)) return [];
  // Without a figure of its own the way back is as long as the way there.
  const back =
    opts.tripMinutes?.(event, "back") ??
    opts.tripMinutes?.(event, "there") ??
    opts.travelMinutes(place, opts.home) ??
    0;
  return [{ start: event.end, end: event.end + back * MINUTE }];
}

/**
 * Time blocked by driving to and from located events. The origin of each trip is
 * the previous event's place when it ended recently, otherwise home.
 */
export function travelBuffers(events: readonly CalendarEvent[], opts: TravelOptions): TravelResult {
  const unresolved: string[] = [];
  const stops = stopsOf(events, opts, unresolved);
  const busy: Interval[] = stops.flatMap(({ event, place }, i) =>
    place
      ? [
          ...tripThere(event, place, stops[i - 1], opts),
          ...tripBack(event, place, stops[i + 1], opts),
        ]
      : [],
  );
  return { busy, unresolved };
}
