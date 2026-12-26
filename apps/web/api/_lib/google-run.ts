// The steps of a Google sync, shared by the app's sync call, the webhook and the cron.

import type { SupabaseClient } from "@supabase/supabase-js";
import { clip, SYNC_COLOR_MAX, SYNC_TITLE_MAX } from "../../src/limits.js";
import {
  type CalendarListItem,
  choosePlanCalendar,
  diffPlan,
  PLAN_CALENDAR,
  PLAN_CALENDAR_COLOR,
  planEvent,
  sameEvent,
  toRow,
} from "./google.js";
import {
  accessToken,
  type Channel,
  google,
  listCalendars,
  listEvents,
  stopChannel,
  watchEvents,
} from "./google-api.js";
import { type Caller, deleteByExternalId, type Env, pruneCalendars, timeZoneOf } from "./server.js";

const DAY = 86_400_000;
/** Renew a channel once it has less than this left (Google caps them at a week). */
const RENEW_BEFORE = DAY;

export interface GoogleSession {
  caller: Caller;
  token: string;
  timeZone: string;
}

/** Stores a fresh refresh token if given, then opens a session; null when never connected. */
export async function openGoogle(
  caller: Caller,
  env: Env,
  refreshToken?: unknown,
): Promise<GoogleSession | null> {
  const { uid, user, admin } = caller;
  if (typeof refreshToken === "string" && refreshToken) {
    const { error } = await admin.rpc("store_oauth_token", {
      p_user: uid,
      p_provider: "google",
      p_token: refreshToken,
    });
    if (error) throw error;
  }
  const { data: refresh, error: readError } = await admin.rpc("get_oauth_token", {
    p_user: uid,
    p_provider: "google",
  });
  // Unreadable is not «never connected».
  if (readError) throw readError;
  if (!refresh) return null;
  return {
    caller,
    token: await accessToken(env, refresh as string),
    timeZone: await timeZoneOf(user),
  };
}

/**
 * The stored id of the Plan calendar. Unreadable is not «none stored»: guessing could
 * delete the calendar in use.
 */
async function storedPlanCalendar(user: SupabaseClient) {
  const { data, error } = await user.from("settings").select("google_plan_calendar").maybeSingle();
  if (error) throw error;
  return data?.google_plan_calendar as string | null | undefined;
}

/** The names and colours of the calendars, for the app's list. */
async function saveCalendars(user: SupabaseClient, calendars: CalendarListItem[]) {
  const { error } = await user.from("calendars").upsert(
    calendars.map((c) => ({
      source: "google",
      external_id: c.id,
      name: c.summary.slice(0, SYNC_TITLE_MAX),
      color: clip(c.backgroundColor, SYNC_COLOR_MAX),
    })),
  );
  if (error) throw error;
}

/** Drops the stored events between `from` and `to` that Google no longer has. */
async function pruneStale(user: SupabaseClient, from: Date, to: Date, keep: Set<string>) {
  const { data, error } = await user
    .from("calendar_events")
    .select("external_id")
    .eq("source", "google")
    .gte("start_at", from.toISOString())
    .lte("start_at", to.toISOString());
  if (error) throw error;
  const stale = (data ?? []).map((r) => r.external_id as string).filter((id) => !keep.has(id));
  await deleteByExternalId(user, "google", stale);
}

export interface Imported {
  imported: number;
  /** Calendars whose events were read (and are worth watching). */
  calendarIds: string[];
  planCalendar?: CalendarListItem;
}

