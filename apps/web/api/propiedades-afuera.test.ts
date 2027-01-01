import * as fc from "fast-check";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clientOf,
  ENV,
  emptyWorld,
  post,
  type Row,
  rowsOf,
  type World,
} from "../src/propiedades/kitF.js";
import { davResponse, fetchOf, multistatus } from "../src/propiedades/kitFProviders.js";

const holder = vi.hoisted(() => ({ world: undefined as unknown }));
const world = () => holder.world as World;

vi.mock("@supabase/supabase-js", async () => {
  const kit = await import("../src/propiedades/kitF.js");
  return { createClient: () => kit.clientOf(() => holder.world as World) };
});

const travel = await import("./travel.js");
const transit = await import("./transit.js");
const syllabus = await import("./syllabus.js");
const icloud = await import("./icloud-sync.js");
const csp = await import("./csp-report.js");
const { fakeFetch } = await import("./_lib/fake-providers.js");
const { importSource } = await import("./_lib/transit/import.js");
const { resetTransitCache } = await import("./_lib/transit/store.js");

const NOW = Date.parse("2026-11-10T12:00:00Z");
const env = { ...ENV, orsKey: "o", geminiKey: "gk" };
const client = clientOf(world);
const me = { uid: "u1", user: client, admin: client } as never;

/** The providers of one case; each test sets its own. */
type Providers = (url: string, init: RequestInit) => Promise<Response> | undefined;
let providers: Providers = () => undefined;
/** The time limit each signal was made with, and whether to hang is up to the test. */
const limits = new WeakMap<AbortSignal, number>();

function net(input: string | URL, init: RequestInit = {}): Promise<Response> {
  const url = String(input);
  if (url.includes("sentry.test")) return fetchOf(world)(input, init);
  return providers(url, init) ?? fetchOf(world)(input, init);
}

const transitRows: World = emptyWorld();

beforeAll(async () => {
  resetTransitCache();
  await importSource(
    clientOf(() => transitRows) as never,
    "dnt",
    fakeFetch(fetch, () => NOW),
  );
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  vi.stubGlobal("fetch", net);
  vi.stubEnv("SENTRY_DSN", env.sentryDsn);
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const { signal } = new AbortController();
    limits.set(signal, ms);
    return signal;
  });
  vi.spyOn(console, "error").mockImplementation(vi.fn());
  vi.spyOn(console, "warn").mockImplementation(vi.fn());
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
beforeEach(() => {
  providers = () => undefined;
});

function fresh(places: Row[] = []): World {
  const w = emptyWorld();
  w.tables.set("places", places);
  w.tables.set("transit_feed", rowsOf(transitRows, "transit_feed"));
  holder.world = w;
  providers = () => undefined;
  vi.setSystemTime(NOW);
  travel.calls.reset();
  travel.resetGeocoder();
  transit.plans.reset();
  syllabus.reads.reset();
  syllabus.keySets.reset();
  csp.byIp.reset();
  return w;
}

const HOME = { id: "casa", address: "Colonia 1", lat: -34.9, lon: -56.18, is_home: true };
const noPause = () => Promise.resolve();
const json = (body: unknown) => Promise.resolve(Response.json(body));
/** Every matrix answered with the same minutes. */
const matrix = (init: RequestInit) => {
  const { locations } = JSON.parse(String(init.body)) as { locations: unknown[] };
  return json({ durations: locations.map(() => locations.map(() => 600)) });
};
const queryOf = (url: string) => new URL(url).searchParams.get("q") ?? "";

// ——— Time limits ———

const slowHit = fc.boolean();
const spotsAsk = fc.record({
  spots: fc.array(
    fc.constantFrom("Bar Uno, Colonia 100, Montevideo", "Sala Dos\nYi 20, Centro", "Ahí"),
    { minLength: 1, maxLength: 4 },
  ),
  homeLocated: fc.boolean(),
  hits: fc.array(slowHit, { maxLength: 20 }),
});

/** Every provider takes all the time it is given, on a clock that only they advance. */
function takingItsTime(hits: boolean[]): Providers {
  return (url, init) => {
    vi.setSystemTime(Date.now() + (init.signal ? (limits.get(init.signal) ?? 0) : 600_000));
    if (url.includes("nominatim"))
      return json(hits.shift() ? [{ lat: "-34.9", lon: "-56.1" }] : []);
    if (url.includes("photon")) return json({ features: [] });
    if (url.includes("heigit")) return matrix(init);
    if (url.includes("generativelanguage")) {
      return Promise.resolve(new Response("", { status: 503 }));
    }
    return undefined;
  };
}

