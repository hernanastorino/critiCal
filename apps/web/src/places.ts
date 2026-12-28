// Saved places and driving times → the engine's travel options. Pure.
import { normalize } from "./calendars.js";
import type { CalendarEvent, TravelOptions } from "./engine.js";
import { ALIASES_FIELD_MAX, ALIASES_MAX, BACKUP_TEXT_MAX, stripInvisible } from "./limits.js";
import type { AppData, AppEvent, Place, Spot } from "./model.js";
import { metres, SAME_PLACE_METRES, sameAddress } from "./sameAddress.js";

/** Where a calendar keeps an event's map pin. */
interface Pin {
  lat: number;
  lon: number;
}

/** Origin is the previous event's place if it ended less than this ago, else home. */
const STAY_OUT_MINUTES = 120;
const DAY = 86_400_000;

/** What an event says of where it is, as long as an alias may be. */
export const asAlias = (text: string) => text.slice(0, BACKUP_TEXT_MAX);

/** Whether the place can take `text` as one more alias: the database holds so many, and so long. */
export function aliasRoom(p: Place, text: string): boolean {
  const alias = asAlias(text);
  if (p.aliases.includes(alias)) return true;
  // Joined as its field shows them, so that the form can always save what was learned.
  const all = [...p.aliases, alias];
  return all.length <= ALIASES_MAX && all.join(", ").length <= ALIASES_FIELD_MAX;
}

export const noAliasRoom = (p: Place) =>
  `«${p.name}» ya tiene todos los alias que entran: borrá alguno en Ajustes → Lugares y traslados`;

const words = (p: Place) =>
  [p.name, ...p.aliases]
    .map(normalize)
    .filter((w) => w.length > 1)
    .sort((a, b) => b.length - a.length);

/** Whether a place word names the normalized text: whole, or (`loose`) among other words. */
function mentions(norm: string, w: string, loose: boolean): boolean {
  if (!loose) return norm === w;
  const t = ` ${norm} `;
  return t.includes(` ${w} `) && !t.includes(` ${w} de `) && !t.includes(` ${w} del `);
}

/**
 * The saved place a text names. A location counts only when it is the place's name or an
 * alias as a whole (or its address): «Casa de la abuela Marta» is another place than «Casa».
 * A title (`loose`) may mention the place among other words, but «Casa de …» is not «Casa».
 */
export function placeFor(
  places: readonly Place[],
  text: string | undefined,
  loose = false,
): Place | undefined {
  if (!text) return undefined;
  // A place's address counts only as the whole text: «Centro» inside «Gym Centro» does not.
  const whole = places.find((p) => p.address && spotKey(p.address) === spotKey(text));
  if (whole) return whole;
  // An address longer than an alias was learned cut.
  const named = namedIn(places, normalize(loose ? text : asAlias(text)), loose);
  if (named !== undefined || loose) return named;
  // The same address written another way: «Bvar. Artigas 1234» is «Bulevar General Artigas
  // 1234, 11300 Montevideo, Uruguay». Only for a location, never inside a title.
  return places.find((p) => [p.address, ...p.aliases].some((a) => sameAddress(a, text)));
}

/** The place whose longest name or alias word the normalized text says. */
function namedIn(places: readonly Place[], norm: string, loose: boolean): Place | undefined {
  let best: { place: Place; length: number } | undefined;
  for (const place of places) {
    for (const w of words(place)) {
      if (mentions(norm, w, loose) && (!best || w.length > best.length))
        best = { place, length: w.length };
    }
  }
  return best?.place;
}

/** The saved place whose coordinates are where a map pin is (the nearest, if several). */
function placeNear(places: readonly Place[], pin: Pin | undefined): Place | undefined {
  if (!pin) return undefined;
  let best: { place: Place; m: number } | undefined;
  for (const p of places) {
    if (p.lat === undefined || p.lon === undefined) continue;
    const m = metres(pin, { lat: p.lat, lon: p.lon });
    if (m <= SAME_PLACE_METRES && (!best || m < best.m)) best = { place: p, m };
  }
  return best?.place;
}

/**
 * The saved place an event names: its location (as written, or the map pin its calendar
 * keeps for it), else, without a location, what its title says. No «no trip» check.
 */
