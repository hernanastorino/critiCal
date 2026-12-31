// Vercel function (Node): driving times between the caller's saved places.
// 1. geocodes places that have an address but no coordinates (Nominatim, once each),
// 2. asks OpenRouteService for the driving-time matrix between all located places,
// 3. stores the times, never touching pairs the user set by hand.
// With `{ pairs: [{ from, to }] }` only those trips are timed (the app asks for the ones
// the plan really makes), and only their places are geocoded.
// With `{ spots: [...] }` it instead times one-off event addresses from home, storing
// nothing: the app keeps those minutes without turning the address into a place.
import { SPOT_TEXT_MAX } from "../src/limits.js";
import { fallbackQueries } from "./_lib/address.js";
import { findPlace } from "./_lib/photon.js";
import { providerError, providerJson } from "./_lib/provider.js";
import { limiter } from "./_lib/rate.js";
import { report } from "./_lib/report.js";
import { authenticate, type Caller, type Env, json, readEnv } from "./_lib/server.js";

const NOMINATIM = "https://nominatim.openstreetmap.org/search";
const ORS = "https://api.heigit.org/openrouteservice/v2/matrix/driving-car";
/** Nominatim's usage policy: an identifying agent, at most one request per second. */
const AGENT = "critiCal/1.0 (+https://critical-cal.vercel.app)";

/**
 * Seconds Vercel lets this function run. Two event addresses with a home still to
 * locate take about 35 s in the worst case (lookups up to 8 s, a second apart, then
 * the routes); the app gives up at 45 s, so the function must be allowed longer.
 */
export const maxDuration = 60;
/** How Vercel reads it for a plain Node function in `/api`. */
export const config = { maxDuration };

/** Calls per user: each one can hit Nominatim and the shared OpenRouteService quota. */
export const calls = limiter(10, 150);

/** Trips timed per call when the app names them. */
export const MAX_PAIRS = 60;

/** A place id as the app sends it: some text, not too long. */
const isPlaceId = (v: unknown): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= 80;

/** The "from>to" key of one trip asked for, or null when it is not a trip. */
function pairKey(p: unknown): string | null {
  const { from, to } = (p ?? {}) as { from?: unknown; to?: unknown };
  return isPlaceId(from) && isPlaceId(to) && from !== to ? `${from}>${to}` : null;
}

/** The trips asked for, as "from>to" keys; null when the list is not a valid one. */
function wantedPairs(pairs: unknown): Set<string> | null {
  if (!Array.isArray(pairs) || pairs.length === 0 || pairs.length > MAX_PAIRS) return null;
  const keys = pairs.map(pairKey);
  return keys.every((k) => k !== null) ? new Set(keys as string[]) : null;
}

/** One-off addresses timed per call: Nominatim allows one lookup per second. */
export const MAX_SPOTS = 4;

interface LatLon {
  lat: number;
  lon: number;
}

/** One event address to time, with the map pin its calendar keeps for it, if any. */
interface SpotAsk {
  text: string;
  pin?: LatLon;
}

const isCoordinate = (v: unknown, max: number): v is number =>
  typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= max;

/** A spot's fields as they came in, still unchecked. */
interface SpotWire {
  text?: unknown;
  lat?: unknown;
  lon?: unknown;
}

function spotWire(v: unknown): SpotWire {
  if (typeof v === "string") return { text: v };
  if (typeof v !== "object" || v === null) return {};
  const wire: SpotWire = v;
  return wire;
}

/** One spot as the app sends it: the address, or `{ text, lat, lon }` with its pin. */
function spotAsk(v: unknown): SpotAsk | null {
  const { text, lat, lon } = spotWire(v);
  if (typeof text !== "string" || !text.trim() || text.length > SPOT_TEXT_MAX) return null;
  if (lat === undefined && lon === undefined) return { text };
  return isCoordinate(lat, 90) && isCoordinate(lon, 180) ? { text, pin: { lat, lon } } : null;
}

/** The spots asked for; null when the list is not a valid one. */
function askedSpots(spots: unknown): SpotAsk[] | null {
  if (!Array.isArray(spots) || spots.length === 0 || spots.length > MAX_SPOTS) return null;
  const asks = spots.map(spotAsk).filter((a) => a !== null);
  return asks.length === spots.length ? asks : null;
}