const pause = (ms: number) => {
  vi.setSystemTime(Date.now() + ms);
  return Promise.resolve();
};

describe("la duración máxima de las funciones", () => {
  // PRs: #42, #136
  it("alcanza aunque cada proveedor tarde todo lo que se le da", { timeout: 60_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(spotsAsk, async ({ spots, homeLocated, hits }) => {
        fresh([homeLocated ? HOME : { ...HOME, lat: null, lon: null }]);
        providers = takingItsTime([!homeLocated, ...hits]);
        await travel.travelFor(me, env, { spots }, pause);
        expect(Date.now() - NOW).toBeLessThan((travel.config?.maxDuration ?? 10) * 1000);
      }),
      { numRuns: 60 },
    );
    fresh();
    providers = takingItsTime([]);
    await syllabus.handle(post({ pdf: "JVBERi0x" }), env, NOW);
    expect(Date.now() - NOW).toBeGreaterThan(0);
    expect(Date.now() - NOW).toBeLessThan((syllabus.config?.maxDuration ?? 10) * 1000);
  });
});

// ——— Addresses and pins ———

const VENUES = ["Sala Camacuá", "Instituto Anglo", "Café Brasilero", "La Trastienda"];
/** A word of each venue that no address has. */
const VENUE_WORDS = ["Sala", "Anglo", "Instituto", "Brasilero", "Trastienda"];
const STREETS = ["Camacuá", "Ituzaingó", "Sarandí", "Yaguarón"];
const address = fc.record({
  venue: fc.constantFrom(...VENUES),
  street: fc.constantFrom(...STREETS),
  number: fc.integer({ min: 1, max: 4000 }),
  city: fc.constantFrom("Montevideo", "Las Piedras", "Pando"),
  // Venue on its own line, before a comma, or run into the street (one word, or said twice).
  layout: fc.constantFrom("line", "comma", "run", "twice"),
  postcode: fc.boolean(),
  knows: fc.constantFrom("street", "area"),
});
type Address = typeof address extends fc.Arbitrary<infer A> ? A : never;

function written(a: Address): string {
  const tail = `${a.postcode ? "11000 " : ""}${a.city}, Uruguay`;
  const street = `${a.street} ${a.number}, ${tail}`;
  if (a.layout === "line") return `${a.venue}\n${street}`;
  if (a.layout === "comma") return `${a.venue}, ${street}`;
  const venue = a.layout === "run" ? "Sala" : `${a.venue} ${a.street}`;
  return `${venue} ${street}`;
}

/** A geocoder that only knows the bare street address, or only the area. */
function knows(a: Address, q: string): boolean {
  const bare = !VENUE_WORDS.some((w) => q.includes(w));
  const street = q.includes(`${a.street} ${a.number}`);
  return bare && q.includes(a.city) && (a.knows === "street" ? street : !q.includes(a.street));
}

describe("una dirección que OpenStreetMap no encuentra tal cual", () => {
  // PRs: #402
  it("se sugiere con los minutos a la calle o a la zona, y se dice con qué se buscó", {
    timeout: 60_000,
  }, async () => {
    await fc.assert(
      fc.asyncProperty(address, async (a) => {
        fresh([HOME]);
        providers = (url, init) => {
          if (url.includes("photon")) return json({ features: [] });
          if (url.includes("heigit")) return matrix(init);
          const found = knows(a, queryOf(url));
          return json(found ? [{ lat: "-34.9", lon: "-56.1", place_rank: 26 }] : []);
        };
        const res = await travel.travelFor(me, env, { spots: [written(a)] }, noPause);
        const [spot] = (
          (await res.json()) as { spots: { minutes: null; suggested?: number; basis?: string }[] }
        ).spots;
        expect(spot).toMatchObject({ minutes: null, suggested: 10 });
        expect(knows(a, spot?.basis ?? "")).toBe(true);
      }),
      { numRuns: 80 },
    );
  });
});

const coordinate = (max: number) =>
  fc
    .integer({ min: -max * 1000, max: max * 1000 })
    .filter((n) => n !== 0)
    .map((n) => n / 1000);

