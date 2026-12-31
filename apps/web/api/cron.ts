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

export async function handle(req: Request, env: Env): Promise<Response> {
  if (missing(env).length) return json({ error: "server_not_configured" }, 503);
  const admin = adminClient(env);
  const key = req.headers.get("x-cron-key") ?? "";
  const { data: ok, error: keyError } = await admin.rpc("check_cron_key", { p_key: key });
  // A check that fails is the server's problem, not a wrong key.
  if (keyError) {
    await report(env, keyError, "cron");
    return json({ ok: false, error: "key_check_failed" }, 500);
  }
  if (!key || !ok) return json({ error: "unauthorized" }, 401);

  const { data: users, error } = await admin.rpc("connected_users");
  if (error) {
    await report(env, error, "cron");
    return json({ ok: false, error: "users_failed" }, 500);
  }
  const now = Date.now();
  const synced: string[] = [];
  const proposals = new Map<string, Proposal>();
  // Set when Supabase does not let anyone sign in: the others would fail the same way and
  // only add to a rate limit, so they wait for the next run (their turn is not taken).
  let signInDown = false;
  for (const uid of (users ?? []) as string[]) {
    if (signInDown) break;
    const { data: claimed, error: claimError } = await admin.rpc("claim_sync", {
      p_user: uid,
      p_gap: GAP,
    });
    if (claimError) {
      // One user's claim failing does not stop the others.
      await report(env, claimError, "cron");
      continue;
    }
    if (!claimed) continue;
    try {
      const r = await serverSync(env, uid, now);
      if (r.proposal) proposals.set(uid, r.proposal);
      synced.push(uid);
    } catch (e) {
      console.error("cron sync", uid, e);
      await report(env, e, "cron");
      if (e instanceof SignInUnavailable) signInDown = true;
    } finally {
      await finishSync(env, admin, uid, "cron");
    }
  }
  let notified = 0;
  let subscribed: string[];
  try {
    subscribed = await subscribedUsers(admin, env);
  } catch {
    // Already reported by the lookup; the syncs above did happen.
    return json({ ok: false, error: "push_failed", synced: synced.length }, 500);
  }
  for (const uid of subscribed) {
    try {
      notified += (await notifyUser(env, admin, uid, now, proposals.get(uid))).length;
    } catch (e) {
      console.error("cron push", uid, e);
      await report(env, e, "cron-push");
    }
  }
  if (signInDown)
    return json({ ok: false, error: "sign_in_unavailable", synced: synced.length, notified });
  return json({ ok: true, synced: synced.length, notified });
}
