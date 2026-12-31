import { iso, type Row, type State } from "./dataRows.js";
import type { AppData, AppTask, MealRun, TravelTime } from "./model.js";

export const changed = <T extends { id: string }>(before: T[], after: T[]) => {
  const old = new Map(before.map((x) => [x.id, JSON.stringify(x)]));
  return after.filter((x) => old.get(x.id) !== JSON.stringify(x));
};

export interface Writes {
  /** `base`: for `settings`, the row as this copy knew it, to write only what it changed. */
  upserts: { table: string; rows: Row[]; base?: Row }[];
  deletes: { table: string; ids: string[] }[];
  inserts: { table: string; rows: Row[] }[];
}

/** What the database keeps of the app's data in the one `state` cell of the account. */
export const stateOf = (d: AppData) =>
  ({
    proposals: d.proposals,
    freeTimeUntil: d.freeTimeUntil,
    relaxContextUntil: d.relaxContextUntil,
    preferences: d.preferences,
    applied: d.applied,
    pins: d.pins,
    noTravel: d.noTravel,
    spots: d.spots,
    eventTravel: d.eventTravel,
    tripModes: d.tripModes,
    tripMinutes: d.tripMinutes,
    mealChoices: d.mealChoices,
    mealsFrozenThrough: d.mealsFrozenThrough,
    notSubjects: d.notSubjects,
    removedSubjects: d.removedSubjects,
    subjectChoices: d.subjectChoices,
    routineSplits: d.routineSplits,
    movedEvents: d.movedEvents,
    tentativeSeen: d.tentativeSeen,
    tentativeHoldUntil: d.tentativeHoldUntil,
    planHistory: d.planHistory,
  }) satisfies State;

/** What the `settings` row keeps of the app's data. */
const settingsOf = (d: AppData): Row => ({ data: d.settings, state: stateOf(d) });

const orNull = <T>(v: T | undefined): T | null => v ?? null;

const isoOrNull = (t: number | undefined): string | null => (t ? iso(t) : null);

const taskBasicsRow = (t: AppTask): Row => ({
  id: t.id,
  activity_id: t.activityId,
  title: t.title,
  kind: t.kind,
  deadline: isoOrNull(t.deadline),
  estimate_minutes: t.estimateMinutes,
  min_minutes: t.minMinutes,
  sessions_per_week: orNull(t.sessionsPerWeek),
  session_minutes: orNull(t.sessionMinutes),
  max_per_day_minutes: orNull(t.maxPerDayMinutes),
  priority: t.priority,
  status: t.status,
});

const taskOriginRow = (t: AppTask): Row => ({
  source_event_id: orNull(t.sourceEventId),
  needs_review: !!t.needsReview,
  exam: !!t.exam,
  day_before_only: !!t.dayBeforeOnly,
  source_role: orNull(t.sourceRole),
  study: !!t.study,
});

const taskStateRow = (t: AppTask): Row => ({
  skip_until: isoOrNull(t.skipUntil),
  paused: !!t.paused,
  ended_at: isoOrNull(t.endedAt),
  auto_dropped_at: isoOrNull(t.autoDroppedAt),
  start_after: orNull(t.startAfter),
  // Only a date the app knows: the database sets its own for a row it has not seen.
  ...(t.createdAt !== undefined && { created_at: iso(t.createdAt) }),
  deadline_synced_from: isoOrNull(t.deadlineSyncedFrom),
});

const taskRow = (t: AppTask): Row => ({
  ...taskBasicsRow(t),
  ...taskOriginRow(t),
  ...taskStateRow(t),
});

function diffSettings(prev: AppData, next: AppData, w: Writes): void {
  const { upserts } = w;
  const [was, is] = [settingsOf(prev), settingsOf(next)];
  if (JSON.stringify(was) !== JSON.stringify(is))
    upserts.push({ table: "settings", rows: [is], base: was });
}

function diffActivities(prev: AppData, next: AppData, w: Writes): void {
  const { upserts } = w;
  const acts = changed(prev.activities, next.activities);
  if (acts.length) {
    upserts.push({
      table: "activities",
      rows: acts.map((a) => ({
        id: a.id,
        name: a.name,
        color: a.color,
        academic: a.academic,
        max_session_minutes: a.maxSessionMinutes,
        min_block_minutes: a.minBlockMinutes,
        preferred_start: a.preferred?.start ?? null,
        preferred_end: a.preferred?.end ?? null,
        kind: a.kind ?? null,
        aliases: a.aliases ?? [],
        study_minutes: a.studyMinutes ?? null,
        break_minutes: a.breakMinutes ?? null,
        start_after: a.startAfter ?? null,
        valid_hours: a.validHours ?? null,
      })),
    });
  }
}

