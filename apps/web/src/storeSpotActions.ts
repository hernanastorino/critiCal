import { normalize } from "./calendars.js";
import { addDays, localParts } from "./engine.js";
import { ADDRESS_MAX, isBlank, NAME_MAX, stripInvisible } from "./limits.js";
import { type AppData, type AppEvent, newId, type Place, type Spot } from "./model.js";
import {
  aliasRoom,
  asAlias,
  eventSpotKey,
  eventText,
  failedSpot,
  home,
  keepableEvents,
  spotKey,
  wholeMinutes,
} from "./places.js";
import { refresh } from "./refresh.js";
import type { ActionOf } from "./storeAnswers.js";
import { mealSpan } from "./storeRecords.js";
import { historyHasSpot, undoPlan } from "./storeUndo.js";

export function onSpots(data: AppData, action: ActionOf<"spots">): AppData {
  const now = action.now;

  let spots = data.spots ?? [];
  for (const r of action.results) {
    const key = spotKey(r.text);
    // What the user typed stays.
    if (spots.some((s) => s.key === key && s.manual)) continue;
    // New, or not answered before (or not found before): the Bandeja asks about it.
    const before = spots.find((s) => s.key === key);
    const fresh = !before || before.fresh === true || before.failed === true;
    const spot: Spot =
      r.minutes === null
        ? failedSpot(key, r)
        : {
            key,
            text: r.text,
            minutes: wholeMinutes(r.minutes),
            ...(fresh ? { fresh: true } : {}),
          };
    spots = [...spots.filter((s) => s.key !== key), spot];
  }
  return refresh({ ...data, spots }, now);
}

export function onSpotMinutes(data: AppData, action: ActionOf<"spotMinutes">): AppData {
  const now = action.now;

  // Whole minutes within a day, like every other travel time.
  if (!Number.isFinite(action.minutes) || action.minutes < 0 || !action.text.trim()) return data;
  const key = spotKey(action.text);
  const minutes = Math.min(1440, Math.round(action.minutes));
  const spot = { key, text: action.text, minutes, manual: true };
  return refresh(
    { ...data, spots: [...(data.spots ?? []).filter((s) => s.key !== key), spot] },
    now,
  );
}

export function onSaveSpot(data: AppData, action: ActionOf<"saveSpot">): AppData {
  const now = action.now;

  const spot = (data.spots ?? []).find((s) => s.key === action.key);
  const at = home(data);
  const name = stripInvisible(action.name).slice(0, NAME_MAX);
  if (!spot || isBlank(name)) return data;
  // What the event says may be longer than a backup takes for an alias.
  const place: Place = {
    id: newId(),
    name,
    aliases: [asAlias(spot.text)],
    address: spot.text.slice(0, ADDRESS_MAX),
  };
  const travelTimes = [...(data.travelTimes ?? [])];
  if (at && spot.minutes !== undefined) {
    const manual = !!spot.manual;
    travelTimes.push(
      { from: at.id, to: place.id, minutes: spot.minutes, manual },
      { from: place.id, to: at.id, minutes: spot.minutes, manual },
    );
  }
  return refresh(
    {
      ...data,
      places: [...(data.places ?? []), place],
      travelTimes,
      spots: (data.spots ?? []).filter((s) => s.key !== action.key),
    },
    now,
  );
}

export function onMoveEvent(data: AppData, action: ActionOf<"moveEvent">): AppData {
  const now = action.now;

  const event = data.events.find((e) => e.id === action.eventId);
  if (!event || action.start <= now) return data;
  const move = { eventId: event.id, from: event.start, start: action.start, end: action.end };
  return refresh(
    {
      ...data,
      movedEvents: [...(data.movedEvents ?? []).filter((m) => m.eventId !== event.id), move],
    },
    now,
  );
}

export function onUnmoveEvent(data: AppData, action: ActionOf<"unmoveEvent">): AppData {
  const now = action.now;
  return refresh(
    {
      ...data,
      movedEvents: data.movedEvents?.filter((m) => m.eventId !== action.eventId),
    },
    now,
  );
}

export function onUndoPlan(data: AppData, action: ActionOf<"undoPlan">): AppData {
  const now = action.now;
  return undoPlan(data, action.only, now);
}

export function onMealChoice(data: AppData, action: ActionOf<"mealChoice">): AppData {
  const now = action.now;
  const choices = data.mealChoices ?? [];
  const at = choices.findIndex((c) => c.date === action.date && c.kind === action.kind);
  const choice = mealChoiceOf(action);
  // Past days' choices are of no use any more.
  const today = localParts(data.settings.timezone, now).date;
  const mealChoices = at < 0 ? [...choices, ...choice] : choices.toSpliced(at, 1, ...choice);
  return refresh(
    { ...data, mealChoices: mealChoices.filter((c) => c.date >= addDays(today, -1)) },
    now,
  );
}

