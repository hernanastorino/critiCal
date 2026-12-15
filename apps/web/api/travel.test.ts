import { afterEach, describe, expect, it, vi } from "vitest";

const writes: { table: string; op: string; payload: unknown }[] = [];
let places: Record<string, unknown>[] = [];
let manual: Record<string, unknown>[] = [];
let manualError: Error | null = null;

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u1" } }, error: null }) },
    rpc: async () => ({ data: true, error: null }),
    from: (table: string) => ({
      select: () => {
        const result = { data: table === "places" ? places : manual, error: null };
        return Object.assign(Promise.resolve(result), {
          eq: async () => ({ ...result, error: manualError }),
        });
      },
      update: (payload: unknown) => ({
        eq: async () => {
          writes.push({ table, op: "update", payload });
          return { error: null };
        },
      }),
      delete: () => {
        const filters: unknown[] = [];
        const chain = {
          eq: (_c: string, v: unknown) => {
            filters.push(v);
            if (filters.length === 3) {
              writes.push({ table, op: "delete", payload: filters });
              return Promise.resolve({ error: null });
            }
            return chain;
          },
        };
        return chain;
      },
      upsert: async (payload: unknown) => {
        writes.push({ table, op: "upsert", payload });
        return { error: null };
      },
    }),
  }),
}));

const { calls, config, handle, resetGeocoder } = await import("./travel.js");
const { SPOTS_TIMEOUT_MS } = await import("../src/remote.js");
const env = { url: "u", publishable: "p", secret: "s", orsKey: "ors" };
const req = (body?: unknown) =>
  new Request("https://app/api/travel", {
    method: "POST",
    headers: { Authorization: "Bearer t" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

afterEach(() => {
  vi.unstubAllGlobals();
  writes.length = 0;
  resetGeocoder();
  calls.reset();
});

describe("event addresses", () => {
  it("may run longer than the app waits for it", () => {
    expect(config.maxDuration * 1000).toBeGreaterThan(SPOTS_TIMEOUT_MS);
  });

  it("times them from home, the longer way, storing nothing", async () => {
    places = [
      { id: "casa", address: "Casa 1", lat: -34.8, lon: -56.2, is_home: true },
      { id: "facu", address: null, lat: -34.9, lon: -56.1, is_home: false },
    ];
    const pauses: number[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (String(url).includes("nominatim"))
        return Response.json(String(url).includes("Anglo") ? [{ lat: "-34.7", lon: "-56.3" }] : []);
      expect(JSON.parse(String(init?.body)).locations).toEqual([
        [-56.2, -34.8],
        [-56.3, -34.7],
      ]);
      return Response.json({
        durations: [
          [0, 600],
          [780, 0],
        ],
      });
    });
    const res = await handle(
      req({ spots: ["Instituto Anglo", "Ningún lado"] }),
      env,
      async (ms) => {
        pauses.push(ms);
      },
    );
    expect(await res.json()).toEqual({
      ok: true,
      spots: [
        { text: "Instituto Anglo", minutes: 13 },
        { text: "Ningún lado", minutes: null },
      ],
    });
    // One lookup per second, and nothing written.
    expect(pauses).toHaveLength(1);
    expect(pauses[0]).toBeGreaterThan(1000);
    expect(writes).toEqual([]);
  });

  it("offers minutes to a guess when the address is not found as written", async () => {
    places = [{ id: "casa", address: null, lat: -34.8, lon: -56.2, is_home: true }];
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      if (!String(url).includes("nominatim"))
        return Response.json({
          durations: [
            [0, 540],
            [600, 0],
          ],
        });
      const q = new URL(url).searchParams.get("q") ?? "";
      asked.push(q);
      // Found without the venue; the region a country-wide guess finds is no use.
      if (q === "Camacuá 575, Montevideo, Uruguay")
        return Response.json([{ lat: "-34.9", lon: "-56.2", place_rank: 30 }]);
      if (q === "Uruguay") return Response.json([{ lat: "-33", lon: "-56", place_rank: 4 }]);
      return Response.json([]);
    });
    const res = await handle(
      req({
        spots: ["Sala Camacuá Camacuá 575, 11000 Montevideo Montevideo, Uruguay", "X, Uruguay"],
      }),
      env,
      vi.fn().mockResolvedValue(undefined),
    );
    expect(await res.json()).toEqual({
      ok: true,
      spots: [
        {
          text: "Sala Camacuá Camacuá 575, 11000 Montevideo Montevideo, Uruguay",
          minutes: null,
          suggested: 10,
          basis: "Camacuá 575, Montevideo, Uruguay",
        },
        { text: "X, Uruguay", minutes: null },
      ],
    });
    expect(asked).toEqual([
      "Sala Camacuá Camacuá 575, 11000 Montevideo Montevideo, Uruguay",
      "Camacuá 575, Montevideo, Uruguay",
      "X, Uruguay",
      "Uruguay",
    ]);
    expect(writes).toEqual([]);
  });

  it("stops guessing when the call runs long", async () => {
    places = [{ id: "casa", address: null, lat: -34.8, lon: -56.2, is_home: true }];
    const asked: string[] = [];
    let clock = 0;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(new URL(url).searchParams.get("q") ?? "");
      clock += 20_000;
      return Response.json([]);
    });
    const res = await handle(
      req({ spots: ["Sala Camacuá 575, Montevideo"] }),
      env,
      vi.fn().mockResolvedValue(undefined),
    );
    vi.restoreAllMocks();
    expect(await res.json()).toEqual({
      ok: true,
      spots: [{ text: "Sala Camacuá 575, Montevideo", minutes: null }],
    });
    // The address as written only: guesses would make the app give up waiting.
    expect(asked).toEqual(["Sala Camacuá 575, Montevideo"]);
  });

  it("looks up a home without coordinates without saving them", async () => {
    places = [{ id: "casa", address: "Casa 1", lat: null, lon: null, is_home: true }];
    vi.stubGlobal("fetch", async (url: string) => {
      if (String(url).includes("nominatim")) return Response.json([{ lat: "-34.8", lon: "-56.2" }]);
      return Response.json({
        durations: [
          [0, 300],
          [300, 0],
        ],
      });
    });
    const res = await handle(req({ spots: ["Anglo"] }), env, async () => {});
    expect(await res.json()).toEqual({ ok: true, spots: [{ text: "Anglo", minutes: 5 }] });
    expect(writes).toEqual([]);
  });

  it("fails retryably when the geocoder refuses, instead of calling it not found", async () => {
    places = [{ id: "casa", address: null, lat: -34.8, lon: -56.2, is_home: true }];
    vi.stubGlobal("fetch", async () => new Response("slow down", { status: 429 }));
    const res = await handle(req({ spots: ["Anglo"] }), env, async () => {});
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ ok: false, error: "travel_failed" });
  });

  it("rejects bad lists and needs a located home", async () => {
    expect((await handle(req({ spots: [] }), env)).status).toBe(400);
    expect((await handle(req({ spots: ["a", "b", "c", "d", "e"] }), env)).status).toBe(400);
    expect((await handle(req({ spots: [3] }), env)).status).toBe(400);
    places = [{ id: "facu", address: null, lat: -34.9, lon: -56.1, is_home: false }];
    expect(await (await handle(req({ spots: ["x"] }), env)).json()).toMatchObject({
      error: "no_home",
    });
    places = [{ id: "casa", address: null, lat: null, lon: null, is_home: true }];
    expect(await (await handle(req({ spots: ["x"] }), env)).json()).toMatchObject({
      error: "home_not_located",
    });
  });
});