/** Imports events from every visible calendar except the Plan one. */
export async function importGoogle(s: GoogleSession, now: number): Promise<Imported> {
  const { token, timeZone } = s;
  const { uid, user } = s.caller;
  const from = new Date(now - 7 * DAY);
  const to = new Date(now + 28 * DAY);

  const calendars = await listCalendars(token);
  const choice = choosePlanCalendar(calendars, await storedPlanCalendar(user));
  // Duplicates from earlier versions (or two syncs racing) are the app's own: delete them.
  for (const id of choice.remove) {
    await google(token, `/calendars/${encodeURIComponent(id)}`, { method: "DELETE" });
  }
  const isPlan = (c: CalendarListItem) => c.summary === PLAN_CALENDAR;
  await saveCalendars(
    user,
    calendars.filter((c) => !isPlan(c)),
  );
  // Plan calendars (and anything no longer listed) must never count as busy time.
  const imported = calendars.filter((c) => !isPlan(c) && !c.hidden && c.selected !== false);
  await pruneCalendars(
    user,
    "google",
    imported.map((c) => c.id),
  );
  const rows = [];
  for (const cal of imported) {
    for (const e of await listEvents(token, cal.id, from, to)) {
      const row = toRow(uid, cal.id, e, timeZone);
      if (row) rows.push(row);
    }
  }
  if (rows.length) {
    const { error } = await user.from("calendar_events").upsert(rows);
    if (error) throw error;
  }
  await pruneStale(user, from, to, new Set(rows.map((r) => r.external_id)));
  return {
    imported: rows.length,
    calendarIds: imported.map((c) => c.id),
    planCalendar: choice.keep,
  };
}

/** The one Plan calendar (created if there is none), its id stored for the next run. */
async function planCalendarOf(
  s: GoogleSession,
  known?: CalendarListItem,
): Promise<CalendarListItem> {
  const { token, timeZone } = s;
  const { uid, user } = s.caller;
  const stored = await storedPlanCalendar(user);
  const found = known ?? choosePlanCalendar(await listCalendars(token), stored).keep;
  const plan =
    found ??
    (await google<CalendarListItem>(token, "/calendars", {
      method: "POST",
      body: JSON.stringify({ summary: PLAN_CALENDAR, timeZone }),
    }));
  if (stored !== plan.id) {
    const { error } = await user
      .from("settings")
      .upsert({ user_id: uid, google_plan_calendar: plan.id });
    if (error) throw error;
  }
  return plan;
}

/** The blocks still to come. Unreadable is not «no plan»: that would delete every event. */
async function blocksAhead(user: SupabaseClient, now: number) {
  const { data, error } = await user
    .from("plan_blocks")
    .select("id, task_id, start_at, end_at, level, google_event_id, tasks(title)")
    .gte("end_at", new Date(now).toISOString());
  if (error) throw error;
  return data ?? [];
}

/** Mirrors future planned blocks into the single green Plan calendar. */
export async function mirrorPlan(
  s: GoogleSession,
  now: number,
  known?: CalendarListItem,
): Promise<{ planCreated: number; planRemoved: number }> {
  const { token } = s;
  const { user } = s.caller;
  const to = new Date(now + 28 * DAY);
  const plan = await planCalendarOf(s, known);
  const planId = plan.id;
  if (plan.backgroundColor?.toLowerCase() !== PLAN_CALENDAR_COLOR) {
    await google(
      token,
      `/users/me/calendarList/${encodeURIComponent(planId)}?colorRgbFormat=true`,
      {
        method: "PATCH",
        body: JSON.stringify({ backgroundColor: PLAN_CALENDAR_COLOR, foregroundColor: "#ffffff" }),
      },
    );
  }
  const blocks = await blocksAhead(user, now);
  const existing = (await listEvents(token, planId, new Date(now), to)).filter(
    (e) => !!e.extendedProperties?.private?.criticalBlock,
  );
  const diff = diffPlan(blocks, existing);
  const eventFor = (b: (typeof diff.create)[number]) => {
    const full = blocks.find((x) => x.id === b.id) as unknown as {
      tasks?: { title?: string };
    };
    return planEvent(b, full?.tasks?.title ?? "Bloque");
  };
  const events = `/calendars/${encodeURIComponent(planId)}/events`;
  for (const b of diff.create) {
    const ev = await google<{ id: string }>(token, events, {
      method: "POST",
      body: JSON.stringify(eventFor(b)),
    });
    // Without the id the next run would create the event again.
    const { error } = await user
      .from("plan_blocks")
      .update({ google_event_id: ev.id })
      .eq("id", b.id);
    if (error) throw error;
  }
  for (const b of diff.update) {
    // Unchanged events are left alone: rewriting every block each run hits Google's quota.
    const current = existing.find((e) => e.id === b.google_event_id);
    if (current && sameEvent(current, eventFor(b))) continue;
    await google(token, `${events}/${b.google_event_id}`, {
      method: "PATCH",
      body: JSON.stringify(eventFor(b)),
    });
  }
  for (const id of diff.remove) {
    await google(token, `${events}/${id}`, { method: "DELETE" });
  }
  return { planCreated: diff.create.length, planRemoved: diff.remove.length };
}

