import * as fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { clientOf, ENV, emptyWorld, post, rowsOf, type World } from "../src/propiedades/kitF.js";
import { fetchOf } from "../src/propiedades/kitFProviders.js";

const holder = vi.hoisted(() => ({ world: undefined as unknown }));
const world = () => holder.world as World;

vi.mock("@supabase/supabase-js", async () => {
  const kit = await import("../src/propiedades/kitF.js");
  return { createClient: () => kit.clientOf(() => holder.world as World) };
});

const widget = await import("./widget.js");
const webhook = await import("./google-webhook.js");
const travel = await import("./travel.js");
const transit = await import("./transit.js");
const syllabus = await import("./syllabus.js");
const { fakeFetch } = await import("./_lib/fake-providers.js");
const { importSource } = await import("./_lib/transit/import.js");
const { resetTransitCache } = await import("./_lib/transit/store.js");

const NOW = Date.parse("2026-11-10T12:00:00Z");
const env = { ...ENV, orsKey: "o", geminiKey: "gk" };

/** How Gemini answers one model's call: a status, or nothing in time. */
type Answer = number | "hang";
let gemini: Answer[] = [];
const geocoded = Response.json.bind(Response);

function geminiAnswer(init?: RequestInit): Promise<Response> {
  const next = gemini.shift() ?? 200;
  if (next === "hang" && init?.signal) {
    return Promise.reject(new DOMException("late", "TimeoutError"));
  }
  const text = JSON.stringify({ subject: "S", units: [{ title: "U", hours: 2 }], assessments: [] });
  const body = { candidates: [{ content: { parts: [{ text }] } }] };
  return Promise.resolve(geocoded(body, { status: next === "hang" ? 200 : next }));
}

function net(input: string | URL, init?: RequestInit): Promise<Response> {
  const url = String(input);
  if (url.includes("generativelanguage")) return geminiAnswer(init);
  if (url.includes("heigit")) return Promise.resolve(geocoded({ durations: [] }));
  if (url.includes("nominatim")) return Promise.resolve(geocoded([]));
  return fetchOf(world)(input, init);
}

const feed: World = emptyWorld();

beforeAll(async () => {
  holder.world = feed;
  resetTransitCache();
  await importSource(
    clientOf(() => feed) as never,
    "dnt",
    fakeFetch(fetch, () => NOW),
  );
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  vi.stubGlobal("fetch", net);
  vi.spyOn(console, "error").mockImplementation(vi.fn());
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function fresh(): World {
  const w = emptyWorld();
  w.tables.set("transit_feed", rowsOf(feed, "transit_feed"));
  w.tables.set("google_channels", []);
  holder.world = w;
  gemini = [];
  travel.calls.reset();
  travel.resetGeocoder();
  transit.plans.reset();
  syllabus.reads.reset();
  syllabus.keySets.reset();
  syllabus.keyCalls.reset();
  webhook.byIp.reset();
  webhook.byChannel.reset();
  return w;
}

const client = clientOf(world);
const caller = (uid: string) => ({ uid, user: client, admin: client }) as never;

/** A request body of about `size` bytes, sent whole or in chunks without a content-length. */
function sized(size: number, chunked: boolean): Request {
  const text = JSON.stringify({ action: "status", pad: "x".repeat(size) });
  const init = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer t",
      ...(chunked ? {} : { "content-length": String(text.length) }),
    },
    body: chunked ? new Blob([text]).stream() : text,
    duplex: "half",
  };
  return new Request("https://app.test/api/transit", init);
}

const trip = {
  action: "plan",
  from: { lat: -34.849, lon: -56.162 },
  to: { lat: -34.849, lon: -56.058 },
  date: "2026-11-10",
  time: "09:00",
  mode: "arrive",
};
/** In the area, but with no stop anywhere near. */
const nowhere = { ...trip, from: { lat: -34.6, lon: -56.4 }, to: { lat: -34.6, lon: -56.2 } };
const PDF = `JVBE${"A".repeat(40)}`;

/** `good` spends one of the budget; `bad` is refused for nothing; `free` costs nothing. */
type Kind = "good" | "bad" | "free";

interface Endpoint {
  name: string;
  perMinute: number;
  /** Status of a request of this kind that is within the budget. */
  send: (kind: Kind, n: number) => Promise<Response>;
  kinds: Kind[];
}