describe("budget", () => {
  it("limits how often one person can ask, and bad requests cost nothing", async () => {
    places = [{ id: "casa", address: null, lat: null, lon: null, is_home: true }];
    for (let i = 0; i < 10; i++)
      expect((await handle(req({ spots: ["x"] }), env)).status).not.toBe(429);
    const res = await handle(req({ spots: ["x"] }), env);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(await res.json()).toMatchObject({ ok: false, error: "rate_limited" });
    calls.reset();
    for (let i = 0; i < 20; i++) await handle(req({ spots: [] }), env);
    expect((await handle(req({ spots: ["x"] }), env)).status).not.toBe(429);
  });
});

describe("travel", () => {
  it("needs the OpenRouteService key", async () => {
    const res = await handle(req(), { ...env, orsKey: undefined });
    expect(res.status).toBe(503);
    expect((await res.json()).missing).toEqual(["orsKey"]);
  });

  it("geocodes new addresses and stores computed times, never over manual ones", async () => {
    places = [
      { id: "casa", address: "Casa 1", lat: null, lon: null },
      { id: "facu", address: null, lat: -34.9, lon: -56.1 },
      { id: "gym", address: "Nowhere", lat: null, lon: null },
    ];
    manual = [{ from_place: "facu", to_place: "casa" }];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (String(url).includes("nominatim")) {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        expect(headers["User-Agent"]).toContain("critiCal");
        return Response.json(String(url).includes("Casa") ? [{ lat: "-34.8", lon: "-56.2" }] : []);
      }
      expect(JSON.parse(String(init?.body))).toEqual({
        locations: [
          [-56.2, -34.8],
          [-56.1, -34.9],
        ],
        metrics: ["duration"],
      });
      return Response.json({
        durations: [
          [0, 1490],
          [1200, 0],
        ],
      });
    });
    const pause = vi.fn(async () => {});
    const res = await handle(req(), env, pause);
    expect(await res.json()).toEqual({
      ok: true,
      geocoded: 1,
      pairs: 1,
      unroutable: [],
      ungeocoded: ["gym"],
      noAddress: [],
    });
    expect(pause).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([
      { table: "places", op: "update", payload: { lat: -34.8, lon: -56.2 } },
      {
        table: "travel_times",
        op: "upsert",
        payload: [{ from_place: "casa", to_place: "facu", minutes: 25, manual: false }],
      },
    ]);
  });

  it("with a list of trips, times only those and looks up only their places", async () => {
    places = [
      { id: "casa", address: null, lat: -34.8, lon: -56.2 },
      { id: "facu", address: null, lat: -34.9, lon: -56.1 },
      { id: "gym", address: "Rivera 1", lat: null, lon: null },
    ];
    manual = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      // The gym is in no trip asked for: its address is not looked up.
      expect(String(url)).not.toContain("nominatim");
      expect(JSON.parse(String(init?.body)).locations).toHaveLength(2);
      return Response.json({
        durations: [
          [0, 600],
          [null, 0],
        ],
      });
    });
    const res = await handle(req({ pairs: [{ from: "casa", to: "facu" }] }), env);
    // facu → casa has no route, but nobody asked for it: it is not reported nor deleted.
    expect(await res.json()).toEqual({
      ok: true,
      geocoded: 0,
      pairs: 1,
      unroutable: [],
      ungeocoded: [],
      noAddress: [],
    });
    expect(writes).toEqual([
      {
        table: "travel_times",
        op: "upsert",
        payload: [{ from_place: "casa", to_place: "facu", minutes: 10, manual: false }],
      },
    ]);
  });

  it("refuses a list of trips that is not one", async () => {
    for (const pairs of [
      [],
      "casa>facu",
      [{ from: "casa" }],
      [{ from: "casa", to: "casa" }],
      [{ from: "casa", to: 3 }],
      [null],
      [{ from: "x".repeat(81), to: "facu" }],
      Array.from({ length: 61 }, (_, i) => ({ from: "casa", to: `p${i}` })),
    ]) {
      const res = await handle(req({ pairs }), env);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ ok: false, error: "bad_request" });
    }
  });

  it("never overwrites manual times when it cannot read them", async () => {
    places = [
      { id: "casa", address: null, lat: -34.8, lon: -56.2 },
      { id: "facu", address: null, lat: -34.9, lon: -56.1 },
    ];
    manualError = new Error("rls");
    vi.stubGlobal("fetch", async () =>
      Response.json({
        durations: [
          [0, 60],
          [60, 0],
        ],
      }),
    );
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const res = await handle(req(), env);
    expect(res.status).toBe(500);
    expect(writes).toEqual([]);
    manualError = null;
  });

  it("forgets computed times for pairs with no route", async () => {
    places = [
      { id: "casa", address: null, lat: -34.8, lon: -56.2 },
      { id: "isla", address: null, lat: -34.9, lon: -56.1 },
    ];
    manual = [{ from_place: "isla", to_place: "casa" }];
    vi.stubGlobal("fetch", async () =>
      Response.json({
        durations: [
          [0, null],
          [null, 0],
        ],
      }),
    );
    expect(await (await handle(req(), env)).json()).toEqual({
      ok: true,
      geocoded: 0,
      pairs: 0,
      unroutable: [{ from: "casa", to: "isla" }],
      ungeocoded: [],
      noAddress: [],
    });
    expect(writes).toEqual([
      { table: "travel_times", op: "delete", payload: ["casa", "isla", false] },
    ]);
    manual = [];
  });

  it("needs two located places, and reports routing failures", async () => {
    places = [{ id: "casa", address: null, lat: -34.8, lon: -56.2 }];
    expect(await (await handle(req(), env)).json()).toEqual({
      ok: true,
      geocoded: 0,
      pairs: 0,
      unroutable: [],
      ungeocoded: [],
      noAddress: [],
    });
    places = [
      { id: "casa", address: null, lat: -34.8, lon: -56.2 },
      { id: "facu", address: null, lat: -34.9, lon: -56.1 },
    ];
    vi.stubGlobal("fetch", async () => new Response("quota", { status: 429 }));
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const res = await handle(req(), env);
    expect(res.status).toBe(500);
  });
});

