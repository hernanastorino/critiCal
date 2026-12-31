import type { SupabaseClient } from "@supabase/supabase-js";
import { diffData, type Writes } from "./dataDiff.js";
import { blockOf, eventOf, iso, ms, overrideOf, type Row, rowsToData } from "./dataRows.js";
import type { DayOverride, PlanBlock } from "./engine.js";
import type { AppData, AppEvent } from "./model.js";
import { writeSettings } from "./settingsRow.js";

export { diffData, stateOf, type Writes } from "./dataDiff.js";
export { blockOf, eventOf, overrideOf, rowsToData } from "./dataRows.js";

/** Rows the server returns per request (`max_rows` in supabase/config.toml). */
const PAGE = 1000;

/** A stretch of time, as instants and as the local dates it covers (`toDate` excluded). */
export interface Span {
  from: number;
  to: number;
  fromDate: string;
  toDate: string;
}

/** Rows of the tables that grow with the years, for one stretch of time. */
export interface Chunk {
  events: AppEvent[];
  overrides: DayOverride[];
  /** With no `activityId`: it comes from the task when the chunk is merged. */
  blocks: PlanBlock[];
}

type Narrow = (q: Filterable) => Filterable;

// The query builder is thenable and chainable; only what is used here is typed.
interface Filterable {
  order: (col: string) => Filterable;
  range: (from: number, to: number) => Filterable;
  gt: (col: string, v: string) => Filterable;
  gte: (col: string, v: string) => Filterable;
  lt: (col: string, v: string) => Filterable;
  then: PromiseLike<{ data: unknown; error: unknown }>["then"];
}

