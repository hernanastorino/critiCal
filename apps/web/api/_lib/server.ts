import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export interface Env {
  url?: string;
  publishable?: string;
  secret?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  /** Public origin of the production deployment; webhooks and cron only run there. */
  appUrl?: string;
  vapidPublic?: string;
  vapidPrivate?: string;
  sentryDsn?: string;
  /** OpenRouteService key for driving times. */
  orsKey?: string;
  /** Google AI Studio key for reading syllabus PDFs. */
  geminiKey?: string;
  geminiModel?: string;
}

export function readEnv(e: NodeJS.ProcessEnv = process.env): Env {
  return {
    url: e.SUPABASE_URL || e.VITE_SUPABASE_URL,
    publishable: e.SUPABASE_PUBLISHABLE_KEY || e.VITE_SUPABASE_PUBLISHABLE_KEY,
    secret: e.SUPABASE_SECRET_KEY,
    googleClientId: e.GOOGLE_CLIENT_ID,
    googleClientSecret: e.GOOGLE_CLIENT_SECRET,
    appUrl:
      e.VERCEL_ENV === "production" && e.VERCEL_PROJECT_PRODUCTION_URL
        ? `https://${e.VERCEL_PROJECT_PRODUCTION_URL}`
        : undefined,
    vapidPublic: e.VITE_VAPID_PUBLIC_KEY,
    vapidPrivate: e.VAPID_PRIVATE_KEY,
    sentryDsn: e.SENTRY_DSN || e.VITE_SENTRY_DSN,
    orsKey: e.ORS_API_KEY,
    geminiKey: e.GEMINI_API_KEY,
    geminiModel: e.GEMINI_MODEL,
  };
}

export interface Caller {
  uid: string;
  /** Acts as the user: RLS applies. */
  user: SupabaseClient;
  /** Service role: only for the token functions. */
  admin: SupabaseClient;
  /** Ends a session opened by `actAs`. */
  release?: () => Promise<void>;
}

/**
 * Authenticates the request's bearer token. Returns a Response to send back when
 * the server is not configured (503, so the client falls back) or the caller is
 * not signed in (401).
 */
export async function authenticate(
  req: Request,
  env: Env,
  needs: (keyof Env)[],
): Promise<Caller | Response> {
  const unset = missing(env, needs);
  if (unset.length) {
    // Names only, never values: tells the operator which variable to set.
    return json({ error: "server_not_configured", missing: unset }, 503);
  }
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "unauthorized" }, 401);
  const admin = adminClient(env);
  const { data, error } = await admin.auth.getUser(token);
  // A service that cannot answer (network, 5xx, rate limit) is not a bad token: 503, as for
  // the invitation lookup, so the client keeps the session and tries again.
  if (error && authDown(error)) return json({ error: "access_check_failed" }, 503);
  if (error || !data.user) return json({ error: "unauthorized" }, 401);
  // Invitation only: a signed-in account that is not on the list gets nothing.
  const { data: invited, error: lookup } = await admin.rpc("user_invited", {
    p_user: data.user.id,
  });
  // A failed lookup is the server's problem, not a missing invitation.
  if (lookup) return json({ error: "access_check_failed" }, 503);
  if (invited !== true) return json({ error: "not_invited" }, 403);
  return { uid: data.user.id, user: userClient(env, token), admin };
}

/** supabase-js: a failed fetch is an `AuthRetryableFetchError`; a bad token answers 4xx. */
function authDown(error: { name?: string; status?: number }): boolean {
  const { name, status } = error;
  return (
    name === "AuthRetryableFetchError" ||
    (typeof status === "number" && (status === 0 || status === 429 || status >= 500))
  );
}

/** The start of an HTML page's title, to say which page answered in place of the API. */
function pageTitle(body: string): string {
  const m = /<title[^>]*>([^<]*)<\/title>/i.exec(body);
  return (m?.[1] ?? body.slice(0, 60)).replace(/\s+/g, " ").trim().slice(0, 80);
}

/**
 * Supabase answers through a proxy that can send back a web page (a Cloudflare error, a
 * block, a rate limit) instead of the API's JSON. supabase-js then reports only «Unexpected
 * token '<'» and loses the status. This turns such an answer into the JSON the clients
 * expect, with the same status, so the error says what answered (status, path, page title)
 * and a 429 or a 5xx is treated as the service being down, not as a bad link or token.
 */