function placeAt(
  places: readonly Place[],
  e: { location?: string; title: string; pin?: Pin },
): Place | undefined {
  const location = addressOf(e);
  if (location) return placeFor(places, location) ?? placeNear(places, e.pin);
  return placeFor(places, e.title, true);
}

export const home = (data: AppData) => data.places?.find((p) => p.isHome);

/** Minutes from one place to another: manual first, then computed, else unknown. */
export function minutesBetween(data: AppData, from: string, to: string): number | undefined {
  const times = (data.travelTimes ?? []).filter((t) => t.from === from && t.to === to);
  return (times.find((t) => t.manual) ?? times[0])?.minutes;
}

const EARTH_KM = 6371;
/** Straight-line km → minutes by car: a winding road at city speed. */
const MINUTES_PER_KM = 2.8;

/** Minutes by car from the straight line between two places' coordinates, if both have them. */
export function estimatedMinutes(data: AppData, from: string, to: string): number | undefined {
  const places = data.places ?? [];
  const a = places.find((p) => p.id === from);
  const b = places.find((p) => p.id === to);
  if (a?.lat == null || a.lon == null || b?.lat == null || b.lon == null) return undefined;
  const rad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  const km = 2 * EARTH_KM * Math.asin(Math.sqrt(h));
  return Math.max(5, Math.round(km * MINUTES_PER_KM));
}

/**
 * What the plan reserves for a trip between two places: its minutes (manual first, then
 * computed), else the way back's, else an estimate from the coordinates. Never 0 by
 * default: a pair with nothing known has no figure (undefined).
 */
export const drivingMinutes = (data: AppData, from: string, to: string): number | undefined =>
  minutesBetween(data, from, to) ??
  minutesBetween(data, to, from) ??
  estimatedMinutes(data, from, to);

const skipped = (data: AppData, text: string | undefined) =>
  !!text && (data.noTravel ?? []).includes(normalize(text));

/**
 * How an event's text is told apart from others: normalized, or (for addresses with no
 * Latin letters or digits, which normalize away) its lower-cased self. Never empty.
 */
export const spotKey = (text: string) => {
  // Emojis tell «🏠🎉 de 👵» from «💼 de 🏢»: keep them when the text has any.
  if (/\p{Extended_Pictographic}/u.test(text)) {
    const kept = text
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9 \p{Extended_Pictographic}]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (kept) return kept;
  }
  return normalize(text) || text.trim().toLowerCase();
};

const legacyKey = (text: string) => normalize(text) || text.trim().toLowerCase();

/**
 * Spots and kept travel saved before emojis counted in `spotKey` are re-keyed from
 * their text; if two collide, the manual one stays. Same data back when nothing changes.
 */
export function rekeySpots(data: AppData): AppData {
  const spots = data.spots ?? [];
  const byKey = rekeyedByKey(spots);
  const eventTravel = rekeyedTravel(data);
  const changed =
    eventTravel !== data.eventTravel ||
    byKey.size !== spots.length ||
    spots.some((s) => spotKey(s.text) !== s.key);
  const rekeyed = changed ? { ...data, spots: [...byKey.values()], eventTravel } : data;
  return dropClaimedSpots(rekeyed);
}

/** The spots by their current key; of two that collide, the manual one stays. */
function rekeyedByKey(spots: readonly Spot[]): Map<string, Spot> {
  const byKey = new Map<string, Spot>();
  for (const s of spots) {
    const key = spotKey(s.text);
    const next = key === s.key ? s : { ...s, key };
    const old = byKey.get(key);
    if (!old || (next.manual && !old.manual)) byKey.set(key, next);
  }
  return byKey;
}

/** Kept travel with the legacy keys replaced; the same object when none was. */
function rekeyedTravel(data: AppData): AppData["eventTravel"] {
  let eventTravel = data.eventTravel;
  if (!eventTravel) return eventTravel;
  for (const e of data.events) {
    const kept: { key: string; minutes: number } | undefined = eventTravel[e.id];
    const key = eventSpotKey(e);
    if (
      kept &&
      kept.key !== key &&
      kept.key === legacyKey(e.location?.trim() ? e.location : e.title)
    ) {
      eventTravel = { ...eventTravel, [e.id]: { ...kept, key } };
    }
  }
  return eventTravel;
}

/**
 * Event addresses a saved place now names (written another way, or at its pin): the
 * place's own times rule them, so they leave «Direcciones de eventos» and the Bandeja
 * by themselves. Same data back when there are none.
 */
