import { Buffer } from "node:buffer";
import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyData } from "../../src/demo.js";
import type { AppData, AppTask } from "../../src/model.js";
import { shortMessage } from "../../src/monitoring.js";
import { clientOf, ENV, emptyWorld, type World } from "../../src/propiedades/kitF.js";
import { syncGoogle } from "../../src/remote.js";
import { widgetScript } from "../../src/widget-script.js";
import { google, SyncError } from "./google-api.js";
import { notifyUser, subscribedUsers } from "./push.js";
import { limiter } from "./rate.js";
import { report } from "./report.js";
import { widgetSilos } from "./widget.js";

const pushed = vi.hoisted(() => ({ count: 0 }));
vi.mock("web-push", () => ({
  sendNotification: () => {
    pushed.count++;
    return Promise.resolve();
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const NOW = Date.parse("2026-11-11T15:00:00Z");
const MINUTE = 60_000;
const DAY = 86_400_000;

// ——— The request budget ———

const use = fc.record({
  key: fc.constantFrom("ana", "beto"),
  /** Strangers that show up before this request. */
  flood: fc.oneof({ weight: 4, arbitrary: fc.constant(0) }, fc.integer({ min: 1, max: 700 })),
  wait: fc.oneof(fc.nat(20_000), fc.constantFrom(MINUTE, 60 * MINUTE, DAY)),
  times: fc.integer({ min: 1, max: 6 }),
});

interface Count {
  taken: number[];
  dayStart: number;
  /** Strangers seen since this key's last request. */
  since: number;
}

/** N a minute and M a day; a key is only forgotten after 1000 others were more recent. */
function model(perMinute: number, perDay: number) {
  const keys = new Map<string, Count>();
  return {
    strangers: (n: number) => {
      for (const c of keys.values()) c.since += n;
    },
    take(key: string, now: number): boolean {
      for (const [k, c] of keys) if (k !== key) c.since++;
      const old = keys.get(key);
      const kept = old && old.since < 1000 && now - old.dayStart < DAY;
      const c = kept ? old : { taken: [], dayStart: now, since: 0 };
      keys.set(key, { ...c, since: 0 });
      const lately = c.taken.filter((t) => now - t < MINUTE).length;
      if (lately >= perMinute || c.taken.length >= perDay) return false;
      c.taken.push(now);
      return true;
    },
  };
}

describe("el cupo en memoria", () => {
  // PRs: #134, #186
  it("deja pasar N por ventana y lo de una clave nunca reinicia lo de otra reciente", {
    timeout: 60_000,
  }, async () => {
    let crowded = 0;
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 4, max: 20 }),
        fc.array(use, { minLength: 5, maxLength: 25 }),
        (perMinute, perDay, uses) => {
          const real = limiter(perMinute, perDay);
          const ideal = model(perMinute, perDay);
          let now = NOW;
          let next = 0;
          for (const { key, flood, wait, times } of uses) {
            now += wait;
            for (let i = 0; i < flood; i++) real.take(`stranger${next++}`, now);
            ideal.strangers(flood);
            for (let i = 0; i < times; i++) expect(real.take(key, now)).toBe(ideal.take(key, now));
          }
          if (next > 1000) crowded++;
        },
      ),
      { numRuns: 80 },
    );
    expect(crowded).toBeGreaterThan(0);
  });
});

// ——— Calls to Google ———

const RATE = { error: { errors: [{ reason: "rateLimitExceeded" }] } };
const answers = fc.constantFrom("ok", "429", "rate403", "403", "500", "503", "404", "410", "400");

function replyOf(kind: string): Response {
  if (kind === "ok") return Response.json({});
  if (kind === "rate403") return Response.json(RATE, { status: 403 });
  return Response.json({}, { status: Number(kind) });
}

/** Worth asking again: a rate limit always, a server error unless it may have created. */
const transient = (kind: string, method: string) =>
  kind === "429" || kind === "rate403" || (kind.startsWith("5") && method !== "POST");
