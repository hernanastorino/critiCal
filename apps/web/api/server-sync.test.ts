import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppData, Proposal } from "../src/model.js";

const rpc = vi.fn();
const rows: Record<string, unknown[]> = {};
const failing = new Set<string>();
/** Tables whose list reads and updates answer with an error. */
const failList = new Set<string>();
/** Tables whose updates answer with an error. */
const failUpdates = new Set<string>();
const ops: { table: string; op: string; payload?: unknown }[] = [];
const auth = {
  getUser: vi.fn(),
  admin: { getUserById: vi.fn(), generateLink: vi.fn(), signOut: vi.fn() },
  verifyOtp: vi.fn(),
};

function query(table: string) {
  let filtered = rows[table] ?? [];
  const chain = {
    select: () => chain,
    eq: (col: string, v: unknown) => {
      filtered = filtered.filter((r) => (r as Record<string, unknown>)[col] === v);
      return chain;
    },
    maybeSingle: () =>
      Promise.resolve({
        data: filtered[0] ?? null,
        error: failing.has(table) ? new Error("db") : null,
      }),
    insert: (payload: unknown) => {
      ops.push({ table, op: "insert", payload });
      rows[table] = [...(rows[table] ?? []), payload];
      return Promise.resolve({ error: null });
    },
    delete: () => ({
      eq: (col: string, v: unknown) => {
        ops.push({ table, op: "delete", payload: v });
        rows[table] = (rows[table] ?? []).filter((r) => (r as Record<string, unknown>)[col] !== v);
        return Promise.resolve({ error: null });
      },
    }),
    gte: () => chain,
    update: (payload: unknown) => {
      ops.push({ table, op: "update", payload });
      return {
        eq: () => Promise.resolve({ error: failUpdates.has(table) ? new Error("db") : null }),
      };
    },
    // biome-ignore lint/suspicious/noThenProperty: a thenable query builder, like supabase-js.
    then: (ok: (r: unknown) => unknown) =>
      Promise.resolve({
        data: failList.has(table) ? null : filtered,
        error: failList.has(table) ? new Error("db") : null,
      }).then(ok),
  };
  return chain;
}

vi.mock("@supabase/supabase-js", () => ({
  createClient: (_url: string, key: string, opts?: { global?: { headers?: object } }) => ({
    key,
    headers: opts?.global?.headers,
    auth,
    rpc,
    from: query,
  }),
}));

const serverSync = vi.fn();
vi.mock("./_lib/replan.js", async (original) => ({
  ...(await original<typeof import("./_lib/replan.js")>()),
  serverSync: (...args: unknown[]) => serverSync(...args),
}));

const reported = vi.fn();
vi.mock("./_lib/report.js", async (original) => ({
  ...(await original<typeof import("./_lib/report.js")>()),
  report: (...args: unknown[]) => reported(...args),
}));

const { handle: webhook, byChannel, byIp } = await import("./google-webhook.js");
const { handle: cron } = await import("./cron.js");
const {
  actAs,
  readEnv,
  readableFetch,
  SignInUnavailable,
  SIGN_IN_ATTEMPTS,
  DOWN_ATTEMPTS,
  DOWN_WAIT,
} = await import("./_lib/server.js");
const { newProposal } = await import("./_lib/replan.js");
const { watchCalendars, openGoogle, mirrorPlan } = await import("./_lib/google-run.js");

const env = {
  url: "https://x.supabase.co",
  publishable: "pk",
  secret: "sk",
  googleClientId: "id",
  googleClientSecret: "secret",
};

const notify = (headers: Record<string, string>) =>
  new Request("https://app/api/google-webhook", { method: "POST", headers });

beforeEach(() => {
  reported.mockReset();
  byChannel.reset();
  byIp.reset();
  rpc.mockReset();
  serverSync.mockReset();
  ops.length = 0;
  failing.clear();
  failList.clear();
  failUpdates.clear();
  for (const k of Object.keys(rows)) delete rows[k];
  rows.google_channels = [{ id: "ch1", user_id: "u1", secret: "s3cret" }];
});
afterEach(() => vi.unstubAllGlobals());