const ENDPOINTS: Endpoint[] = [
  {
    name: "transit",
    perMinute: 10,
    kinds: ["good", "bad", "free"],
    send: (kind, n) => {
      const bad = [{ ...trip, time: "25:99" }, { action: "nada" }, "{", { ...trip, date: 3 }];
      const body = kind === "good" ? trip : kind === "free" ? nowhere : bad.at(n % bad.length);
      return transit.handle(post(body), env, NOW);
    },
  },
  {
    name: "travel",
    perMinute: 10,
    kinds: ["good", "bad"],
    send: (kind, n) => {
      const bad = [{ pairs: [] }, { spots: "x" }, { spots: [""] }, { pairs: [{ from: "a" }] }];
      return travel.handle(post(kind === "good" ? {} : bad.at(n % bad.length)), env);
    },
  },
  {
    name: "syllabus",
    perMinute: 5,
    kinds: ["good", "bad", "free"],
    send: (kind, n) => {
      const bad = ["", "hola", btoa("GIF89a"), "JVBE con espacios", "JVBE<html>"];
      // Both models retired: the reading never happened.
      if (kind === "free") gemini = [404, 404];
      return syllabus.handle(
        post({ pdf: kind === "bad" ? bad.at(n % bad.length) : PDF }),
        env,
        NOW,
      );
    },
  },
];

const history = fc.array(
  fc.tuple(fc.constantFrom<Kind>("good", "good", "bad", "free"), fc.nat(9)),
  {
    maxLength: 30,
  },
);

async function follows(e: Endpoint, steps: [Kind, number][]): Promise<boolean> {
  fresh();
  let used = 0;
  let refused = false;
  // The history, then enough good ones to run into the limit whatever it spent.
  const all = [...steps, ...Array.from({ length: 11 }, (): [Kind, number] => ["good", 0])];
  for (const [wanted, n] of all) {
    const kind = e.kinds.includes(wanted) ? wanted : "bad";
    const res = await e.send(kind, n);
    const over = kind !== "bad" && used >= e.perMinute;
    expect({ kind, limited: res.status === 429 }).toEqual({ kind, limited: over });
    if (over) {
      expect(res.headers.get("retry-after")).toBe("60");
      refused = true;
    } else if (kind === "bad") {
      expect([400, 413, 422]).toContain(res.status);
    } else if (kind === "good") {
      expect(res.status).toBe(200);
      used++;
    } else {
      expect([422, 503]).toContain(res.status);
    }
  }
  return refused;
}

describe("el cupo por persona", () => {
  // PRs: #107, #134, #186
  it("solo lo gasta lo que se calcula, y pasado el cupo se contesta 429 con Retry-After", {
    timeout: 60_000,
  }, async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...ENDPOINTS), history, async (e, steps) => {
        expect(await follows(e, steps)).toBe(true);
      }),
      { numRuns: 45 },
    );
  });
});

describe("el tope de tamaño de ómnibus", () => {
  // PRs: #102
  it("un cuerpo de más de 4 KB, con o sin content-length, recibe 413", {
    timeout: 60_000,
  }, async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 20_000 }), fc.boolean(), async (size, chunked) => {
        fresh();
        const res = await transit.handle(sized(size, chunked), env, NOW);
        const whole = JSON.stringify({ action: "status", pad: "" }).length + size;
        expect(res.status).toBe(whole > 4096 ? 413 : 200);
      }),
    );
  });
});

const notAnAction = fc.oneof(
  fc.string().filter((s) => s !== "create" && s !== "revoke"),
  fc.constantFrom("Create", "create ", "revocar", "rotate"),
);
const badBody = fc.oneof(
  notAnAction.map((action) => ({ body: { action } as unknown, type: "application/json" })),
  fc
    .anything()
    .map((x) => ({ body: String(JSON.stringify([x])) as unknown, type: "application/json" })),
  fc.string().map((s) => ({ body: `{${s}` as unknown, type: "application/json" })),
  fc.constant({ body: { action: "create" } as unknown, type: "text/plain" }),
);

describe("el token del widget", () => {
  // PRs: #134
  it("un pedido que no es crear ni revocar recibe 400 y no lo toca", {
    timeout: 60_000,
  }, async () => {
    await fc.assert(
      fc.asyncProperty(badBody, async ({ body, type }) => {
        const w = fresh();
        const res = await widget.manage(post(body, { "Content-Type": type }), env);
        expect(res.status).toBe(400);
        expect(w.log.filter((c) => c.writes)).toEqual([]);
      }),
    );
  });
});

const answer = fc.constantFrom<Answer>(200, 400, 404, 429, 500, 503, "hang");
const reading = fc.tuple(answer, answer);

/** What a reading should answer, and whether Gemini may have worked on the PDF. */
function expectedReading([first, second]: [Answer, Answer], forced: boolean) {
  let worked = false;
  for (const a of forced ? [first] : [first, second]) {
    if (a === "hang") return { status: 503, error: "gemini_busy", spent: true };
    if (a === 404 && forced) return { status: 503, error: "model_unavailable", spent: false };
    if (a === 200) return { status: 200, error: undefined, spent: true };
    if (a === 400) return { status: 502, error: "gemini_error", spent: true };
    worked ||= a !== 404;
  }
  return { status: 503, error: "gemini_busy", spent: worked };
}