const done = (kind: string, method: string) =>
  kind === "ok" || kind === "410" || (kind === "404" && method === "DELETE");

async function askGoogle(method: string, script: string[]) {
  const waits: number[] = [];
  let calls = 0;
  vi.stubGlobal("setTimeout", (go: () => void, ms: number) => {
    waits.push(ms);
    queueMicrotask(go);
  });
  vi.stubGlobal("fetch", () => Promise.resolve(replyOf(script.at(calls++) ?? "ok")));
  const result = await google("t", "/x", { method }).then(
    () => "ok",
    (e: unknown) => (e instanceof SyncError ? "error" : "bug"),
  );
  vi.unstubAllGlobals();
  return { result, calls, waits };
}

describe("un pedido a Google", () => {
  // PRs: #51
  it("lo pasajero se reintenta hasta 4 veces con espera creciente; borrar lo borrado es éxito", {
    timeout: 60_000,
  }, async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("GET", "PATCH", "POST", "DELETE"),
        fc.array(answers, { minLength: 4, maxLength: 4 }),
        async (method, script) => {
          const settled = script.findIndex((k) => !transient(k, method));
          const tries = settled < 0 ? 4 : settled + 1;
          const got = await askGoogle(method, script);
          const last = script.at(tries - 1) ?? "";
          expect(got.calls).toBe(tries);
          expect(got.result).toBe(done(last, method) ? "ok" : "error");
          expect(got.waits).toHaveLength(tries - 1);
          expect(got.waits.every((ms, i) => ms > (got.waits.at(i - 1) ?? 0) || i === 0)).toBe(true);
        },
      ),
      { numRuns: 300 },
    );
  });
});

// ——— Reported messages ———

const filler = fc.string({ unit: "grapheme", maxLength: 600 }).map((s) => s.replace(/[<>]/g, ""));
const htmlPage = fc
  .tuple(
    filler,
    fc.constantFrom("<!DOCTYPE html>", "<html>", "<HTML lang='es'>", "<!doctype HTML>"),
    filler,
    filler,
  )
  .map(([before, open, title, body]) => ({
    message: `${before}${open}<head><title>${title}</title></head><body><p>Zq9secreto</p>${body}</body></html>`,
    page: true,
  }));
const anyMessage = fc.oneof(
  htmlPage,
  fc.string({ maxLength: 2000 }).map((message) => ({ message, page: false })),
);

async function sentFor(error: unknown): Promise<string> {
  let body = "";
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    body = String(init.body);
    return Promise.resolve(new Response("{}"));
  });
  await report(ENV, error, "cron");
  return body;
}

describe("un error reportado", () => {
  // PRs: #383
  it("tiene a lo sumo 300 caracteres y nunca lleva la página HTML", {
    timeout: 60_000,
  }, async () => {
    await fc.assert(
      fc.asyncProperty(anyMessage, fc.boolean(), async ({ message, page }, asError) => {
        const body = await sentFor(asError ? new Error(message) : { message, code: "522" });
        const event = JSON.parse(body.split("\n").at(2) ?? "{}");
        for (const short of [String(event.exception.values[0].value), shortMessage(message)]) {
          expect(short.length).toBeLessThanOrEqual(300);
          if (page) expect(short).not.toMatch(/<html|<!doctype|Zq9secreto<|<body/i);
        }
        if (page) expect(body).not.toContain("<p>Zq9secreto</p>");
      }),
    );
  });
});

// ——— Push notifications ———

function pushWorld(users: string[]): World {
  const w = emptyWorld();
  const sub = (user_id: string) => ({ id: user_id, user_id, endpoint: "https://p", keys: {} });
  w.tables.set("push_subscriptions", users.map(sub));
  w.tables.set("settings", [{ user_id: "u1", data: {}, state: {} }]);
  w.tables.set("plan_blocks", [
    {
      id: "b",
      user_id: "u1",
      level: "critical",
      start_at: new Date(NOW + 10 * MINUTE).toISOString(),
    },
  ]);
  return w;
}

