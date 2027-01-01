import * as fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { busyWorld, type Call, ENV, post, rowsOf, type World } from "../src/propiedades/kitF.js";
import { fetchOf } from "../src/propiedades/kitFProviders.js";

const holder = vi.hoisted(() => ({ world: undefined as unknown }));
const world = () => holder.world as World;

vi.mock("@supabase/supabase-js", async () => {
  const kit = await import("../src/propiedades/kitF.js");
  return { createClient: () => kit.clientOf(() => holder.world as World) };
});
vi.mock("web-push", () => ({ sendNotification: () => Promise.resolve() }));

const google = await import("./google-sync.js");
const icloud = await import("./icloud-sync.js");
const account = await import("./account.js");
const widget = await import("./widget.js");
const webhook = await import("./google-webhook.js");
const cron = await import("./cron.js");
const travel = await import("./travel.js");
const transit = await import("./transit.js");
const syllabus = await import("./syllabus.js");
const csp = await import("./csp-report.js");
const { serverSync } = await import("./_lib/replan.js");
const { retryDelay } = await import("./_lib/google-api.js");

const NOW = Date.parse("2026-11-11T15:00:00Z");
const env = {
  ...ENV,
  appUrl: "https://app.test",
  vapidPublic: "p",
  vapidPrivate: "s",
  orsKey: "o",
};

/** Geocoder and routes, on top of the kit's Google and iCloud. */
function net(input: string | URL, init?: RequestInit): Promise<Response> {
  const url = String(input);
  if (url.includes("nominatim"))
    return Promise.resolve(Response.json([{ lat: "-34.9", lon: "-56.1" }]));
  if (url.includes("heigit")) {
    const durations = [
      [0, 600],
      [600, 0],
    ];
    return Promise.resolve(Response.json({ durations }));
  }
  if (url.includes("generativelanguage")) return Promise.resolve(Response.json({ models: [] }));
  return fetchOf(world)(input, init);
}

