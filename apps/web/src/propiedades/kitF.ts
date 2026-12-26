// A stateful stand-in for the server's world: the database (PostgREST builder and RPCs) here,
// Google Calendar, iCloud (CalDAV) and Sentry in kitFProviders.ts. Every call is logged, and a test can fail
// one or run something right before it, to break or interleave a request at any point.

import { davUrl } from "./kitFProviders.js";

export type Row = Record<string, unknown>;

export interface Call {
  kind: "db" | "rpc" | "net";
  op: string;
  target: string;
  /** Changes something that outlives the request. */
  writes: boolean;
  /** How many values an `in (...)` or `not in (...)` carried, and their encoded length. */
  list?: { count: number; bytes: number };
}

export interface GoogleCalendar {
  id: string;
  summary: string;
  hidden?: boolean;
  selected?: boolean;
  backgroundColor?: string;
}

export interface GoogleEvent {
  id: string;
  summary?: string;
  location?: string;
  htmlLink?: string;
  colorId?: string;
  transparency?: string;
  start: { dateTime: string };
  end: { dateTime: string };
  extendedProperties?: { private: Record<string, string> };
}

export interface DavCalendar {
  id: string;
  name: string;
  color?: string;
  /** Its REPORT answers 500. */
  fails?: boolean;
  /** Its propstat in the listing comes back failed. */
  unlisted?: boolean;
  events: {
    uid: string;
    start: number;
    end: number;
    title?: string;
    location?: string;
    pin?: string;
  }[];
}

export interface World {
  tables: Map<string, Row[]>;
  secrets: Map<string, string>;
  rpcs: Map<string, unknown>;
  google: {
    calendars: GoogleCalendar[];
    events: Map<string, GoogleEvent[]>;
    pageSize: number;
    next: number;
  };
  dav: { calendars: DavCalendar[]; cut: boolean };
  log: Call[];
  reports: string[];
  /** What Auth says about the token; unset: it is good. */
  authError?: { name?: string; status?: number; message: string };
  /** Return true to fail this call (nothing is applied). */
  before: (call: Call, index: number) => boolean | undefined;
}

export function emptyWorld(): World {
  return {
    tables: new Map(),
    secrets: new Map(),
    rpcs: new Map<string, unknown>([
      ["user_invited", true],
      ["claim_sync", true],
      ["check_cron_key", true],
      ["claim_push", true],
      ["is_owner", false],
    ]),
    google: { calendars: [], events: new Map(), pageSize: 250, next: 1 },
    dav: { calendars: [], cut: false },
    log: [],
    reports: [],
    before: () => false,
  };
}

export const rowsOf = (w: World, table: string): Row[] => w.tables.get(table) ?? [];
const cell = (r: Row, col: string): unknown => new Map(Object.entries(r)).get(col);

/** Primary keys of the tables whose upserts merge by something other than `id`. */
const KEYS = new Map<string, string[]>([
  ["settings", ["user_id"]],
  ["calendars", ["source", "external_id"]],
  ["calendar_events", ["source", "external_id"]],
  ["travel_times", ["from_place", "to_place"]],
  ["transit_feed", ["source"]],
]);
const keyOf = (table: string, r: Row) =>
  (KEYS.get(table) ?? ["id"]).map((c) => String(cell(r, c))).join("|");

const DB_DOWN = { message: "db down", code: "08006" };

/** Logs the call and says whether it must fail. */
export function step(w: World, call: Call): boolean {
  w.log.push(call);
  return w.before(call, w.log.length - 1) === true;
}

/** `("a","b\"c")`, as PostgREST reads it. */
const literal = (list: string) =>
  [...list.matchAll(/"((?:\\.|[^"\\])*)"/g)].map((m) => (m[1] ?? "").replace(/\\(.)/g, "$1"));

interface Query {
  table: string;
  op: string;
  payload?: Row | Row[];
  tests: ((r: Row) => boolean)[];
  list?: Call["list"];
  single?: boolean;
}

