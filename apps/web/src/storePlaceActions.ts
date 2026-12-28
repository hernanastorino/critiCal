import { normalize } from "./calendars.js";
import type { Activity } from "./engine.js";
import { SESSIONS_PER_WEEK_MAX, stripInvisible } from "./limits.js";
import { type AppData, type AppTask, freeColor, newId, type Place } from "./model.js";
import { home } from "./places.js";
import { refresh } from "./refresh.js";
import { apply } from "./store.js";
import type { ActionOf } from "./storeAnswers.js";
import { dropEmptyNoSubject, keepOldName, materia, reassign, withAlias } from "./storeEditing.js";
import { undoPlan } from "./storeUndo.js";
import { aliasFrom, fitRoutine, sameName, studyOf, studyTitle, validRoutine } from "./subjects.js";

export {
  onCountTravel,
  onDropSpotAddress,
  onEventTravelMinutes,
  onForgetSpot,
  onKeepSpot,
  onLocate,
  onMealChoice,
  onMoveEvent,
  onRestoreSpot,
  onReview,
  onSaveSpot,
  onSpotMinutes,
  onSpots,
  onTripMinutes,
  onTripMode,
  onUndoPlan,
  onUnmoveEvent,
} from "./storeSpotActions.js";

export function onSavePlace(data: AppData, action: ActionOf<"savePlace">): AppData {
  const now = action.now;
  const old = (data.places ?? []).find((p) => p.id === action.place.id);
  const travelTimes = travelAfter(data, old, action.place);
  const places = placesAfter(data.places ?? [], old, action.place);
  // Spots are timed from home: a new home (or address) makes the computed ones stale.
  const spots = movesHome(data, old, action.place)
    ? (data.spots ?? []).filter((s) => s.manual)
    : data.spots;
  return refresh({ ...data, places, travelTimes, spots }, now);
}

const newAddress = (old: Place | undefined, place: Place): boolean =>
  (old?.address ?? "") !== (place.address ?? "");

// A new address makes its computed times stale; manual ones are the user's.
function travelAfter(data: AppData, old: Place | undefined, place: Place) {
  if (!old || !newAddress(old, place)) return data.travelTimes;
  return (data.travelTimes ?? []).filter((t) => t.manual || (t.from !== old.id && t.to !== old.id));
}

function placesAfter(all: Place[], old: Place | undefined, place: Place): Place[] {
  const saved = old ? keepOldName(all, old, place) : place;
  const places = old ? all.map((p) => (p.id === saved.id ? saved : p)) : [...all, saved];
  // Only one home.
  if (!place.isHome) return places;
  return places.map((p) => (p.id !== place.id && p.isHome ? { ...p, isHome: undefined } : p));
}

function movesHome(data: AppData, old: Place | undefined, place: Place): boolean {
  const was = home(data);
  // Or the home stops being one.
  if (!place.isHome) return was?.id === place.id;
  return was?.id !== place.id || newAddress(old, place);
}

export function onDeletePlace(data: AppData, action: ActionOf<"deletePlace">): AppData {
  const now = action.now;

  const places = (data.places ?? []).filter((p) => p.id !== action.placeId);
  const travelTimes = (data.travelTimes ?? []).filter(
    (t) => t.from !== action.placeId && t.to !== action.placeId,
  );
  // Without that home, minutes computed from it mean nothing; typed ones stay.
  const spots =
    home(data)?.id === action.placeId ? (data.spots ?? []).filter((s) => s.manual) : data.spots;
  // A past meal there stays, without the place (the database does the same with its row).
  const mealRuns = data.mealRuns?.map((r) =>
    r.placeId === action.placeId ? { ...r, placeId: undefined } : r,
  );
  return refresh({ ...data, places, travelTimes, spots, ...(mealRuns && { mealRuns }) }, now);
}

