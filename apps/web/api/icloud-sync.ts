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
  let account: Account | Response;
  try {
    account = await openAccount(caller, body);
  } catch (e) {
    return failure(e);
  }
  if (account instanceof Response) return account;
  const res = await importAll(caller, account).catch(failure);
  try {
    // Disconnected from another screen while it ran: nothing imported may stay behind.
    const gone = await forgetIfDisconnected(caller, "icloud");
    return gone ? json({ connected: false, error: "not_connected" }) : res;
  } catch (e) {
    await failure(e);
    return res;
  }
}

async function failure(e: unknown): Promise<Response> {
  console.error(e);
  await report(readEnv(), e, "icloud-sync");
  return json({ connected: false, error: "sync_failed" }, 500);
}

/** An account whose calendars were reached. */
interface Account {
  auth: string;
  listing: Awaited<ReturnType<typeof discover>>;
}

/** Reaches the account's calendars, or answers why not (also when asked to disconnect). */
async function openAccount(
  caller: Caller,
  body: Record<string, unknown>,
): Promise<Account | Response> {
  if (body.action === "disconnect") return disconnect(caller);
  const creds = await credentialsOf(caller, body);
  if (creds instanceof Response) return creds;
  const auth = basicAuth(creds.appleId, creds.appPassword);
  let listing: Account["listing"];
  try {
    listing = await discover(fetch, auth);
  } catch (e) {
    console.error("icloud discover", e);
    const known = e instanceof DavError ? e : undefined;
    return json({
      connected: false,
      error: known?.code ?? "icloud_unreachable",
      status: known?.status,
    });
  }
  if (body.action === "connect") {
    const { error } = await caller.admin.rpc("store_oauth_token", {
      p_user: caller.uid,
      p_provider: "icloud",
      p_token: JSON.stringify(creds),
    });
    if (error) throw error;
  }
  return { auth, listing };
}

async function disconnect({ uid, user, admin }: Caller): Promise<Response> {
  const { error } = await admin.rpc("delete_oauth_token", { p_user: uid, p_provider: "icloud" });
  if (error) throw error;
  // Not «connected: false» unless the imported data is really gone.
  const events = await user.from("calendar_events").delete().eq("source", "icloud");
  if (events.error) throw events.error;
  const calendars = await user.from("calendars").delete().eq("source", "icloud");
  if (calendars.error) throw calendars.error;
  return json({ connected: false });
}

/** The ones just typed, or the stored ones. */
async function credentialsOf(
  { uid, admin }: Caller,
  body: Record<string, unknown>,
): Promise<Credentials | Response> {
  if (body.action === "connect") {
    if (typeof body.appleId !== "string" || typeof body.appPassword !== "string") {
      return json({ connected: false, error: "missing_credentials" }, 400);
    }
    return { appleId: body.appleId.trim(), appPassword: body.appPassword.replace(/\s/g, "") };
  }
  const secret = await admin.rpc("get_oauth_token", { p_user: uid, p_provider: "icloud" });
  // Unreadable is not «not connected».
  if (secret.error) throw secret.error;
  if (!secret.data) return json({ connected: false, error: "not_connected" });
  return JSON.parse(secret.data as string) as Credentials;
}

type Calendar = Account["listing"]["calendars"][number];
type IcsEvent = ReturnType<typeof parseIcs>[number];

/** The span of days that is imported, and the zone for the times that name none. */
interface Span {
  from: number;
  to: number;
  timeZone: string;
}

const externalIdOf = (cal: Calendar, e: IcsEvent) => `${cal.url}|${e.uid}|${e.recurrenceId ?? ""}`;

const rowOf = (cal: Calendar, e: IcsEvent) => ({
  source: "icloud",
  external_id: externalIdOf(cal, e),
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

/** One calendar's events; `complete` is false if any could not be read. Null: none could. */
async function readCalendar(auth: string, cal: Calendar, span: Span) {
  let documents: string[];
  try {
    documents = await fetchEvents(fetch, auth, cal.url, span.from, span.to);
  } catch (err) {
    // Keep this calendar's stored events: an error is not "no events".
    console.warn("skipping calendar", cal.name, err);
    return null;
  }
  const events: IcsEvent[] = [];
  let complete = true;
  for (const doc of documents) {
    // One malformed event must not stop the whole sync.
    try {
      events.push(...parseIcs(doc, span.timeZone));
    } catch (err) {
      console.warn("skipping unparseable event", cal.name, err);
      complete = false;
    }
  }
  const rows = events
    .filter((e) => !e.cancelled && e.end >= span.from && e.start <= span.to)
    .filter((e) => externalIdOf(cal, e).length <= SYNC_KEY_MAX)
    .map((e) => rowOf(cal, e));
  return { rows, complete };
}

async function saveCalendars(user: Caller["user"], { calendars, complete }: Account["listing"]) {
  // A partial listing would drop calendars that still exist; keep them until a full one.
  if (complete) {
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
}

interface Stored {
  external_id: string;
  calendar_id: string;
}

/** Drops the stored events of the span that iCloud no longer has, of the calendars `read` whole. */
async function pruneStale(
  user: Caller["user"],
  span: Span,
  read: ReadonlySet<string>,
  keep: ReadonlySet<string>,
) {
  const { data, error } = await user
    .from("calendar_events")
    .select("external_id, calendar_id")
    .eq("source", "icloud")
    .gte("start_at", new Date(span.from).toISOString())
    .lte("start_at", new Date(span.to).toISOString());
  if (error) throw error;
  const stale = ((data ?? []) as Stored[])
    .filter((r) => read.has(r.calendar_id) && !keep.has(r.external_id))
    .map((r) => r.external_id);
  await deleteByExternalId(user, "icloud", stale);
}

async function importAll({ user }: Caller, { auth, listing }: Account): Promise<Response> {
  const timeZone = await timeZoneOf(user);
  const now = Date.now();
  const span: Span = { from: now - 7 * DAY, to: now + 60 * DAY, timeZone };
  const { calendars } = listing;
  await saveCalendars(user, listing);

  const rows: ReturnType<typeof rowOf>[] = [];
  const fetched = new Set<string>();
  for (const cal of calendars) {
    const read = await readCalendar(auth, cal, span);
    if (!read) continue;
    rows.push(...read.rows);
    // Only a calendar read completely may have its missing events deleted.
    if (read.complete) fetched.add(cal.url);
  }
  // Stable ids: uid (+ recurrence instance), so moving an event updates it in place.
  const unique = [...new Map(rows.map((r) => [r.external_id, r])).values()];
  if (unique.length) {
    const { error } = await user.from("calendar_events").upsert(unique);
    if (error) throw error;
  }
  const keep = new Set(rows.map((r) => r.external_id));
  await pruneStale(user, span, fetched, keep);

  return json({
    connected: true,
    imported: unique.length,
    calendars: calendars.length,
    failedCalendars: calendars.length - fetched.size,
  });
}