const VAPID = { ...ENV, vapidPublic: "p", vapidPrivate: "s" };
const LOOKUPS = ["push_subscriptions", "settings", "plan_blocks"];

describe("las notificaciones", () => {
  // PRs: #138, #139
  it("si falla una consulta no se manda nada, se reporta, y la lista no queda vacía", {
    timeout: 60_000,
  }, async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...LOOKUPS),
        fc.uniqueArray(fc.constantFrom("u1", "u2", "u3"), { minLength: 1 }),
        async (table, users) => {
          const w = pushWorld(["u1", ...users.filter((u) => u !== "u1")]);
          const admin = clientOf(() => w) as never;
          let reports = 0;
          vi.stubGlobal("fetch", () => {
            reports++;
            return Promise.resolve(new Response("{}"));
          });
          pushed.count = 0;
          w.before = (c) => c.target === table;
          expect(await notifyUser(VAPID, admin, "u1", NOW)).toEqual([]);
          expect({ sent: pushed.count, reports }).toEqual({ sent: 0, reports: 1 });
          if (table === "push_subscriptions") {
            await expect(subscribedUsers(admin, VAPID)).rejects.toBeTruthy();
            expect(reports).toBe(2);
          }
          w.before = () => false;
          expect(await notifyUser(VAPID, admin, "u1", NOW)).toEqual(["critical:b"]);
        },
      ),
      { numRuns: 30 },
    );
  });
});

// ——— The widget ———

const due = fc.record({
  /** Hours from now to the deadline, mostly near it. */
  hours: fc.oneof(fc.integer({ min: -72, max: 72 }), fc.integer({ min: -500, max: 500 })),
  minutes: fc.integer({ min: 30, max: 600 }),
});

function withDeliverables(now: number, list: { hours: number; minutes: number }[]): AppData {
  const activity = {
    id: "a",
    name: "M",
    color: "#0A72FF",
    academic: true,
    maxSessionMinutes: 120,
    minBlockMinutes: 30,
  };
  const tasks: AppTask[] = list.map((d, i) => ({
    id: `t${i}`,
    activityId: "a",
    title: `T${i}`,
    kind: "deliverable",
    deadline: now + d.hours * 60 * MINUTE,
    estimateMinutes: d.minutes,
    minMinutes: 30,
    priority: 2,
    status: "active",
    units: [],
  }));
  return { ...emptyData(), activities: [activity], tasks };
}

describe("el widget", () => {
  // PRs: #235
  it("no lista entregables con el vencimiento pasado, aunque les quede tiempo", {
    timeout: 60_000,
  }, async () => {
    let overdue = 0;
    let listed = 0;
    await fc.assert(
      fc.property(
        fc.nat(14 * 24 * 60),
        fc.array(due, { minLength: 1, maxLength: 4 }),
        (minute, list) => {
          const now = NOW + minute * MINUTE;
          const silos = widgetSilos(withDeliverables(now, list), now);
          for (const s of silos) expect(s.deadline).toBeGreaterThan(now);
          listed += silos.length;
          if (list.some((d) => d.hours < 0 && d.hours > -48)) overdue++;
        },
      ),
      { numRuns: 80 },
    );
    expect(overdue).toBeGreaterThan(0);
    expect(listed).toBeGreaterThan(0);
  });
});

interface Phone {
  /** Minutes since the server made the answer. */
  age: number;
  online: boolean;
  saved: boolean;
  rows: number;
}

/** The answer the server would give the phone. */
function served(phone: Phone) {
  const silo = {
    title: "T",
    color: "#000000",
    remainingMinutes: 60,
    totalMinutes: 90,
    level: "ok",
  };
  return { updatedAt: NOW - phone.age * MINUTE, silos: Array(phone.rows).fill(silo) };
}

/** Anything built or called on it does nothing (drawing, text styles). */
const nothing = function Drawing() {
  return new Proxy({}, { get: () => () => undefined });
};

