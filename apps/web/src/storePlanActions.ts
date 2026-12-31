import { DEFAULTS, detectedRole, normalize } from "./calendars.js";
import { overlaps } from "./engine.js";
import { type AppData, type AppTask, type PlanVersion, pruneApplied } from "./model.js";
import { omit } from "./omit.js";
import { endOfWeek, isPinned, pinBlock } from "./planning.js";
import { refresh } from "./refresh.js";
import type { ActionOf } from "./storeAnswers.js";
import { removedWith, restoreSnapshot, same } from "./storeSnapshot.js";
import { activityBack, undoVersion, versionOfToday } from "./storeUndo.js";
import { keepRoutinesOf, sameName, studyOf, studyTitle } from "./subjects.js";
import { choose } from "./subjectTerm.js";

export function onPin(data: AppData, action: ActionOf<"pin">): AppData {
  const now = action.now;

  const block = data.plan.find((b) => b.id === action.blockId);
  if (!block || block.start <= now || action.start <= now) return data;
  const moved = pinBlock(block, action.start);
  // Already pinned there: nothing changes.
  if (data.pins?.some((p) => p.id === block.id) && moved.id === block.id) return data;
  // Other pins it lands on go back to the plan, which places them around it; one
  // already under way stays frozen.
  const covered = (data.pins ?? []).filter(
    (p) => p.id !== block.id && p.start > now && overlaps(p, moved),
  );
  const rest = (data.pins ?? []).filter((p) => p.id !== block.id && !covered.includes(p));
  // Two blocks of one task dropped on the same slot would share an id.
  if (rest.some((p) => p.id === moved.id)) return data;
  const gone = new Set([block.id, ...covered.map((p) => p.id)]);
  return refresh(
    { ...data, pins: [...rest, moved], plan: data.plan.filter((b) => !gone.has(b.id)) },
    now,
  );
}

export function onPinAll(data: AppData, action: ActionOf<"pinAll">): AppData {
  const now = action.now;

  // Only blocks still ahead and not pinned yet; each stays where the plan put it.
  const ahead = data.plan.filter(
    (b) => action.blockIds.includes(b.id) && b.start > now && !isPinned(b),
  );
  if (ahead.length === 0) return data;
  const moved = ahead.map((b) => pinBlock(b, b.start));
  const taken = new Set((data.pins ?? []).map((p) => p.id));
  if (moved.some((m) => taken.has(m.id))) return data;
  const gone = new Set(ahead.map((b) => b.id));
  return refresh(
    {
      ...data,
      pins: [...(data.pins ?? []), ...moved],
      plan: data.plan.filter((b) => !gone.has(b.id)),
    },
    now,
  );
}

export function onRecurrence(data: AppData, action: ActionOf<"recurrence">): AppData {
  const now = action.now;

  const id = action.taskId;
  if (action.change === "deleteAll") {
    // A routine's own activity goes with its silo, or it stays behind with no way to see it.
    const owner = data.tasks.find((t) => t.id === id)?.activityId;
    const orphan =
      owner !== undefined &&
      data.activities.some((a) => a.id === owner && a.kind === "rutina") &&
      !data.tasks.some((t) => t.id !== id && t.activityId === owner);
    return refresh(
      {
        ...data,
        activities: orphan ? data.activities.filter((a) => a.id !== owner) : data.activities,
        tasks: data.tasks.filter((t) => t.id !== id),
        checkIns: data.checkIns.filter((c) => c.taskId !== id),
        plan: data.plan.filter((b) => b.taskId !== id),
        pins: (data.pins ?? []).filter((b) => b.taskId !== id),
        // Nothing of it survives, not even in the undo history.
        applied: pruneApplied(data.applied, (t) => t === id),
      },
      now,
    );
  }
  const tz = data.settings.timezone;
  const change = (t: AppTask): AppTask => {
    switch (action.change) {
      case "skipWeek":
        return { ...t, skipUntil: endOfWeek(tz, now) };
      case "pause":
        return { ...t, paused: true };
      case "resume":
        return { ...t, paused: undefined, skipUntil: undefined };
      // endFromToday
      default:
        return { ...t, status: "dropped", endedAt: now, paused: undefined };
    }
  };
  const tasks = data.tasks.map((t) => (t.id === id ? change(t) : t));
  if (action.change === "endFromToday") {
    // Ended already: it keeps the moment it did.
    if (data.tasks.some((t) => t.id === id && t.status === "dropped" && t.endedAt)) return data;
    return refresh(
      {
        ...data,
        tasks,
        // A silo that stops repeating keeps no hand-placed future blocks…
        pins: (data.pins ?? []).filter((b) => b.taskId !== id || b.start <= now),
        // …and undoing an earlier decision must not bring it back.
        applied: pruneApplied(data.applied, (t) => t === id),
      },
      now,
    );
  }
  return refresh({ ...data, tasks }, now);
}

export function onUnpin(data: AppData, action: ActionOf<"unpin">): AppData {
  const now = action.now;

  const pins = (data.pins ?? []).filter((p) => p.id !== action.blockId);
  return refresh({ ...data, pins, plan: data.plan.filter((b) => b.id !== action.blockId) }, now);
}

export function onUnpinAll(data: AppData, action: ActionOf<"unpinAll">): AppData {
  const now = action.now;

  const gone = new Set(action.blockIds);
  const pins = (data.pins ?? []).filter((p) => !gone.has(p.id));
  return refresh({ ...data, pins, plan: data.plan.filter((b) => !gone.has(b.id)) }, now);
}