interface ChannelRow {
  id: string;
  calendar_id: string;
  resource_id: string;
  expires_at: string;
}

/** The user's channels. Not knowing them would open duplicates of every one, or stop none. */
async function channelsOf({ uid, admin }: Caller): Promise<ChannelRow[]> {
  const { data, error } = await admin
    .from("google_channels")
    .select("id, calendar_id, resource_id, expires_at")
    .eq("user_id", uid);
  if (error) throw error;
  return (data ?? []) as ChannelRow[];
}

/** A new channel for one calendar: Google may refuse it, but one it opened must be stored. */
async function openChannel(s: GoogleSession, calendarId: string, appUrl: string, now: number) {
  const { uid, admin } = s.caller;
  const secret = crypto.randomUUID();
  let ch: Channel;
  try {
    const address = `${appUrl}/api/google-webhook`;
    ch = await watchEvents(s.token, calendarId, address, crypto.randomUUID(), secret);
  } catch (e) {
    // Some calendars (holidays, other people's) cannot be watched; the cron still polls.
    console.warn("watch", calendarId, e);
    return;
  }
  const { error } = await admin.from("google_channels").insert({
    id: ch.id,
    user_id: uid,
    calendar_id: calendarId,
    resource_id: ch.resourceId,
    secret,
    expires_at: new Date(ch.expiration || now + 7 * DAY).toISOString(),
  });
  if (error) throw error;
}

async function closeChannel(s: GoogleSession, r: ChannelRow) {
  await stopChannel(s.token, r.id, r.resource_id);
  const { error } = await s.caller.admin.from("google_channels").delete().eq("id", r.id);
  if (error) throw error;
}

/** The newest channel of each wanted calendar: the others are superseded or unwanted. */
function keptChannels(rows: ChannelRow[], wanted: Set<string>): Set<string> {
  const newest = new Map<string, ChannelRow>();
  for (const r of rows) {
    const prev = newest.get(r.calendar_id);
    if (!prev || Date.parse(r.expires_at) > Date.parse(prev.expires_at))
      newest.set(r.calendar_id, r);
  }
  return new Set([...newest].filter(([cal]) => wanted.has(cal)).map(([, r]) => r.id));
}

/**
 * Keeps one push channel per imported calendar so Google tells the webhook about
 * every change; renews channels about to expire and stops the ones no longer needed.
 */
export async function watchCalendars(
  s: GoogleSession,
  calendarIds: string[],
  appUrl: string,
  now: number,
): Promise<void> {
  const rows = await channelsOf(s.caller);
  const wanted = new Set(calendarIds);
  const fresh = new Set(
    rows
      .filter((r) => wanted.has(r.calendar_id) && Date.parse(r.expires_at) - now > RENEW_BEFORE)
      .map((r) => r.calendar_id),
  );
  for (const calendarId of calendarIds) {
    if (!fresh.has(calendarId)) await openChannel(s, calendarId, appUrl, now);
  }
  const after = await channelsOf(s.caller);
  const keepIds = keptChannels(after, wanted);
  for (const r of after) {
    if (!keepIds.has(r.id)) await closeChannel(s, r);
  }
}