function upsert(w: World, q: Query) {
  const rows = [...rowsOf(w, q.table)];
  for (const one of [q.payload ?? []].flat()) {
    const row = { ...(KEYS.has(q.table) ? {} : { id: `gen${rows.length}` }), ...one };
    const at = rows.findIndex((r) => keyOf(q.table, r) === keyOf(q.table, row));
    if (at < 0) rows.push(row);
    else rows.splice(at, 1, { ...rows.at(at), ...one });
  }
  w.tables.set(q.table, rows);
  return null;
}

function apply(w: World, q: Query): Row[] | Row | null {
  if (q.op === "upsert" || q.op === "insert") return upsert(w, q);
  const rows = rowsOf(w, q.table);
  const hit = (r: Row) => q.tests.every((t) => t(r));
  if (q.op === "delete") {
    w.tables.set(
      q.table,
      rows.filter((r) => !hit(r)),
    );
    return null;
  }
  if (q.op === "update") {
    w.tables.set(
      q.table,
      rows.map((r) => (hit(r) ? { ...r, ...(q.payload as Row) } : r)),
    );
    return null;
  }
  const found = rows.filter(hit).map((r) => ({ ...r }));
  return q.single ? (found.at(0) ?? null) : found;
}

function run(w: World, q: Query) {
  const writes = q.op !== "select";
  const failed = step(w, { kind: "db", op: q.op, target: q.table, writes, list: q.list });
  return { data: failed ? null : apply(w, q), error: failed ? DB_DOWN : null };
}

const listOf = (values: unknown[]) => ({
  count: values.length,
  bytes: encodeURIComponent(values.join(",")).length,
});

/** The filters of the query builder; each returns the chain they are part of. */
function filters<T>(q: Query, chain: () => T) {
  const where = (test: (r: Row) => boolean) => {
    q.tests.push(test);
    return chain();
  };
  return {
    eq: (c: string, v: unknown) => where((r) => cell(r, c) === undefined || cell(r, c) === v),
    gt: (c: string, v: string) => where((r) => String(cell(r, c)) > v),
    gte: (c: string, v: string) => where((r) => String(cell(r, c)) >= v),
    lt: (c: string, v: string) => where((r) => String(cell(r, c)) < v),
    lte: (c: string, v: string) => where((r) => String(cell(r, c)) <= v),
    in: (c: string, values: unknown[]) => {
      q.list = listOf(values);
      return where((r) => values.includes(cell(r, c)));
    },
    not: (c: string, _op: string, list: string) => {
      const kept = new Set<unknown>(literal(list));
      q.list = listOf([...kept]);
      return where((r) => !kept.has(cell(r, c)));
    },
  };
}

function builder(w: World, table: string) {
  const q: Query = { table, op: "select", tests: [] };
  const start = (op: string, payload?: Row | Row[]) => {
    q.op = op;
    q.payload = payload;
    return chain;
  };
  const chain = {
    select: () => chain,
    order: () => chain,
    range: () => chain,
    limit: () => chain,
    ...filters(q, (): unknown => chain),
    maybeSingle: () => {
      q.single = true;
      return chain;
    },
    insert: (p: Row | Row[]) => start("insert", p),
    upsert: (p: Row | Row[]) => start("upsert", p),
    update: (p: Row) => start("update", p),
    delete: () => start("delete"),
    // biome-ignore lint/suspicious/noThenProperty: a thenable query builder, like supabase-js.
    then: (ok: (r: unknown) => unknown, fail?: (e: unknown) => unknown) =>
      Promise.resolve()
        .then(() => run(w, q))
        .then(ok, fail),
  };
  return chain;
}

const READ_RPCS = new Set([
  "user_invited",
  "get_oauth_token",
  "check_cron_key",
  "is_owner",
  "connected_users",
  "widget_user",
]);

function rpcValue(w: World, name: string, args: Row): unknown {
  const provider = String(args.p_provider ?? "");
  if (name === "get_oauth_token") return w.secrets.get(provider) ?? null;
  if (name === "store_oauth_token") w.secrets.set(provider, String(args.p_token));
  if (name === "delete_oauth_token") w.secrets.delete(provider);
  if (name === "connected_users") return ["u1"];
  return w.rpcs.get(name) ?? null;
}

