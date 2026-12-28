import { localParts, type PlanBlock } from "../engine.js";
import { dayRange, hours } from "../format.js";
import type { AppData, PlanVersion } from "../model.js";
import { isPinned } from "../planning.js";
import { blockRuns } from "../runs.js";
import type { Item, MealBubble } from "./weekShared.js";

export const DAY_MS = 86_400_000;
/** The one text for anything that is already over: an hour, a day, a block, a meal. */
export const PAST_SAID = "Eso ya pasó.";
export const UNDERWAY_SAID = "Ahí está lo que estás haciendo ahora.";
/** Hold this long on a block to start dragging it outside edit mode. */
export const LONG_PRESS_MS = 400;
/** How long the replan button shows its tick. */
export const DONE_MS = 1500;

export interface Drag {
  /** The block's id, or a meal's key (`meal:date:kind`). */
  id: string;
  /** Set when a meal is being dragged: it only moves within its own day. */
  meal?: MealBubble["meal"];
  x0: number;
  y0: number;
  x: number;
  y: number;
  /** Finger offset from the block's top edge. */
  grab: number;
  minutes: number;
  /** False while a long-press is still deciding between a drag and a scroll. */
  active: boolean;
  /** Where the block would land if dropped now. */
  target?: { date: string; minute: number } | null;
}

/**
 * The plan's blocks as the week draws them: those of one activity that touch are one pill,
 * except while editing, where each is its own to move. A run does not mix levels, pins or
 * what is already past, so the pill never hides one of those.
 */
export function planItems(
  plan: PlanBlock[],
  editing: boolean,
  now: number,
  slept: Set<string>,
): Item[] {
  const runs = editing
    ? plan.map((b) => [b])
    : blockRuns(
        plan,
        (a, b) =>
          a.level === b.level &&
          isPinned(a) === isPinned(b) &&
          a.end <= now === b.end <= now &&
          slept.has(a.id) === slept.has(b.id),
      );
  return runs.map((run) => {
    const first = run[0] as PlanBlock;
    return {
      kind: "block" as const,
      id: first.id,
      start: first.start,
      end: (run[run.length - 1] as PlanBlock).end,
      block: first,
      ...(run.length > 1 ? { run } : {}),
    };
  });
}

type Meals = NonNullable<AppData["mealChoices"]>;

/** The days of the meal choices only in one of the two lists (by what they say). */
function changedMealDays(was: Meals, is: Meals): string[] {
  const key = (c: Meals[number]) => [c.date, c.kind, c.skip, c.start, c.during?.start].join("|");
  const [a, b] = [new Set(was.map(key)), new Set(is.map(key))];
  return [...was.filter((c) => !b.has(key(c))), ...is.filter((c) => !a.has(key(c)))].map(
    (c) => c.date,
  );
}

/**
 * The day an undo will change on the calendar: the first pin or meal choice that differs
 * between the plan now and the version it goes back to.
 */
export function changedWeek(
  v: PlanVersion | undefined,
  now: { pins: PlanBlock[]; meals: Meals },
  tz: string,
) {
  if (!v) return null;
  const ids = (l: PlanBlock[]) => new Set(l.map((p) => p.id));
  const [was, is] = [ids(v.pins), ids(now.pins)];
  const days = [
    ...[...v.pins.filter((p) => !is.has(p.id)), ...now.pins.filter((p) => !was.has(p.id))].map(
      (p) => localParts(tz, p.start).date,
    ),
  ];
  if (v.mealChoices) days.push(...changedMealDays(v.mealChoices, now.meals));
  return days.sort()[0] ?? null;
}

/** The year(s) of a week when it is not all in `thisYear`: «2027», or «2026–2027» across New Year. */
export function yearsOf(week: string[], thisYear: string): string {
  const [startYear, endYear] = [week[0] as string, week[6] as string].map((d) => d.slice(0, 4));
  if (startYear === thisYear && endYear === thisYear) return "";
  return startYear === endYear ? (endYear as string) : `${startYear}–${endYear}`;
}

/** The days of a week, and its years when they are not this one's (`year` is empty then). */
export function weekRange(tz: string, start: number, end: number, week: string[], today: string) {
  const days = dayRange(tz, start, end);
  // Any part in another year names the years: «2026», or «2025–2026» across New Year.
  const year = yearsOf(week, today.slice(0, 4));
  return { days, year, label: year ? `${days} ${year}` : days };
}

export const titleOfTask = (data: AppData, id: string) =>
  data.tasks.find((t) => t.id === id)?.title ?? "una tarea";

export const titleOf = (data: AppData, b: PlanBlock) =>
  data.tasks.find((t) => t.id === b.taskId)?.title ?? "Bloque";

export const colorOf = (data: AppData, b: PlanBlock) =>
  data.activities.find((a) => a.id === b.activityId)?.color ?? "#888";

/** The critical summary kept among the app's notices while the button is on. */
export function criticalSummary(
  critical: boolean,
  data: AppData,
  now: number,
  status: { taskId: string; minDeficit: number }[],
): string {
  if (!critical) return "";
  const short = status.filter((s) => s.minDeficit > 0);
  if (short.length > 0)
    return `No llegás: faltan ${short.map((s) => `${hours(s.minDeficit)} de ${titleOfTask(data, s.taskId)}`).join(", ")}`;
  return data.plan.some((b) => b.level === "critical" && b.end > now) ? "" : "Semana tranquila ✓";
}