export function onRestorePlace(data: AppData, action: ActionOf<"restorePlace">): AppData {
  const back = undoPlan(data, action.only, action.now);
  if (back !== data) return back;
  const { place, now: at } = action;
  return action.times
    .filter((t) => t.manual)
    .reduce(
      (d, t) =>
        apply(d, { type: "travelTime", from: t.from, to: t.to, minutes: t.minutes, now: at }),
      apply(data, { type: "savePlace", place, now: at }),
    );
}

export function onTravelTime(data: AppData, action: ActionOf<"travelTime">): AppData {
  const now = action.now;

  const others = (data.travelTimes ?? []).filter(
    (t) => !(t.from === action.from && t.to === action.to),
  );
  const minutes = Math.min(1440, Math.max(0, Math.round(action.minutes)));
  if (!Number.isFinite(minutes)) return data;
  const time = { from: action.from, to: action.to, minutes, manual: true };
  // Where it was in the list, so an edited row stays where it is.
  const at = (data.travelTimes ?? []).findIndex(
    (t) => t.from === action.from && t.to === action.to,
  );
  return refresh(
    { ...data, travelTimes: at < 0 ? [...others, time] : others.toSpliced(at, 0, time) },
    now,
  );
}

export function onForgetTravelTime(data: AppData, action: ActionOf<"forgetTravelTime">): AppData {
  const now = action.now;
  return refresh(
    {
      ...data,
      travelTimes: (data.travelTimes ?? []).filter(
        (t) => !(t.from === action.from && t.to === action.to),
      ),
    },
    now,
  );
}

export function onClassTitle(data: AppData, action: ActionOf<"classTitle">): AppData {
  const now = action.now;

  const key = normalize(action.title);
  if (action.as === "event")
    return refresh({ ...data, notSubjects: [...new Set([...(data.notSubjects ?? []), key])] }, now);
  return refresh({ ...data, activities: [...data.activities, materia(data, action.title)] }, now);
}

export function onClassOf(data: AppData, action: ActionOf<"classOf">): AppData {
  const now = action.now;
  return refresh(withAlias(data, action.activityId, normalize(action.title)), now);
}

export function onSortActivity(data: AppData, action: ActionOf<"sortActivity">): AppData {
  const now = action.now;
  return refresh(
    {
      ...data,
      activities: data.activities.map((a) =>
        a.id === action.activityId
          ? { ...a, kind: action.as, academic: action.as === "materia" }
          : a,
      ),
      // A routine's habit has smaller limits than a materia's weekly study.
      tasks:
        action.as === "rutina"
          ? data.tasks.map((t) => (t.activityId === action.activityId ? fitRoutine(t) : t))
          : data.tasks,
    },
    now,
  );
}

export function onMergeActivity(data: AppData, action: ActionOf<"mergeActivity">): AppData {
  const now = action.now;

  const from = data.activities.find((a) => a.id === action.activityId);
  if (!from || !data.activities.some((a) => a.id === action.into) || from.id === action.into)
    return data;
  const move = <T extends { activityId: string }>(x: T): T =>
    x.activityId === from.id ? { ...x, activityId: action.into } : x;
  const merged = withAlias(data, action.into, aliasFrom(from.name));
  const target = merged.activities.find((a) => a.id === action.into) as Activity;
  // One weekly study per materia: the target's wins; the other one ends here (its
  // history stays) along with its pins ahead.
  const ending =
    studyOf(merged, target) && studyOf(merged, from) ? studyOf(merged, from)?.id : undefined;
  return refresh(
    {
      ...merged,
      activities: merged.activities.filter((a) => a.id !== from.id),
      tasks: merged.tasks.map((t) => {
        const moved = move(t);
        return t.id === ending
          ? { ...moved, study: undefined, status: "dropped" as const, endedAt: now }
          : moved;
      }),
      plan: merged.plan.map(move),
      pins: merged.pins?.filter((p) => p.taskId !== ending || p.start <= now).map(move),
    },
    now,
  );
}