describe("google-webhook", () => {
  it("rejects unknown or forged channels", async () => {
    expect((await webhook(notify({}), env)).status).toBe(400);
    const forged = notify({ "x-goog-channel-id": "ch1", "x-goog-channel-token": "nope" });
    expect((await webhook(forged, env)).status).toBe(404);
    const unknown = notify({ "x-goog-channel-id": "zz", "x-goog-channel-token": "s3cret" });
    expect((await webhook(unknown, env)).status).toBe(404);
    expect(serverSync).not.toHaveBeenCalled();
  });

  it("compares the channel's secret by value, whatever its length", async () => {
    for (const token of ["s3cre", "s3crets", "S3CRET", ""]) {
      const res = await webhook(
        notify({ "x-goog-channel-id": "ch1", "x-goog-channel-token": token || "x" }),
        env,
      );
      expect(res.status).toBe(404);
    }
    rpc.mockResolvedValue({ data: false, error: null });
    const ok = await webhook(
      notify({ "x-goog-channel-id": "ch1", "x-goog-channel-token": "s3cret" }),
      env,
    );
    expect(ok.status).toBe(200);
  });

  it("reports a failed claim instead of throwing", async () => {
    rpc.mockResolvedValue({ data: null, error: new Error("db down") });
    const res = await webhook(
      notify({
        "x-goog-channel-id": "ch1",
        "x-goog-channel-token": "s3cret",
        "x-goog-resource-state": "exists",
      }),
      env,
    );
    expect(res.status).toBe(500);
    expect(reported).toHaveBeenCalledWith(env, expect.any(Error), "google-webhook");
    expect(serverSync).not.toHaveBeenCalled();
  });

  it("answers 500 and reports when the channel lookup fails, not 404", async () => {
    failing.add("google_channels");
    const res = await webhook(
      notify({ "x-goog-channel-id": "ch1", "x-goog-channel-token": "s3cret" }),
      env,
    );
    expect(res.status).toBe(500);
    expect(reported).toHaveBeenCalledWith(env, expect.any(Error), "google-webhook");
  });

  it("limits the requests of one channel and of one address, before reading the database", async () => {
    const from = (id: string, ip = "1.1.1.1") =>
      notify({
        "x-goog-channel-id": id,
        "x-goog-channel-token": "s3cret",
        "x-goog-resource-state": "sync",
        "x-forwarded-for": ip,
      });
    const statuses: number[] = [];
    for (let i = 0; i < 40; i++) statuses.push((await webhook(from("ch1"), env)).status);
    expect(statuses.slice(0, 30).every((s) => s === 200)).toBe(true);
    expect(statuses.slice(30).every((s) => s === 429)).toBe(true);
    // A lookup that would fail is never reached once the address is over its budget.
    byChannel.reset();
    byIp.reset();
    failing.add("google_channels");
    for (let i = 0; i < 125; i++) await webhook(from(`c${i}`, "9.9.9.9"), env);
    reported.mockClear();
    const over = await webhook(from("other", "9.9.9.9"), env);
    expect(over.status).toBe(429);
    expect(reported).not.toHaveBeenCalled();
  });

  it("needs the Google credentials", async () => {
    const res = await webhook(notify({}), { ...env, googleClientSecret: undefined });
    expect(res.status).toBe(503);
  });

  it("only acknowledges the first message of a channel", async () => {
    const res = await webhook(
      notify({
        "x-goog-channel-id": "ch1",
        "x-goog-channel-token": "s3cret",
        "x-goog-resource-state": "sync",
      }),
      env,
    );
    expect(await res.json()).toEqual({ ok: true });
    expect(serverSync).not.toHaveBeenCalled();
  });

  const change = () =>
    notify({
      "x-goog-channel-id": "ch1",
      "x-goog-channel-token": "s3cret",
      "x-goog-resource-state": "exists",
    });

  it("syncs the channel's user on a change", async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    serverSync.mockResolvedValue({ proposal: { id: "p" } });
    const res = await webhook(change(), env);
    expect(await res.json()).toEqual({ ok: true, proposal: true });
    expect(rpc).toHaveBeenCalledWith("claim_sync", { p_user: "u1", p_gap: "20 seconds" });
    expect(serverSync).toHaveBeenCalledWith(env, "u1");
    expect(rpc).toHaveBeenCalledWith("finish_sync", { p_user: "u1" });
  });

  it("defers a burst to the running sync and survives failures", async () => {
    rpc.mockResolvedValueOnce({ data: false, error: null });
    expect(await (await webhook(change(), env)).json()).toEqual({ ok: true, deferred: true });
    rpc.mockResolvedValueOnce({ data: true, error: null });
    rpc.mockResolvedValueOnce({ data: null, error: null });
    serverSync.mockRejectedValueOnce(new Error("boom"));
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const res = await webhook(change(), env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false });
  });
});

