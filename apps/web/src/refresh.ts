import { importFromCalendars, isTentative, visibleEvents } from "./calendars.js";
import { localParts, type PlanBlock, zonedInstant } from "./engine.js";
import type { AppData } from "./model.js";
import { newId, stableId, uniqueColors } from "./model.js";
import { keepPast } from "./pastGuard.js";
import { endOfDay, isPinned, refreshPlan, settledPlan, settleUnits } from "./planning.js";
import { splitRoutines } from "./subjects.js";

const withoutPastPins = (data: AppData, now: number): AppData =>
  data.pins?.some((p) => p.end <= now)
    ? { ...data, pins: data.pins.filter((p) => p.end > now) }
    : data;

// A move ends once the calendar shows the event elsewhere (or gone), or once both
// the new time and the original one are over (moved earlier, the original still
// counts until it passes).
const stillMoved = (raw: AppData, now: number) =>
  raw.movedEvents?.filter((m) =>
    raw.events.some(
      (e) => e.id === m.eventId && e.start === m.from && (m.end > now || e.end > now),
    ),
  );

/** Imports calendar tasks and re-plans from `now`; shared by the app and the server. */
export function refresh(raw: AppData, now: number): AppData {
  // Pins that already happened live on as plan history.
  // The parts first: what is done follows from the hand marks and the standing records.
  const input = settleUnits(withoutPastPins(raw, now));
  // Same ids for the same user on every device and on the server; never across users.
  const owner = raw.owner;
  const ids = owner ? (seed: string) => stableId(`${owner}:${seed}`) : newId;
  const movedEvents = stillMoved(raw, now);
  // A habit that hung from a materia is a rutina of its own (before the plan reads it).
  const imported = splitRoutines(
    importFromCalendars(
      movedEvents?.length === raw.movedEvents?.length ? input : { ...input, movedEvents },
      now,
      ids,
    ),
    owner,
  );
  const activities = uniqueColors(imported.activities);
  const data = activities === imported.activities ? imported : { ...imported, activities };
  const r = settledPlan(data, now);
  const kept = data.proposals.filter((p) => !p.id.startsWith("conflict@"));
  let proposals = r.proposal ? [...kept, r.proposal] : kept;
  const fallen = planB(data, now, proposals);
  proposals = fallen.proposals;
  const tentativeSeen =
    JSON.stringify(fallen.seen) === JSON.stringify(data.tentativeSeen ?? [])
      ? data.tentativeSeen
      : fallen.seen;
  // While a plan B waits, today keeps the blocks it had (and its pins): the freed time
  // is only used with an OK. Later days still update on their own.
  const todayEnd = endOfDay(data.settings.timezone, now);
  // Also after turning one down, until the day ends.
  const hold =
    proposals.some((p) => p.id.startsWith(TENTATIVE)) || (data.tentativeHoldUntil ?? 0) > now;
  const plan = hold ? heldPlan(r.plan, data.plan, now, todayEnd) : r.plan;
  // Nothing before now moves, here or on the server (SPEC §5, «El pasado no se recalcula»).
  return keepPast(raw, { ...data, plan, proposals, tentativeSeen }, now);
}

const TENTATIVE = "tentative@";

/**
 * A tentative event of today that is gone from the calendar frees its time, but today's
 * plan only changes with an OK: the plan B (the rest of the day planned again) waits as
 * a proposal. Later days are planned again on their own. Proposals already waiting get
 * a fresh plan B every time, so accepting one never brings back an old plan.
 */
function planB(data: AppData, now: number, proposals: AppData["proposals"]) {
  const seen = visibleEvents(data)
    // Only the ones that take time, like the planner counts them.
    .filter((e) => isTentative(e) && e.busy && !e.allDay && e.end > now)
    .map((e) => ({ id: e.id, title: e.title, start: e.start, end: e.end }));
  const tz = data.settings.timezone;
  const todayEnd = endOfDay(tz, now);
  const gone = (data.tentativeSeen ?? []).filter(
    (s) => s.end > now && s.start < todayEnd && !data.events.some((e) => e.id === s.id),
  );
  // A plan B is about its own day; unanswered, it expires with it.
  const todayStart = zonedInstant(tz, localParts(tz, now).date, 0);
  proposals = proposals.filter((p) => !p.id.startsWith(TENTATIVE) || p.createdAt >= todayStart);
  const waiting = proposals.some((p) => p.id.startsWith(TENTATIVE));
  if (gone.length === 0 && !waiting) return { proposals, seen };
  // Everything from now on, except the block in progress, planned again.
  const plan = refreshPlan({ ...data, plan: data.plan.filter((b) => b.start <= now) }, now).plan;
  return {
    seen,
    proposals: [
      ...proposals.map((p) => (p.id.startsWith(TENTATIVE) ? { ...p, plan } : p)),
      ...gone.map((s) => ({
        id: `${TENTATIVE}${s.id}`,
        message: `Se cayó «${s.title.replace(/\s*\?\s*$/, "")}» (era tentativo): ¿reacomodo el día con ese tiempo?`,
        plan,
        conflicts: [],
        createdAt: now,
      })),
    ],
  };
}

/** While a plan B waits, today only shows what it already had (and the pins). */
const heldPlan = (next: PlanBlock[], had: PlanBlock[], now: number, todayEnd: number) =>
  next.filter(
    (b) => b.end <= now || b.start >= todayEnd || isPinned(b) || had.some((o) => o.id === b.id),
  );