export function onAssignSubject(data: AppData, action: ActionOf<"assignSubject">): AppData {
  const now = action.now;

  const task = data.tasks.find((t) => t.id === action.taskId);
  if (!task || !data.activities.some((a) => a.id === action.activityId)) return data;
  const learned = withAlias(data, action.activityId, aliasFrom(task.title));
  return refresh(dropEmptyNoSubject(reassign(learned, task.id, action.activityId)), now);
}

export function onNewSubject(data: AppData, action: ActionOf<"newSubject">): AppData {
  const now = action.now;

  const name = stripInvisible(action.name);
  if (!name) return data;
  const created = materia(data, name);
  const added = { ...data, activities: [...data.activities, created] };
  const task = action.taskId ? data.tasks.find((t) => t.id === action.taskId) : undefined;
  return refresh(task ? dropEmptyNoSubject(reassign(added, task.id, created.id)) : added, now);
}

export function onWeeklyStudy(data: AppData, action: ActionOf<"weeklyStudy">): AppData {
  const now = action.now;

  const subject = data.activities.find((a) => a.id === action.activityId);
  // At most a full week of study.
  if (!subject || !Number.isFinite(action.minutes) || action.minutes > 7 * 1440) return data;
  const study = studyOf(data, subject);
  if (action.minutes <= 0)
    return study
      ? refresh(
          {
            ...data,
            tasks: data.tasks.map((t) =>
              t.id === study.id ? { ...t, status: "dropped" as const, endedAt: now } : t,
            ),
            // Its blocks pinned ahead go too; the past ones are history.
            pins: data.pins?.filter((p) => p.taskId !== study.id || p.start <= now),
          },
          now,
        )
      : data;
  // One-hour sessions, like the rest of the weekly silos.
  const habit: AppTask = {
    ...(study ?? {
      id: newId(),
      activityId: subject.id,
      title: studyTitle(subject),
      kind: "habit" as const,
      estimateMinutes: 0,
      priority: 2,
      status: "active" as const,
      units: [],
      sessionMinutes: 60,
      study: true,
    }),
    // The exact total: the plan reserves it and the silo shows it (SPEC §18.17).
    estimateMinutes: Math.round(action.minutes),
    minMinutes: Math.round(action.minutes),
    sessionsPerWeek: Math.min(
      SESSIONS_PER_WEEK_MAX,
      Math.ceil(action.minutes / (study?.sessionMinutes ?? 60)),
    ),
  };
  const tasks = study
    ? data.tasks.map((t) => (t.id === study.id ? habit : t))
    : [...data.tasks, habit];
  return refresh({ ...data, tasks }, now);
}

export function onSaveRoutine(data: AppData, action: ActionOf<"saveRoutine">): AppData {
  const now = action.now;

  const name = stripInvisible(action.name);
  if (!name || !validRoutine(action.sessionsPerWeek, action.sessionMinutes)) return data;
  // A second tap on «Agregar» does not add the same routine twice.
  if (data.activities.some((a) => sameName(a.name, name))) return data;
  const times = Math.round(action.sessionsPerWeek);
  const minutes = Math.round(action.sessionMinutes);
  const routine: Activity = {
    id: newId(),
    name,
    color: freeColor(data.activities, action.color),
    academic: false,
    kind: "rutina",
    maxSessionMinutes: Math.max(minutes, 30),
    minBlockMinutes: Math.min(minutes, 60),
    ...(action.validHours && { validHours: action.validHours }),
  };
  const habit: AppTask = {
    id: newId(),
    activityId: routine.id,
    title: name,
    kind: "habit",
    estimateMinutes: 0,
    minMinutes: times * minutes,
    sessionsPerWeek: times,
    sessionMinutes: minutes,
    createdAt: action.now,
    priority: 2,
    status: "active",
    units: [],
  };
  return refresh(
    { ...data, activities: [...data.activities, routine], tasks: [...data.tasks, habit] },
    now,
  );
}