describe("leer un programa con Gemini", () => {
  // PRs: #135, #136, #137
  it("lo que no contesta es gemini_busy y el cupo vuelve solo si Gemini no trabajó", {
    timeout: 60_000,
  }, async () => {
    let returned = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.array(reading, { minLength: 6, maxLength: 14 }),
        fc.boolean(),
        async (all, forced) => {
          fresh();
          let used = 0;
          for (const answers of all) {
            gemini = [...answers];
            const res = await syllabus.handle(
              post({ pdf: PDF }),
              forced ? { ...env, geminiModel: "m" } : env,
              NOW,
            );
            if (used >= 5) {
              expect(res.status).toBe(429);
              continue;
            }
            const want = expectedReading(answers, forced);
            const body = (await res.json()) as { error?: string };
            expect({ status: res.status, error: body.error }).toEqual({
              status: want.status,
              error: want.error,
            });
            if (want.spent) used++;
            else returned++;
          }
        },
      ),
      { numRuns: 80 },
    );
    expect(returned).toBeGreaterThan(0);
  });
});

const KEY_ANSWERS = new Map<Answer, { status: number; stored: boolean }>([
  [200, { status: 200, stored: true }],
  [400, { status: 400, stored: false }],
  [429, { status: 503, stored: false }],
  [500, { status: 503, stored: false }],
  ["hang", { status: 503, stored: false }],
]);

describe("la clave de Gemini", () => {
  // PRs: #135
  it("guardar, mirar y borrar tienen cupo; sin respuesta de Gemini no se guarda", {
    timeout: 60_000,
  }, async () => {
    const step = fc.tuple(
      fc.constantFrom("set_key", "set_key", "key_status", "clear_key"),
      fc.constantFrom(...KEY_ANSWERS.keys()),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 50 }), async (steps) => {
        const w = fresh();
        let sets = 0;
        let others = 0;
        for (const [action, gem] of steps) {
          gemini = [gem];
          w.secrets.clear();
          const res = await syllabus.handle(
            post({ action, key: "AIza-una-clave-larga" }),
            env,
            NOW,
          );
          const saving = action === "set_key";
          const over = saving ? sets++ >= 5 : others++ >= 30;
          const want = saving ? KEY_ANSWERS.get(gem) : { status: 200, stored: false };
          expect(res.status).toBe(over ? 429 : want?.status);
          expect(w.secrets.has("gemini")).toBe(!over && want?.stored);
        }
      }),
      { numRuns: 60 },
    );
  });
});

describe("traslados a la vez", () => {
  // PRs: #197
  it("de varios pedidos simultáneos de una persona pasa uno, y los otros no gastan cupo", {
    timeout: 60_000,
  }, async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom("ana", "beto", "caro"), { minLength: 2, maxLength: 12 }),
        async (uids) => {
          fresh();
          const ask = (uid: string) => travel.travelFor(caller(uid), env, {});
          const all = await Promise.all(uids.map(ask));
          const served = uids.filter((_, i) => all.at(i)?.status === 200);
          expect([...served].sort()).toEqual([...new Set(uids)].sort());
          for (const res of all.filter((r) => r.status !== 200)) {
            expect(res.status).toBe(429);
            expect(res.headers.get("retry-after")).not.toBeNull();
          }
          for (const uid of new Set(uids)) {
            let more = 0;
            while ((await ask(uid)).status === 200) more++;
            expect(more).toBe(9);
          }
        },
      ),
      { numRuns: 30 },
    );
  });
});

const burst = fc.record({
  channel: fc.constantFrom("a", "b", "c", "d", "e", "f"),
  ip: fc.constantFrom("1.1.1.1", "2.2.2.2"),
  times: fc.integer({ min: 1, max: 60 }),
});

describe("el webhook de Google", () => {
  // PRs: #139
  it("pasado el tope de un canal o de una dirección no se consulta la base", {
    timeout: 60_000,
  }, async () => {
    let limited = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(burst, { minLength: 1, maxLength: 8 }), async (bursts) => {
        const w = fresh();
        const byIp = new Map<string, number>();
        const byChannel = new Map<string, number>();
        const within = (m: Map<string, number>, k: string, max: number) => {
          const n = m.get(k) ?? 0;
          m.set(k, Math.min(max, n + 1));
          return n < max;
        };
        let lookups = 0;
        for (const { channel, ip, times } of bursts) {
          for (let i = 0; i < times; i++) {
            const headers = {
              "x-goog-channel-id": channel,
              "x-goog-channel-token": "s",
              "x-forwarded-for": ip,
            };
            const res = await webhook.handle(post("", headers), env);
            const allowed = within(byIp, ip, 120) && within(byChannel, channel, 30);
            expect(res.status).toBe(allowed ? 404 : 429);
            if (allowed) lookups++;
            else limited++;
          }
        }
        expect(w.log).toHaveLength(lookups);
      }),
      { numRuns: 25 },
    );
    expect(limited).toBeGreaterThan(0);
  });
});