beforeAll(() => {
  retryDelay.ms = 0;
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  vi.stubGlobal("fetch", net);
  vi.stubEnv("SENTRY_DSN", env.sentryDsn);
  vi.spyOn(console, "error").mockImplementation(vi.fn());
  vi.spyOn(console, "warn").mockImplementation(vi.fn());
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function fresh(): World {
  const w = busyWorld(NOW);
  holder.world = w;
  travel.calls.reset();
  travel.resetGeocoder();
  syllabus.keyCalls.reset();
  syllabus.keySets.reset();
  webhook.byIp.reset();
  webhook.byChannel.reset();
  return w;
}

const noPause = () => Promise.resolve();
const hook = () =>
  webhook.handle(
    post("", {
      "x-goog-channel-id": "c0",
      "x-goog-channel-token": "s",
      "x-goog-resource-state": "exists",
    }),
    env,
  );
const tick = (path: (r: Request) => Promise<Response>) => path(post("", { "x-cron-key": "k" }));

interface Scenario {
  name: string;
  send: () => Promise<Response>;
  /** Only faults in these calls are in play (by default, all but Auth's own lookup). */
  only?: string[];
  /** Failures that do not matter here: the outcome is the same without that answer. */
  ignored?: string[];
  /** Failures that are reported while the request goes on and answers as usual. */
  reportedOnly?: string[];
  /** What this scenario's world has that the usual one does not. */
  prepare?: (w: World) => void;
}

/** The stored id of the «📚 Plan» calendar, which the usual world has as «plan». */
const storedPlan = (id: string | null) => (w: World) => {
  w.tables.set("settings", [{ user_id: "u1", data: {}, google_plan_calendar: id }]);
};

/** Only the cron needs the address, and it keeps the one it had. */
const GOOGLE_SYNC = { reportedOnly: ["rpc register_app_url"] };

const SCENARIOS: Scenario[] = [
  { name: "google-sync", send: () => google.handle(post({}), env), ...GOOGLE_SYNC },
  // The Plan in use is not the first one listed, and then none is stored yet.
  ...[storedPlan("plan-dup"), storedPlan(null)].map((prepare, i) => ({
    name: `google-sync, Plan ${i}`,
    send: () => google.handle(post({}), env),
    prepare,
    ...GOOGLE_SYNC,
  })),
  { name: "icloud-sync", send: () => icloud.handle(post({}), env) },
  {
    name: "icloud connect",
    send: () => icloud.handle(post({ action: "connect", appleId: "a", appPassword: "b" }), env),
  },
  { name: "icloud disconnect", send: () => icloud.handle(post({ action: "disconnect" }), env) },
  {
    name: "account revoke",
    send: () => account.handle(post({ action: "revoke", deletePlan: true }), env),
    // Without the stored Plan id every «📚 Plan» calendar is deleted anyway.
    ignored: ["select settings"],
  },
  {
    name: "account delete",
    send: () => account.handle(post({ action: "delete", deletePlan: false }), env),
  },
  { name: "widget create", send: () => widget.manage(post({ action: "create" }), env) },
  { name: "widget revoke", send: () => widget.manage(post({ action: "revoke" }), env) },
  { name: "widget read", send: () => widget.read(post({}), env), only: ["rpc widget_user"] },
  { name: "webhook", send: hook, only: ["select google_channels", "rpc claim_sync"] },
  {
    name: "cron",
    send: () => tick((r) => cron.handle(r, env)),
    only: ["rpc check_cron_key", "rpc connected_users", "select push_subscriptions"],
  },
  {
    name: "transit import",
    send: () => tick((r) => transit.handle(r, env)),
    only: ["rpc check_cron_key"],
  },
  { name: "transit status", send: () => transit.handle(post({ action: "status" }), env) },
  { name: "travel pairs", send: () => travel.handle(post({}), env, noPause) },
  {
    name: "travel spots",
    send: () => travel.handle(post({ spots: ["Herrera 565"] }), env, noPause),
  },
  { name: "gemini key status", send: () => syllabus.handle(post({ action: "key_status" }), env) },
  { name: "gemini key clear", send: () => syllabus.handle(post({ action: "clear_key" }), env) },
  {
    name: "gemini key save",
    send: () => syllabus.handle(post({ action: "set_key", key: "k".repeat(20) }), env),
  },
];

const nameOf = (c: Call) => `${c.op} ${c.target}`;
const inPlay = (s: Scenario, c: Call) =>
  c.kind !== "net" &&
  c.target !== "user_invited" &&
  (s.only?.includes(nameOf(c)) ?? !s.ignored?.includes(nameOf(c)));

/** Writes still allowed after a failure: letting go of a lock, and the twin of a pruning. */
const harmless = (failed: Call, c: Call) =>
  c.target === "finish_sync" ||
  (failed.op === "delete" &&
    c.op === "delete" &&
    failed.target === "calendar_events" &&
    c.target === "calendars");

/** A new world, as the scenario wants it. */
function worldOf(s: Scenario): World {
  const w = fresh();
  s.prepare?.(w);
  return w;
}

async function failingCall(s: Scenario, pick: number) {
  worldOf(s);
  await s.send();
  const candidates = world().log.flatMap((c, i) => (inPlay(s, c) ? [i] : []));
  const at = candidates.at(pick);
  if (at === undefined) return null;
  const w = worldOf(s);
  w.before = (_call, i) => i === at;
  const res = await s.send();
  const failed = w.log.at(at) as Call;
  const body = (await res.json()) as { ok?: boolean; connected?: boolean };
  // The last look for a disconnection does not undo a sync that went well: it is only reported.
  const lastLook =
    s.name.startsWith("icloud") &&
    failed.target === "get_oauth_token" &&
    !w.log.slice(at + 1).some((c) => c.target === "get_oauth_token");
  return {
    onlyReported: lastLook || !!s.reportedOnly?.includes(nameOf(failed)),
    where: `${s.name}: ${nameOf(failed)}`,
    answeredFailure: res.status >= 500 || body.ok === false || body.connected === false,
    reported: w.reports.length > 0,
    wentOn: w.log
      .slice(at + 1)
      .filter((c) => c.writes && !harmless(failed, c))
      .map(nameOf),
  };
}

describe("una falla de la base", () => {
  // PRs: #15, #137, #138, #139, #186
  it("en cualquier llamada, se contesta que falló, se reporta y no se sigue escribiendo", {
    timeout: 60_000,
  }, async () => {
    const seen = new Set<string>();
    // Every call of every scenario: drawn at random, some were never the one to fail.
    for (const s of SCENARIOS) {
      for (let pick = 0; ; pick++) {
        const got = await failingCall(s, pick);
        if (!got) break;
        const { onlyReported, where } = got;
        if (onlyReported) {
          expect({ where, reported: got.reported }).toEqual({ where, reported: true });
          continue;
        }
        seen.add(where);
        expect(got).toEqual({
          onlyReported,
          where,
          answeredFailure: true,
          reported: true,
          wentOn: [],
        });
      }
    }
    expect(seen.size).toBeGreaterThan(60);
  });
});

const POSTS = [google, icloud, account, widget, webhook, cron, travel, transit, syllabus, csp];
type Loose = (req: Request, ctx?: unknown) => Promise<Response>;

describe("el entorno", () => {
  // PRs: #19
  it("sale del proceso, sea cual sea el segundo argumento que pase la plataforma", {
    timeout: 60_000,
  }, async () => {
    vi.stubEnv("SUPABASE_URL", env.url);
    vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "pk");
    vi.stubEnv("SUPABASE_SECRET_KEY", "sk");
    vi.stubEnv("GOOGLE_CLIENT_ID", "id");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "s");
    vi.stubEnv("ORS_API_KEY", "o");
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...POSTS), fc.object(), async (route, context) => {
        fresh();
        const anonymous = () => post({}, { Authorization: "" });
        const handler = route.POST as Loose;
        const plain = await handler(anonymous());
        const platform = await handler(anonymous(), context);
        expect(platform.status).toBe(plain.status);
        expect(platform.status).not.toBe(503);
      }),
      { numRuns: 60 },
    );
  });
});