describe("cron", () => {
  const tick = (key?: string) =>
    new Request("https://app/api/cron", {
      method: "POST",
      headers: key ? { "x-cron-key": key } : {},
    });

  it("refuses calls without the database's key", async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    expect((await cron(tick(), env)).status).toBe(401);
    expect((await cron(tick("guess"), env)).status).toBe(401);
    expect((await cron(tick("k"), { ...env, secret: undefined })).status).toBe(503);
  });

  it("a failed check of the key is a server error (500, reported), not a refusal", async () => {
    rpc.mockResolvedValue({ data: null, error: new Error("db down") });
    const res = await cron(tick("k"), env);
    expect(res.status).toBe(500);
    expect(reported).toHaveBeenCalledWith(env, expect.any(Error), "cron");
    expect(serverSync).not.toHaveBeenCalled();
  });

  it("reports the failure of the user list or of one claim", async () => {
    rpc.mockImplementation(async (name: string) =>
      name === "check_cron_key"
        ? { data: true, error: null }
        : { data: null, error: new Error("db down") },
    );
    expect((await cron(tick("k"), env)).status).toBe(500);
    expect(reported).toHaveBeenCalledWith(env, expect.any(Error), "cron");
    reported.mockClear();
    rpc.mockImplementation(async (name: string, args: { p_user?: string }) => {
      if (name === "check_cron_key") return { data: true, error: null };
      if (name === "connected_users") return { data: ["u1", "u2"], error: null };
      if (name === "claim_sync" && args.p_user === "u1")
        return { data: null, error: new Error("lock") };
      return { data: true, error: null };
    });
    serverSync.mockResolvedValue({});
    const res = await cron(tick("k"), env);
    expect(await res.json()).toEqual({ ok: true, synced: 1, notified: 0 });
    expect(reported).toHaveBeenCalledWith(env, expect.any(Error), "cron");
    expect(serverSync.mock.calls.map((c) => c[1])).toEqual(["u2"]);
  });

  it("syncs each connected user that is due", async () => {
    rpc.mockImplementation(async (name: string, args: { p_user?: string }) => {
      if (name === "check_cron_key") return { data: true, error: null };
      if (name === "connected_users") return { data: ["u1", "u2", "u3"], error: null };
      return { data: args.p_user !== "u2", error: null };
    });
    serverSync.mockImplementation(async (_env: unknown, uid: string) => {
      if (uid === "u3") throw new Error("expired");
      return {};
    });
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const res = await cron(tick("k"), env);
    expect(await res.json()).toEqual({ ok: true, synced: 1, notified: 0 });
    expect(serverSync.mock.calls.map((c) => c[1])).toEqual(["u1", "u3"]);
    const finished = rpc.mock.calls.filter((c) => c[0] === "finish_sync").map((c) => c[1].p_user);
    expect(finished).toEqual(["u1", "u3"]);
  });
  it("stops for this run when Supabase does not let anyone sign in", async () => {
    rpc.mockImplementation((name: string) => {
      if (name === "connected_users")
        return Promise.resolve({ data: ["u1", "u2", "u3"], error: null });
      return Promise.resolve({ data: true, error: null });
    });
    serverSync.mockRejectedValue(new SignInUnavailable(new Error("429 de /auth/v1/verify")));
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    const res = await cron(tick("k"), env);
    expect(await res.json()).toEqual({
      ok: false,
      error: "sign_in_unavailable",
      synced: 0,
      notified: 0,
    });
    // One try and one report: the others would fail the same way.
    expect(serverSync.mock.calls.map((c) => c[1])).toEqual(["u1"]);
    expect(reported.mock.calls.filter((c) => c[2] === "cron")).toHaveLength(1);
    const claimed = rpc.mock.calls.filter((c) => c[0] === "claim_sync").map((c) => c[1].p_user);
    expect(claimed).toEqual(["u1"]);
    const finished = rpc.mock.calls.filter((c) => c[0] === "finish_sync").map((c) => c[1].p_user);
    expect(finished).toEqual(["u1"]);
  });
});

