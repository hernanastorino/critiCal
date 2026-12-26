import type { SupabaseClient } from "@supabase/supabase-js";
import { overlaps, type PlanBlock } from "./engine.js";

// The `settings` row holds many unrelated things (preferences, pins, addresses, undo
// history…) and several writers share it: each device, the assistant and the server's
// re-plan. Writing it whole from a copy read minutes ago would undo what the others did
// since, so only what this copy changed is written over what the row holds now.

type Row = Record<string, unknown>;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isRecord = (v: unknown): v is Row => typeof v === "object" && !!v && !Array.isArray(v);
const isNames = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");
const cell = (r: Row, key: string): unknown => new Map(Object.entries(r)).get(key);

/** Names added or taken away on this copy, over the ones the row has now. */
function mergeNames(base: string[], mine: string[], theirs: string[]): string[] {
  const kept = theirs.filter((x) => mine.includes(x) || !base.includes(x));
  return [...kept, ...mine.filter((x) => !base.includes(x) && !kept.includes(x))];
}

/** `depth`: how many levels of keys are merged one by one before the whole value is mine. */
function mergeValue(base: unknown, mine: unknown, theirs: unknown, depth: number): unknown {
  if (same(base, mine)) return theirs;
  if (isRecord(mine) && isRecord(theirs) && depth > 0)
    return mergeKeys(isRecord(base) ? base : {}, mine, theirs, depth - 1);
  if (isNames(mine) && isNames(theirs)) return mergeNames(isNames(base) ? base : [], mine, theirs);
  return mine;
}

function mergeKeys(base: Row, mine: Row, theirs: Row, depth: number): Row {
  const keys = new Set([...Object.keys(theirs), ...Object.keys(mine)]);
  return Object.fromEntries(
    [...keys]
      .map((k) => [k, mergeValue(cell(base, k), cell(mine, k), cell(theirs, k), depth)] as const)
      .filter(([, v]) => v !== undefined),
  );
}

/** What tells the entries of each list apart, to merge them one by one. */
const LISTS = new Map([
  ["pins", (p: Row) => String(p.id)],
  ["applied", (d: Row) => String(d.id)],
  ["spots", (s: Row) => String(s.key)],
  ["movedEvents", (m: Row) => String(m.eventId)],
  ["mealChoices", (m: Row) => `${String(m.date)}|${String(m.kind)}`],
  ["subjectChoices", (c: Row) => String(c.id)],
  ["routineSplits", (r: Row) => String(r.routine)],
]);

const entriesOf = (state: Row, list: string) => (cell(state, list) ?? []) as Row[];

/** One list of the state: each entry as in `now`, except the ones `mine` changed. */
function mergeList(list: string, base: Row, mine: Row, now: Row): Row[] {
  const key = LISTS.get(list) ?? JSON.stringify;
  const index = (state: Row) => new Map(entriesOf(state, list).map((e) => [key(e), e]));
  const [was, is, has] = [index(base), index(mine), index(now)];
  return [...new Set([...has.keys(), ...is.keys()])].flatMap((k) => {
    const [old, own, other] = [was.get(k), is.get(k), has.get(k)];
    // Minutes typed on another device are never replaced by the ones worked out here.
    const typed = other?.manual === true && own?.manual !== true && old?.manual !== true;
    const entry = typed && own ? other : (mergeValue(old, own, other, 0) as Row | undefined);
    return entry ? [entry] : [];
  });
}

/** Pins of both copies; where two take the same time, the one placed here stays. */
function apart(pins: PlanBlock[], base: PlanBlock[], mine: PlanBlock[]): PlanBlock[] {
  const known = new Set([...base, ...mine].map((p) => p.id));
  return pins.filter((p) => known.has(p.id) || !mine.some((m) => overlaps(m, p)));
}

const pinsOf = (state: Row) => (state.pins ?? []) as PlanBlock[];

/** The row to write: what `mine` changed since `base`, over what the database holds (`now`). */
export function mergeSettings(base: Row, mine: Row, now: Row): Row {
  const part = (r: Row, key: "data" | "state") => (cell(r, key) ?? {}) as Row;
  const [was, is, has] = [part(base, "state"), part(mine, "state"), part(now, "state")];
  const lists = [...LISTS.keys()]
    .filter((k) => !same(cell(was, k), cell(is, k)))
    .map((k) => [k, mergeList(k, was, is, has)] as const);
  const state: Row = { ...mergeKeys(was, is, has, 1), ...Object.fromEntries(lists) };
  if (state.pins) state.pins = apart(pinsOf(state), pinsOf(was), pinsOf(is));
  return {
    // A setting the row does not say yet takes this copy's (the default it is using).
    data: {
      ...part(mine, "data"),
      ...mergeKeys(part(base, "data"), part(mine, "data"), part(now, "data"), 0),
    },
    state,
  };
}

/** A read that never answers must not hold every later save: past this it counts as offline. */
const READ_MS = 15_000;

function inTime<T>(read: PromiseLike<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = setTimeout(() => {
      reject(new Error("Failed to fetch (settings, no answer)"));
    }, READ_MS);
    const stop = () => {
      clearTimeout(id);
    };
    read.then(resolve, reject).then(stop, stop);
  });
}

/** Times the row is read again when another writer changes it in between. */
const TRIES = 4;

/** The database's code for a key already there. */
const TAKEN = "23505";

/** Creates the row, never over one: `false` when another writer created it first. */
async function create(client: SupabaseClient, row: Row): Promise<{ error: unknown } | false> {
  const { error } = await client.from("settings").insert([row]);
  return error?.code === TAKEN ? false : { error };
}

/** Writes the settings row over what the database holds now. Returns the database's error, if any. */
export async function writeSettings(client: SupabaseClient, row: Row, base: Row): Promise<unknown> {
  let next = row;
  for (let i = 0; i < TRIES; i++) {
    const read = await inTime(
      client.from("settings").select("data, state, updated_at").maybeSingle(),
    );
    if (read.error) return read.error;
    const seen = read.data as Row | null;
    if (!seen) {
      const made = await create(client, next);
      // Created by another writer since it was read: read theirs and write over it.
      if (!made) continue;
      return made.error;
    }
    if (!seen.updated_at) break;
    next = mergeSettings(base, row, seen);
    // Only if nobody wrote it since it was read.
    const { data, error } = await client
      .from("settings")
      .update(next)
      .eq("updated_at", seen.updated_at)
      .select("updated_at");
    if (error) return error;
    if (data.length) return null;
  }
  const { error } = await client.from("settings").upsert([next]);
  return error;
}
