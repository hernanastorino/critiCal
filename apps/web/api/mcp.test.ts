import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Data from "../src/data.js";
import { demoData } from "../src/demo.js";
import type * as Server from "./_lib/server.js";

const rpc = vi.fn();
const loadData = vi.fn();
const applyWrites = vi.fn();
const release = vi.fn().mockResolvedValue(undefined);

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      getUser: (t: string) =>
        Promise.resolve(
          t === "jwt"
            ? { data: { user: { id: "u1" } }, error: null }
            : { data: { user: null }, error: new Error() },
        ),
    },
    rpc: (name: string, args: unknown) =>
      name === "user_invited" ? Promise.resolve({ data: true, error: null }) : rpc(name, args),
  }),
}));
vi.mock("./_lib/server.js", async (original) => ({
  ...(await original<typeof Server>()),
  actAs: () =>
    Promise.resolve({
      uid: "u1",
      user: {},
      admin: { rpc: (name: string, args: unknown) => rpc(name, args) },
      release,
    }),
}));
vi.mock("../src/data.js", async (original) => ({
  ...(await original<typeof Data>()),
  loadData: (...a: unknown[]) => loadData(...a),
  applyWrites: (...a: unknown[]) => applyWrites(...a),
}));

const serverSync = vi.fn();
const travelFor = vi.fn();
const planFor = vi.fn();
vi.mock("./_lib/replan.js", () => ({ serverSync: (...a: unknown[]) => serverSync(...a) }));
vi.mock("./travel.js", () => ({
  MAX_PAIRS: 60,
  travelFor: (...a: unknown[]) => travelFor(...a),
}));
vi.mock("./transit.js", () => ({ planFor: (...a: unknown[]) => planFor(...a) }));

const { handle, GET: get, calls } = await import("./mcp.js");
const { sha256 } = await import("./_lib/widget.js");

const env = { url: "u", publishable: "p", secret: "s", orsKey: "o" };
const OK_HASH = await sha256("cc_ok");
const NOW = Date.UTC(2026, 10, 4, 13);
const post = (body: object, token?: string) =>
  handle(
    new Request("https://app/api/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    }),
    env,
    NOW,
  );
const ask = (method: string, params?: object) =>
  post({ jsonrpc: "2.0", id: 1, method, params }, "cc_ok").then((r) => r.json());
const tool = async (name: string, args: object = {}) => {
  const { result } = await ask("tools/call", { name, arguments: args });
  return { ...result, text: result.content[0].text as string };
};

beforeEach(() => {
  rpc.mockReset();
  loadData.mockReset();
  applyWrites.mockClear();
  applyWrites.mockResolvedValue(undefined);
  release.mockClear();
  calls.reset();
  rpc.mockImplementation((...[, a]: [string, { p_hash: string }]) =>
    Promise.resolve({ data: a.p_hash === OK_HASH ? "u1" : null, error: null }),
  );
  loadData.mockResolvedValue({ ...demoData(NOW), owner: "u1" });
});

describe("who can ask", () => {
  it("needs a valid token", async () => {
    expect((await post({})).status).toBe(401);
    expect((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, "cc_bad")).status).toBe(401);
    rpc.mockResolvedValue({ data: null, error: new Error("db down") });
    expect((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, "cc_ok")).status).toBe(500);
    expect(get().status).toBe(405);
  });

  it("gives the signed-in user a token and stores only its hash", async () => {
    rpc.mockResolvedValue({ error: null });
    const { token } = await (await post({ action: "create" }, "jwt")).json();
    expect(token).toMatch(/^cc_[\w-]{43}$/);
    expect(rpc).toHaveBeenCalledWith("set_agent_token", {
      p_user: "u1",
      p_hash: await sha256(token),
    });
    expect(await (await post({ action: "revoke" }, "jwt")).json()).toEqual({ ok: true });
    expect(rpc).toHaveBeenLastCalledWith("revoke_agent_token", { p_user: "u1" });
    expect((await post({ action: "crear" }, "jwt")).status).toBe(400);
    expect((await post({ action: "create" }, "other")).status).toBe(401);
    rpc.mockResolvedValue({ error: new Error("db down") });
    expect((await post({ action: "create" }, "jwt")).status).toBe(500);
  });
});

describe("the protocol", () => {
  it("answers the handshake and lists the tools", async () => {
    const hello = await ask("initialize", { protocolVersion: "2025-03-26" });
    expect(hello.result.protocolVersion).toBe("2025-03-26");
    expect(hello.result.instructions).toContain("materia por materia");
    const { result } = await ask("tools/list");
    expect(result.tools.map((t: { name: string }) => t.name)).toContain("registrar_estudio");
    expect((await ask("ping")).result).toEqual({});
    const note = await post({ jsonrpc: "2.0", method: "notifications/initialized" }, "cc_ok");
    expect(note.status).toBe(202);
  });

  it("turns down what it does not know", async () => {
    expect((await ask("resources/list")).error.code).toBe(-32601);
    expect((await ask("tools/call", { name: "toString" })).error.code).toBe(-32602);
    expect((await (await post({ hola: 1 }, "cc_ok")).json()).error.code).toBe(-32600);
  });
});