function dropClaimedSpots(data: AppData): AppData {
  const spots = data.spots ?? [];
  const places = data.places ?? [];
  if (spots.length === 0 || places.length === 0) return data;
  const pinned = new Set(
    data.events.flatMap((e) =>
      addressOf(e) && e.pin && !placeFor(places, addressOf(e)) && placeNear(places, e.pin)
        ? [eventSpotKey(e)]
        : [],
    ),
  );
  const kept = spots.filter((s) => !pinned.has(s.key) && !placeFor(places, s.text));
  return kept.length === spots.length ? data : { ...data, spots: kept };
}

/** A name or alias with no case, spaces or invisible characters, to tell if two are the same. */
const aliasKey = (text: string) => spotKey(stripInvisible(text)).replace(/\s/g, "");

/** Whether two names are the same for the app (case, spaces and invisible characters aside). */
export const sameName = (a: string, b: string) => !!aliasKey(a) && aliasKey(a) === aliasKey(b);

/**
 * The saved place (other than `exceptId`) that already goes by `name`: the one called that
 * (ignoring case and accents), else one with it among its aliases.
 */
export function placeNamed(places: readonly Place[], name: string, exceptId?: string) {
  const key = spotKey(name);
  if (!key) return undefined;
  const others = places.filter((p) => p.id !== exceptId);
  return (
    others.find((p) => spotKey(p.name) === key) ??
    others.find((p) => p.aliases.some((a) => sameName(a, name)))
  );
}

export const nameTaken = (places: readonly Place[], name: string, exceptId?: string) =>
  placeNamed(places, name, exceptId) !== undefined;

/** The first of the comma-separated `aliases` that another place already has as name or alias. */
export const aliasTaken = (places: readonly Place[], aliases: string, exceptId?: string) =>
  aliases
    .split(",")
    .map((a) => a.trim())
    .find((a) => {
      const key = aliasKey(a);
      return (
        !!key &&
        places.some(
          (p) => p.id !== exceptId && [p.name, ...p.aliases].some((w) => aliasKey(w) === key),
        )
      );
    });

/** The one-off address an event's text refers to, if the app already has it. */
export const spotFor = (data: AppData, text: string | undefined): Spot | undefined =>
  text?.trim() ? (data.spots ?? []).find((s) => s.key === spotKey(text)) : undefined;

/** What the server answers for one event address. */
export interface SpotResult {
  text: string;
  /** Found as written; null when not found or not reachable. */
  minutes: number | null;
  /** Not found as written: minutes to a guess of where it is, only to offer. */
  suggested?: number;
  /** The search that found that guess. */
  basis?: string;
}

/** Whole minutes within a day, like every other travel time. */
export const wholeMinutes = (m: number) => Math.min(1440, Math.max(0, Math.round(m)));

/** How long a guess's search may be when kept (what the inbox shows). */
const BASIS_MAX = 120;

/** A spot not found as written, with the server's suggestion if it had one. */
export function failedSpot(key: string, r: SpotResult): Spot {
  const spot: Spot = { key, text: r.text, failed: true, guessed: true };
  const basis = typeof r.basis === "string" ? stripInvisible(r.basis).trim() : "";
  if (typeof r.suggested !== "number" || !Number.isFinite(r.suggested) || !basis) return spot;
  return { ...spot, suggested: wholeMinutes(r.suggested), basis: basis.slice(0, BASIS_MAX) };
}

/** A spot the planner can use: its driving time is known. */
const timed = (data: AppData, text: string | undefined) =>
  spotFor(data, text)?.minutes !== undefined;

const SPOT = "spot:";
/**
 * An event whose own minutes were kept after its address was deleted. The NUL makes it
 * a key no calendar location can be (an event at «event:Hospital» stays an address).
 */
const EVENT = "\u0000event:";

/** What an event's travel is keyed by: its address or, without one, its title. */
export const eventSpotKey = (e: { location?: string; title: string }) =>
  spotKey(addressOf(e) ?? e.title);

/** Ids of the events whose address (or, without one, title) is the spot `key`. */
export const eventsAt = (data: AppData, key: string) =>
  data.events.filter((e) => eventSpotKey(e) === key).map((e) => e.id);

/**
 * Events at the spot `key` that can keep its minutes after «Eliminar lugar»: not ones
 * a saved place already names (those use the place's own times).
 */
