// Vercel function (Node): iCloud Calendar over CalDAV for the calling user.
//   { action: "connect", appleId, appPassword } → validates and stores the app-specific
//     password encrypted in Vault, then syncs.
//   { action: "disconnect" } → forgets the credentials and the imported events.
//   {} → imports events from every iCloud calendar into calendar_events.
import {
  clip,
  SYNC_COLOR_MAX,
  SYNC_KEY_MAX,
  SYNC_LOCATION_MAX,
  SYNC_TITLE_MAX,
} from "../src/limits.js";
import { basicAuth, DavError, discover, fetchEvents } from "./_lib/caldav.js";
import { parseIcs } from "./_lib/ics.js";
import { report } from "./_lib/report.js";
import {
  authenticate,
  type Caller,
  deleteByExternalId,
  type Env,
  forgetIfDisconnected,
  json,
  pruneCalendars,
  readBody,
  readEnv,
  timeZoneOf,
} from "./_lib/server.js";

const DAY = 86_400_000;

interface Credentials {
  appleId: string;
  appPassword: string;
}

/** Vercel entry point. It passes its own second argument, so env is read here. */
export function POST(req: Request): Promise<Response> {
  return handle(req, readEnv());
}

export async function handle(req: Request, env: Env): Promise<Response> {
  const caller = await authenticate(req, env, []);
  if (caller instanceof Response) return caller;
  return syncICloudFor(caller, await readBody(req));
}

/** The sync itself, for the app's call and for the cron. */
export async function syncICloudFor(
  caller: Caller,
  body: Record<string, unknown> = {},
): Promise<Response> {
  const opened = { done: false };
  const res = await run(caller, body, opened);
  if (!opened.done) return res;
  try {
    // Disconnected from another screen while it ran: nothing imported may stay behind.
    const gone = await forgetIfDisconnected(caller, "icloud");
    return gone ? json({ connected: false, error: "not_connected" }) : res;
  } catch (e) {
    console.error(e);
    await report(readEnv(), e, "icloud-sync");
    return res;
  }
}