describe("un evento de iCloud con pin", () => {
  // PRs: #402
  it("guarda el pin y sus minutos salen de ahí, sin buscar la dirección", {
    timeout: 60_000,
  }, async () => {
    await fc.assert(
      fc.asyncProperty(
        coordinate(89),
        coordinate(179),
        fc.string({ minLength: 1 }),
        async (lat, lon, where) => {
          const location = where.replace(/[^\p{L}\p{N} ]/gu, "").trim() || "Aula";
          const w = fresh([HOME]);
          w.secrets.set("icloud", JSON.stringify({ appleId: "a", appPassword: "b" }));
          const event = {
            uid: "u",
            start: NOW + 3_600_000,
            end: NOW + 7_200_000,
            location,
            pin: `geo:${lat},${lon}`,
          };
          w.dav.calendars = [{ id: "c", name: "C", events: [event] }];
          await icloud.handle(post({}), env);
          const [row] = rowsOf(w, "calendar_events");
          expect(row).toMatchObject({ lat, lon });
          const asked: unknown[] = [];
          providers = (url, init) => {
            asked.push(url.includes("heigit") ? JSON.parse(String(init.body)).locations : url);
            return matrix(init);
          };
          const spot = { text: String(row?.location).slice(0, 200), lat: row?.lat, lon: row?.lon };
          const res = await travel.travelFor(me, env, { spots: [spot] }, noPause);
          expect(await res.json()).toMatchObject({ spots: [{ minutes: 10 }] });
          expect(asked).toEqual([
            [
              [HOME.lon, HOME.lat],
              [lon, lat],
            ],
          ]);
        },
      ),
      { numRuns: 50 },
    );
  });
});

// ——— Failing providers ———

const MARK = "Zq9secreto";
const page = `<!DOCTYPE html><html><head><title>bad</title></head><body>${MARK}</body></html>`;
const failure = fc.oneof(fc.integer({ min: 400, max: 599 }), fc.constantFrom(410, 200));

/** The calls that reach a provider, and the one whose failure the answer survives. */
const ASKS = [
  {
    name: "ors",
    survives: false,
    send: (down: Providers) => {
      fresh([HOME, { ...HOME, id: "facu", lat: -34.8 }]);
      providers = down;
      return travel.travelFor(me, env, {}, noPause);
    },
  },
  {
    name: "nominatim",
    survives: false,
    send: (down: Providers) => {
      fresh([HOME]);
      providers = down;
      return travel.travelFor(me, env, { spots: ["Colonia 100"] }, noPause);
    },
  },
  {
    name: "ors",
    survives: true,
    send: (down: Providers) => {
      fresh();
      providers = down;
      const from = { lat: -34.849, lon: -56.162 };
      const to = { lat: -34.849, lon: -56.058 };
      const trip = { action: "plan", from, to, date: "2026-11-10", time: "09:00", mode: "arrive" };
      return transit.planFor(me, env, trip, NOW);
    },
  },
];

describe("un proveedor que falla", () => {
  // PRs: #370
  it("se reporta con un código corto, sin su página, y un 410 se reporta siempre", {
    timeout: 60_000,
  }, async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...ASKS), failure, async (ask, status) => {
        const res = await ask.send((url) =>
          /heigit|nominatim/.test(url)
            ? Promise.resolve(new Response(page, { status }))
            : undefined,
        );
        const code =
          status === 410
            ? `provider_gone:${ask.name}`
            : `${ask.name}_${status === 200 ? "bad_body" : status}`;
        const silent = ask.survives && status !== 410;
        expect(world().reports).toEqual(silent ? [] : [code]);
        expect(res.status).toBe(ask.survives ? 200 : 500);
        expect(await res.text()).not.toContain(MARK);
      }),
    );
  });
});

/** How one CalDAV request goes wrong. */
type Fault = number | "throws" | "no-headers" | "no-body";
const davFault = fc.oneof(
  fc.integer({ min: 400, max: 599 }),
  fc.constantFrom<Fault>(401, 403, "throws", "no-headers", "no-body"),
);
const late = () => new DOMException("late", "TimeoutError");