export const keepableEvents = (data: AppData, key: string) =>
  data.events
    .filter((e) => eventSpotKey(e) === key && !placeAt(data.places ?? [], e))
    .map((e) => e.id);

/**
 * Minutes kept for this event after «Eliminar lugar», while it still says the same and
 * no saved place has claimed it since; otherwise its new location is asked or timed.
 */
export function keptTravel(
  data: AppData,
  e: { id: string; location?: string; title: string; pin?: Pin },
) {
  const kept = data.eventTravel?.[e.id];
  if (!kept || eventSpotKey(e) !== kept.key) return undefined;
  if (placeAt(data.places ?? [], e)) return undefined;
  return kept.minutes;
}

/** What an event gives as its address; one of blanks is none. */
const addressOf = (e: { location?: string }) => (e.location?.trim() ? e.location : undefined);

/** What an event says where it is: its address, or its title without one. */
export const eventText = (e: { location?: string; title: string }) =>
  addressOf(e)?.trim() ?? e.title;

/**
 * Events as the engine should see them for travel: an event without a location
 * takes the place its title names; events marked "no trip" have none.
 */
export function withPlaces<T extends CalendarEvent & { title: string; pin?: Pin }>(
  data: AppData,
  events: T[],
): T[] {
  const places = data.places ?? [];
  if (!home(data)) return events;
  return events.map((raw) => placedEvent(data, places, raw));
}

/** One event with the place its trip goes to. */
function placedEvent<T extends CalendarEvent & { title: string; pin?: Pin }>(
  data: AppData,
  places: Place[],
  raw: T,
): T {
  // Its address was deleted but its minutes kept: the trip is counted all the same.
  if (keptTravel(data, raw) !== undefined) return { ...raw, location: EVENT + raw.id };
  // An address of blanks is no address, here, in the inbox and in search.
  const e = raw.location && !addressOf(raw) ? { ...raw, location: undefined } : raw;
  // A title answer only counts for events without a location of their own.
  if (skipped(data, e.location || e.title)) return { ...e, location: undefined };
  if (e.location) return atDoor(places, e, raw.pin);
  const place = placeFor(places, e.title, true);
  if (place) return { ...e, location: place.name };
  // Minutes typed for an event without an address are kept under its title.
  return timed(data, e.title) ? { ...e, location: e.title } : e;
}

// Written another way than the place, but at its door: the trip is the place's.
function atDoor<T extends { location?: string }>(places: Place[], e: T, pin: Pin | undefined): T {
  if (placeFor(places, e.location as string)) return e;
  const near = placeNear(places, pin);
  return near ? { ...e, location: near.name } : e;
}

/** Whether the trip to this event is by bus: its own choice, else its saved place's. */
export const goesByBus = (data: AppData, e: AppEvent): boolean => {
  const place = placeOfEvent(data, e);
  const home_ = home(data);
  if (!place || !home_ || place.id === home_.id) return false;
  return (data.tripModes?.[e.id] ?? place.travelMode) === "bus";
};

/**
 * The bus trip's door-to-door minutes the plan reserves for this event (SPEC §15): the
 * figure `/api/transit` gave for the event's current start. Undefined when the trip is by
 * car or no figure was saved yet, and the plan then keeps the driving minutes.
 */
export function busMinutes(
  data: AppData,
  e: AppEvent,
  leg: "there" | "back" = "there",
): number | undefined {
  const saved = data.tripMinutes?.[e.id];
  if (!saved || saved.start !== e.start || !goesByBus(data, e)) return undefined;
  // Without a way home of its own, it is as long as the way there.
  return leg === "back" ? (saved.back ?? saved.minutes) : saved.minutes;
}

/** Upcoming events going by bus that have no usable bus figure: the plan drives for them. */
export const busWithoutMinutes = (data: AppData, events: readonly AppEvent[], now: number) =>
  events.filter(
    (e) =>
      e.busy && !e.allDay && e.end > now && goesByBus(data, e) && busMinutes(data, e) === undefined,
  );