/** `opened.done`: the account's calendars were reached, so there may be imported data. */
async function run(
  caller: Caller,
  body: Record<string, unknown>,
  opened: { done: boolean },
): Promise<Response> {
  const { uid, user, admin } = caller;
  try {
    if (body.action === "disconnect") {
      const { error } = await admin.rpc("delete_oauth_token", {
        p_user: uid,
        p_provider: "icloud",
      });
      if (error) throw error;
      // Not «connected: false» unless the imported data is really gone.
      const events = await user.from("calendar_events").delete().eq("source", "icloud");
      if (events.error) throw events.error;
      const calendars = await user.from("calendars").delete().eq("source", "icloud");
      if (calendars.error) throw calendars.error;
      return json({ connected: false });
    }

    let creds: Credentials | null = null;
    if (body.action === "connect") {
      if (typeof body.appleId !== "string" || typeof body.appPassword !== "string") {
        return json({ connected: false, error: "missing_credentials" }, 400);
      }
      creds = { appleId: body.appleId.trim(), appPassword: body.appPassword.replace(/\s/g, "") };
    } else {
      const { data, error } = await admin.rpc("get_oauth_token", {
        p_user: uid,
        p_provider: "icloud",
      });
      // Unreadable is not «not connected».
      if (error) throw error;
      if (!data) return json({ connected: false, error: "not_connected" });
      creds = JSON.parse(data as string) as Credentials;
    }

    const auth = basicAuth(creds.appleId, creds.appPassword);
    let listing: Awaited<ReturnType<typeof discover>>;
    try {
      listing = await discover(fetch, auth);
    } catch (e) {
      console.error("icloud discover", e);
      const code = e instanceof DavError ? e.code : "icloud_unreachable";
      return json({
        connected: false,
        error: code,
        status: e instanceof DavError ? e.status : undefined,
      });
    }
    if (body.action === "connect") {
      const { error } = await admin.rpc("store_oauth_token", {
        p_user: uid,
        p_provider: "icloud",
        p_token: JSON.stringify(creds),
      });
      if (error) throw error;
    }
    opened.done = true;

    const timeZone = await timeZoneOf(user);
    const now = Date.now();
    const from = new Date(now - 7 * DAY).toISOString();
    const to = new Date(now + 60 * DAY).toISOString();

    const { calendars } = listing;
    // A partial listing would drop calendars that still exist; keep them until a full one.
    if (listing.complete) {
      await pruneCalendars(
        user,
        "icloud",
        calendars.map((c) => c.url),
      );
    }
    const saved = await user.from("calendars").upsert(
      calendars.map((c) => ({
        source: "icloud",
        external_id: c.url,
        name: c.name.slice(0, SYNC_TITLE_MAX),
        color: clip(c.color, SYNC_COLOR_MAX),
      })),
    );
    if (saved.error) throw saved.error;

    const rows = [];
    const fetched = new Set<string>();
    for (const cal of calendars) {
      let documents: string[] = [];
      try {
        documents = await fetchEvents(fetch, auth, cal.url, Date.parse(from), Date.parse(to));
      } catch (err) {
        // Keep this calendar's stored events: an error is not "no events".
        console.warn("skipping calendar", cal.name, err);
        continue;
      }
      // Only a calendar read completely may have its missing events deleted.
      let complete = true;
      for (const doc of documents) {
        // One malformed event must not stop the whole sync.
        let parsed: ReturnType<typeof parseIcs> = [];
        try {
          parsed = parseIcs(doc, timeZone);
        } catch (err) {
          console.warn("skipping unparseable event", cal.name, err);
          complete = false;
        }
        for (const e of parsed) {
          if (e.cancelled || e.end < Date.parse(from) || e.start > Date.parse(to)) continue;
          const externalId = `${cal.url}|${e.uid}|${e.recurrenceId ?? ""}`;
          if (externalId.length > SYNC_KEY_MAX) continue;
          rows.push({
            source: "icloud",
            external_id: externalId,
            calendar_id: cal.url,
            title: (e.summary || "(sin título)").slice(0, SYNC_TITLE_MAX),
            start_at: new Date(e.start).toISOString(),
            end_at: new Date(e.end).toISOString(),
            location: clip(e.location, SYNC_LOCATION_MAX),
            // Apple's pin for a place picked from Maps; only with a location to go with it.
            lat: e.location ? (e.pin?.lat ?? null) : null,
            lon: e.location ? (e.pin?.lon ?? null) : null,
            busy: e.busy,
            tentative: e.tentative,
            all_day: e.allDay,
            link: null,
          });
        }
      }
      if (complete) fetched.add(cal.url);
    }
    // Stable ids: uid (+ recurrence instance), so moving an event updates it in place.
    const unique = [...new Map(rows.map((r) => [r.external_id, r])).values()];
    if (unique.length) {
      const { error } = await user.from("calendar_events").upsert(unique);
      if (error) throw error;
    }
    const keep = new Set(rows.map((r) => r.external_id));
    const { data: stored } = await user
      .from("calendar_events")
      .select("external_id, calendar_id")
      .eq("source", "icloud")
      .gte("start_at", from)
      .lte("start_at", to);
    const stale = (stored ?? [])
      .filter((r) => fetched.has(r.calendar_id) && !keep.has(r.external_id))
      .map((r) => r.external_id);
    await deleteByExternalId(user, "icloud", stale);

    return json({
      connected: true,
      imported: unique.length,
      calendars: calendars.length,
      failedCalendars: calendars.length - fetched.size,
    });
  } catch (e) {
    console.error(e);
    await report(readEnv(), e, "icloud-sync");
    return json({ connected: false, error: "sync_failed" }, 500);
  }
}