export function readableFetch(inner: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const res = await inner(input, init);
    if (res.ok || (res.headers.get("content-type") ?? "").includes("json")) return res;
    const body = await res.text().catch(() => "");
    const retry = res.headers.get("retry-after");
    const message = whatAnswered(res, pathOf(input), body);
    const headers = new Headers({ "Content-Type": "application/json" });
    if (retry) headers.set("Retry-After", retry);
    return new Response(JSON.stringify({ error_code: NOT_JSON, code: NOT_JSON, message }), {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  };
}

function pathOf(input: Parameters<typeof fetch>[0]): string {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return new URL(url).pathname;
}

/** «429 de /auth/v1/verify (text/html): Too Many Requests, reintentar en 30 s». */
function whatAnswered(res: Response, path: string, body: string): string {
  const sent = res.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
  const type = sent === "" ? "sin tipo" : sent;
  const title = pageTitle(body);
  const retry = res.headers.get("retry-after");
  const wait = retry ? `, reintentar en ${retry} s` : "";
  return `${res.status} de ${path} (${type}): ${title === "" ? "vacío" : title}${wait}`;
}

/** The code of an answer that came back as a web page instead of JSON. */
export const NOT_JSON = "non_json_response";

const options = {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: readableFetch() },
};

/** Service role; callers must check `missing(env)` first. */
export function adminClient(env: Env): SupabaseClient {
  return createClient(env.url as string, env.secret as string, options);
}

function userClient(env: Env, token: string): SupabaseClient {
  return createClient(env.url as string, env.publishable as string, {
    ...options,
    global: { ...options.global, headers: { Authorization: `Bearer ${token}` } },
  });
}

/** Names of the variables still to set for these features. */
export function missing(env: Env, needs: (keyof Env)[] = []): (keyof Env)[] {
  return (["url", "publishable", "secret", ...needs] as (keyof Env)[]).filter((k) => !env[k]);
}

/**
 * Acts as a user without their request (webhooks, cron), so RLS and column defaults
 * (`user_id = auth.uid()`) apply exactly as when the app calls: a one-time sign-in
 * link is minted and redeemed server-side for a short-lived session.
 *
 * Supabase keeps one sign-in link per user: a link minted for the same user while ours
 * is on its way (the cron, the other widget, the MCP) replaces it, and ours answers
 * `otp_expired`. That is a race, not a bad link, so a fresh link is minted after a short,
 * random wait, a few times. A sign-in service that is down or limiting us (a 429, a 5xx,
 * a web page instead of JSON) gets one more try after a longer wait, and then
 * `SignInUnavailable`: more links in a row would only add to the limit.
 */
export async function actAs(env: Env, uid: string, wait = pause): Promise<Caller> {
  const admin = adminClient(env);
  const { data: found, error: lookup } = await admin.auth.admin.getUserById(uid);
  const email = found?.user?.email;
  if (lookup || !email) throw lookup ?? new Error("user_without_email");
  const anon = createClient(env.url as string, env.publishable as string, options);
  const jwt = await signIn(admin, anon, email, wait);
  return {
    uid,
    user: userClient(env, jwt),
    admin,
    // Revoke this one session so server syncs do not pile up refresh tokens.
    release: async () => {
      await admin.auth.admin.signOut(jwt, "local");
    },
  };
}

/** The sign-in service did not answer as it should; the same goes for every user now. */
export class SignInUnavailable extends Error {
  override name = "SignInUnavailable";
  constructor(cause: unknown) {
    const why = (cause as { message?: unknown } | null)?.message;
    super(`Supabase no deja iniciar sesión: ${typeof why === "string" ? why : String(cause)}`, {
      cause,
    });
  }
}

/** Mints a sign-in link and redeems it. */
async function redeemNewLink(admin: SupabaseClient, anon: SupabaseClient, email: string) {
  const { data: link, error: linkError } = await admin.auth.admin.generateLink({
    type: "magiclink",
    email,
  });
  if (linkError) throw serviceDown(linkError) ? new SignInUnavailable(linkError) : linkError;
  return anon.auth.verifyOtp({ type: "email", token_hash: link.properties.hashed_token });
}

/** How long to wait out an outage before the next try; throws once there are no more tries. */
function outageWait(error: { message?: string }, attempt: number, downs: number): number {
  if (downs + 1 >= DOWN_ATTEMPTS || attempt >= SIGN_IN_ATTEMPTS) {
    throw new SignInUnavailable(error);
  }
  return retryAfter(error) ?? DOWN_WAIT;
}

/** The token of a redeemed link, or why there is none. */
function accessToken(session: { access_token: string } | null, error: Error | null): string {
  if (error || !session) throw error ?? new Error("no_session");
  return session.access_token;
}