async function rpc(w: World, name: string, args: Row = {}) {
  await null;
  const call: Call = { kind: "rpc", op: "rpc", target: name, writes: !READ_RPCS.has(name) };
  if (step(w, call)) return { data: null, error: DB_DOWN };
  return { data: rpcValue(w, name, args), error: null };
}

const ok = <T>(data: T) => Promise.resolve({ data, error: null });
const user = { id: "u1", email: "u1@x.test" };
const session = { access_token: "jwt" };

export function clientOf(current: () => World) {
  return {
    from: (table: string) => builder(current(), table),
    rpc: (name: string, args?: Row) => rpc(current(), name, args),
    auth: {
      getUser: () => {
        const error = current().authError;
        return Promise.resolve({ data: { user: error ? null : user }, error: error ?? null });
      },
      verifyOtp: () => ok({ session }),
      getSession: () => ok({ session }),
      admin: {
        getUserById: () => ok({ user }),
        generateLink: () => ok({ properties: { hashed_token: "h" } }),
        signOut: () => ok(null),
      },
    },
  };
}

export const ENV = {
  url: "https://x.supabase.co",
  publishable: "pk",
  secret: "sk",
  googleClientId: "id",
  googleClientSecret: "secret",
  sentryDsn: "https://k@o1.sentry.test/1",
};

export const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://app.test/api/x", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer t", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const DAY_MS = 86_400_000;

/** An event tomorrow-ish, `hours` after `now`. */
export const eventAt = (id: string, now: number, hours: number): GoogleEvent => ({
  id,
  summary: id,
  start: { dateTime: new Date(now + hours * 3_600_000).toISOString() },
  end: { dateTime: new Date(now + (hours + 1) * 3_600_000).toISOString() },
});

/** A Google and iCloud account in use: something to import, mirror, prune and watch. */
export function busyWorld(now: number): World {
  const w = emptyWorld();
  const stale = (source: string) => ({
    source,
    external_id: `${source}-stale`,
    calendar_id: source === "google" ? "work" : davUrl("fac"),
    start_at: new Date(now + DAY_MS).toISOString(),
  });
  w.secrets.set("google", "refresh");
  w.secrets.set("icloud", JSON.stringify({ appleId: "a@b.c", appPassword: "pw" }));
  w.google.calendars = [
    { id: "work", summary: "Trabajo" },
    { id: "plan", summary: "📚 Plan" },
    { id: "plan-dup", summary: "📚 Plan" },
  ];
  w.google.events = new Map([
    ["work", [eventAt("e1", now, 30)]],
    [
      "plan",
      [{ ...eventAt("old", now, 40), extendedProperties: { private: { criticalBlock: "x" } } }],
    ],
    ["plan-dup", []],
  ]);
  w.dav.calendars = [
    {
      id: "fac",
      name: "Facultad",
      events: [{ uid: "u", start: now + DAY_MS, end: now + DAY_MS + 3_600_000 }],
    },
  ];
  const block = {
    id: "b1",
    user_id: "u1",
    task_id: "t1",
    start_at: new Date(now + 2 * DAY_MS).toISOString(),
    end_at: new Date(now + 2 * DAY_MS + 3_600_000).toISOString(),
    level: "ok",
    google_event_id: null,
  };
  w.tables = new Map<string, Row[]>([
    [
      "settings",
      [{ user_id: "u1", data: { timezone: "America/Montevideo" }, google_plan_calendar: "plan" }],
    ],
    ["plan_blocks", [block]],
    ["calendar_events", [stale("google"), stale("icloud")]],
    [
      "calendars",
      [
        { source: "google", external_id: "vanished" },
        { source: "icloud", external_id: "vanished" },
      ],
    ],
    [
      "google_channels",
      [
        {
          id: "c0",
          user_id: "u1",
          calendar_id: "gone",
          resource_id: "r",
          secret: "s",
          expires_at: new Date(now).toISOString(),
        },
      ],
    ],
    [
      "places",
      [
        { id: "casa", name: "Casa", address: "Colonia 1", lat: -34.9, lon: -56.18, is_home: true },
        {
          id: "facu",
          name: "Facultad",
          address: "Herrera 565",
          lat: null,
          lon: null,
          is_home: false,
        },
      ],
    ],
    ["travel_times", []],
  ]);
  return w;
}
