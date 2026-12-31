import { useMemo } from "react";
import { visibleEvents } from "../calendars.js";
import { addDays, MINUTE, zonedInstant } from "../engine.js";
import type { AppData } from "../model.js";
import { mealTimes, sleptBlockIds, travelIntervals } from "../planning.js";
import { planItems } from "./weekModel.js";
import type { Item, MealBubble } from "./weekShared.js";

type Meal = MealBubble["meal"];

/**
 * Visible span: earliest wake to latest bedtime of the week, wide enough for a meal that
 * was kept where it was (the past is not worked out again: a breakfast at 01:30 stays
 * visible after the week goes back to waking at 07:30).
 */
function visibleSpan(data: AppData, tz: string, meals: Meal[]) {
  const mealMinutes = meals.map((m) => ({
    start: (m.at.start - zonedInstant(tz, m.date, 0)) / MINUTE,
    end: (m.at.end - zonedInstant(tz, m.date, 0)) / MINUTE,
  }));
  const startMin = Math.floor(
    Math.min(...data.settings.week.map((d) => d.wake), ...mealMinutes.map((m) => m.start)),
  );
  const endMin = Math.ceil(
    Math.max(
      ...data.settings.week.map((d) => (d.bed <= d.wake ? d.bed + 1440 : d.bed)),
      ...mealMinutes.map((m) => m.end),
    ),
  );
  return { startMin, endMin };
}

const weekMeals = (data: AppData, now: number, tz: string, firstDay: string) =>
  mealTimes(data, now, zonedInstant(tz, firstDay, 0), zonedInstant(tz, addDays(firstDay, 7), 0));

/** Meals skipped for a day («Hoy no»), shown faint where they would be, to bring back. */
function skippedMeals(data: AppData, now: number, tz: string, firstDay: string): Meal[] {
  const skips = (data.mealChoices ?? []).filter((c) => c.skip);
  if (skips.length === 0) return [];
  return weekMeals(
    {
      ...data,
      // As if not skipped: where it would be, at the time it had been moved to.
      mealChoices: (data.mealChoices ?? []).flatMap((c) =>
        !c.skip ? [c] : c.start !== undefined ? [{ ...c, skip: undefined }] : [],
      ),
    },
    now,
    tz,
    firstDay,
  ).filter(
    (m): m is Meal => m.at !== null && skips.some((c) => c.date === m.date && c.kind === m.kind),
  );
}

/** What the week that starts on `firstDay` draws: meals, trips, events and the plan. */
export function useWeekItems(
  data: AppData,
  now: number,
  tz: string,
  firstDay: string,
  editing: boolean,
) {
  // Meals of the week shown, placed around fixed events and pins as the planner does.
  const meals = useMemo(
    () => weekMeals(data, now, tz, firstDay).filter((m): m is Meal => m.at !== null),
    [data, now, tz, firstDay],
  );
  const { startMin, endMin } = visibleSpan(data, tz, meals);

  // The time kept for trips to and from events at a saved place, drawn where it is reserved.
  const trips = useMemo(() => travelIntervals(data), [data]);

  const sleptIds = useMemo(() => sleptBlockIds(data), [data]);
  const items = useMemo(() => {
    const all: Item[] = [
      ...visibleEvents(data)
        .filter((e) => !e.allDay)
        .map((e) => ({ kind: "event" as const, id: e.id, start: e.start, end: e.end, event: e })),
      ...planItems(data.plan, editing, now, sleptBlockIds(data)),
    ];
    return all;
  }, [data, editing, now]);

  const skipped = useMemo(() => skippedMeals(data, now, tz, firstDay), [data, now, tz, firstDay]);

  return { meals, startMin, endMin, trips, sleptIds, items, skipped };
}