const SIGNED = [
  () => google.handle(post({}), env),
  () => icloud.handle(post({}), env),
  () => account.handle(post({ action: "delete" }), env),
  () => widget.manage(post({ action: "create" }), env),
  () => travel.handle(post({}), env, noPause),
  () => transit.handle(post({ action: "status" }), env),
  () => syllabus.handle(post({ action: "clear_key" }), env),
];

const authAnswer = fc.oneof(
  fc
    .integer({ min: 500, max: 599 })
    .map((status) => ({ error: { status, message: "x" }, expected: 503 })),
  fc.constantFrom(0, 429).map((status) => ({ error: { status, message: "x" }, expected: 503 })),
  fc.constant({
    error: { name: "AuthRetryableFetchError", message: "fetch failed" },
    expected: 503,
  }),
  fc
    .constantFrom(400, 401, 403, 404, 422)
    .map((status) => ({ error: { status, message: "x" }, expected: 401 })),
);

describe("quién llama", () => {
  // PRs: #139
  it("con Auth caído se contesta 503 y con un token malo 401, sin tocar nada", {
    timeout: 60_000,
  }, async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...SIGNED),
        authAnswer,
        async (send, { error, expected }) => {
          const w = fresh();
          w.authError = error;
          expect((await send()).status).toBe(expected);
          expect(w.log).toEqual([]);
        },
      ),
    );
  });
});

const SOURCES = [
  { source: "google", send: () => google.handle(post({}), env) },
  { source: "icloud", send: () => icloud.handle(post({}), env) },
  { source: "google", send: () => serverSync(env, "u1", NOW) },
  { source: "icloud", send: () => serverSync(env, "u1", NOW) },
];

/** What «Desconectar» does: the secret goes first, then what was imported. */
function disconnect(w: World, source: string) {
  w.secrets.delete(source);
  for (const table of ["calendar_events", "calendars"]) {
    w.tables.set(
      table,
      rowsOf(w, table).filter((r) => r.source !== source),
    );
  }
  if (source === "google") w.tables.set("google_channels", []);
}

const leftOf = (w: World, source: string) => [
  ...rowsOf(w, "calendar_events").filter((r) => r.source === source),
  ...rowsOf(w, "calendars").filter((r) => r.source === source),
  ...(source === "google" ? rowsOf(w, "google_channels") : []),
];

describe("desconectar", () => {
  // PRs: #441
  it("en cualquier punto de una sincronización no deja nada de ese origen", {
    timeout: 60_000,
  }, async () => {
    let midway = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...SOURCES),
        fc.nat(1000),
        async ({ source, send }, pick) => {
          fresh();
          await send();
          const at = pick % world().log.length;
          const w = fresh();
          w.before = (_call, i) => {
            if (i === at) disconnect(w, source);
            return false;
          };
          await send();
          expect(leftOf(w, source)).toEqual([]);
          if (at > 2) midway++;
        },
      ),
      { numRuns: 150 },
    );
    expect(midway).toBeGreaterThan(0);
  });
});