interface PlaceRow {
  id: string;
  is_home?: boolean | null;
  address: string | null;
  lat: number | null;
  lon: number | null;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Spacing between lookups, a little over Nominatim's one per second. */
const GAP_MS = 1100;
/**
 * Lookups wait their turn across every request this instance serves, not just within
 * one. (A second warm instance has its own queue; for one person's app that is fine.)
 */
let nextAt = 0;
let turn: Promise<void> = Promise.resolve();
function slot(pause: (ms: number) => Promise<unknown>): Promise<void> {
  const mine = turn.then(async () => {
    const gap = nextAt - Date.now();
    if (gap > 0) await pause(gap);
    nextAt = Date.now() + GAP_MS;
  });
  turn = mine.catch(() => undefined);
  return mine;
}

/** Tests only: forget earlier lookups. */
export function resetGeocoder() {
  nextAt = 0;
  turn = Promise.resolve();
}

/**
 * Coordinates of an address, or null if OpenStreetMap does not know it. A refused or
 * failed lookup (429, 503…) throws instead, so the caller can try again later.
 */
export async function geocode(
  address: string,
  pause: (ms: number) => Promise<unknown> = wait,
): Promise<{ lat: number; lon: number } | null> {
  const hit = await lookUp(address, pause);
  return hit ? { lat: hit.lat, lon: hit.lon } : null;
}

/** Like `geocode`, with how precise the hit is (Nominatim's place_rank: 16 a city, 30 a house). */
async function lookUp(
  address: string,
  pause: (ms: number) => Promise<unknown>,
): Promise<{ lat: number; lon: number; rank: number } | null> {
  await slot(pause);
  const q = new URLSearchParams({ q: address, format: "jsonv2", limit: "1" });
  const res = await fetch(`${NOMINATIM}?${q.toString()}`, {
    headers: { "User-Agent": AGENT, "Accept-Language": "es" },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw providerError("nominatim", res);
  const [hit] = await providerJson<{ lat: string; lon: string; place_rank?: number }[]>(
    "nominatim",
    res,
  );
  return hit ? { lat: Number(hit.lat), lon: Number(hit.lon), rank: hit.place_rank ?? 30 } : null;
}

/** A guess coarser than a city (a region, a country) is no use as a trip's end. */
export const MIN_GUESS_RANK = 16;
/**
 * Guesses start only this long into a call: with the home to locate, a guess started at
 * 15 s, the next address and the routes (8 s each at most, a second apart), the answer
 * still comes before the app gives up at 45 s.
 */
export const GUESS_BUDGET_MS = 15_000;

/**
 * Where an address not found as written probably is, and what found it: first the place
 * by its name near home (a venue or restaurant picked by name in the calendar), then the
 * address without the venue's name, then its area.
 */
async function guess(
  text: string,
  home: LatLon,
  pause: (ms: number) => Promise<unknown>,
  until: number,
): Promise<{ at: LatLon; basis: string } | null> {
  if (Date.now() > until) return null;
  const named = await findPlace(text, home).catch((e: unknown) => {
    // The name search is a bonus: when it fails, the address guesses still run.
    console.warn("photon lookup failed", e);
    return null;
  });
  if (named) return named;
  for (const q of fallbackQueries(text)) {
    if (Date.now() > until) return null;
    const hit = await lookUp(q, pause);
    if (hit && hit.rank >= MIN_GUESS_RANK) return { at: { lat: hit.lat, lon: hit.lon }, basis: q };
  }
  return null;
}

/** Driving minutes between every pair, rounded up; null where there is no route. */
export async function drivingMatrix(
  key: string,
  points: { lat: number; lon: number }[],
): Promise<(number | null)[][]> {
  const res = await fetch(ORS, {
    method: "POST",
    signal: AbortSignal.timeout(8000),
    headers: { Authorization: key, "Content-Type": "application/json" },
    body: JSON.stringify({ locations: points.map((p) => [p.lon, p.lat]), metrics: ["duration"] }),
  });
  if (!res.ok) throw providerError("ors", res);
  const { durations } = await providerJson<{ durations: (number | null)[][] }>("ors", res);
  return durations.map((row) => row.map((s) => (s == null ? null : Math.ceil(s / 60))));
}

export function POST(req: Request): Promise<Response> {
  return handle(req, readEnv());
}

export async function handle(req: Request, env: Env, pause = wait): Promise<Response> {
  const caller = await authenticate(req, env, ["orsKey"]);
  if (caller instanceof Response) return caller;
  return travelFor(caller, env, (await req.json().catch(() => null)) as TravelAsk | null, pause);
}

interface TravelAsk {
  spots?: unknown;
  pairs?: unknown;
}

/** The answer itself, for the app's call and for the assistant's (`api/mcp.ts`). */
export async function travelFor(
  caller: Caller,
  env: Env,
  body: TravelAsk | null,
  pause = wait,
): Promise<Response> {
  const { user } = caller;
  // Asked for some trips only: the rest of the places are left alone.
  const wanted = body && body.pairs !== undefined ? wantedPairs(body.pairs) : undefined;
  if (wanted === null) return json({ ok: false, error: "bad_request" }, 400);
  const spots = body?.spots === undefined ? undefined : askedSpots(body.spots);
  if (spots === null) return json({ ok: false, error: "bad_request" }, 400);
  // One at a time per person: Nominatim's one-lookup-per-second queue is shared by everyone this
  // instance serves, so a script with many calls open at once would make the rest wait.
  if (inFlight.has(caller.uid)) {
    const res = json({ ok: false, error: "busy" }, 429);
    res.headers.set("Retry-After", "5");
    return res;
  }
  // Only well-formed requests count: a bad one costs nothing.
  if (!calls.take(caller.uid)) {
    const res = json({ ok: false, error: "rate_limited" }, 429);
    res.headers.set("Retry-After", "60");
    return res;
  }
  inFlight.add(caller.uid);
  try {
    return await answer(env, user, { spots, wanted }, pause);
  } finally {
    inFlight.delete(caller.uid);
  }
}

/** The people whose call is being served now. */
const inFlight = new Set<string>();

async function answer(
  env: Env,
  user: Caller["user"],
  { spots, wanted }: { spots: SpotAsk[] | undefined; wanted: Set<string> | undefined },
  pause: (ms: number) => Promise<unknown>,
): Promise<Response> {
  if (spots !== undefined) {
    return timeSpots(env, user, spots, pause);
  }
  try {
    return await timePlaces(env, user, wanted, pause);
  } catch (e) {
    console.error(e);
    await report(env, e, "travel");
    return json({ ok: false, error: "travel_failed" }, 500);
  }
}

/** The places involved in the trips asked for, or all of them. */
async function readPlaces(user: Caller["user"], wanted: Set<string> | undefined) {
  const { data, error } = await user.from("places").select("id, address, lat, lon");
  if (error) throw error;
  const involved = wanted && new Set([...wanted].flatMap((k) => k.split(">")));
  return ((data ?? []) as PlaceRow[]).filter((p) => !involved || involved.has(p.id));
}

/** Looks up and stores the coordinates of the places that only have an address. */
async function geocodePlaces(
  user: Caller["user"],
  places: PlaceRow[],
  pause: (ms: number) => Promise<unknown>,
) {
  let geocoded = 0;
  /** Places with an address OpenStreetMap could not find: their times go by hand. */
  const ungeocoded: string[] = [];
  for (const p of places) {
    if (p.lat != null || !p.address?.trim()) continue;
    const hit = await geocode(p.address, pause);
    if (!hit) {
      ungeocoded.push(p.id);
      continue;
    }
    const { error } = await user.from("places").update(hit).eq("id", p.id);
    if (error) throw error;
    Object.assign(p, hit);
    geocoded++;
  }
  return { geocoded, ungeocoded };
}

/** One trip between two located places, with its driving minutes (none: no route). */
interface Trip {
  from: string;
  to: string;
  minutes: number | null | undefined;
}

/** The trips to store or forget: those asked for that the user did not set by hand. */
async function tripsToTime(
  env: Env,
  user: Caller["user"],
  located: PlaceRow[],
  wanted: Set<string> | undefined,
): Promise<Trip[]> {
  const matrix = await drivingMatrix(
    env.orsKey as string,
    located.map((p) => ({ lat: p.lat as number, lon: p.lon as number })),
  );
  const { data, error } = await user
    .from("travel_times")
    .select("from_place, to_place")
    .eq("manual", true);
  // Without this list, manual times would be overwritten.
  if (error) throw error;
  const manual = new Set((data ?? []).map((r) => `${r.from_place}>${r.to_place}`));
  const trips = located.flatMap((from, i) =>
    located.flatMap((to, j) =>
      i === j ? [] : [{ from: from.id, to: to.id, minutes: matrix[i]?.[j] }],
    ),
  );
  return trips.filter(({ from, to }) => {
    const key = `${from}>${to}`;
    return !manual.has(key) && (!wanted || wanted.has(key));
  });
}

/**
 * Forgets the computed time of trips with no route any more: an old one would still be
 * planned around. The app asks for these by hand (an unknown time counts as zero minutes).
 */
async function forgetUnroutable(user: Caller["user"], trips: Trip[]) {
  const unroutable: { from: string; to: string }[] = [];
  for (const { from, to, minutes } of trips) {
    if (minutes != null) continue;
    unroutable.push({ from, to });
    const { error } = await user
      .from("travel_times")
      .delete()
      .eq("from_place", from)
      .eq("to_place", to)
      .eq("manual", false);
    if (error) throw error;
  }
  return unroutable;
}

/** Geocodes what is missing and stores the driving times between the places. */
async function timePlaces(
  env: Env,
  user: Caller["user"],
  wanted: Set<string> | undefined,
  pause: (ms: number) => Promise<unknown>,
): Promise<Response> {
  const places = await readPlaces(user, wanted);
  const { geocoded, ungeocoded } = await geocodePlaces(user, places, pause);
  const located = places.filter((p) => p.lat != null && p.lon != null);
  // Without an address there is nothing to look up: those times go by hand too.
  const noAddress = places.filter((p) => p.lat == null && !p.address?.trim()).map((p) => p.id);
  const done = (pairs: number, unroutable: { from: string; to: string }[]) =>
    json({ ok: true, geocoded, pairs, unroutable, ungeocoded, noAddress });
  if (located.length < 2) return done(0, []);

  const trips = await tripsToTime(env, user, located, wanted);
  const rows = trips.flatMap(({ from, to, minutes }) =>
    minutes == null ? [] : [{ from_place: from, to_place: to, minutes, manual: false }],
  );
  const unroutable = await forgetUnroutable(user, trips);
  if (rows.length) {
    const { error } = await user.from("travel_times").upsert(rows);
    if (error) throw error;
  }
  return done(rows.length, unroutable);
}

/** What one event address gets: its minutes, or minutes to a guess of where it is. */
interface SpotAnswer {
  text: string;
  /** Found as written: the plan uses these. */
  minutes: number | null;
  /** Not found as written: minutes to where a guess put it, for the inbox to offer. */
  suggested?: number;
  /** The search that found the guess, so the inbox can say what the suggestion is to. */
  basis?: string;
}

/**
 * Where an event address is: its calendar's map pin, the address as written, or else where
 * a guess puts it (with `basis`).
 */
async function locate(
  ask: SpotAsk,
  home: LatLon,
  pause: (ms: number) => Promise<unknown>,
  until: number,
): Promise<{ at: LatLon; basis?: string } | null> {
  if (ask.pin) return { at: ask.pin };
  const hit = await geocode(ask.text, pause);
  return hit ? { at: hit } : guess(ask.text, home, pause, until);
}

/** Driving minutes from home to each end and back (the longer), null where none or no route. */
async function fromHome(
  env: Env,
  home: { lat: number; lon: number },
  ends: ({ at: { lat: number; lon: number } } | null)[],
): Promise<(number | null)[]> {
  const found = ends.flatMap((e, i) => (e ? [{ i, at: e.at }] : []));
  const minutes: (number | null)[] = ends.map(() => null);
  if (found.length === 0) return minutes;
  const matrix = await drivingMatrix(env.orsKey as string, [home, ...found.map((f) => f.at)]);
  found.forEach(({ i }, k) => {
    const there = matrix[0]?.[k + 1];
    const back = matrix[k + 1]?.[0];
    minutes[i] = there == null || back == null ? null : Math.max(there, back);
  });
  return minutes;
}

function answerFor(
  text: string,
  end: { basis?: string } | null,
  minutes: number | null,
): SpotAnswer {
  if (!end?.basis) return { text, minutes };
  return minutes == null
    ? { text, minutes: null }
    : { text, minutes: null, suggested: minutes, basis: end.basis };
}

/**
 * Driving minutes from home to each address and back (the longer of the two), or
 * null where it cannot be found or reached. An address not found as written may come
 * back with minutes to a guess of where it is (`suggested`), which the app only offers.
 * Nothing is stored.
 */
async function timeSpots(
  env: Env,
  user: Caller["user"],
  spots: SpotAsk[],
  pause: (ms: number) => Promise<unknown>,
): Promise<Response> {
  const until = Date.now() + GUESS_BUDGET_MS;
  try {
    const home = await readHome(user);
    if (!home) return json({ ok: false, error: "no_home" }, 409);
    const at = await locateHome(home, pause);
    if (!at) return json({ ok: false, error: "home_not_located" }, 409);
    const ends: Awaited<ReturnType<typeof locate>>[] = [];
    for (const ask of spots) ends.push(await locate(ask, at, pause, until));
    const minutes = await fromHome(env, at, ends);
    return json({
      ok: true,
      spots: spots.map(({ text }, i) => answerFor(text, ends[i] ?? null, minutes[i] ?? null)),
    });
  } catch (e) {
    console.error(e);
    await report(env, e, "travel");
    return json({ ok: false, error: "travel_failed" }, 500);
  }
}

async function readHome(user: Caller["user"]): Promise<PlaceRow | null> {
  const { data, error } = await user.from("places").select("id, address, lat, lon, is_home");
  if (error) throw error;
  return ((data ?? []) as PlaceRow[]).find((p) => p.is_home) ?? null;
}

/**
 * Read-only: a home without coordinates is looked up for this answer only (the places
 * computation stores them).
 */
async function locateHome(
  home: PlaceRow,
  pause: (ms: number) => Promise<unknown>,
): Promise<LatLon | null> {
  if (home.lat != null && home.lon != null) return { lat: home.lat, lon: home.lon };
  return home.address?.trim() ? geocode(home.address, pause) : null;
}