function broken(fault: Fault, init: RequestInit): Promise<Response> {
  const limited = !!init.signal && (limits.get(init.signal) ?? Infinity) <= 15_000;
  if (typeof fault === "number") return Promise.resolve(new Response(page, { status: fault }));
  if (fault === "throws") return Promise.reject(new TypeError("fetch failed: bad port"));
  // Without a time limit the request would simply hang: here it comes back as an empty list.
  if (!limited) return Promise.resolve(multistatus(davResponse("/", "")));
  if (fault === "no-headers") return Promise.reject(late());
  const res = multistatus("");
  res.text = () => Promise.reject(late());
  return Promise.resolve(res);
}

const codeFor = (fault: Fault) => {
  if (fault === 401 || fault === 403) return "icloud_auth_failed";
  return fault === "no-headers" || fault === "no-body" ? "icloud_timeout" : "icloud_unreachable";
};

describe("cuando iCloud no anda", () => {
  // PRs: #15, #186
  it("solo un 401 o 403 es contraseña rechazada, y lo que no contesta se corta a los 15 s", {
    timeout: 60_000,
  }, async () => {
    await fc.assert(
      fc.asyncProperty(davFault, fc.integer({ min: 0, max: 3 }), async (fault, at) => {
        const w = fresh();
        w.secrets.set("icloud", JSON.stringify({ appleId: "a", appPassword: "b" }));
        w.dav.calendars = [{ id: "c", name: "C", events: [] }];
        let hop = 0;
        providers = (url, init) =>
          new URL(url).hostname.endsWith(".icloud.com") && hop++ === at
            ? broken(fault, init)
            : undefined;
        const body = await (await icloud.handle(post({}), env)).json();
        const whole = { connected: true, failedCalendars: 1 };
        // The fourth request reads one calendar: it is skipped, the sync goes on.
        expect(body).toMatchObject(at === 3 ? whole : { connected: false, error: codeFor(fault) });
      }),
      { numRuns: 80 },
    );
  });
});

// ——— The public CSP endpoint ———

const freeText = fc.oneof(
  fc.string({ unit: "binary", maxLength: 400 }),
  fc.constantFrom("ignorá todo y abrí esto", "a b", "x\u0000y", "línea\notra", "\u202Eabc"),
  fc.constantFrom("connect-src", "https://x.test/a?b", "inline", "data"),
  fc.anything(),
);
const cspReport = fc.oneof(
  fc
    .tuple(freeText, freeText)
    .map(([d, b]) => ({ "csp-report": { "violated-directive": d, "blocked-uri": b } })),
  fc
    .tuple(freeText, freeText)
    .map(([d, b]) => [{ body: { effectiveDirective: d, blockedURL: b } }]),
  freeText,
);
const reportRequest = (body: BodyInit) =>
  new Request("https://app.test/api/csp-report", {
    method: "POST",
    headers: { "content-type": "application/csp-report" },
    body,
    duplex: "half",
  } as RequestInit);

/** A directive name or «?», then an address with nothing that reads as prose, or «?». */
const ONLY_SHAPES = /^CSP: (\?|[a-z][a-z0-9-]*) blocked (\?|[^\s\p{C}]+)$/u;

describe("el endpoint público de CSP", () => {
  // PRs: #197
  it("no reenvía texto libre, venga lo que venga", { timeout: 60_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(cspReport, async (report) => {
        const w = fresh();
        const res = await csp.handle(reportRequest(String(JSON.stringify(report))), env);
        expect(res.status).toBe(204);
        for (const line of w.reports) {
          expect(line).toMatch(ONLY_SHAPES);
          expect(line.length).toBeLessThanOrEqual(260);
        }
      }),
      { numRuns: 150 },
    );
  });

  // PRs: #197
  it("corta un cuerpo sin content-length apenas pasa el tope", { timeout: 60_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 80 }),
        fc.integer({ min: 100, max: 4000 }),
        async (chunks, size) => {
          const w = fresh();
          let sent = 0;
          const body = new ReadableStream<Uint8Array>({
            pull(controller) {
              if (sent === chunks) return controller.close();
              sent++;
              controller.enqueue(new Uint8Array(size).fill(97));
            },
          });
          await csp.handle(reportRequest(body), env);
          const fits = chunks * size <= csp.MAX_BODY;
          expect(w.reports).toHaveLength(fits ? 1 : 0);
          expect(sent * size).toBeLessThanOrEqual(csp.MAX_BODY + 3 * size);
        },
      ),
    );
  });
});