/** Every row of a table, `PAGE` at a time (see `loadData`), optionally narrowed. */
async function allRows(
  client: SupabaseClient,
  table: string,
  order: string[],
  narrow: Narrow = (q) => q,
): Promise<Row[]> {
  const query = () =>
    narrow(
      order.reduce<Filterable>(
        (q, col) => q.order(col),
        client.from(table).select("*") as unknown as Filterable,
      ),
    );
  const rows: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await (from === 0 ? query() : query().range(from, from + PAGE - 1));
    if (error) throw error;
    const page = (data ?? []) as Row[];
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

const overlapping =
  (span: Span): Narrow =>
  (q) =>
    q.lt("start_at", iso(span.to)).gt("end_at", iso(span.from));

const EVENT_ORDER = ["source", "external_id"];

const BLOCK_ORDER = ["id"];

const OVERRIDE_ORDER = ["date"];

const onDates =
  (span: Span): Narrow =>
  (q) =>
    q.gte("date", span.fromDate).lt("date", span.toDate);

/** The rows of the growing tables inside `span`. */
export async function loadSpan(client: SupabaseClient, span: Span): Promise<Chunk> {
  const [events, blocks, overrides] = await Promise.all([
    allRows(client, "calendar_events", EVENT_ORDER, overlapping(span)),
    allRows(client, "plan_blocks", BLOCK_ORDER, overlapping(span)),
    allRows(client, "day_overrides", OVERRIDE_ORDER, onDates(span)),
  ]);
  return {
    events: events.map(eventOf),
    blocks: blocks.map((b) => blockOf(b, "")),
    overrides: overrides.map(overrideOf),
  };
}

/** The oldest and newest instant (ms) the growing tables hold, or null when they are empty. */
export async function loadBounds(
  client: SupabaseClient,
): Promise<{ first: number; last: number } | null> {
  const edge = async (table: string, col: string, ascending: boolean) => {
    const { data, error } = await client.from(table).select(col).order(col, { ascending }).limit(1);
    if (error) throw error;
    const row = (data as unknown as Row[] | null)?.at(0);
    // Only `col` is selected: its value is the row's only one.
    const v = row ? Object.values(row).at(0) : undefined;
    return typeof v === "string" ? (col === "date" ? Date.parse(`${v}T00:00:00Z`) : ms(v)) : null;
  };
  const found = (
    await Promise.all(
      [
        ["calendar_events", "start_at"],
        ["plan_blocks", "start_at"],
        ["day_overrides", "date"],
      ].flatMap(([t, c]) => [
        edge(t as string, c as string, true),
        edge(t as string, c as string, false),
      ]),
    )
  ).filter((v): v is number => v !== null && Number.isFinite(v));
  return found.length ? { first: Math.min(...found), last: Math.max(...found) } : null;
}

/** What narrows each table that grows with the years (none: the whole table). */
interface Narrowing {
  events?: Narrow;
  overrides?: Narrow;
  blocks?: Narrow;
  checkIns?: Narrow;
}

/** The rows of every table: the small ones whole, the growing ones as `narrow` says. */
async function fetchTables(client: SupabaseClient, narrow: Narrowing) {
  const all = (table: string, order: string[]) => allRows(client, table, order);
  const [
    settings,
    activities,
    tasks,
    units,
    checkIns,
    events,
    overrides,
    blocks,
    calendars,
    places,
    travelTimes,
    mealRuns,
  ] = await Promise.all([
    client
      .from("settings")
      .select("*")
      .maybeSingle()
      .then((r) => {
        // Defaults here would be written back over the real settings.
        if (r.error) throw r.error;
        return r.data as Row | null;
      }),
    all("activities", ["id"]),
    all("tasks", ["id"]),
    all("task_units", ["id"]),
    // The newest record of a block is the one that stands: oldest first.
    allRows(client, "check_ins", ["created_at", "id"], narrow.checkIns),
    allRows(client, "calendar_events", EVENT_ORDER, narrow.events),
    allRows(client, "day_overrides", OVERRIDE_ORDER, narrow.overrides),
    allRows(client, "plan_blocks", BLOCK_ORDER, narrow.blocks),
    all("calendars", ["source", "external_id"]),
    all("places", ["id"]),
    all("travel_times", ["from_place", "to_place"]),
    all("meal_runs", ["meal", "weekday", "from_date"]),
  ]);
  return {
    settings,
    activities,
    tasks,
    units,
    checkIns,
    events,
    overrides,
    blocks,
    calendars,
    places,
    travelTimes,
    mealRuns,
  };
}

/** Every table whole except the growing ones, which are asked for `span` only. */
async function loadWith(client: SupabaseClient, span: Span | null): Promise<AppData> {
  return rowsToData(
    await fetchTables(
      client,
      span
        ? { events: overlapping(span), overrides: onDates(span), blocks: overlapping(span) }
        : {},
    ),
  );
}

export function loadData(client: SupabaseClient): Promise<AppData> {
  // The server returns at most `max_rows` (1000) per request: past that the newest rows
  // would be lost, and for check-ins those are the corrections. A full first page means
  // there may be more, so the rest is asked by range until a page comes back short.
  return loadWith(client, null);
}

/** Before this long without a sync the tombstones may be gone: everything is loaded instead. */
export const TOMBSTONES_MS = 14 * 86_400_000;

/** Changes are asked for from a little before the last sync: a slow write may land after it. */
export const OVERLAP_MS = 2 * 60_000;

/** The server's clock, in ms (never this device's: the marks of a sync are in its time). */
export async function serverNow(client: SupabaseClient): Promise<number> {
  const { data, error } = await client.rpc("server_now");
  if (error) throw error;
  const at = Date.parse(String(data));
  if (!Number.isFinite(at)) throw new Error("server_now");
  return at;
}

/**
 * `base` brought up to date with what changed since `since` (server ms): the small tables
 * whole, the rows of the growing ones changed or received after it, and what was deleted.
 * Throws if the answer cannot be trusted; the caller loads everything instead.
 */
export async function loadSince(
  client: SupabaseClient,
  base: AppData,
  since: number,
): Promise<AppData> {
  const from = iso(since - OVERLAP_MS);
  const [rows, gone] = await Promise.all([
    fetchTables(client, {
      events: (q) => q.gt("updated_at", from),
      overrides: (q) => q.gt("updated_at", from),
      blocks: (q) => q.gt("updated_at", from),
      checkIns: (q) => q.gt("received_at", from),
    }),
    allRows(client, "deleted_rows", ["deleted_at", "table_name", "row_key"], (q) =>
      q.gt("deleted_at", from),
    ),
  ]);
  return applyChanges(base, rowsToData(rows), gone);
}

/**
 * Puts `changed` (the small tables whole, and only the changed rows of the growing ones)
 * over `base`: a row that changed replaces its old one where it stood, a new one goes
 * last, and what `gone` (tombstones) says was deleted leaves, unless it exists again.
 * Weeks that have not come in yet get their changed rows too, without being marked loaded.
 */
export function applyChanges(base: AppData, changed: AppData, gone: Row[]): AppData {
  const keysOf = (table: string) =>
    new Set(gone.filter((g) => g.table_name === table).map((g) => String(g.row_key)));
  const merge = <T>(old: T[], news: T[], key: (r: T) => string, deleted: Set<string>): T[] => {
    const fresh = new Map(news.map((r) => [key(r), r]));
    const kept = old
      .filter((r) => fresh.has(key(r)) || !deleted.has(key(r)))
      .map((r) => fresh.get(key(r)) ?? r);
    const had = new Set(old.map(key));
    return [...kept, ...news.filter((r) => !had.has(key(r)))];
  };
  const activityOf = new Map(changed.tasks.map((t) => [t.id, t.activityId]));
  return {
    ...changed,
    events: merge(base.events, changed.events, (e) => e.id, keysOf("calendar_events")),
    overrides: merge(base.overrides, changed.overrides, (o) => o.date, keysOf("day_overrides")),
    plan: merge(base.plan, changed.plan, (b) => b.id, keysOf("plan_blocks")).map((b) => ({
      ...b,
      activityId: activityOf.get(b.taskId) ?? b.activityId,
    })),
    // The log only grows: what arrives is added, nothing is removed.
    checkIns: merge(base.checkIns, changed.checkIns, (c) => c.id, new Set()).sort(
      (a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    ),
  };
}

/**
 * What it takes to open the app: every small table and every check-in (the plan counts
 * all of them), and the calendar, the plan and the day overrides of `span` only. The rest
 * arrives later, week by week (`loadQueue.ts`).
 */
export async function loadFirst(
  client: SupabaseClient,
  span: Span,
): Promise<{ data: AppData; bounds: { first: number; last: number } | null }> {
  const [data, bounds] = await Promise.all([loadWith(client, span), loadBounds(client)]);
  return { data, bounds };
}

/**
 * Adds the rows of `chunk` the data does not have yet (by id): what is already there,
 * edited on this device or newer, stays. A block whose task is gone is left out.
 */
export function mergeChunk(data: AppData, chunk: Chunk): AppData {
  // Weeks overlap (an event across midnight Sunday comes with both), so a row seen
  // once while filtering is not taken twice.
  const fresh = <T>(rows: T[], seen: Set<string>, key: (r: T) => string) =>
    rows.filter((r) => {
      const k = key(r);
      return !seen.has(k) && !!seen.add(k);
    });
  const events = fresh(chunk.events, new Set(data.events.map((e) => e.id)), (e) => e.id);
  const overrides = fresh(
    chunk.overrides,
    new Set(data.overrides.map((o) => o.date)),
    (o) => o.date,
  );
  const activityOf = new Map(data.tasks.map((t) => [t.id, t.activityId]));
  const blocks = fresh(chunk.blocks, new Set(data.plan.map((b) => b.id)), (b) => b.id)
    .filter((b) => activityOf.has(b.taskId))
    .map((b) => ({ ...b, activityId: activityOf.get(b.taskId) ?? "" }));
  if (!events.length && !overrides.length && !blocks.length) return data;
  return {
    ...data,
    events: [...data.events, ...events],
    overrides: [...data.overrides, ...overrides],
    plan: [...data.plan, ...blocks],
  };
}

/** Rows to write so the database matches `next`, given it matched `prev`. */
/**
 * Drops from `local` the subjects and tasks another device deleted (in `before`, this
 * device's baseline, but no longer on the server), with everything that hangs from them.
 * Calendar events come from the server's copy (only the server writes them), so a stale
 * event cannot import a deleted task again. Returns `local` itself when nothing was
 * deleted elsewhere.
 */
export function withoutDeleted(before: AppData, server: AppData, local: AppData): AppData {
  const subjects = new Set(server.activities.map((a) => a.id));
  const goneSubjects = new Set(
    before.activities.filter((a) => !subjects.has(a.id)).map((a) => a.id),
  );
  const tasks = new Set(server.tasks.map((t) => t.id));
  const goneTasks = new Set(
    before.tasks.filter((t) => !tasks.has(t.id) || goneSubjects.has(t.activityId)).map((t) => t.id),
  );
  if (!goneSubjects.size && !goneTasks.size) return local;
  const kept = local.tasks.filter((t) => !goneTasks.has(t.id) && !goneSubjects.has(t.activityId));
  const ids = new Set(kept.map((t) => t.id));
  return {
    ...local,
    activities: local.activities.filter((a) => !goneSubjects.has(a.id)),
    tasks: kept,
    events: server.events,
    plan: local.plan.filter((b) => ids.has(b.taskId)),
    pins: local.pins?.filter((b) => ids.has(b.taskId)),
    checkIns: local.checkIns.filter((c) => ids.has(c.taskId)),
  };
}

/**
 * The database no longer lets this account in: the session is not accepted (401) or the
 * row-level security refuses it (403, `42501`), as when the invitation was taken away.
 */
export const isLostAccess = (e: unknown) => {
  if (typeof e !== "object" || !e) return false;
  const { code, status } = e as { code?: unknown; status?: unknown };
  return code === "42501" || code === "PGRST301" || status === 401 || status === 403;
};

/** A write that points at a row another device deleted (Postgres foreign key violation). */
export const isMissingParent = (e: unknown) =>
  typeof e === "object" && !!e && (e as { code?: unknown }).code === "23503";

/**
 * A write the database refuses for what it says: a bad value or a missing parent (Postgres
 * classes 22 and 23, with letters too: `22P02`) or a permission it will not give (`42501`,
 * row-level security). Trying it again changes nothing.
 */
export const isPermanent = (e: unknown) =>
  typeof e === "object" &&
  !!e &&
  /^(2[23][0-9A-Z]{3}|42501)$/.test(String((e as { code?: unknown }).code));

/**
 * Ids per delete. They travel in the URL (`id=in.(â€¦)`), and a long list is refused
 * (414); the browser reports that like a lost connection. Plan block ids are ~50 chars.
 */
export const DELETE_BATCH = 40;

/** Deletes rows by `column` in batches small enough for the URL. */
async function deleteIn(
  client: SupabaseClient,
  table: string,
  column: string,
  ids: string[],
): Promise<void> {
  for (let i = 0; i < ids.length; i += DELETE_BATCH) {
    const { error } = await client
      .from(table)
      .delete()
      .in(column, ids.slice(i, i + DELETE_BATCH));
    if (error) throw error;
  }
}

/** Parents first: activities â†’ tasks â†’ units/blocks. */
const WRITE_ORDER = [
  "calendars",
  "activities",
  "tasks",
  "task_units",
  "day_overrides",
  "places",
  "travel_times",
  "meal_runs",
  "plan_blocks",
  // Read first and merged with what the others wrote: it waits for the rest, not the rest for it.
  "settings",
];

async function writeRows(client: SupabaseClient, u: Writes["upserts"][number]) {
  const row = u.rows.at(0);
  if (u.base && row) return { error: await writeSettings(client, row, u.base) };
  return client.from(u.table).upsert(u.rows);
}

export async function applyWrites(client: SupabaseClient, w: Writes): Promise<void> {
  for (const table of WRITE_ORDER) {
    for (const u of w.upserts.filter((x) => x.table === table)) {
      const { error } = await writeRows(client, u);
      if (error) throw error;
    }
  }
  for (const i of w.inserts) {
    // Rows that already landed (an attempt whose answer was lost) are skipped one by
    // one; the rest of the batch is still written.
    const { error } = await client
      .from(i.table)
      .upsert(i.rows, { onConflict: "id", ignoreDuplicates: true });
    if (error) throw error;
  }
  for (const d of w.deletes) await deleteRows(client, d);
}

async function deleteRows(client: SupabaseClient, d: Writes["deletes"][number]): Promise<void> {
  // Keyed by date, not id.
  if (d.table === "day_overrides") return deleteIn(client, d.table, "date", d.ids);
  if (d.table === "meal_runs") return deleteMealRuns(client, d.table, d.ids);
  if (d.table === "travel_times") return deleteTravelTimes(client, d.table, d.ids);
  return deleteIn(client, d.table, "id", d.ids);
}

async function deleteMealRuns(client: SupabaseClient, table: string, ids: string[]) {
  for (const id of ids) {
    const [meal, weekday, from] = id.split("|");
    const { error } = await client
      .from(table)
      .delete()
      .eq("meal", meal)
      .eq("weekday", Number(weekday))
      .eq("from_date", from);
    if (error) throw error;
  }
}

async function deleteTravelTimes(client: SupabaseClient, table: string, ids: string[]) {
  for (const id of ids) {
    const [from, to, kind] = id.split(">");
    let query = client.from(table).delete().eq("from_place", from).eq("to_place", to);
    if (kind === "computed") query = query.eq("manual", false);
    const { error } = await query;
    if (error) throw error;
  }
}

/**
 * The same writes, one row at a time, for when the batch was refused for good: what the
 * database takes is written, and what it refuses is returned (with its error), so one
 * bad row does not hold every save after it. A failure that is not permanent (the
 * network) still throws, and the whole thing is tried again later.
 */
export async function applyWritesEach(
  client: SupabaseClient,
  w: Writes,
): Promise<{ table: string; row: Row; error: unknown }[]> {
  const refused: { table: string; row: Row; error: unknown }[] = [];
  const each = async (table: string, rows: Row[], options?: object, base?: Row) => {
    for (const row of rows) {
      const { error } = base
        ? await writeRows(client, { table, rows: [row], base })
        : await client.from(table).upsert([row], options);
      if (!error) continue;
      if (!isPermanent(error)) throw error;
      refused.push({ table, row, error });
    }
  };
  for (const table of WRITE_ORDER)
    for (const u of w.upserts.filter((x) => x.table === table))
      await each(table, u.rows, undefined, u.base);
  for (const i of w.inserts)
    await each(i.table, i.rows, { onConflict: "id", ignoreDuplicates: true });
  // Deletes have nothing the database could refuse but the network.
  await applyWrites(client, { upserts: [], inserts: [], deletes: w.deletes });
  return refused;
}

/** The tasks a refused row belongs to: its own id for a task, `task_id` for its parts. */
export function refusedTaskIds(refused: { table: string; row: Row }[]): string[] {
  const ids = refused.flatMap(({ table, row }) => {
    const id = table === "tasks" ? row.id : table === "task_units" ? row.task_id : undefined;
    return typeof id === "string" ? [id] : [];
  });
  return [...new Set(ids)];
}

/**
 * A save is all or nothing (SPEC §18.25): when the database refused a part of a task (its
 * units), what of that task did get written is undone, so the database holds the task as it
 * was before: a new one is deleted (its parts go with it), an edited one gets its old rows back.
 * `before` is what the database held, `after` what was being written.
 */
export async function revertTasks(
  client: SupabaseClient,
  before: AppData,
  after: AppData,
  ids: string[],
): Promise<void> {
  const gone = ids.filter((id) => !before.tasks.some((t) => t.id === id));
  const kept = ids.filter((id) => before.tasks.some((t) => t.id === id));
  const only = (d: AppData, list: string[]): AppData => ({
    ...before,
    tasks: d.tasks.filter((t) => list.includes(t.id)),
  });
  // The old copy of the edited ones goes back (and the parts that were added go away).
  await applyWrites(client, diffData(only(after, kept), only(before, kept)));
  // Deleting a task takes its units, blocks and check-ins along (FK cascade).
  if (gone.length) {
    await applyWrites(client, {
      upserts: [],
      inserts: [],
      deletes: [{ table: "tasks", ids: gone }],
    });
  }
}