export function travelOptions(data: AppData): TravelOptions | undefined {
  const start = home(data);
  if (!start) return undefined;
  const places = data.places ?? [];
  const byId = new Map(data.events.map((e) => [e.id, e]));
  return {
    tripMinutes: (event, leg) => {
      const own = byId.get(event.id);
      return own && own.start === event.start ? busMinutes(data, own, leg) : undefined;
    },
    home: start.id,
    resolvePlace: (location) =>
      (location.startsWith(EVENT) ? location : undefined) ??
      placeFor(places, location)?.id ??
      (timed(data, location) ? `${SPOT}${spotKey(location)}` : undefined),
    // A spot is only timed from home; trips between it and another place take that long too.
    travelMinutes: (from, to) => {
      const spots = [from, to].filter((id) => id.startsWith(SPOT) || id.startsWith(EVENT));
      if (spots.length === 0) return drivingMinutes(data, from, to);
      return Math.max(
        ...spots.map((id) =>
          id.startsWith(EVENT)
            ? (data.eventTravel?.[id.slice(EVENT.length)]?.minutes ?? 0)
            : ((data.spots ?? []).find((s) => SPOT + s.key === id)?.minutes ?? 0),
        ),
      );
    },
    marginMinutes: data.settings.travelMarginMinutes,
    returnHomeAfterMinutes: STAY_OUT_MINUTES,
  };
}

const busyThisWeek = (e: AppEvent, now: number): boolean =>
  e.busy && !e.allDay && e.end > now && e.start <= now + 7 * DAY;

/** The key to ask about an upcoming event's place, when that place is unknown. */
function unknownPlaceKey(
  data: AppData,
  places: Place[],
  e: AppEvent,
  now: number,
): string | undefined {
  if (!busyThisWeek(e, now)) return undefined;
  if (keptTravel(data, e) !== undefined) return undefined;
  // An address of blanks is no address.
  const location = addressOf(e);
  const text = location?.trim() || e.title;
  if (!text || skipped(data, text)) return undefined;
  if (placeAt(places, e) || timed(data, text)) return undefined;
  return spotKey(text);
}

/**
 * Upcoming busy events (next 7 days) whose place is unknown: a location no saved
 * place matches, or no location and no place in the title. Grouped by what the
 * event says, so a weekly class is asked about once.
 */
export function unlocated(data: AppData, events: readonly AppEvent[], now: number) {
  if (!home(data)) return [];
  const places = data.places ?? [];
  const seen = new Map<string, AppEvent>();
  for (const e of events) {
    const key = unknownPlaceKey(data, places, e, now);
    if (key !== undefined && !seen.has(key)) seen.set(key, e);
  }
  return [...seen.entries()].map(([key, event]) => {
    const spot = spotFor(data, event.location);
    return {
      key,
      text: event.location?.trim() || event.title,
      event,
      /**
       * An address the server has not timed yet: no need to ask while it tries. One that
       * failed before the server made guesses gets one more try, for a suggestion.
       */
      lookup: !!event.location?.trim() && (!spot || (!!spot.failed && !spot.guessed)),
    };
  });
}

/**
 * Event addresses the server timed by itself and the user has not answered yet («Dirección
 * nueva» in the Bandeja): save it as a place, keep its minutes, say it is a saved place, or
 * no trip. One per address, with its first upcoming event in the next 7 days.
 */
export function newSpots(data: AppData, events: readonly AppEvent[], now: number) {
  if (!home(data)) return [];
  const fresh = new Map(
    (data.spots ?? []).filter((s) => s.fresh && s.minutes !== undefined).map((s) => [s.key, s]),
  );
  if (fresh.size === 0) return [];
  const seen = new Map<string, { key: string; text: string; event: AppEvent; spot: Spot }>();
  for (const e of [...events].sort((a, b) => a.start - b.start)) {
    const location = soonAddress(data, e, now);
    const key = location ? spotKey(location) : "";
    const spot = fresh.get(key);
    if (location && spot && !seen.has(key)) seen.set(key, { key, text: location, event: e, spot });
  }
  return [...seen.values()];
}

/** The address of a busy event in the next 7 days that no place, skip or kept minutes cover. */
function soonAddress(data: AppData, e: AppEvent, now: number): string | undefined {
  if (!e.busy || e.allDay === true || e.end <= now || e.start > now + 7 * DAY) return undefined;
  const location = addressOf(e);
  if (!location || skipped(data, location)) return undefined;
  if (placeAt(data.places ?? [], e) !== undefined || keptTravel(data, e) !== undefined)
    return undefined;
  return location;
}

