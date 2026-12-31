import { defaultSettings } from "./demo.js";
import type { Activity, DayOverride, PlanBlock, Settings } from "./engine.js";
import type {
  AppCalendar,
  AppData,
  AppEvent,
  AppliedDecision,
  AppTask,
  CalendarRole,
  CheckIn,
  MealRun,
  Place,
  Preferences,
  Proposal,
  Spot,
  TravelTime,
} from "./model.js";
import { habitsAsRoutines } from "./subjects.js";

// Database rows <-> AppData. No browser globals: the server functions use it too.

export interface State {
  pins?: PlanBlock[];
  applied?: AppliedDecision[];
  preferences?: Preferences;
  proposals?: Proposal[];
  freeTimeUntil?: number;
  relaxContextUntil?: number;
  noTravel?: string[];
  spots?: Spot[];
  eventTravel?: AppData["eventTravel"];
  tripModes?: AppData["tripModes"];
  tripMinutes?: AppData["tripMinutes"];
  mealChoices?: AppData["mealChoices"];
  mealsFrozenThrough?: string;
  notSubjects?: string[];
  removedSubjects?: string[];
  subjectChoices?: AppData["subjectChoices"];
  routineSplits?: AppData["routineSplits"];
  movedEvents?: AppData["movedEvents"];
  tentativeSeen?: AppData["tentativeSeen"];
  tentativeHoldUntil?: number;
  planHistory?: AppData["planHistory"];
}

export const ms = (iso: string) => Date.parse(iso);

export const iso = (t: number) => new Date(t).toISOString();

export type Row = Record<string, unknown>;

/** A row's map pin, when it has a whole one. */
function pinOf(lat: unknown, lon: unknown): AppEvent["pin"] {
  return typeof lat === "number" && typeof lon === "number" ? { lat, lon } : undefined;
}

export const eventOf = (e: Row): AppEvent => ({
  id: `${e.source as string}:${e.external_id as string}`,
  title: e.title as string,
  start: ms(e.start_at as string),
  end: ms(e.end_at as string),
  location: (e.location as string) ?? undefined,
  busy: e.busy as boolean,
  tentative: (e.tentative as boolean) || undefined,
  allDay: e.all_day as boolean,
  source: e.source as AppEvent["source"],
  link: (e.link as string) ?? undefined,
  calendarId: e.calendar_id ? `${e.source as string}:${e.calendar_id as string}` : undefined,
  pin: pinOf(e.lat, e.lon),
});

export const overrideOf = (o: Row): DayOverride => ({
  date: o.date as string,
  wake: (o.wake as number) ?? undefined,
  bed: (o.bed as number) ?? undefined,
  asWeekday: (o.as_weekday as number | null) ?? undefined,
});

export const blockOf = (b: Row, activityId: string): PlanBlock => ({
  id: b.id as string,
  taskId: b.task_id as string,
  activityId,
  start: ms(b.start_at as string),
  end: ms(b.end_at as string),
  level: b.level as PlanBlock["level"],
  soft: b.soft as boolean,
  review: b.review === true ? true : undefined,
});

const optional = <T>(v: unknown): T | undefined => (v as T | null) ?? undefined;

const flag = (v: unknown): true | undefined => (v as boolean) || undefined;

const instant = (v: unknown): number | undefined => (v ? ms(v as string) : undefined);

const unitOf = (u: Row): AppTask["units"][number] => ({
  id: u.id as string,
  title: u.title as string,
  estimateMinutes: u.estimate_minutes as number,
  doneAt: instant(u.done_at),
  // Rows from before the column read as unset: the migration rule applies.
  doneByHand: u.done_by_hand === undefined || !u.done_at ? undefined : !!u.done_by_hand,
  weight: optional<number>(u.weight),
  skipped: flag(u.skipped),
});

/** The first columns of a task row: what it is and how much it asks. */
const taskBasics = (t: Row) => ({
  id: t.id as string,
  activityId: t.activity_id as string,
  title: t.title as string,
  kind: t.kind as AppTask["kind"],
  deadline: instant(t.deadline),
  estimateMinutes: (t.estimate_minutes as number) ?? 0,
  minMinutes: t.min_minutes as number,
  sessionsPerWeek: optional<number>(t.sessions_per_week),
  sessionMinutes: optional<number>(t.session_minutes),
  maxPerDayMinutes: optional<number>(t.max_per_day_minutes),
  priority: t.priority as number,
  status: t.status as AppTask["status"],
});

const taskOrigin = (t: Row) => ({
  sourceEventId: optional<string>(t.source_event_id),
  needsReview: flag(t.needs_review),
  exam: flag(t.exam),
  dayBeforeOnly: flag(t.day_before_only),
  sourceRole: optional<AppTask["sourceRole"]>(t.source_role),
});

const taskState = (t: Row) => ({
  study: flag(t.study),
  skipUntil: instant(t.skip_until),
  paused: flag(t.paused),
  endedAt: instant(t.ended_at),
  autoDroppedAt: instant(t.auto_dropped_at),
  startAfter: optional<AppTask["startAfter"]>(t.start_after),
  createdAt: instant(t.created_at),
  deadlineSyncedFrom: instant(t.deadline_synced_from),
});

