import { describe, expect, it, vi } from "vitest";
import { demoData } from "./demo.js";
import {
  applyWrites,
  DELETE_BATCH,
  diffData,
  isMissingParent,
  loadData,
  rowsToData,
  syncGoogle,
  syncICloud,
  timeSpots,
  withoutDeleted,
} from "./remote.js";
import { queryFilters, session, stubApi } from "./testing.js";

const NOW = Date.UTC(2026, 10, 2, 20, 50);

function fakeClient(tables: Record<string, unknown[]>, settings: unknown = null) {
  const calls: { op: string; table: string; payload?: unknown }[] = [];
  const builder = (table: string) => ({
    select: () =>
      Object.assign(Promise.resolve({ data: tables[table] ?? [], error: null }), {
        maybeSingle: () => Promise.resolve({ data: settings, error: null }),
        order() {
          return this;
        },
        ...queryFilters,
      }),
    upsert: (rows: unknown) => {
      calls.push({ op: "upsert", table, payload: rows });
      return Promise.resolve({ error: null });
    },
    insert: (rows: unknown) => {
      calls.push({ op: "insert", table, payload: rows });
      return Promise.resolve({ error: null });
    },
    delete: () => ({
      in: (_col: string, ids: unknown) => {
        calls.push({ op: "delete", table, payload: ids });
        return Promise.resolve({ error: null });
      },
    }),
  });
  const client = {
    from: builder,
    auth: session,
    invoke: vi.fn(async () => ({ data: { connected: true }, error: null })),
  };
  stubApi(client.invoke);
  return { client: client as never, calls, invoke: client.invoke };
}

describe("sync calls", () => {
  it("calls the site's sync functions with the user's token", async () => {
    const client = { auth: session } as never;
    const fetchMock = vi.fn(async () => Response.json({ connected: true, imported: 5 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await syncICloud(client, { action: "disconnect" })).toEqual({
      connected: true,
      imported: 5,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/icloud-sync",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ Authorization: "Bearer tok" }),
      }),
    );

    vi.stubGlobal("fetch", async () => new Response("oops", { status: 500 }));
    expect(await syncICloud(client)).toEqual({
      connected: false,
      error: "sync_failed",
      status: 500,
    });
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("offline");
    });
    expect(await syncICloud(client)).toEqual({ connected: false, error: "unreachable" });
    const signedOut = { auth: { getSession: async () => ({ data: { session: null } }) } } as never;
    expect(await syncICloud(signedOut)).toEqual({ connected: false, error: "unauthorized" });
    vi.unstubAllGlobals();
  });
});

describe("event addresses", () => {
  it("gives up on a stalled answer instead of waiting for ever", async () => {
    let signal: AbortSignal | undefined;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      throw new DOMException("timed out", "TimeoutError");
    });
    const r = await timeSpots({ auth: session } as never, [{ text: "Instituto Anglo" }]);
    expect(signal).toBeInstanceOf(AbortSignal);
    // A passing failure: AutoLocate tries again after its cool-down.
    expect(r).toEqual({ ok: false, error: "unreachable" });
    vi.unstubAllGlobals();
  });

  it("sends the calendar's map pin with the address it belongs to", async () => {
    let body: unknown;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      return Response.json({ ok: true, spots: [] });
    });
    await timeSpots({ auth: session } as never, [
      { text: "Sala Camacuá", pin: { lat: -34.907, lon: -56.2011 } },
      { text: "Instituto Anglo" },
    ]);
    expect(body).toEqual({
      spots: [{ text: "Sala Camacuá", lat: -34.907, lon: -56.2011 }, "Instituto Anglo"],
    });
    vi.unstubAllGlobals();
  });
});