describe("acting as a user", () => {
  it("redeems a one-time link for a session that RLS treats as the user", async () => {
    auth.admin.getUserById.mockResolvedValue({ data: { user: { email: "a@b.c" } }, error: null });
    auth.admin.generateLink.mockResolvedValue({
      data: { properties: { hashed_token: "h" } },
      error: null,
    });
    auth.verifyOtp.mockResolvedValue({ data: { session: { access_token: "jwt" } }, error: null });
    const caller = await actAs(env, "u1");
    expect(auth.verifyOtp).toHaveBeenCalledWith({ type: "email", token_hash: "h" });
    expect(caller.uid).toBe("u1");
    expect((caller.user as unknown as { headers: object }).headers).toEqual({
      Authorization: "Bearer jwt",
    });
    await caller.release?.();
    expect(auth.admin.signOut).toHaveBeenCalledWith("jwt", "local");
  });

  it("fails without an email or a session", async () => {
    auth.admin.getUserById.mockResolvedValue({ data: { user: {} }, error: null });
    await expect(actAs(env, "u1")).rejects.toThrow("user_without_email");
    auth.admin.getUserById.mockResolvedValue({ data: { user: { email: "a@b.c" } }, error: null });
    auth.verifyOtp.mockResolvedValue({ data: { session: null }, error: null });
    await expect(actAs(env, "u1")).rejects.toThrow("no_session");
  });

  it("mints a fresh link when another one for the same user replaced it", async () => {
    auth.verifyOtp.mockReset();
    auth.admin.getUserById.mockResolvedValue({ data: { user: { email: "a@b.c" } }, error: null });
    let minted = 0;
    auth.admin.generateLink.mockImplementation(() =>
      Promise.resolve({ data: { properties: { hashed_token: `h${++minted}` } }, error: null }),
    );
    const expired = Object.assign(new Error("Email link is invalid or has expired"), {
      name: "AuthApiError",
      status: 403,
      code: "otp_expired",
    });
    auth.verifyOtp
      .mockResolvedValueOnce({ data: { session: null }, error: expired })
      .mockResolvedValueOnce({ data: { session: null }, error: expired })
      .mockResolvedValueOnce({ data: { session: { access_token: "jwt" } }, error: null });
    const waits: number[] = [];
    const caller = await actAs(env, "u1", (ms) => {
      waits.push(ms);
      return Promise.resolve();
    });
    expect(caller.uid).toBe("u1");
    expect(auth.verifyOtp.mock.calls.map((c) => c[0].token_hash)).toEqual(["h1", "h2", "h3"]);
    expect(waits).toHaveLength(2);
    expect(waits.every((ms) => ms > 0 && ms < 1500)).toBe(true);
  });

  it("gives up after a few tries, and at once on other errors", async () => {
    auth.verifyOtp.mockReset();
    auth.admin.getUserById.mockResolvedValue({ data: { user: { email: "a@b.c" } }, error: null });
    auth.admin.generateLink.mockResolvedValue({
      data: { properties: { hashed_token: "h" } },
      error: null,
    });
    const expired = Object.assign(new Error("expired"), { status: 403, code: "otp_expired" });
    auth.verifyOtp.mockResolvedValue({ data: { session: null }, error: expired });
    const noWait = () => Promise.resolve();
    await expect(actAs(env, "u1", noWait)).rejects.toThrow("expired");
    expect(auth.verifyOtp).toHaveBeenCalledTimes(SIGN_IN_ATTEMPTS);
    auth.verifyOtp.mockClear();
    const banned = Object.assign(new Error("banned"), { status: 400, code: "user_banned" });
    auth.verifyOtp.mockResolvedValue({ data: { session: null }, error: banned });
    await expect(actAs(env, "u1", noWait)).rejects.toThrow("banned");
    expect(auth.verifyOtp).toHaveBeenCalledTimes(1);
  });

  it("tries a sign-in service that is down once more after a longer wait, then says so", async () => {
    auth.verifyOtp.mockReset();
    auth.admin.getUserById.mockResolvedValue({ data: { user: { email: "a@b.c" } }, error: null });
    auth.admin.generateLink.mockResolvedValue({
      data: { properties: { hashed_token: "h" } },
      error: null,
    });
    // What supabase-js says when a web page answers in place of the API.
    const page = Object.assign(
      new Error(`Unexpected token '<', "<!doctype "... is not valid JSON`),
      {
        name: "AuthUnknownError",
      },
    );
    auth.verifyOtp.mockResolvedValue({ data: { session: null }, error: page });
    const waits: number[] = [];
    const wait = (ms: number) => {
      waits.push(ms);
      return Promise.resolve();
    };
    const failed = await actAs(env, "u1", wait).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(SignInUnavailable);
    expect((failed as Error).message).toContain("not valid JSON");
    expect(auth.verifyOtp).toHaveBeenCalledTimes(DOWN_ATTEMPTS);
    expect(waits).toEqual([DOWN_WAIT]);

    // A 429 that says how long to wait is waited for, up to a few seconds.
    auth.verifyOtp.mockReset();
    waits.length = 0;
    const limited = Object.assign(
      new Error("429 de /auth/v1/verify (text/html): Too Many Requests, reintentar en 3 s"),
      { name: "AuthApiError", status: 429, code: "non_json_response" },
    );
    auth.verifyOtp
      .mockResolvedValueOnce({ data: { session: null }, error: limited })
      .mockResolvedValueOnce({ data: { session: { access_token: "jwt" } }, error: null });
    expect((await actAs(env, "u1", wait)).uid).toBe("u1");
    expect(waits).toEqual([3000]);
  });

  it("says when the link cannot even be minted because the service is down", async () => {
    auth.admin.getUserById.mockResolvedValue({ data: { user: { email: "a@b.c" } }, error: null });
    const down = Object.assign(new Error("HTTP 503"), {
      name: "AuthRetryableFetchError",
      status: 503,
    });
    auth.admin.generateLink.mockResolvedValue({ data: null, error: down });
    await expect(actAs(env, "u1", () => Promise.resolve())).rejects.toBeInstanceOf(
      SignInUnavailable,
    );
  });

  it("only knows the public origin in production", () => {
    const vercel = { VERCEL_PROJECT_PRODUCTION_URL: "critical-cal.vercel.app" };
    expect(readEnv({ ...vercel, VERCEL_ENV: "production" }).appUrl).toBe(
      "https://critical-cal.vercel.app",
    );
    expect(readEnv({ ...vercel, VERCEL_ENV: "preview" }).appUrl).toBeUndefined();
  });
});

