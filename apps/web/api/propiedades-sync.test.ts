import { readFileSync } from "node:fs";
import * as fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ENV,
  emptyWorld,
  eventAt,
  type GoogleCalendar,
  type GoogleEvent,
  post,
  type Row,
  rowsOf,
  type World,
} from "../src/propiedades/kitF.js";
import { davUrl, fetchOf } from "../src/propiedades/kitFProviders.js";

const holder = vi.hoisted(() => ({ world: undefined as unknown }));
const world = () => holder.world as World;

vi.mock("@supabase/supabase-js", async () => {
  const kit = await import("../src/propiedades/kitF.js");
  return { createClient: () => kit.clientOf(() => holder.world as World) };
});

const google = await import("./google-sync.js");
const icloud = await import("./icloud-sync.js");
const { retryDelay } = await import("./_lib/google-api.js");

const NOW = Date.parse("2026-11-11T15:00:00Z");
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

beforeAll(() => {
  retryDelay.ms = 0;
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  vi.stubGlobal("fetch", fetchOf(world));
  vi.spyOn(console, "error").mockImplementation(vi.fn());
  vi.spyOn(console, "warn").mockImplementation(vi.fn());
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const PLAN = "📚 Plan";

const account = fc.record({
  /** Events of each of the person's own calendars. */
  calendars: fc.array(fc.integer({ min: 0, max: 4 }), { minLength: 1, maxLength: 5 }),
  plans: fc.integer({ min: 0, max: 3 }),
  storedPlan: fc.nat(3),
  /** How many events each block already has in each Plan calendar. */
  blocks: fc.array(fc.integer({ min: 0, max: 3 }), { maxLength: 4 }),
  orphans: fc.integer({ min: 0, max: 3 }),
  /** Rows left from calendars that no longer exist. */
  vanished: fc.oneof(fc.nat(3), fc.integer({ min: 150, max: 450 })),
  pageSize: fc.integer({ min: 1, max: 4 }),
});
type Account = typeof account extends fc.Arbitrary<infer A> ? A : never;

const blockStart = (i: number) => NOW + (24 + 2 * i) * HOUR;

function planEvents(a: Account, plan: number): GoogleEvent[] {
  const of = (block: string, n: number, hours: number) =>
    Array.from({ length: n }, (_, k) => ({
      ...eventAt(`p${plan}-${block}-${k}`, NOW, hours + k),
      extendedProperties: { private: { criticalBlock: block } },
    }));
  return [...a.blocks.flatMap((n, i) => of(`b${i}`, n, 30)), ...of("gone", a.orphans, 50)];
}

function googleWorld(a: Account): World {
  const w = emptyWorld();
  w.secrets.set("google", "refresh");
  w.google.pageSize = a.pageSize;
  const own = a.calendars.map((_, i) => ({ id: `cal${i}`, summary: `Cal ${i}` }));
  const plans = Array.from({ length: a.plans }, (_, i) => ({ id: `plan${i}`, summary: PLAN }));
  w.google.calendars = [...plans.slice(0, 1), ...own, ...plans.slice(1)];
  a.calendars.forEach((n, i) => {
    const list = Array.from({ length: n }, (_, k) => eventAt(`e${i}-${k}`, NOW, 3 + k));
    w.google.events.set(`cal${i}`, list);
  });
  for (const [i] of plans.entries()) w.google.events.set(`plan${i}`, planEvents(a, i));
  const stored = (calendar: string, external: string) => ({
    source: "google",
    calendar_id: calendar,
    external_id: external,
    start_at: iso(NOW + HOUR),
  });
  // Half from calendars that are gone, half deleted from one that is still there.
  const lost = Array.from({ length: a.vanished }, (_, k) => {
    const calendar = k % 2 ? "cal0" : `old${k % 7}`;
    return stored(calendar, `${calendar}|event-with-a-long-google-id-${"x".repeat(40)}-${k}`);
  });
  // Still-listed calendars keep what they had; an event deleted there goes too.
  const kept = a.calendars.map((_, i) => stored(`cal${i}`, `cal${i}|deleted-there`));
  w.tables.set("calendar_events", [...lost, ...kept, stored("plan0", "plan0|busy")]);
  w.tables.set("calendars", [
    { source: "google", external_id: "old0" },
    { source: "google", external_id: "plan0" },
  ]);
  w.tables.set("settings", [
    { user_id: "u1", data: {}, google_plan_calendar: `plan${a.storedPlan}` },
  ]);
  w.tables.set(
    "plan_blocks",
    a.blocks.map((_, i) => ({
      id: `b${i}`,
      task_id: "t",
      start_at: iso(blockStart(i)),
      end_at: iso(blockStart(i) + HOUR),
      level: i % 2 ? "critical" : "ok",
      google_event_id: i % 3 ? "stale-id" : null,
    })),
  );
  return w;
}

const planCalendars = (w: World): GoogleCalendar[] =>
  w.google.calendars.filter((c) => c.summary === PLAN);

const blockOfEvents = (w: World) =>
  planCalendars(w)
    .flatMap((c) => w.google.events.get(c.id) ?? [])
    .map((e) => e.extendedProperties?.private.criticalBlock ?? "?")
    .sort();

const expectedRows = (w: World) =>
  w.google.calendars
    .filter((c) => c.summary !== PLAN)
    .flatMap((c) => (w.google.events.get(c.id) ?? []).map((e) => `${c.id}|${e.id}`))
    .sort();

const externalIds = (w: World, table: string) =>
  rowsOf(w, table)
    .map((r) => String(r.external_id))
    .sort();

const sync = async () => (await google.handle(post({}), ENV)).json();

/** Writes to Google's calendars and events (not the token, not watch channels). */
const googleWrites = (w: World) =>
  w.log.filter((c) => c.kind === "net" && c.writes).map((c) => `${c.op} ${c.target}`);

/** An `in (...)` of a delete goes in the URL: it must stay short whatever there is to delete. */
const URL_BUDGET = 16_000;

async function convergesAndStaysPut(a: Account) {
  const w = googleWorld(a);
  holder.world = w;
  const own = w.google.calendars.filter((c) => c.summary !== PLAN).map((c) => c.id);
  expect(await sync()).toMatchObject({ connected: true });
  expect(planCalendars(w)).toHaveLength(1);
  expect(blockOfEvents(w)).toEqual(a.blocks.map((_, i) => `b${i}`).sort());
  expect(externalIds(w, "calendar_events")).toEqual(expectedRows(w));
  expect(externalIds(w, "calendars")).toEqual([...own].sort());
  const long = w.log.filter((c) => c.op === "delete" && (c.list?.bytes ?? 0) > URL_BUDGET);
  expect(long).toEqual([]);
  w.log = [];
  await sync();
  expect(googleWrites(w)).toEqual([]);
}

describe("sincronizar con Google", () => {
  // PRs: #16, #22, #27, #51, #441
  it("deja un solo Plan y un evento por bloque, poda solo lo que no existe y la segunda vez no escribe", {
    timeout: 60_000,
  }, async () => {
    await fc.assert(fc.asyncProperty(account, convergesAndStaysPut), { numRuns: 80 });
  });
});

/** The stored «📚 Plan» calendar and the events it holds. */
const inUse = (w: World, id: string) => ({
  calendar: w.google.calendars.some((c) => c.id === id),
  events: (w.google.events.get(id) ?? []).map((e) => e.id),
});

describe("una lectura de la base que falla", () => {
  it("no toca el «📚 Plan» en uso ni sus eventos, haya los calendarios Plan que haya", {
    timeout: 60_000,
  }, async () => {
    const reads = new Set<string>();
    await fc.assert(
      fc.asyncProperty(account, fc.nat(2), fc.nat(20), async (a, stored, pick) => {
        const plans = Math.max(1, a.plans);
        const picked = { ...a, plans, storedPlan: stored % plans };
        const isRead = (op: string) => op === "select";
        holder.world = googleWorld(picked);
        await sync();
        const total = world().log.filter((c) => isRead(c.op)).length;
        const w = googleWorld(picked);
        holder.world = w;
        let seen = 0;
        w.before = (c) => {
          if (!isRead(c.op) || seen++ !== pick % total) return false;
          reads.add(c.target);
          return true;
        };
        const plan = `plan${picked.storedPlan}`;
        const before = inUse(w, plan);
        await sync();
        expect(inUse(w, plan)).toEqual(before);
      }),
      { numRuns: 120 },
    );
    expect([...reads].sort()).toEqual(["calendar_events", "plan_blocks", "settings"]);
  });
});

describe("un evento borrado mientras se sincroniza", () => {
  // PRs: #51
  it("borrarlo de nuevo cuenta como hecho", { timeout: 60_000 }, async () => {
    let raced = 0;
    await fc.assert(
      fc.asyncProperty(account, async (a) => {
        const w = googleWorld({ ...a, plans: 1, orphans: a.orphans + 1 });
        holder.world = w;
        // Someone else empties the Plan calendar right before the app deletes from it.
        w.before = (c) => {
          if (c.op === "DELETE" && c.target.includes("/events/")) {
            w.google.events.set("plan0", []);
            raced++;
          }
          return false;
        };
        expect(await sync()).toMatchObject({ connected: true });
      }),
      { numRuns: 30 },
    );
    expect(raced).toBeGreaterThan(0);
  });
});

const davEvent = fc.record({
  day: fc.integer({ min: 1, max: 20 }),
  location: fc.option(fc.constantFrom("Aula 1", "x".repeat(2000)), { nil: undefined }),
});
const davCalendar = fc.record({
  fails: fc.boolean(),
  events: fc.array(davEvent, { maxLength: 3 }),
});
const davAccount = fc.record({
  calendars: fc.array(davCalendar, { minLength: 1, maxLength: 5 }),
  /** The listing: whole, cut short, or with one calendar's propstat failed. */
  broken: fc.option(fc.oneof(fc.constant("cut"), fc.nat(4)), { nil: undefined }),
});
type DavAccount = typeof davAccount extends fc.Arbitrary<infer A> ? A : never;

const DAY_MS = 24 * HOUR;

function davWorld(a: DavAccount): World {
  const w = emptyWorld();
  w.secrets.set("icloud", JSON.stringify({ appleId: "a", appPassword: "b" }));
  w.dav.cut = a.broken === "cut";
  w.dav.calendars = a.calendars.map((c, i) => ({
    id: `c${i}`,
    name: `C ${i}`,
    fails: c.fails,
    unlisted: a.broken === i,
    events: c.events.map((e, k) => ({
      uid: `u${i}-${k}`,
      start: NOW + e.day * DAY_MS,
      end: NOW + e.day * DAY_MS + HOUR,
      location: e.location,
    })),
  }));
  // One stored event per calendar that iCloud no longer has, and a calendar that is gone.
  const stored = (id: string): Row => ({
    source: "icloud",
    calendar_id: davUrl(id),
    external_id: `${davUrl(id)}|old|`,
    start_at: iso(NOW + DAY_MS),
  });
  const ids = [...a.calendars.map((_, i) => `c${i}`), "removed"];
  w.tables.set("calendar_events", ids.map(stored));
  w.tables.set(
    "calendars",
    ids.map((id) => ({ source: "icloud", external_id: davUrl(id) })),
  );
  return w;
}

/** What must be stored afterwards, from what iCloud has and what could be read of it. */
function expectedDav(w: World, incomplete: boolean) {
  const listed = w.dav.calendars.filter((c) => !c.unlisted);
  const events = listed
    .filter((c) => !c.fails)
    .flatMap((c) => c.events.map((e) => `${davUrl(c.id)}|${e.uid}|`));
  const unread = w.dav.calendars.filter((c) => c.fails || c.unlisted).map((c) => c.id);
  const survivors = incomplete
    ? [...unread, "removed"]
    : unread.filter((id) => listed.some((c) => c.id === id));
  return [...events, ...survivors.map((id) => `${davUrl(id)}|old|`)].sort();
}

describe("sincronizar con iCloud", () => {
  // PRs: #15, #27
  it("lo que no se pudo leer queda como estaba y el resto se sincroniza igual", {
    timeout: 60_000,
  }, async () => {
    let partial = 0;
    await fc.assert(
      fc.asyncProperty(davAccount, async (a) => {
        const w = davWorld(a);
        holder.world = w;
        const incomplete =
          a.broken === "cut" || (typeof a.broken === "number" && a.broken < a.calendars.length);
        const res = await icloud.handle(post({}), ENV);
        expect(await res.json()).toMatchObject({ connected: true });
        expect(externalIds(w, "calendar_events")).toEqual(expectedDav(w, incomplete));
        const calendars = externalIds(w, "calendars");
        const listed = w.dav.calendars.filter((c) => !c.unlisted).map((c) => davUrl(c.id));
        expect(calendars).toEqual(expect.arrayContaining(listed));
        expect(calendars.includes(davUrl("removed"))).toBe(incomplete);
        if (a.calendars.some((c) => c.fails)) partial++;
      }),
      { numRuns: 120 },
    );
    expect(partial).toBeGreaterThan(0);
  });
});

/** The longest each text column may be, as the database's CHECKs say. */
function caps(table: string): [string, number][] {
  const file = "../../../supabase/migrations/20261128120000_size_limits.sql";
  const sql = readFileSync(new URL(file, import.meta.url), "utf8");
  const check = sql.split(`add constraint ${table}_limits check (`).at(1)?.split(");").at(0) ?? "";
  return [...check.matchAll(/length\((\w+)\) <= (\d+)/g)].map((m) => [String(m[1]), Number(m[2])]);
}

const long = fc
  .tuple(fc.constantFrom("x", "á", " "), fc.oneof(fc.nat(60), fc.integer({ min: 280, max: 5000 })))
  .map(([unit, n]) => `a${unit.repeat(n)}`);
const texts = fc.record({ calendar: long, color: long, title: long, location: long, link: long });
type Texts = typeof texts extends fc.Arbitrary<infer A> ? A : never;

function wordyWorld(t: Texts): World {
  const w = emptyWorld();
  w.secrets.set("google", "refresh");
  w.secrets.set("icloud", JSON.stringify({ appleId: "a", appPassword: "b" }));
  w.google.calendars = [{ id: "work", summary: t.calendar, backgroundColor: t.color }];
  const event = {
    ...eventAt("e", NOW, 5),
    summary: t.title,
    location: t.location,
    htmlLink: t.link,
  };
  w.google.events.set("work", [event]);
  const dav = {
    uid: "u",
    start: NOW + HOUR,
    end: NOW + 2 * HOUR,
    title: t.title,
    location: t.location,
  };
  w.dav.calendars = [{ id: "c", name: t.calendar, color: t.color, events: [dav] }];
  return w;
}

describe("lo que se sincroniza", () => {
  // PRs: #363
  it("entra en los topes de la base, por largo que venga del proveedor", {
    timeout: 60_000,
  }, async () => {
    const tables = ["calendar_events", "calendars"];
    await fc.assert(
      fc.asyncProperty(texts, async (t) => {
        const w = wordyWorld(t);
        holder.world = w;
        await sync();
        await icloud.handle(post({}), ENV);
        for (const table of tables) {
          const rows = rowsOf(w, table).map((r) => new Map(Object.entries(r)));
          expect(rows.length).toBeGreaterThanOrEqual(2);
          for (const [column, max] of caps(table)) {
            const worst = Math.max(...rows.map((r) => String(r.get(column) ?? "").length));
            expect({ column, over: worst > max }).toEqual({ column, over: false });
          }
        }
      }),
      { numRuns: 60 },
    );
    expect(tables.flatMap(caps).length).toBeGreaterThan(5);
  });
});