/** Tasks and their parts. */
function diffTasks(prev: AppData, next: AppData, w: Writes): void {
  const { upserts, deletes } = w;
  const tasks = changed(prev.tasks, next.tasks);
  if (tasks.length) {
    upserts.push({
      table: "tasks",
      rows: tasks.map(taskRow),
    });
    const units = tasks.flatMap((t) =>
      t.units.map((u, i) => ({
        id: u.id,
        task_id: t.id,
        title: u.title,
        estimate_minutes: u.estimateMinutes,
        position: i,
        done_at: u.doneAt ? iso(u.doneAt) : null,
        done_by_hand: !!u.doneAt && u.doneByHand === true,
        weight: u.weight ?? null,
        skipped: !!u.skipped,
      })),
    );
    if (units.length) upserts.push({ table: "task_units", rows: units });
    const keptUnits = new Set(next.tasks.flatMap((t) => t.units.map((u) => u.id)));
    const goneUnits = prev.tasks
      .flatMap((t) => t.units.map((u) => u.id))
      .filter((id) => !keptUnits.has(id));
    if (goneUnits.length) deletes.push({ table: "task_units", ids: goneUnits });
  }
}

function diffGone(prev: AppData, next: AppData, w: Writes): void {
  const { deletes } = w;
  // A deleted silo takes its units, blocks and check-ins along (FK cascade).
  const keptTasks = new Set(next.tasks.map((t) => t.id));
  const goneTasks = prev.tasks.map((t) => t.id).filter((id) => !keptTasks.has(id));
  if (goneTasks.length) deletes.push({ table: "tasks", ids: goneTasks });
  // A subject no longer there (restoring a backup) takes its tasks along (FK cascade).
  const keptActivities = new Set(next.activities.map((a) => a.id));
  const goneActivities = prev.activities.map((a) => a.id).filter((id) => !keptActivities.has(id));
  if (goneActivities.length) deletes.push({ table: "activities", ids: goneActivities });
}

function diffCalendars(prev: AppData, next: AppData, w: Writes): void {
  const { upserts } = w;
  const roles = changed(prev.calendars ?? [], next.calendars ?? []);
  if (roles.length) {
    upserts.push({
      table: "calendars",
      rows: roles.map((c) => ({
        source: c.source,
        external_id: c.externalId,
        name: c.name,
        color: c.color ?? null,
        role: c.role ?? null,
      })),
    });
  }
}

function diffCheckIns(prev: AppData, next: AppData, w: Writes): void {
  const { inserts } = w;
  // Nothing is written for a task this copy no longer has (its parent row may be gone).
  const live = new Set(next.tasks.map((t) => t.id));
  const seen = new Set(prev.checkIns.map((c) => c.id));
  const newCheckIns = next.checkIns.filter((c) => !seen.has(c.id) && live.has(c.taskId));
  if (newCheckIns.length) {
    inserts.push({
      table: "check_ins",
      rows: newCheckIns.map((c) => ({
        id: c.id,
        block_id: c.blockId,
        task_id: c.taskId,
        status: c.status,
        minutes_done: c.minutesDone,
        unit_ids: c.unitIds,
        created_at: iso(c.createdAt),
        block_factor: c.factor ?? null,
        origin: c.origin ?? null,
      })),
    });
  }
}

function diffOverrides(prev: AppData, next: AppData, w: Writes): void {
  const { upserts, deletes } = w;
  const overrides = next.overrides.filter(
    (o) => JSON.stringify(prev.overrides.find((p) => p.date === o.date)) !== JSON.stringify(o),
  );
  // «como un domingo»: named only by who uses it (or took it off).
  const asDay = [...overrides, ...prev.overrides].some((o) => o.asWeekday !== undefined);
  if (overrides.length) {
    upserts.push({
      table: "day_overrides",
      rows: overrides.map((o) => ({
        date: o.date,
        wake: o.wake ?? null,
        bed: o.bed ?? null,
        ...(asDay && { as_weekday: o.asWeekday ?? null }),
      })),
    });
  }
  const keptDays = new Set(next.overrides.map((o) => o.date));
  const goneDays = prev.overrides.map((o) => o.date).filter((d) => !keptDays.has(d));
  if (goneDays.length) deletes.push({ table: "day_overrides", ids: goneDays });
}

function diffPlaces(prev: AppData, next: AppData, w: Writes): void {
  const { upserts, deletes } = w;
  const places = changed(prev.places ?? [], next.places ?? []);
  if (places.length) {
    upserts.push({
      table: "places",
      rows: places.map((p) => ({
        id: p.id,
        name: p.name,
        aliases: p.aliases,
        address: p.address ?? null,
        lat: p.lat ?? null,
        lon: p.lon ?? null,
        is_home: !!p.isHome,
        travel_mode: p.travelMode ?? "car",
      })),
    });
  }
  // Removing a place removes its travel times too (FK cascade).
  const keptPlaces = new Set((next.places ?? []).map((p) => p.id));
  const gonePlaces = (prev.places ?? []).map((p) => p.id).filter((id) => !keptPlaces.has(id));
  if (gonePlaces.length) deletes.push({ table: "places", ids: gonePlaces });
}