/** A phone made of just what the script touches; what it writes goes to `texts`. */
function phoneApis(phone: Phone, texts: string[]) {
  const body = served(phone);
  class Widget {
    addText(text: string) {
      texts.push(text);
      return {};
    }
    addSpacer = () => undefined;
    addImage = () => undefined;
    setPadding = () => undefined;
  }
  class Ask {
    loadJSON = () => (phone.online ? Promise.resolve(body) : Promise.reject(new Error("offline")));
  }
  class Clock extends Date {
    static now = () => NOW;
  }
  const files = {
    documentsDirectory: () => "/d",
    joinPath: () => "/d/f",
    writeString: () => undefined,
    readString: () => (phone.saved ? JSON.stringify(body) : ""),
  };
  return {
    args: {},
    config: {},
    FileManager: { local: () => files },
    Request: Ask,
    ListWidget: Widget,
    Color: Object.assign(nothing, { dynamic: () => ({}) }),
    Font: { systemFont: () => 0, semiboldSystemFont: () => 0 },
    Size: nothing,
    Rect: nothing,
    Path: nothing,
    DrawContext: nothing,
    Script: nothing(),
    Date: Clock,
  };
}

/** Scriptable runs a script as the body of an async function; its APIs are the parameters here. */
const AsyncFunction = (async () => undefined).constructor as new (
  ...parts: string[]
) => (...apis: unknown[]) => Promise<void>;

/** Runs the Scriptable script on such a phone; returns the texts it shows. */
async function paint(phone: Phone): Promise<string[]> {
  const texts: string[] = [];
  const code = widgetScript("https://app.test", "cw_x");
  const apis = phoneApis(phone, texts);
  await new AsyncFunction(...Object.keys(apis), code)(...Object.values(apis));
  return texts;
}

describe("el script del widget", () => {
  // PRs: #235
  it("avisa la antigüedad de datos viejos o guardados, y nunca dice «al día» sin datos", {
    timeout: 60_000,
  }, async () => {
    const phone = fc.record({
      age: fc.oneof(fc.integer({ min: 0, max: 90 }), fc.nat(10_000)),
      online: fc.boolean(),
      saved: fc.boolean(),
      rows: fc.nat(3),
    });
    await fc.assert(
      fc.asyncProperty(phone, async (p) => {
        const texts = (await paint(p)).join("\n");
        if (!p.online && !p.saved) {
          expect(texts).toContain("no pude actualizar");
          expect(texts).not.toContain("al día");
          return;
        }
        expect(texts.includes("datos de hace")).toBe(!p.online || p.age > 45);
        expect(texts.includes("Sin conexión")).toBe(!p.online);
      }),
    );
    expect(Buffer.byteLength(widgetScript("https://app.test", "cw_x"))).toBeGreaterThan(0);
  });
});

// ——— The app's call to sync ———

const tick = () => new Promise((r) => setImmediate(r));

describe("sincronizar con Google desde la app", () => {
  // PRs: #16
  it("nunca hay dos pedidos a la vez, pida quien pida, y todos reciben respuesta", {
    timeout: 60_000,
  }, async () => {
    const client = clientOf(() => emptyWorld()) as never;
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom("ask", "ask", "answer"), { maxLength: 15 }),
        async (steps) => {
          const open: (() => void)[] = [];
          vi.stubGlobal(
            "fetch",
            () =>
              new Promise<Response>((resolve) => {
                open.push(() => {
                  resolve(Response.json({ connected: true }));
                });
              }),
          );
          const asked: Promise<unknown>[] = [];
          for (const step of steps) {
            if (step === "ask") asked.push(syncGoogle(client, {} as never));
            else open.shift()?.();
            await tick();
            expect(open.length).toBeLessThanOrEqual(1);
          }
          open.shift()?.();
          for (const got of await Promise.all(asked)) expect(got).toEqual({ connected: true });
        },
      ),
    );
  });
});