const mealStart = (start: number | undefined): number | undefined =>
  start !== undefined && Number.isFinite(start)
    ? Math.max(0, Math.min(1439 + 1440, Math.round(start)))
    : undefined;

/** The choice the action asks to keep for that meal, as a list: none when it says nothing. */
function mealChoiceOf(action: ActionOf<"mealChoice">) {
  const start = mealStart(action.start);
  const during = mealSpan(action.during);
  if (!action.skip && start === undefined && !during) return [];
  return [
    {
      date: action.date,
      kind: action.kind,
      ...(action.asked ? { asked: true } : {}),
      // Skipped or eaten during an event, its moved time is kept: when it comes
      // back, it is there.
      ...(action.skip ? { skip: true } : {}),
      ...(during && !action.skip ? { during } : {}),
      ...(start !== undefined ? { start } : {}),
    },
  ];
}

export function onDropSpotAddress(data: AppData, action: ActionOf<"dropSpotAddress">): AppData {
  const now = action.now;

  const spot = (data.spots ?? []).find((s) => s.key === action.key);
  if (spot?.minutes === undefined) return data;
  const eventTravel = { ...data.eventTravel };
  // Minutes an event already kept for this same address stay as they are; ones
  // kept for an address it no longer has give way to these.
  for (const id of keepableEvents(data, spot.key))
    if (eventTravel[id]?.key !== spot.key)
      eventTravel[id] = { minutes: spot.minutes, key: spot.key };
  // Its text must not outlive it in the undo history either.
  const planHistory = data.planHistory?.filter((v) => !historyHasSpot(v, spot.key));
  return refresh(
    {
      ...data,
      eventTravel,
      spots: (data.spots ?? []).filter((s) => s.key !== spot.key),
      ...(planHistory && { planHistory }),
    },
    now,
  );
}

export function onEventTravelMinutes(
  data: AppData,
  action: ActionOf<"eventTravelMinutes">,
): AppData {
  const now = action.now;

  const eventTravel = { ...data.eventTravel };
  const event = data.events.find((e) => e.id === action.eventId);
  if (action.minutes === null) Reflect.deleteProperty(eventTravel, action.eventId);
  else if (!event || !Number.isFinite(action.minutes) || action.minutes < 0) return data;
  else
    eventTravel[action.eventId] = {
      minutes: Math.min(1440, Math.round(action.minutes)),
      key: eventTravel[action.eventId]?.key ?? eventSpotKey(event),
    };
  return refresh({ ...data, eventTravel }, now);
}

export function onTripMode(data: AppData, action: ActionOf<"tripMode">): AppData {
  const now = action.now;

  const tripModes = { ...data.tripModes };
  if (action.mode === null) Reflect.deleteProperty(tripModes, action.eventId);
  else if (!data.events.some((e) => e.id === action.eventId)) return data;
  else tripModes[action.eventId] = action.mode;
  return refresh(
    { ...data, tripModes: Object.keys(tripModes).length ? tripModes : undefined },
    now,
  );
}

export function onTripMinutes(data: AppData, action: ActionOf<"tripMinutes">): AppData {
  const now = action.now;
  const tripMinutes = { ...data.tripMinutes };
  const event = data.events.find((e) => e.id === action.eventId);
  if (action.minutes === null) Reflect.deleteProperty(tripMinutes, action.eventId);
  else {
    const next = event && tripAnswer(action, action.minutes, event, tripMinutes[action.eventId]);
    if (!next) return data;
    tripMinutes[action.eventId] = next;
  }
  return refresh(
    { ...data, tripMinutes: Object.keys(tripMinutes).length ? tripMinutes : undefined },
    now,
  );
}

/** What a bus answer leaves kept for the event, or nothing when it changes nothing. */
function tripAnswer(
  action: ActionOf<"tripMinutes">,
  answer: number,
  event: AppEvent,
  was: NonNullable<AppData["tripMinutes"]>[string] | undefined,
) {
  if (!Number.isFinite(answer) || answer < 0) return undefined;
  // An answer for a start the event no longer has is stale.
  if (action.start !== undefined && action.start !== event.start) return undefined;
  const minutes = Math.min(1440, Math.round(answer));
  const fresh = was?.start === event.start ? was : undefined;
  // The way home answered first: the way there is taken to be as long until it answers.
  const next =
    action.way === "back"
      ? { minutes: fresh?.minutes ?? minutes, start: event.start, back: minutes }
      : { ...fresh, minutes, start: event.start };
  return JSON.stringify(was) === JSON.stringify(next) ? undefined : next;
}

