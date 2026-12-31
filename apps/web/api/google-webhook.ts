// Vercel function (Node): Google Calendar push notifications. Each one names a channel
// created by the sync; a change re-syncs that user's calendars and re-plans right away.
import { timingSafeEqual } from "node:crypto";
import { notifyUser } from "./_lib/push.js";
import { limiter } from "./_lib/rate.js";
import { serverSync } from "./_lib/replan.js";
import { finishSync, report } from "./_lib/report.js";
import { adminClient, type Env, json, missing, readEnv } from "./_lib/server.js";

/** Bursts of notifications (one per edited event) share one sync. */
const GAP = "20 seconds";

/** Same secret, compared in constant time (a different length is already different). */
function sameSecret(given: string, stored: unknown): boolean {
  if (typeof stored !== "string") return false;
  const [a, b] = [Buffer.from(given), Buffer.from(stored)];
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Requests per channel and per address: one channel sends a burst per edit, not a flood. */
export const byChannel = limiter(30, 5000);
/** Google sends for many users from a few addresses: a wider budget, only against floods. */
export const byIp = limiter(120, 20000);

export function POST(req: Request): Promise<Response> {
  return handle(req, readEnv());
}

type Admin = ReturnType<typeof adminClient>;

/** The channel a notification names, checked: its user, or the answer that stops it. */
async function channelUser(
  env: Env,
  admin: Admin,
  id: string,
  secret: string,
): Promise<string | Response> {
  const { data: channel, error } = await admin
    .from("google_channels")
    .select("user_id, secret")
    .eq("id", id)
    .maybeSingle();
  // A failed lookup is not an unknown channel: answering 404 would make Google drop it.
  if (error) {
    await report(env, error, "google-webhook");
    return json({ error: "lookup_failed" }, 500);
  }
  // Unknown or forged: Google stops sending to channels that answer 404.
  if (!channel || !sameSecret(secret, channel.secret))
    return json({ error: "unknown_channel" }, 404);
  return channel.user_id as string;
}

/** Syncs the user now, unless another notification just did. */
async function syncNow(env: Env, admin: Admin, uid: string): Promise<Response> {
  const { data: claimed, error } = await admin.rpc("claim_sync", { p_user: uid, p_gap: GAP });
  if (error) {
    await report(env, error, "google-webhook");
    return json({ ok: false, error: "claim_failed" }, 500);
  }
  if (!claimed) return json({ ok: true, deferred: true });
  try {
    const r = await serverSync(env, uid);
    // A clash with today's plan is worth telling right away, not at the next tick.
    if (r.proposal) await notifyUser(env, admin, uid, Date.now(), r.proposal);
    return json({ ok: true, proposal: !!r.proposal });
  } catch (e) {
    // Answer 200 anyway: a retry storm would not help, the next tick syncs again.
    console.error("webhook sync", e);
    await report(env, e, "google-webhook");
    return json({ ok: false });
  } finally {
    await finishSync(env, admin, uid, "google-webhook");
  }
}

/** Whether the address and the channel still have budget. */
function withinBudget(req: Request, id: string): boolean {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  return byIp.take(ip) && byChannel.take(id);
}

export async function handle(req: Request, env: Env): Promise<Response> {
  if (missing(env, ["googleClientId", "googleClientSecret"]).length)
    return json({ error: "server_not_configured" }, 503);
  const id = req.headers.get("x-goog-channel-id");
  const secret = req.headers.get("x-goog-channel-token");
  if (!id || !secret) return json({ error: "bad_request" }, 400);
  // Before the database: forged ids cost a lookup each.
  if (!withinBudget(req, id)) return json({ error: "rate_limited" }, 429);
  const admin = adminClient(env);
  const uid = await channelUser(env, admin, id, secret);
  if (uid instanceof Response) return uid;
  // The first message only confirms the channel.
  if (req.headers.get("x-goog-resource-state") === "sync") return json({ ok: true });
  return syncNow(env, admin, uid);
}
