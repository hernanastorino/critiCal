import { normalize } from "./calendars.js";
import type { Activity } from "./engine.js";
import { ALIASES_FIELD_MAX, ALIASES_MAX, stripInvisible } from "./limits.js";
import { type AppData, newId, nextColor, type Place } from "./model.js";
import { aliasRoom, aliasTaken, sameName as samePlaceName } from "./places.js";
import { isNoSubject } from "./subjects.js";

/** A new materia named `name`, with a free colour. */
export function materia(data: AppData, name: string): Activity {
  return {
    id: newId(),
    name: stripInvisible(name),
    color: nextColor(data.activities),
    academic: true,
    kind: "materia",
    maxSessionMinutes: 120,
    minBlockMinutes: 60,
  };
}

/** Teaches a materia another name it goes by (nothing if it already answers to it). */
/**
 * A renamed place keeps its old name as an alias, so the events that name it that way stay
 * linked (unless the alias is already there, another place has it, or the field is full).
 */
export function keepOldName(places: readonly Place[], old: Place, next: Place): Place {
  const name = old.name;
  const taken =
    next.aliases.some((a) => samePlaceName(a, name)) || !!aliasTaken(places, name, next.id);
  const aliases = [...next.aliases, name];
  if (samePlaceName(old.name, next.name) || taken || !aliasRoom(next, name)) return next;
  return { ...next, aliases };
}

export function withAlias(data: AppData, activityId: string, alias: string): AppData {
  const key = normalize(alias);
  return {
    ...data,
    activities: data.activities.map((a) =>
      a.id !== activityId || !key || normalize(a.name) === key || (a.aliases ?? []).includes(key)
        ? a
        : { ...a, aliases: withinLimits([...(a.aliases ?? []), key]) },
    ),
  };
}

/**
 * The names a materia learned, as many and as long as the database holds: past that the oldest
 * ones go (no screen lists them, so the person could not make room).
 */
function withinLimits(aliases: string[]): string[] {
  const from = aliases.findIndex((_, i) => {
    const kept = aliases.slice(i);
    return kept.length <= ALIASES_MAX && kept.join(",").length <= ALIASES_FIELD_MAX;
  });
  return from < 0 ? [] : aliases.slice(from);
}

/** Moves a task, and the blocks planned or pinned for it, to another activity. */
export function reassign(data: AppData, taskId: string, activityId: string): AppData {
  const move = <T extends { taskId: string; activityId: string }>(b: T): T =>
    b.taskId === taskId ? { ...b, activityId } : b;
  return {
    ...data,
    tasks: data.tasks.map((t) => (t.id === taskId ? { ...t, activityId } : t)),
    plan: data.plan.map(move),
    pins: data.pins?.map(move),
  };
}

/** "Sin materia" only exists while something waits in it. */
export function dropEmptyNoSubject(data: AppData): AppData {
  const waiting = data.activities.find(isNoSubject);
  if (!waiting || data.tasks.some((t) => t.activityId === waiting.id)) return data;
  return { ...data, activities: data.activities.filter((a) => a.id !== waiting.id) };
}