/** Mints a sign-in link and redeems it; a lost race mints a new one (see `actAs`). */
async function signIn(
  admin: SupabaseClient,
  anon: SupabaseClient,
  email: string,
  wait: typeof pause,
  attempt = 1,
  downs = 0,
): Promise<string> {
  const { data, error } = await redeemNewLink(admin, anon, email);
  if (error && serviceDown(error)) {
    await wait(outageWait(error, attempt, downs));
    return signIn(admin, anon, email, wait, attempt + 1, downs + 1);
  }
  if (error && attempt < SIGN_IN_ATTEMPTS && error.code === "otp_expired") {
    await wait(attempt * 150 + Math.random() * 250);
    return signIn(admin, anon, email, wait, attempt + 1, downs);
  }
  return accessToken(data.session, error);
}

/** Tries of `actAs` before giving up: each one mints and redeems a new link. */
export const SIGN_IN_ATTEMPTS = 4;
/** Tries while the sign-in service is down or limiting us. */
export const DOWN_ATTEMPTS = 2;
/** Wait before trying a service that is down again, unless it says how long. */
export const DOWN_WAIT = 2000;
/** The longest `Retry-After` waited for inside one request. */
const MAX_WAIT = 5000;

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** The sign-in service is down, limiting us, or answered with something that is not its API. */
function serviceDown(error: { name?: string; status?: number; code?: string }): boolean {
  return error.code === NOT_JSON || error.name === "AuthUnknownError" || authDown(error);
}

/** The wait a 429 asks for, when it says one, up to `MAX_WAIT`. */
function retryAfter(error: { message?: string }): number | undefined {
  const s = /reintentar en (\d+) s/.exec(error.message ?? "")?.[1];
  return s ? Math.min(Number(s) * 1000, MAX_WAIT) : undefined;
}

export async function readBody(req: Request): Promise<Record<string, unknown>> {
  if (!req.headers.get("content-type")?.includes("json")) return {};
  try {
    const body = await req.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function timeZoneOf(user: SupabaseClient): Promise<string> {
  const { data, error } = await user.from("settings").select("data").maybeSingle();
  // Unreadable is not «no zone set»: assuming one would write all-day events at the wrong time.
  if (error) throw error;
  return (data?.data as { timezone?: string } | null)?.timezone ?? "America/Montevideo";
}

/** The most rows the database answers with at a time. */
const PAGE = 1000;

export interface StoredEvent {
  external_id: string;
  calendar_id: string | null;
}

/** Every stored event of `source` that starts from `from` to `to`, a page at a time. */
export async function storedEvents(
  user: SupabaseClient,
  source: string,
  from: Date,
  to: Date,
): Promise<StoredEvent[]> {
  const rows: StoredEvent[] = [];
  let full = true;
  while (full) {
    const { data, error } = await user
      .from("calendar_events")
      .select("external_id, calendar_id")
      .eq("source", source)
      .gte("start_at", from.toISOString())
      .lte("start_at", to.toISOString())
      .order("external_id")
      .range(rows.length, rows.length + PAGE - 1);
    if (error) throw error;
    const page = data as StoredEvent[];
    rows.push(...page);
    full = page.length === PAGE;
  }
  return rows;
}

/** Deletes rows by external id in batches (one huge `in (...)` overflows the URL and fails). */
export async function deleteByExternalId(
  user: SupabaseClient,
  source: string,
  ids: string[],
): Promise<void> {
  for (let i = 0; i < ids.length; i += 100) {
    const { error } = await user
      .from("calendar_events")
      .delete()
      .eq("source", source)
      .in("external_id", ids.slice(i, i + 100));
    if (error) throw error;
  }
}

/**
 * After a sync: true when the connection was taken away while it ran, and then what it
 * imported goes too. Disconnecting forgets the secret first and the data after, so either
 * this sees the secret gone or that deletes what was written here.
 */
export async function forgetIfDisconnected(
  { uid, user, admin }: Caller,
  source: "google" | "icloud",
): Promise<boolean> {
  const secret = await admin.rpc("get_oauth_token", { p_user: uid, p_provider: source });
  if (secret.error) throw secret.error;
  if (typeof secret.data === "string") return false;
  await pruneCalendars(user, source, []);
  if (source === "google") {
    const channels = await admin.from("google_channels").delete().eq("user_id", uid);
    if (channels.error) throw channels.error;
  }
  return true;
}

/** Forgets calendars (and their events) that the source no longer lists. */
export async function pruneCalendars(
  user: SupabaseClient,
  source: string,
  keep: string[],
): Promise<void> {
  // PostgREST list literal: backslashes first, then quotes.
  const quote = (id: string) => `"${id.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  const list = `(${keep.map(quote).join(",")})`;
  const events = user.from("calendar_events").delete().eq("source", source);
  const calendars = user.from("calendars").delete().eq("source", source);
  const [a, b] = await Promise.all(
    keep.length
      ? [events.not("calendar_id", "in", list), calendars.not("external_id", "in", list)]
      : [events, calendars],
  );
  if (a.error) throw a.error;
  if (b.error) throw b.error;
}