describe("remote", () => {
  it("round-trips rows into app data", () => {
    const data = rowsToData({
      settings: { data: { warnSlackMinutes: 100 }, state: { freeTimeUntil: 5 } },
      activities: [
        {
          id: "a",
          name: "Mate",
          color: "#f80",
          academic: true,
          max_session_minutes: 90,
          min_block_minutes: 60,
          preferred_start: 480,
          preferred_end: 720,
        },
      ],
      tasks: [
        {
          id: "t",
          activity_id: "a",
          title: "P",
          kind: "deliverable",
          deadline: "2026-11-05T11:00:00Z",
          estimate_minutes: 300,
          min_minutes: 120,
          priority: 2,
          status: "active",
        },
      ],
      units: [
        { id: "u2", task_id: "t", title: "B", estimate_minutes: 60, position: 1 },
        {
          id: "u1",
          task_id: "t",
          title: "A",
          estimate_minutes: 60,
          position: 0,
          done_at: "2026-11-02T10:00:00Z",
        },
      ],
      checkIns: [
        {
          id: "c",
          block_id: "b",
          task_id: "t",
          status: "done",
          minutes_done: 60,
          unit_ids: ["u1"],
          created_at: "2026-11-02T10:00:00Z",
        },
      ],
      events: [
        {
          source: "google",
          external_id: "cal|e",
          title: "Clase",
          start_at: "2026-11-03T12:00:00Z",
          end_at: "2026-11-03T14:00:00Z",
          busy: true,
          all_day: false,
          link: "https://x",
        },
        {
          source: "icloud",
          external_id: "cal|sala",
          title: "muestra ro",
          start_at: "2026-12-15T23:00:00Z",
          end_at: "2026-12-16T01:00:00Z",
          location: "Sala Camacuá",
          lat: -34.907,
          lon: -56.2011,
          busy: true,
          all_day: false,
        },
      ],
      overrides: [{ date: "2026-11-02", wake: 600, bed: null }],
      blocks: [
        {
          id: "b",
          task_id: "t",
          start_at: "2026-11-02T12:00:00Z",
          end_at: "2026-11-02T13:00:00Z",
          level: "critical",
          soft: false,
        },
      ],
    });
    expect(data.settings.warnSlackMinutes).toBe(100);
    expect(data.settings.timezone).toBe("America/Montevideo");
    expect(data.freeTimeUntil).toBe(5);
    expect(data.activities[0]?.preferred).toEqual({ start: 480, end: 720 });
    expect(data.tasks[0]?.units.map((u) => u.id)).toEqual(["u1", "u2"]);
    expect(data.events[0]).toMatchObject({ id: "google:cal|e", link: "https://x" });
    expect(data.events[0]?.pin).toBeUndefined();
    expect(data.events.at(1)?.pin).toEqual({ lat: -34.907, lon: -56.2011 });
    expect(data.plan[0]).toMatchObject({ activityId: "a", level: "critical" });
    expect(data.overrides[0]).toEqual({ date: "2026-11-02", wake: 600, bed: undefined });
  });

  it("writes only what changed, parents first", async () => {
    const prev = demoData(NOW);
    const next = {
      ...prev,
      freeTimeUntil: 1,
      tasks: prev.tasks.map((t, i) =>
        i === 0 ? { ...t, title: "Cambiado", units: t.units.slice(1) } : t,
      ),
      checkIns: [
        {
          id: "c",
          blockId: "b",
          taskId: "gym",
          status: "done" as const,
          minutesDone: 90,
          unitIds: [],
          createdAt: NOW,
        },
      ],
      overrides: [{ date: "2026-11-02", wake: 600 }],
      plan: [
        {
          id: "b1",
          taskId: "gym",
          activityId: "gym",
          start: NOW,
          end: NOW + 3_600_000,
          level: "ok" as const,
        },
      ],
    };
    const w = diffData(
      { ...prev, plan: [{ id: "old", taskId: "gym", activityId: "gym", start: 0, end: 1 }] },
      next,
    );
    expect(w.upserts.map((u) => u.table)).toEqual([
      "settings",
      "tasks",
      "task_units",
      "day_overrides",
      "plan_blocks",
    ]);
    expect(w.upserts.find((u) => u.table === "tasks")?.rows).toHaveLength(1);
    expect(w.deletes).toEqual([
      { table: "task_units", ids: ["u1"] },
      { table: "plan_blocks", ids: ["old"] },
    ]);
    expect(w.inserts[0]?.rows[0]).toMatchObject({ id: "c", minutes_done: 90 });
    expect(diffData(prev, prev)).toEqual({ upserts: [], inserts: [], deletes: [] });

    const withActivity = {
      ...prev,
      activities: [
        ...prev.activities,
        { ...prev.activities[0], id: "z" } as (typeof prev.activities)[number],
      ],
    };
    expect(diffData(prev, withActivity).upserts[0]?.table).toBe("activities");

    const { client, calls } = fakeClient({});
    await applyWrites(client, w);
    expect(calls.map((c) => `${c.op}:${c.table}`)).toEqual([
      "upsert:tasks",
      "upsert:task_units",
      "upsert:day_overrides",
      "upsert:plan_blocks",
      // No row yet: it is created, never written over one another device just made.
      "insert:settings",
      "upsert:check_ins",
      "delete:task_units",
      "delete:plan_blocks",
    ]);
  });

  it("deletes many rows in batches short enough for the URL", async () => {
    const ids = Array.from({ length: DELETE_BATCH * 2 + 5 }, (_, i) => `task-${i}@1794000000000`);
    const { client, calls } = fakeClient({});
    await applyWrites(client, {
      upserts: [],
      inserts: [],
      deletes: [{ table: "plan_blocks", ids }],
    });
    const batches = calls.map((c) => c.payload as string[]);
    expect(batches.map((b) => b.length)).toEqual([DELETE_BATCH, DELETE_BATCH, 5]);
    expect(batches.flat()).toEqual(ids);
  });

  it("loads all tables and calls the sync function", async () => {
    const { client, invoke } = fakeClient({ activities: [], tasks: [] }, { data: {}, state: {} });
    const data = await loadData(client);
    expect(data.tasks).toEqual([]);
    const session = { provider_refresh_token: "r" } as never;
    const [a, b] = await Promise.all([syncGoogle(client, session), syncGoogle(client, session)]);
    expect(a).toBe(b);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("google-sync", { body: { refreshToken: "r" } });
    await syncGoogle(client, session);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("fails rather than falling back to default settings", async () => {
    const boom = new Error("settings unreadable");
    const client = {
      from: () => ({
        select: () =>
          Object.assign(Promise.resolve({ data: [], error: null }), {
            maybeSingle: () => Promise.resolve({ data: null, error: boom }),
            order() {
              return this;
            },
            ...queryFilters,
          }),
      }),
    };
    await expect(loadData(client as never)).rejects.toBe(boom);
  });
});

describe("tasks deleted on another device", () => {
  it("drops them, with their blocks and check-ins, and keeps what is only here", () => {
    const before = demoData(NOW);
    const gone = before.tasks[0]!.id;
    const server = { ...before, tasks: before.tasks.filter((t) => t.id !== gone) };
    const fresh = { ...before.tasks[1]!, id: "only-here" };
    const local = {
      ...before,
      tasks: [...before.tasks, fresh],
      plan: [...before.plan, { ...before.plan[0]!, id: "b-gone", taskId: gone }],
    };
    const pruned = withoutDeleted(before, { ...server, events: [] }, local);
    // The server's events: a stale one here would import the deleted task again.
    expect(pruned.events).toEqual([]);
    expect(pruned.tasks.some((t) => t.id === gone)).toBe(false);
    expect(pruned.tasks.some((t) => t.id === "only-here")).toBe(true);
    expect(pruned.plan.some((b) => b.taskId === gone)).toBe(false);
    expect(pruned.checkIns.some((c) => c.taskId === gone)).toBe(false);
    // Nothing deleted elsewhere: the same copy.
    expect(withoutDeleted(before, before, local)).toBe(local);
  });

  it("never writes blocks or check-ins of a task the copy no longer has", () => {
    const prev = demoData(NOW);
    const block = { ...prev.plan[0]!, id: "orphan", taskId: "nope" };
    const check = {
      id: "orphan-c",
      blockId: "orphan",
      taskId: "nope",
      status: "done" as const,
      minutesDone: 30,
      unitIds: [],
      createdAt: NOW,
    };
    const w = diffData(prev, {
      ...prev,
      plan: [...prev.plan, block],
      checkIns: [...prev.checkIns, check],
    });
    const rows = [...w.upserts, ...w.inserts].flatMap((u) => u.rows as { id?: string }[]);
    expect(rows.some((r) => r.id === "orphan" || r.id === "orphan-c")).toBe(false);
  });

  it("recognizes the foreign key violation", () => {
    expect(isMissingParent({ code: "23503", message: "violates foreign key" })).toBe(true);
    expect(isMissingParent(new Error("boom"))).toBe(false);
  });
});