function diffMealRuns(prev: AppData, next: AppData, w: Writes): void {
  const { upserts, deletes } = w;
  const runKey = (m: MealRun) => `${m.meal}|${m.weekday}|${m.from}`;
  const oldRuns = new Map((prev.mealRuns ?? []).map((m) => [runKey(m), JSON.stringify(m)]));
  // One row per key (the last one stands), so a copy never differs from itself.
  const newRuns = new Map((next.mealRuns ?? []).map((m) => [runKey(m), m]));
  const runs = [...newRuns.values()].filter((m) => oldRuns.get(runKey(m)) !== JSON.stringify(m));
  if (runs.length) {
    upserts.push({
      table: "meal_runs",
      rows: runs.map((m) => ({
        meal: m.meal,
        weekday: m.weekday,
        from_date: m.from,
        to_date: m.to ?? null,
        start_minutes: m.start,
        end_minutes: m.end,
        place_id: m.placeId ?? null,
      })),
    });
  }

  // Runs the copy no longer has (loading a backup replaces them): they must not come back
  // from the database next to the new ones. Only when this copy has the list at all.
  if (next.mealRuns !== undefined) {
    const kept = new Set(next.mealRuns.map(runKey));
    const goneRuns = (prev.mealRuns ?? []).map(runKey).filter((k) => !kept.has(k));
    if (goneRuns.length) deletes.push({ table: "meal_runs", ids: goneRuns });
  }
}

function diffTravelTimes(prev: AppData, next: AppData, w: Writes): void {
  const { upserts, deletes } = w;
  const keptPlaces = new Set((next.places ?? []).map((p) => p.id));
  const pair = (t: TravelTime) => `${t.from}>${t.to}`;
  const oldTimes = new Map((prev.travelTimes ?? []).map((t) => [pair(t), JSON.stringify(t)]));
  const times = (next.travelTimes ?? []).filter(
    (t) =>
      keptPlaces.has(t.from) && keptPlaces.has(t.to) && oldTimes.get(pair(t)) !== JSON.stringify(t),
  );
  if (times.length) {
    upserts.push({
      table: "travel_times",
      rows: times.map((t) => ({
        from_place: t.from,
        to_place: t.to,
        minutes: t.minutes,
        manual: t.manual,
      })),
    });
  }
  // Times dropped while both places remain (a moved address); a removed place takes its
  // own along. Keyed "from>to": travel_times has no single id.
  const nextPairs = new Set((next.travelTimes ?? []).map(pair));
  // A computed time is deleted only while it is still computed: a manual time another
  // device wrote meanwhile survives. Manual ones go only when the user dropped them.
  const goneTimes = (prev.travelTimes ?? [])
    .filter((t) => keptPlaces.has(t.from) && keptPlaces.has(t.to) && !nextPairs.has(pair(t)))
    .map((t) => `${pair(t)}>${t.manual ? "manual" : "computed"}`);
  if (goneTimes.length) deletes.push({ table: "travel_times", ids: goneTimes });
}

function diffBlocks(prev: AppData, next: AppData, w: Writes): void {
  const { upserts, deletes } = w;
  const live = new Set(next.tasks.map((t) => t.id));
  const blocks = changed(prev.plan, next.plan).filter((b) => live.has(b.taskId));
  if (blocks.length) {
    upserts.push({
      table: "plan_blocks",
      rows: blocks.map((b) => ({
        id: b.id,
        task_id: b.taskId,
        start_at: iso(b.start),
        end_at: iso(b.end),
        level: b.level ?? "ok",
        soft: !!b.soft,
        review: !!b.review,
      })),
    });
  }
  const keptBlocks = new Set(next.plan.map((b) => b.id));
  const goneBlocks = prev.plan.map((b) => b.id).filter((id) => !keptBlocks.has(id));
  if (goneBlocks.length) deletes.push({ table: "plan_blocks", ids: goneBlocks });
}

export function diffData(prev: AppData, next: AppData): Writes {
  const w: Writes = { upserts: [], inserts: [], deletes: [] };
  // The order of the deletes matters.
  const steps = [
    diffSettings,
    diffActivities,
    diffTasks,
    diffGone,
    diffCalendars,
    diffCheckIns,
    diffOverrides,
    diffPlaces,
    diffMealRuns,
    diffTravelTimes,
    diffBlocks,
  ];
  for (const step of steps) step(prev, next, w);
  return w;
}
