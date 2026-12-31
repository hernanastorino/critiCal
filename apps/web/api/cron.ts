// Vercel function (Node): called by the database every 5 minutes (pg_cron + pg_net).
// Syncs every connected user whose calendars changed (deferred webhooks) or that has
// not been synced for a while: iCloud has no push, and some Google calendars cannot
// be watched. Each run also re-plans and mirrors the Plan calendar, then sends the
// push notifications that are due (every tick, synced or not).
import type { Proposal } from "../src/model.js";
import { notifyUser, subscribedUsers } from "./_lib/push.js";
import { serverSync } from "./_lib/replan.js";
import { finishSync, report } from "./_lib/report.js";
import { adminClient, type Env, json, missing, readEnv, SignInUnavailable } from "./_lib/server.js";

/** Polling interval for calendars without push (iCloud, unwatched Google ones). */
const GAP = "9 minutes";

export function POST(req: Request): Promise<Response> {
  return handle(req, readEnv());
}

type Admin = ReturnType<typeof adminClient>;

/** The answer that stops a call without the cron key, or null to go on. */
async function refusal(req: Request, env: Env, admin: Admin): Promise<Response | null> {
  const key = req.headers.get("x-cron-key") ?? "";
  const { data: ok, error } = await admin.rpc("check_cron_key", { p_key: key });
  // A check that fails is the server's problem, not a wrong key.
  if (error) {
    await report(env, error, "cron");
    return json({ ok: false, error: "key_check_failed" }, 500);
  }
  return key && ok ? null : json({ error: "unauthorized" }, 401);
}

/**
 * Syncs one user if due. `sign_in_down` when Supabase does not let anyone sign in: the others
 * would fail the same way and only add to a rate limit, so they wait for the next run.
 */
async function syncUser(
  env: Env,
  admin: Admin,
  uid: string,
  now: number,
  proposals: Map<string, Proposal>,
): Promise<"synced" | "skipped" | "sign_in_down"> {
  const { data: claimed, error } = await admin.rpc("claim_sync", { p_user: uid, p_gap: GAP });
  if (error) {
    // One user's claim failing does not stop the others.
    await report(env, error, "cron");
    return "skipped";
  }
  if (!claimed) return "skipped";
  try {
    const r = await serverSync(env, uid, now);
    if (r.proposal) proposals.set(uid, r.proposal);
    return "synced";
  } catch (e) {
    console.error("cron sync", uid, e);
    await report(env, e, "cron");
    return e instanceof SignInUnavailable ? "sign_in_down" : "skipped";
  } finally {
    await finishSync(env, admin, uid, "cron");
  }
}

/** Sends the due notifications of each user; returns how many went out. */
async function notifyAll(
  env: Env,
  admin: Admin,
  users: string[],
  now: number,
  proposals: Map<string, Proposal>,
): Promise<number> {
  let notified = 0;
  for (const uid of users) {
    try {
      notified += (await notifyUser(env, admin, uid, now, proposals.get(uid))).length;
    } catch (e) {
      console.error("cron push", uid, e);
      await report(env, e, "cron-push");
    }
  }
  return notified;
}

export async function handle(req: Request, env: Env): Promise<Response> {
  if (missing(env).length) return json({ error: "server_not_configured" }, 503);
  const admin = adminClient(env);
  const refused = await refusal(req, env, admin);
  if (refused) return refused;

  const { data: users, error } = await admin.rpc("connected_users");
  if (error) {
    await report(env, error, "cron");
    return json({ ok: false, error: "users_failed" }, 500);
  }
  const now = Date.now();
  const synced: string[] = [];
  const proposals = new Map<string, Proposal>();
  // Set when Supabase does not let anyone sign in (see `syncUser`); the rest wait their turn.
  let signInDown = false;
  for (const uid of (users ?? []) as string[]) {
    const done = await syncUser(env, admin, uid, now, proposals);
    if (done === "synced") synced.push(uid);
    if (done === "sign_in_down") {
      signInDown = true;
      break;
    }
  }
  let subscribed: string[];
  try {
    subscribed = await subscribedUsers(admin, env);
  } catch {
    // Already reported by the lookup; the syncs above did happen.
    return json({ ok: false, error: "push_failed", synced: synced.length }, 500);
  }
  const notified = await notifyAll(env, admin, subscribed, now, proposals);
  if (signInDown)
    return json({ ok: false, error: "sign_in_unavailable", synced: synced.length, notified });
  return json({ ok: true, synced: synced.length, notified });
}