/**
 * Saved places matching what the user types, best first: every word must start a word
 * of the place's name, aliases, address or the titles of events held there ("clara"
 * finds "Casa de Clara" and "Trabajo de Clara"; "futbol" finds the field used for
 * "Fútbol 5"). Name matches go first, then the most used.
 */
export function searchPlaces(data: AppData, query: string, limit = 6): Place[] {
  const terms = normalize(query).split(" ").filter(Boolean);
  if (terms.length === 0) return [];
  const places = data.places ?? [];
  const titles = new Map<string, string[]>();
  for (const e of data.events) {
    const place = placeAt(places, e);
    if (place) titles.set(place.id, [...(titles.get(place.id) ?? []), e.title]);
  }
  const hits = (texts: (string | undefined)[]) => {
    const words = texts.flatMap((t) => (t ? normalize(t).split(" ") : []));
    return terms.every((q) => words.some((w) => w.startsWith(q)));
  };
  return places
    .map((p) => {
      const used = titles.get(p.id) ?? [];
      const rank = hits([p.name])
        ? 0
        : hits([p.name, ...p.aliases, p.address])
          ? 1
          : hits([p.name, ...p.aliases, p.address, ...used])
            ? 2
            : -1;
      return { p, rank, uses: used.length };
    })
    .filter((x) => x.rank >= 0)
    .sort((a, b) => a.rank - b.rank || b.uses - a.uses || a.p.name.localeCompare(b.p.name))
    .slice(0, limit)
    .map((x) => x.p);
}

/** How far ahead trips are looked at when working out which driving times are needed. */
const TRIPS_AHEAD_DAYS = 14;

/** A trip between two saved places, by their ids. */
export interface PlacePair {
  from: string;
  to: string;
}

/** The saved place an event is held at: its address first, else what its title names. */
export function placeOfEvent(data: AppData, e: AppEvent): Place | undefined {
  const places = data.places ?? [];
  const location = addressOf(e);
  if (skipped(data, location ?? e.title)) return undefined;
  return placeAt(places, e);
}

/**
 * The trips the plan really makes in the next two weeks: home to each event's place and
 * back, and straight from one event's place to the next when there is no time to go
 * home in between. Driving times are worked out for these only, never for every
 * combination of saved places.
 */
export function tripPairs(data: AppData, now: number): PlacePair[] {
  const start = home(data);
  if (!start) return [];
  const held = data.events
    .filter((e) => e.busy && !e.allDay && e.end > now && e.start <= now + TRIPS_AHEAD_DAYS * DAY)
    .flatMap((e) => {
      const place = placeOfEvent(data, e);
      return place ? [{ e, place }] : [];
    })
    .sort((a, b) => a.e.start - b.e.start);
  const seen = new Set<string>();
  const pairs: PlacePair[] = [];
  const add = (from: string, to: string) => {
    const key = `${from}>${to}`;
    if (from === to || seen.has(key)) return;
    seen.add(key);
    pairs.push({ from, to });
  };
  held.forEach(({ e, place }, i) => {
    add(start.id, place.id);
    add(place.id, start.id);
    const previous = held[i - 1];
    if (previous && e.start - previous.e.end < STAY_OUT_MINUTES * 60_000)
      add(previous.place.id, place.id);
  });
  return pairs;
}

/**
 * Trips the plan makes that need a look-up: the driving time is not known yet, or an end has
 * an address but no coordinates and the trip is by bus (which needs them even when the
 * minutes were typed by hand).
 */
export function missingPairs(data: AppData, now: number): PlacePair[] {
  const places = new Map((data.places ?? []).map((p) => [p.id, p]));
  const locatable = (id: string) => {
    const p = places.get(id);
    return !!p && ((p.lat != null && p.lon != null) || !!p.address?.trim());
  };
  const unplaced = (id: string) => {
    const p = places.get(id);
    return p?.lat == null || p.lon == null;
  };
  // Only a trip by bus needs coordinates beyond the minutes.
  const byBus = new Set(
    data.events.filter((e) => goesByBus(data, e)).flatMap((e) => placeOfEvent(data, e)?.id ?? []),
  );
  return tripPairs(data, now).filter(
    (t) =>
      locatable(t.from) &&
      locatable(t.to) &&
      (minutesBetween(data, t.from, t.to) === undefined ||
        ((byBus.has(t.from) || byBus.has(t.to)) && (unplaced(t.from) || unplaced(t.to)))),
  );
}