export function onRestoreSpot(data: AppData, action: ActionOf<"restoreSpot">): AppData {
  const now = action.now;
  const eventTravel = travelRestored(data, action);
  const newer = (data.spots ?? []).some((s) => s.key === action.spot.key);
  // What «Olvidar» marked as «sin traslado» counts again.
  const skippedAs = normalize(action.spot.text);
  const noTravel = data.noTravel?.includes(skippedAs)
    ? data.noTravel.filter((t) => t !== skippedAs)
    : data.noTravel;
  return refresh(
    {
      ...data,
      eventTravel,
      noTravel,
      spots: newer ? data.spots : [...(data.spots ?? []), action.spot],
    },
    now,
  );
}

function travelRestored(data: AppData, action: ActionOf<"restoreSpot">) {
  const eventTravel = { ...data.eventTravel };
  for (const [id, before] of Object.entries(action.before)) {
    const current = eventTravel[id];
    // What the deletion set goes back to what was there; what «Olvidar» removed
    // comes back; a later change of that event's minutes stays.
    const set = current?.key === action.spot.key && current.minutes === action.spot.minutes;
    if (set && before) eventTravel[id] = before;
    else if (set) Reflect.deleteProperty(eventTravel, id);
    else if (!current && before) eventTravel[id] = before;
  }
  return eventTravel;
}

export function onForgetSpot(data: AppData, action: ActionOf<"forgetSpot">): AppData {
  const now = action.now;

  // Forgetting an address also forgets the minutes events kept from it. The calendar
  // keeps sending it, so it is remembered as «sin traslado»: otherwise it would be
  // timed again and come back (until «Volver a contar» in Lugares).
  const event = data.events.find((e) => eventSpotKey(e) === action.key);
  const text =
    (data.spots ?? []).find((s) => s.key === action.key)?.text ??
    (event ? eventText(event) : undefined);
  const eventTravel = Object.fromEntries(
    Object.entries(data.eventTravel ?? {}).filter(([, t]) => t.key !== action.key),
  );
  const skip = text ? normalize(text) : "";
  const noTravel = skip ? [...new Set([...(data.noTravel ?? []), skip])] : data.noTravel;
  return refresh(
    {
      ...data,
      eventTravel,
      noTravel,
      spots: (data.spots ?? []).filter((s) => s.key !== action.key),
    },
    now,
  );
}

export function onKeepSpot(data: AppData, action: ActionOf<"keepSpot">): AppData {
  const now = action.now;

  const spots = data.spots ?? [];
  if (!spots.some((s) => s.key === action.key && s.fresh)) return data;
  return refresh(
    {
      ...data,
      spots: spots.map((s) => {
        if (s.key !== action.key) return s;
        return { ...s, fresh: undefined };
      }),
    },
    now,
  );
}

export function onCountTravel(data: AppData, action: ActionOf<"countTravel">): AppData {
  const now = action.now;

  const key = normalize(action.text);
  if (!(data.noTravel ?? []).includes(key)) return data;
  const noTravel = (data.noTravel ?? []).filter((t) => t !== key);
  return refresh({ ...data, noTravel: noTravel.length ? noTravel : undefined }, now);
}

export function onLocate(data: AppData, action: ActionOf<"locate">): AppData {
  const now = action.now;

  // Answered: a failed lookup for this text is no longer needed.
  data = { ...data, spots: (data.spots ?? []).filter((s) => s.key !== spotKey(action.text)) };
  if (!action.placeId) {
    const noTravel = [...new Set([...(data.noTravel ?? []), normalize(action.text)])];
    return refresh({ ...data, noTravel }, now);
  }
  const alias = asAlias(action.text);
  const places = (data.places ?? []).map((p) =>
    p.id === action.placeId && !p.aliases.includes(alias) && aliasRoom(p, alias)
      ? { ...p, aliases: [...p.aliases, alias] }
      : p,
  );
  return refresh({ ...data, places }, now);
}

export function onReview(data: AppData, action: ActionOf<"review">): AppData {
  const now = action.now;

  const tasks = data.tasks.map((t) =>
    t.id === action.taskId
      ? { ...t, needsReview: false, status: action.keep ? t.status : ("dropped" as const) }
      : t,
  );
  return refresh({ ...data, tasks }, now);
}