const taskOf = (t: Row, units: Row[]): AppTask => ({
  ...taskBasics(t),
  ...taskOrigin(t),
  ...taskState(t),
  units: units
    .filter((u) => u.task_id === t.id)
    .sort((a, b) => (a.position as number) - (b.position as number))
    .map(unitOf),
});

export function rowsToData(r: {
  settings: Row | null;
  activities: Row[];
  tasks: Row[];
  units: Row[];
  checkIns: Row[];
  events: Row[];
  overrides: Row[];
  blocks: Row[];
  calendars?: Row[];
  places?: Row[];
  travelTimes?: Row[];
  mealRuns?: Row[];
}): AppData {
  const state = (r.settings?.state ?? {}) as State;
  const loaded: AppData = {
    owner: (r.settings?.user_id as string) ?? undefined,
    settings: { ...defaultSettings, ...((r.settings?.data as Partial<Settings>) ?? {}) },
    activities: r.activities.map(
      (a): Activity => ({
        id: a.id as string,
        name: a.name as string,
        color: a.color as string,
        academic: a.academic as boolean,
        maxSessionMinutes: a.max_session_minutes as number,
        minBlockMinutes: a.min_block_minutes as number,
        preferred:
          a.preferred_start != null && a.preferred_end != null
            ? { start: a.preferred_start as number, end: a.preferred_end as number }
            : undefined,
        kind: (a.kind as Activity["kind"]) ?? undefined,
        aliases: (a.aliases as string[] | null)?.length ? (a.aliases as string[]) : undefined,
        studyMinutes: (a.study_minutes as number | null) ?? undefined,
        breakMinutes: (a.break_minutes as number | null) ?? undefined,
        startAfter: (a.start_after as Activity["startAfter"] | null) ?? undefined,
        validHours: (a.valid_hours as Activity["validHours"] | null) ?? undefined,
      }),
    ),
    tasks: r.tasks.map((t) => taskOf(t, r.units)),
    checkIns: r.checkIns.map(
      (c): CheckIn => ({
        id: c.id as string,
        blockId: c.block_id as string,
        taskId: c.task_id as string,
        status: c.status as CheckIn["status"],
        minutesDone: c.minutes_done as number,
        unitIds: (c.unit_ids as string[]) ?? [],
        createdAt: ms(c.created_at as string),
        origin: c.origin === "undo" || c.origin === "slept" ? c.origin : undefined,
        factor: (c.block_factor as number | null) ?? undefined,
      }),
    ),
    events: r.events.map(eventOf),
    overrides: r.overrides.map(overrideOf),
    plan: r.blocks.map((b) =>
      blockOf(b, (r.tasks.find((t) => t.id === b.task_id)?.activity_id as string) ?? ""),
    ),
    calendars: (r.calendars ?? []).map(
      (c): AppCalendar => ({
        id: `${c.source as string}:${c.external_id as string}`,
        source: c.source as AppCalendar["source"],
        externalId: c.external_id as string,
        name: c.name as string,
        color: (c.color as string) ?? undefined,
        role: (c.role as CalendarRole) ?? undefined,
      }),
    ),
    places: (r.places ?? []).map(
      (p): Place => ({
        id: p.id as string,
        name: p.name as string,
        aliases: (p.aliases as string[]) ?? [],
        address: (p.address as string) ?? undefined,
        lat: (p.lat as number) ?? undefined,
        lon: (p.lon as number) ?? undefined,
        isHome: (p.is_home as boolean) || undefined,
        travelMode: p.travel_mode === "bus" ? "bus" : undefined,
      }),
    ),
    travelTimes: (r.travelTimes ?? []).map(
      (t): TravelTime => ({
        from: t.from_place as string,
        to: t.to_place as string,
        minutes: t.minutes as number,
        manual: t.manual as boolean,
      }),
    ),
    noTravel: state.noTravel,
    spots: state.spots,
    eventTravel: state.eventTravel,
    tripModes: state.tripModes,
    tripMinutes: state.tripMinutes,
    mealChoices: state.mealChoices,
    mealsFrozenThrough: state.mealsFrozenThrough,
    mealRuns: (r.mealRuns ?? []).map(
      (m): MealRun => ({
        meal: m.meal as MealRun["meal"],
        weekday: m.weekday as number,
        from: m.from_date as string,
        to: (m.to_date as string) ?? undefined,
        start: m.start_minutes as number,
        end: m.end_minutes as number,
        placeId: (m.place_id as string) ?? undefined,
      }),
    ),
    notSubjects: state.notSubjects,
    removedSubjects: state.removedSubjects,
    subjectChoices: state.subjectChoices,
    routineSplits: state.routineSplits,
    movedEvents: state.movedEvents,
    tentativeSeen: state.tentativeSeen,
    tentativeHoldUntil: state.tentativeHoldUntil,
    planHistory: state.planHistory,
    proposals: state.proposals ?? [],
    preferences: state.preferences,
    applied: state.applied,
    pins: state.pins,
    freeTimeUntil: state.freeTimeUntil,
    relaxContextUntil: state.relaxContextUntil,
  };
  // A habit made the old way (its own kind-less activity) is read as the routine it is.
  return habitsAsRoutines(loaded);
}