describe("the tools", () => {
  it("reads without writing", async () => {
    const { text } = await tool("resumen", { dias: 3 });
    expect(JSON.parse(text).evaluaciones.length).toBeGreaterThan(0);
    expect(applyWrites).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalled();
  });

  it("saves a change and says how it stands", async () => {
    const r = await tool("crear_materia", { nombre: "Historia" });
    expect(JSON.parse(r.text).materias.map((m: { nombre: string }) => m.nombre)).toContain(
      "Historia",
    );
    expect(applyWrites).toHaveBeenCalledOnce();
  });

  it("explains a mistake, and hides a failure of ours", async () => {
    const wrong = await tool("crear_materia", {});
    expect(wrong).toMatchObject({ isError: true, text: "Falta «nombre»." });
    applyWrites.mockRejectedValueOnce(new Error("secret detail"));
    const broken = await tool("crear_materia", { nombre: "Historia" });
    expect(broken.isError).toBe(true);
    expect(broken.text).not.toContain("secret");
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("stops a loop", async () => {
    for (let i = 0; i < 60; i++) calls.take("u1", NOW);
    expect((await tool("resumen")).isError).toBe(true);
    expect(loadData).not.toHaveBeenCalled();
  });
});

describe("the tools that need the server", () => {
  const HOUR = 3_600_000;
  const trip = (travelMode?: "bus") => ({
    ...demoData(NOW),
    owner: "u1",
    places: [
      { id: "h", name: "Casa", aliases: [], isHome: true, lat: -34.9, lon: -56.16 },
      { id: "f", name: "Facu", aliases: [], lat: -34.91, lon: -56.17, travelMode },
    ],
    travelTimes: [],
    events: [
      {
        id: "e1",
        source: "google" as const,
        title: "Clase",
        location: "Facu",
        start: NOW + 5 * HOUR,
        end: NOW + 6 * HOUR,
        busy: true,
      },
    ],
  });
  const hash = (a: { p_hash?: string }) => ({
    data: a.p_hash === OK_HASH ? "u1" : null,
    error: null,
  });

  it("marks what reads, what deletes and what goes outside", async () => {
    const { result } = await ask("tools/list");
    const of = (name: string) =>
      result.tools.find((t: { name: string }) => t.name === name).annotations;
    expect(of("ver")).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(of("borrar_lugar")).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(of("sincronizar")).toMatchObject({ readOnlyHint: false, openWorldHint: true });
  });

  it("syncs once at a time and always lets go", async () => {
    let free = true;
    rpc.mockImplementation((name: string, a: { p_hash?: string }) =>
      Promise.resolve(name === "claim_sync" ? { data: free, error: null } : hash(a)),
    );
    serverSync.mockResolvedValueOnce({ google: true, icloud: false });
    expect(JSON.parse((await tool("sincronizar")).text)).toMatchObject({ google: true });
    expect(rpc).toHaveBeenCalledWith("finish_sync", { p_user: "u1" });
    serverSync.mockRejectedValueOnce(new Error("secret"));
    const broken = await tool("sincronizar");
    expect(broken.isError).toBe(true);
    expect(broken.text).not.toContain("secret");
    expect(rpc.mock.calls.filter(([n]) => n === "finish_sync")).toHaveLength(2);
    free = false;
    expect(JSON.parse((await tool("sincronizar")).text).nota).toContain("reciente");
    expect(serverSync).toHaveBeenCalledTimes(2);
  });

  it("times trips, and says why it cannot", async () => {
    loadData.mockResolvedValue(trip());
    travelFor.mockResolvedValueOnce(Response.json({ ok: true, pairs: 2, ungeocoded: ["f"] }));
    expect(JSON.parse((await tool("calcular_traslados")).text)).toMatchObject({
      viajes_calculados: 2,
      lugares_sin_encontrar: ["Facu"],
    });
    travelFor.mockResolvedValueOnce(Response.json({ ok: false, error: "rate_limited" }));
    expect(await tool("calcular_traslados")).toMatchObject({ isError: true });
  });

  it("finds the bus and keeps its minutes only for who goes by bus", async () => {
    const option = {
      leaveMin: 800,
      arriveMin: 840,
      totalMinutes: 40,
      legs: [],
      theoretical: true,
    };
    planFor.mockImplementation(() =>
      Promise.resolve(
        Response.json({ ok: true, options: [option], walkOnly: null, attribution: "IM" }),
      ),
    );
    loadData.mockResolvedValue(trip());
    const car = JSON.parse((await tool("omnibus", { evento: "e1" })).text);
    expect(car).toMatchObject({ va_en: "auto", opciones: [{ horario_teorico: true }] });
    expect(applyWrites).not.toHaveBeenCalled();
    loadData.mockResolvedValue(trip("bus"));
    expect(JSON.parse((await tool("omnibus", { evento: "e1" })).text).va_en).toBe("omnibus");
    expect(applyWrites).toHaveBeenCalledOnce();
    expect(await tool("omnibus", { evento: "nada" })).toMatchObject({ isError: true });
  });
});