describe("new proposals", () => {
  const proposal = (id: string, conflicts: string[]): Proposal => ({
    id,
    message: "",
    plan: [],
    conflicts,
    createdAt: 0,
  });
  const data = (proposals: Proposal[]) => ({ proposals }) as AppData;

  it("are reported once, however often the plan is recomputed", () => {
    const first = proposal("conflict@1", ["a", "b"]);
    expect(newProposal(data([]), data([first]))).toBe(first);
    expect(newProposal(data([first]), data([proposal("conflict@2", ["b", "a"])]))).toBeUndefined();
    const other = proposal("conflict@3", ["c"]);
    expect(newProposal(data([first]), data([other]))).toBe(other);
  });
});

describe("push channels", () => {
  const DAY = 86_400_000;
  const now = Date.UTC(2026, 10, 4);
  const session = () => ({
    token: "t",
    timeZone: "America/Montevideo",
    caller: { uid: "u1", user: {}, admin: { from: query } } as never,
  });

  it("watches new calendars, keeps fresh channels and stops the rest", async () => {
    rows.google_channels = [
      {
        id: "keep",
        user_id: "u1",
        calendar_id: "a",
        resource_id: "r1",
        expires_at: new Date(now + 5 * DAY).toISOString(),
      },
      {
        id: "old",
        user_id: "u1",
        calendar_id: "b",
        resource_id: "r2",
        expires_at: new Date(now + DAY / 2).toISOString(),
      },
      {
        id: "gone",
        user_id: "u1",
        calendar_id: "x",
        resource_id: "r3",
        expires_at: new Date(now + 5 * DAY).toISOString(),
      },
    ];
    const calls: { url: string; body: Record<string, string> }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body ?? "{}"));
      calls.push({ url, body });
      if (url.endsWith("/watch")) {
        if (url.includes("/calendars/holidays/")) return new Response("", { status: 403 });
        return new Response(
          JSON.stringify({
            id: body.id,
            resourceId: `res-${body.id}`,
            expiration: String(now + 7 * DAY),
          }),
        );
      }
      return new Response(null, { status: 204 });
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await watchCalendars(session(), ["a", "b", "c", "holidays"], "https://app", now);

    const watched = calls.filter((c) => c.url.endsWith("/watch"));
    expect(watched.map((c) => decodeURIComponent(c.url.split("/calendars/")[1] ?? ""))).toEqual([
      "b/events/watch",
      "c/events/watch",
      "holidays/events/watch",
    ]);
    expect(watched[0]?.body).toMatchObject({
      type: "web_hook",
      address: "https://app/api/google-webhook",
    });
    const stopped = calls.filter((c) => c.url.endsWith("/channels/stop")).map((c) => c.body.id);
    expect(stopped.sort()).toEqual(["gone", "old"]);
    const left = (rows.google_channels as { calendar_id: string }[]).map((r) => r.calendar_id);
    expect(left.sort()).toEqual(["a", "b", "c"]);
  });
});