export function onReplanWeek(data: AppData, action: ActionOf<"replanWeek">): AppData {
  const now = action.now;

  // Start over from now: keep history and the block in progress, drop the rest.
  const plan = data.plan.filter((b) => b.start <= now);
  // Asked for a new plan: a turned-down plan B no longer holds today.
  return refresh({ ...data, plan, proposals: [], tentativeHoldUntil: undefined }, now);
}

export function onSettings(data: AppData, action: ActionOf<"settings">): AppData {
  const now = action.now;
  return refresh({ ...data, settings: action.settings }, now);
}

export function onPreferences(data: AppData, action: ActionOf<"preferences">): AppData {
  const now = action.now;

  const next = { ...data, preferences: action.preferences };
  // What was detected and not accepted yet takes the new hours of its kind.
  const tasks = data.tasks.map((t) => {
    const role = t.needsReview ? detectedRole(data, t) : undefined;
    if (!role) return t;
    const was = data.preferences?.importDefaults?.[role] ?? DEFAULTS[role];
    const d = action.preferences.importDefaults?.[role] ?? DEFAULTS[role];
    if (was.estimate === d.estimate && was.min === d.min) return t;
    return { ...t, estimateMinutes: d.estimate, minMinutes: d.min };
  });
  return refresh({ ...next, tasks }, now);
}

export function onKeepSplit(data: AppData, action: ActionOf<"keepSplit">): AppData {
  const left = data.routineSplits?.filter((s) => s.routine !== action.routine);
  if (!left || left.length === data.routineSplits?.length) return data;
  return { ...data, routineSplits: left.length > 0 ? left : undefined };
}

export function onSubjectShown(data: AppData, action: ActionOf<"subjectShown">): AppData {
  const now = action.now;
  if (!data.activities.some((a) => a.id === action.activityId)) return data;
  return refresh(choose(data, action.activityId, action.shown, now), now);
}

export function onSaveActivity(data: AppData, action: ActionOf<"saveActivity">): AppData {
  const now = action.now;

  const old = data.activities.find((a) => a.id === action.activity.id);
  // A second tap on «Agregar» (a new id, the same name) does not add it twice.
  if (!old && data.activities.some((a) => sameName(a.name, action.activity.name))) return data;
  const activities = old
    ? data.activities.map((a) => (a.id === action.activity.id ? action.activity : a))
    : [...data.activities, action.activity];
  // A renamed materia keeps its weekly study: the silo is found by its title.
  const renamed = !!old && old.name !== action.activity.name;
  const study = renamed && old ? studyOf(data, old) : undefined;
  const tasks = data.tasks.map((t) => {
    if (study && t.id === study.id) return { ...t, title: studyTitle(action.activity) };
    // A routine's silo carries its name: renaming the routine renames it.
    if (
      renamed &&
      old?.kind === "rutina" &&
      t.activityId === old.id &&
      t.kind === "habit" &&
      t.title === old.name
    )
      return { ...t, title: action.activity.name };
    return t;
  });
  return refresh({ ...data, activities, tasks }, now);
}

export function onDeleteActivity(data: AppData, action: ActionOf<"deleteActivity">): AppData {
  const now = action.now;

  // Its rutinas stay, each on its own (SPEC §18, «Rutinas aparte»): only the rest goes.
  const kept = keepRoutinesOf(data, action.activityId, data.owner);
  const removed = removedWith(kept, action.activityId);
  if (!removed) return data;
  const gone = new Set(removed.tasks.map((t) => t.id));
  return refresh(
    {
      ...kept,
      activities: kept.activities.filter((a) => a.id !== action.activityId),
      // The calendar must not bring it back: its events are not read as this subject.
      removedSubjects: [
        ...new Set([...(kept.removedSubjects ?? []), normalize(removed.activity.name)]),
      ],
      tasks: kept.tasks.filter((t) => !gone.has(t.id)),
      checkIns: kept.checkIns.filter((c) => !gone.has(c.taskId)),
      plan: kept.plan.filter((b) => !gone.has(b.taskId)),
      pins: (kept.pins ?? []).filter((b) => !gone.has(b.taskId)),
      // Nothing of it survives, not even in the undo history.
      applied: pruneApplied(kept.applied, (t) => gone.has(t)),
    },
    now,
  );
}

export function onRestoreState(data: AppData, action: ActionOf<"restoreState">): AppData {
  const now = action.now;

  // A settled state put back as it was, not planned again.
  const ids = new Set((action.before.tasks ?? []).map((t) => t.id));
  const back = restoreSnapshot(data, action.before, now);
  // Its place in the history of «Deshacer» is taken: it is back already.
  const taken = (v: PlanVersion) =>
    (v.gone && ids.has(v.gone.taskId)) || !!action.entries?.some((e) => e === v || same(e, v));
  const left = back.planHistory?.filter((v) => !taken(v));
  return left && left.length !== back.planHistory?.length
    ? { ...back, planHistory: left.length > 0 ? left : undefined }
    : back;
}

export function onForgetHistory(data: AppData): AppData {
  const rest = omit(data, "planHistory");
  return data.planHistory ? rest : data;
}

export function onRestoreActivity(data: AppData, action: ActionOf<"restoreActivity">): AppData {
  const now = action.now;

  const id = action.removed.activity.id;
  const v = versionOfToday(data, now, (x) => x.removed?.activity.id === id);
  if (v) return undoVersion(data, v, now);
  const back = activityBack(data, action.removed, now);
  return back === data ? data : refresh(back, now);
}
