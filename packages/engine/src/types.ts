/** All instants are epoch milliseconds; all durations are minutes. */

export const MINUTE = 60_000;
export const DAY_MINUTES = 1440;

export interface Interval {
  start: number;
  end: number;
}

/** Minutes since local midnight. Values ≥ 1440 mean "after midnight, next day". */
export interface MinuteRange {
  start: number;
  end: number;
}

export type MealKind = "desayuno" | "almuerzo" | "merienda" | "cena";

/** A meal's preferred time and length; the planner moves it around fixed events. */
export interface Meal extends MinuteRange {
  /** Unset in settings from before breakfast was a meal (then: lunch, dinner). */
  kind?: MealKind;
}

/** Where a day's meal ended up: `at` is null when nothing fits near `preferred`. */
export interface MealTime {
  /** Logical day (the wake-up date), YYYY-MM-DD. */
  date: string;
  kind?: MealKind;
  preferred: Interval;
  at: Interval | null;
  /**
   * No free time near its hour: it stays at its preferred time anyway (eating is not
   * optional), on top of what is fixed there, for the user to keep or move (§5.1).
   */
  overlapping?: boolean;
  /** Put at this time by the user for that day: it stays there, whatever is in the way. */
  chosen?: boolean;
  /** The latest start the meal may still have (1 h 30 after its time, before bedtime). */
  latest: number;
}

export interface DaySettings {
  /** Usual wake-up time. */
  wake: number;
  /** Minutes after waking that are never planned (getting ready, commute). */
  morningMinutes?: number;
  /** Usual bedtime; ≤ wake means after midnight. */
  bed: number;
  meals: Meal[];
  /** From this minute on, academic work is free time (soft limit). */
  freeFrom: number;
}

export interface Settings {
  timezone: string;
  /** Indexed by weekday, 0 = Sunday. */
  week: DaySettings[];
  slotMinutes: number;
  travelMarginMinutes: number;
  /** Soft cap of distinct activities in one day. */
  maxActivitiesPerDay: number;
  /** Below this slack (minutes) a task is shown as yellow. */
  warnSlackMinutes: number;
  /**
   * Monday (YYYY-MM-DD) of the week the user last planned with the weekly planning.
   * While it is next week's Monday, silos and widget show that week.
   */
  weekPlannedFor?: string;
}

export interface DayOverride {
  /** Local date, YYYY-MM-DD. */
  date: string;
  wake?: number;
  bed?: number;
  /** Plan the day with this weekday's routine (a holiday as a Sunday). */
  asWeekday?: number;
  /** That day only: a meal skipped («Hoy no») or moved by hand to `start` (minutes). */
  meals?: MealChoice[];
}

export interface MealChoice {
  kind: MealKind;
  /** Minutes since the day's midnight, as chosen by the user. */
  start?: number;
  skip?: boolean;
  /** The question «¿Movés …?» about this meal that day was answered: it is not asked again. */
  asked?: boolean;
  /**
   * Eaten during the events at that time (minutes since the day's midnight of where the
   * meal was): while a busy event overlaps it the meal is not shown; once that time is
   * free it is as if this were not there (back at `start` if moved by hand, otherwise
   * placed as usual). The app works it out against the calendar before planning.
   */
  during?: MinuteRange;
}

/**
 * When work on something can start (SPEC §18.7): from a local date (YYYY-MM-DD), a
 * number of days before its deadline, or right away (`now`: a task that does not follow
 * its materia's rule). For the app; the planner reads `earliestStart`.
 */
export type StartAfter = { date: string } | { daysBefore: number } | { now: true };

/**
 * The hours a routine may be placed in: `all` every day, and `days` (0 = Sunday … 6 =
 * Saturday) replace it on a weekday. A day with neither has no limit.
 */
export interface ValidHours {
  all?: MinuteRange;
  /** A day's own range; `null`: not that day («No ese día»). Missing: `all`. */
  days?: Partial<Record<number, MinuteRange | null>>;
}

export interface Activity {
  id: string;
  name: string;
  color: string;
  /** Academic activities may not use free time unless allowed. */
  academic: boolean;
  maxSessionMinutes: number;
  minBlockMinutes: number;
  preferred?: MinuteRange;
  /** A routine's valid hours: its sessions fall only inside them (SPEC §5). */
  validHours?: ValidHours;
  /**
   * What it is for the app (the planner ignores it): a subject taken this semester, or
   * a routine like the gym. Unset for activities from before the distinction.
   */
  kind?: "materia" | "rutina";
  /** Its tasks can start only then, unless a task says otherwise. */
  startAfter?: StartAfter;
  /** Other names a materia goes by in events, normalized ("add"). */
  aliases?: string[];
  /** Legacy (no UI, no calculation): kept so old backups and rows still load. */
  studyMinutes?: number;
  /** Legacy (no UI, no calculation): kept so old backups and rows still load. */
  breakMinutes?: number;
}

export interface Task {
  id: string;
  activityId: string;
  title: string;
  deadline: number;
  /** Target minutes still to do. */
  remainingMinutes: number;
  /** Minutes that must be done no matter what. */
  minRemainingMinutes: number;
  earliestStart?: number;
  /** Fixed session length (habits like gym). */
  sessionMinutes?: number;
  /**
   * With `sessionMinutes`: reserve exactly `remainingMinutes` (rounded up to a slot), so the
   * last session is shorter instead of a whole one (a 5h30 silo of 60-min sessions).
   */
  exactMinutes?: boolean;
  /** At most this many minutes of the task per day. */
  maxPerDayMinutes?: number;
  /**
   * Local dates (YYYY-MM-DD) its sessions should rather fall on: spaced review before
   * an exam (a week, three days and one day before). A soft preference.
   */
  reviewDates?: string[];
  /** Times the task may never use (a day kept for another materia's exam). */
  avoid?: Interval[];
  /** Higher survives cuts longer. */
  priority: number;
  /** Entregas: the smallest version still worth handing in, in minutes. */
  mvpMinutes?: number;
  /** Exams: the units still to study and their weight in the exam. */
  units?: { id: string; title: string; minutes: number; weight: number }[];
  /**
   * Weekly silos (routines): their target is their sessions, which an option cannot
   * cut. Options lower only their minimum, and a target short of time is no decision.
   */
  fixedTarget?: boolean;
  /**
   * A routine that fell behind: the plan reports what it lacks on itself, but it does not
   * make the time of the other tasks critical (it is not a missing minimum for them).
   */
  forgiving?: boolean;
  /** Its sessions fall only inside these hours of each weekday (a routine's). */
  validHours?: ValidHours;
}

export interface CalendarEvent {
  id: string;
  title: string;
  start: number;
  end: number;
  location?: string;
  /** "Show as busy"; free events can overlap planned blocks. */
  busy: boolean;
  allDay?: boolean;
  /** May be moved to another time when the minimums do not fit (#flex). */
  flexible?: boolean;
  /** The event is this meal (a lunch out): that day's meal is eaten there. */
  meal?: MealKind;
}

export type Level = "ok" | "warn" | "critical";

export interface PlanBlock {
  id: string;
  taskId: string;
  activityId: string;
  start: number;
  end: number;
  frozen?: boolean;
  /** Placed inside free time. */
  soft?: boolean;
  level?: Level;
  /** Spaced review before an exam: on one of the task's review dates. */
  review?: boolean;
}

export interface TaskStatus {
  taskId: string;
  scheduledMinutes: number;
  /** Minimum minutes that could not be placed. */
  minDeficit: number;
  /** Target minutes that could not be placed. */
  targetDeficit: number;
  slack: number;
  level: Level;
}