describe("database errors in the Google steps", () => {
  const now = Date.UTC(2026, 10, 4);
  const admin = { from: query, rpc };
  const caller = (a: unknown = admin) => ({ uid: "u1", user: { from: query }, admin: a }) as never;

  it("an unreadable token is an error, not «never connected»", async () => {
    rpc.mockResolvedValue({ data: null, error: new Error("vault down") });
    await expect(openGoogle(caller(), env)).rejects.toThrow("vault down");
    rpc.mockResolvedValue({ data: null, error: null });
    expect(await openGoogle(caller(), env)).toBeNull();
  });

  it("does not open duplicate channels when the stored ones cannot be listed", async () => {
    const fetched = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetched);
    failList.add("google_channels");
    const s = { token: "t", timeZone: "UTC", caller: caller() };
    await expect(watchCalendars(s, ["a"], "https://app", now)).rejects.toThrow("db");
    expect(fetched).not.toHaveBeenCalled();
  });

  it("does not stop channels it could not list after watching", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetched = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetched);
    // The first listing works; the one after watching fails.
    let reads = 0;
    const flaky = {
      from: (table: string) => {
        if (table === "google_channels" && ++reads === 2) failList.add(table);
        return query(table);
      },
    };
    const s = { token: "t", timeZone: "UTC", caller: caller(flaky) };
    rows.google_channels = [];
    await expect(watchCalendars(s, [], "https://app", now)).rejects.toThrow("db");
    expect(fetched).not.toHaveBeenCalled();
  });

  it("a plan event whose id cannot be saved fails instead of being created again", async () => {
    const block = {
      id: "b1",
      task_id: "t1",
      start_at: new Date(now + 3_600_000).toISOString(),
      end_at: new Date(now + 7_200_000).toISOString(),
      level: 1,
      google_event_id: null,
      tasks: { title: "Estudiar" },
    };
    rows.settings = [{ google_plan_calendar: "plan" }];
    rows.plan_blocks = [block];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      if (init.method === "POST") return Response.json({ id: "ev1" });
      if (url.includes("/events?")) return Response.json({ items: [] });
      return Response.json({});
    });
    const plan = { id: "plan", summary: "📚 Plan", backgroundColor: "#0b8043" };
    const s = { token: "t", timeZone: "UTC", caller: caller() };
    const ok = await mirrorPlan(s, now, plan);
    expect(ok.planCreated).toBe(1);
    failUpdates.add("plan_blocks");
    await expect(mirrorPlan(s, now, plan)).rejects.toThrow("db");
  });
});

describe("answers that are web pages", () => {
  // Built from its pieces: a page literal here reads to the linters as HTML put together by hand.
  const lt = String.fromCharCode(60);
  const body = `${lt}!doctype html>${lt}html>${lt}head>${lt}title>Too  Many\n Requests${lt}/title>`;
  const answer = (status: number, headers: Record<string, string>) =>
    new Response(body, {
      status,
      headers: { "content-type": "text/html; charset=utf-8", ...headers },
    });
  const page = (status: number, headers: Record<string, string> = {}) =>
    readableFetch(() => Promise.resolve(answer(status, headers)));

  it("become JSON with the status, the path and the page's title", async () => {
    const res = await page(429, { "retry-after": "30" })(
      "https://x.supabase.co/auth/v1/verify?x=1",
      { method: "POST" },
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("30");
    expect(await res.json()).toEqual({
      error_code: "non_json_response",
      code: "non_json_response",
      message: "429 de /auth/v1/verify (text/html): Too Many Requests, reintentar en 30 s",
    });
  });

  it("leave JSON answers and successes as they are", async () => {
    const api = readableFetch(() =>
      Promise.resolve(
        new Response('{"code":"otp_expired"}', {
          status: 403,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    expect(await (await api("https://x.supabase.co/auth/v1/verify")).json()).toEqual({
      code: "otp_expired",
    });
    const ok = readableFetch(() => Promise.resolve(new Response(body, { status: 200 })));
    expect(await (await ok(new URL("https://x.supabase.co/"))).text()).toBe(body);
  });
});