describe("la cola de geocodificación no la acapara una sola persona", () => {
  it("una llamada a la vez por persona: la segunda en simultáneo responde 429 «busy»", async () => {
    places = [{ id: "casa", address: "Casa 1", lat: -34.8, lon: -56.2, is_home: true }];
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    vi.stubGlobal("fetch", async (url: string) => {
      if (String(url).includes("nominatim")) {
        await gate;
        return Response.json([{ lat: "-34.7", lon: "-56.3" }]);
      }
      return Response.json({
        durations: [
          [0, 600],
          [600, 0],
        ],
      });
    });
    const first = handle(req({ spots: ["Anglo"] }), env, async () => {});
    const second = await handle(req({ spots: ["Otro"] }), env, async () => {});
    expect(second.status).toBe(429);
    expect(await second.json()).toMatchObject({ ok: false, error: "busy" });
    expect(second.headers.get("Retry-After")).toBe("5");
    release();
    expect((await first).status).toBe(200);
    // Done: it can ask again (and the refused one did not use up its budget).
    expect((await handle(req({ spots: ["Anglo"] }), env, async () => {})).status).toBe(200);
  });
});

describe("proveedores: URL de heigit y errores cortos", () => {
  const sentryEnv = { ...env, sentryDsn: "https://k@o.ingest.sentry.io/1" };

  it("pide los minutos a api.heigit.org", async () => {
    places = [{ id: "casa", address: "Casa 1", lat: -34.8, lon: -56.2, is_home: true }];
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(String(url));
      if (String(url).includes("nominatim")) return Response.json([{ lat: "-34.7", lon: "-56.3" }]);
      return Response.json({
        durations: [
          [0, 300],
          [300, 0],
        ],
      });
    });
    await handle(req({ spots: ["Anglo"] }), env, async () => {});
    expect(urls).toContain("https://api.heigit.org/openrouteservice/v2/matrix/driving-car");
    expect(urls.some((u) => new URL(u).hostname === "api.openrouteservice.org")).toBe(false);
  });

  it("un 502 con HTML se reporta como ors_502, sin el cuerpo", async () => {
    places = [{ id: "casa", address: null, lat: -34.8, lon: -56.2, is_home: true }];
    const sent: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (String(url).includes("sentry")) {
        sent.push(String(init?.body));
        return new Response("");
      }
      if (String(url).includes("nominatim")) return Response.json([{ lat: "-34.7", lon: "-56.3" }]);
      return new Response("<html><body>502 Bad Gateway cloudflare</body></html>", { status: 502 });
    });
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const res = await handle(req({ spots: ["Anglo"] }), sentryEnv, async () => {});
    expect(res.status).toBe(500);
    expect(sent.join("")).toContain('"value":"ors_502"');
    expect(sent.join("")).toContain('"level":"error"');
    expect(sent.join("")).not.toContain("<html>");
  });

  it("un 200 con HTML se reporta como ors_bad_body", async () => {
    places = [{ id: "casa", address: null, lat: -34.8, lon: -56.2, is_home: true }];
    const sent: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (String(url).includes("sentry")) {
        sent.push(String(init?.body));
        return new Response("");
      }
      if (String(url).includes("nominatim")) return Response.json([{ lat: "-34.7", lon: "-56.3" }]);
      return new Response("<html>hola</html>");
    });
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const res = await handle(req({ spots: ["Anglo"] }), sentryEnv, async () => {});
    expect(res.status).toBe(500);
    expect(sent.join("")).toContain('"value":"ors_bad_body"');
    expect(sent.join("")).toContain('"level":"error"');
    expect(sent.join("")).not.toContain("<html>");
  });

  it("un 410 se reporta como provider_gone:ors", async () => {
    places = [{ id: "casa", address: null, lat: -34.8, lon: -56.2, is_home: true }];
    const sent: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (String(url).includes("sentry")) {
        sent.push(String(init?.body));
        return new Response("");
      }
      if (String(url).includes("nominatim")) return Response.json([{ lat: "-34.7", lon: "-56.3" }]);
      return new Response("<html>Deprecated HeiGIT API URL</html>", { status: 410 });
    });
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const res = await handle(req({ spots: ["Anglo"] }), sentryEnv, async () => {});
    expect(res.status).toBe(500);
    expect(sent.join("")).toContain('"value":"provider_gone:ors"');
    expect(sent.join("")).toContain('"level":"error"');
    expect(sent.join("")).not.toContain("<html>");
  });
});

describe("event places by pin or by name", () => {
  const routes = () =>
    Response.json({
      durations: [
        [0, 720],
        [780, 0],
      ],
    });

  it("times a calendar's map pin without looking the address up", async () => {
    places = [{ id: "casa", address: null, lat: -34.8, lon: -56.2, is_home: true }];
    const hosts: string[] = [];
    let sent: unknown;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      hosts.push(new URL(url).hostname);
      sent = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      return routes();
    });
    const text = "Sala Camacuá\nCamacuá 575, 11000 Montevideo, Uruguay";
    const res = await handle(
      req({ spots: [{ text, lat: -34.907, lon: -56.2011 }] }),
      env,
      vi.fn().mockResolvedValue(undefined),
    );
    expect(await res.json()).toEqual({ ok: true, spots: [{ text, minutes: 13 }] });
    expect(hosts).toEqual(["api.heigit.org"]);
    expect(sent).toEqual({
      locations: [
        [-56.2, -34.8],
        [-56.2011, -34.907],
      ],
      metrics: ["duration"],
    });
  });

  it("refuses a pin that is not one", async () => {
    for (const spot of [
      { text: "Sala", lat: 91, lon: 0 },
      { text: "Sala", lat: -34.9 },
      { text: "Sala", lat: "-34.9", lon: "-56.2" },
      { text: "", lat: -34.9, lon: -56.2 },
    ]) {
      const res = await handle(req({ spots: [spot] }), env, vi.fn().mockResolvedValue(undefined));
      expect(res.status).toBe(400);
    }
  });

  it("finds a venue by its name near home when its address is not found", async () => {
    places = [{ id: "casa", address: null, lat: -34.8, lon: -56.2, is_home: true }];
    const named: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const u = new URL(url);
      if (u.hostname === "nominatim.openstreetmap.org") return Response.json([]);
      if (u.hostname === "api.heigit.org") return routes();
      named.push([u.searchParams.get("q"), u.searchParams.get("lat")].join(" @"));
      return Response.json({
        features: [
          // A namesake far away, then the town, then the venue.
          {
            geometry: { coordinates: [-58.4, -34.6] },
            properties: { name: "La Pasiva", type: "house", city: "Buenos Aires" },
          },
          {
            geometry: { coordinates: [-56.2, -34.9] },
            properties: { name: "Montevideo", type: "city" },
          },
          {
            geometry: { coordinates: [-56.15, -34.91] },
            properties: {
              name: "La Pasiva",
              street: "Bulevar España",
              housenumber: "2511",
              city: "Montevideo",
              type: "house",
            },
          },
        ],
      });
    });
    const res = await handle(
      req({ spots: ["La Pasiva"] }),
      env,
      vi.fn().mockResolvedValue(undefined),
    );
    expect(await res.json()).toEqual({
      ok: true,
      spots: [
        {
          text: "La Pasiva",
          minutes: null,
          suggested: 13,
          basis: "La Pasiva, Bulevar España 2511, Montevideo",
        },
      ],
    });
    expect(named).toEqual(["La Pasiva @-34.8"]);
  });

  it("still guesses from the address when the name search fails", async () => {
    places = [{ id: "casa", address: null, lat: -34.8, lon: -56.2, is_home: true }];
    vi.spyOn(console, "warn").mockImplementationOnce(vi.fn());
    vi.stubGlobal("fetch", async (url: string) => {
      const u = new URL(url);
      if (u.hostname === "photon.komoot.io") return new Response("down", { status: 502 });
      if (u.hostname === "api.heigit.org") return routes();
      return u.searchParams.get("q") === "Camacuá 575, Montevideo, Uruguay"
        ? Response.json([{ lat: "-34.9", lon: "-56.2", place_rank: 30 }])
        : Response.json([]);
    });
    const text = "Sala Camacuá\nCamacuá 575, 11000 Montevideo, Uruguay";
    const res = await handle(req({ spots: [text] }), env, vi.fn().mockResolvedValue(undefined));
    expect(await res.json()).toEqual({
      ok: true,
      spots: [{ text, minutes: null, suggested: 13, basis: "Camacuá 575, Montevideo, Uruguay" }],
    });
  });
});
