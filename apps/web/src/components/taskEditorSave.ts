import type { Activity } from "../engine.js";
import { clipName, span } from "../format.js";
import { dateYearInRange, deadlineInRange, deadlineMaxYear, stripInvisible } from "../limits.js";
import { type AppTask, newId, nextColor, type Unit } from "../model.js";
import { siloCrowdedBy } from "../planning.js";
import { reducer } from "../store.js";
import { sameName } from "../subjects.js";
import { parseUnit } from "../taskForm.js";
import { fromHours } from "./fields.js";
import { overloadOf } from "./taskEditorChecks.js";
import { fromLocalInput, unrealLocalInput } from "./taskEditorModel.js";
import type { TaskEditorState } from "./useTaskEditor.js";

interface Parts {
  allUnits: Unit[];
  allMinutes: number;
  pendingError: string | null;
}

/** A part typed but not added is not lost: it is added now, or its error is said. */
function readParts({ unitTitle, units, setUnitError }: TaskEditorState): Parts {
  const pending = parseUnit(unitTitle);
  const pendingError = pending && "error" in pending ? pending.error : null;
  if (pendingError) setUnitError(pendingError);
  const extra: Unit | undefined =
    pending && !("error" in pending)
      ? { id: newId(), title: pending.title, estimateMinutes: pending.minutes }
      : undefined;
  const allUnits = extra ? [...units, extra] : units;
  const allMinutes = allUnits.reduce((n, u) => n + u.estimateMinutes, 0);
  return { allUnits, allMinutes, pendingError };
}

/** Whether the deadline is out of range (and says so in its field). */
function deadlineBad(editor: TaskEditorState, due: number | undefined) {
  const { deadline, deadlineUnreal, now, setDeadlineError } = editor;
  const bad = due !== undefined && !(dateYearInRange(deadline, now) && deadlineInRange(due, now));
  if (bad) {
    setDeadlineError(
      deadlineUnreal || unrealLocalInput(deadline)
        ? "Esa fecha no existe."
        : `Elegí una fecha entre el 1/1/2000 y el 31/12/${deadlineMaxYear(now)}.`,
    );
  }
  return bad;
}

/** The new materia typed in the form. */
function newMateria({ data, kind, newActivity }: TaskEditorState, id: string): Activity {
  return {
    id,
    name: stripInvisible(newActivity),
    color: nextColor(data.activities),
    academic: kind === "deliverable",
    ...(kind === "deliverable" ? { kind: "materia" as const } : {}),
    maxSessionMinutes: 120,
    minBlockMinutes: 60,
  };
}

/** The routine edited with its habit, with what the form changed of it. */
function renamedRoutine(
  { data, title, hoursRead }: TaskEditorState,
  ownRoutine: Activity,
): Activity {
  // The routine's name is the one of its silo: renaming one renames both, unless
  // another routine already has that name.
  const name = stripInvisible(title);
  const taken = data.activities.some((a) => a.id !== ownRoutine.id && sameName(a.name, name));
  return {
    ...ownRoutine,
    ...(name && !taken && { name }),
    validHours: hoursRead.hours,
  };
}

/** The materia the task goes to (a new one, or an existing one), and the routine it renames. */
function chooseActivity(editor: TaskEditorState) {
  const { data, activityId, newActivity, kind, ownRoutine, freshIds } = editor;
  let actId = activityId;
  let activity: Activity | undefined;
  // «cálculo ii» when «Cálculo II» exists: that materia is used, never lost to a duplicate.
  const sameNamed =
    actId === "new"
      ? data.activities.find((a) => a.kind !== "rutina" && sameName(a.name, newActivity))
      : undefined;
  if (sameNamed) {
    actId = sameNamed.id;
  } else if (actId === "new") {
    actId = freshIds.current.activity;
    activity = newMateria(editor, actId);
  }
  if (ownRoutine && kind === "habit") activity = renamedRoutine(editor, ownRoutine);
  return { actId, activity };
}

/** The minutes of a habit: a weekly study silo left untouched keeps its exact total. */
function habitTotal({ task, sessions, sessionMin }: TaskEditorState) {
  // (5h30 is 6 sessions of 1 h, but the silo is 5h30).
  const studyKept =
    task?.study &&
    task.estimateMinutes > 0 &&
    Number(sessions) === task.sessionsPerWeek &&
    Number(sessionMin) === task.sessionMinutes;
  return studyKept ? task.estimateMinutes : Number(sessions) * Number(sessionMin);
}

/** What only a habit has: its sessions and the minutes of the whole. */
function habitFields(editor: TaskEditorState) {
  const habitMinutes = habitTotal(editor);
  return {
    estimateMinutes: habitMinutes,
    minMinutes: habitMinutes,
    sessionsPerWeek: Number(editor.sessions),
    sessionMinutes: Number(editor.sessionMin),
    exam: undefined,
    startAfter: undefined,
    dayBeforeOnly: undefined,
  };
}

/** What only a deliverable has: its minutes (the sum of its parts, if any) and when it can start. */
function deliverableFields(
  { estimate, minimumIn, isExam, startAfter, dayBefore }: TaskEditorState,
  parts: Parts,
) {
  return {
    estimateMinutes: parts.allUnits.length > 0 ? parts.allMinutes : fromHours(estimate),
    minMinutes: fromHours(minimumIn),
    sessionsPerWeek: undefined,
    sessionMinutes: undefined,
    exam: isExam || undefined,
    startAfter: startAfter ?? undefined,
    dayBeforeOnly: (isExam && dayBefore) || undefined,
  };
}

/** The task as the form has it: new, or the edited one keeping what the form does not edit. */
function buildTask(
  editor: TaskEditorState,
  parts: Parts,
  due: number | undefined,
  actId: string,
): AppTask {
  const { task, title, kind, priority, freshIds } = editor;
  const own = kind === "habit" ? habitFields(editor) : deliverableFields(editor, parts);
  return {
    // Keeps fields the form does not edit (e.g. the calendar event it came from).
    ...task,
    id: task?.id ?? freshIds.current.task,
    activityId: actId,
    title: stripInvisible(title),
    kind,
    deadline: due,
    priority,
    status: task?.status ?? "active",
    units: parts.allUnits,
    ...own,
  };
}

/** What the plan would give `next` once saved: short because another delivery has the hours. */
function crowdedNote(
  { data, now }: TaskEditorState,
  next: AppTask,
  activity: Activity | undefined,
) {
  if (next.kind !== "deliverable") return null;
  const after = reducer(data, { type: "saveTask", task: next, activity, now });
  const c = siloCrowdedBy(after, now, next.id);
  if (!c) return null;
  return `«${clipName(next.title)}»: entran ${span(c.placed)} de ${span(c.of)}, porque «${clipName(c.by)}» ocupa esas horas.`;
}

/** What is worth saying about a task saved as asked. */
function savedNote(editor: TaskEditorState, next: AppTask, activity: Activity | undefined) {
  // A deadline already over gets no time in the plan.
  if (next.deadline !== undefined && next.deadline <= editor.now) {
    return `«${clipName(next.title)}» quedó con la fecha ya vencida: el plan no le reserva tiempo.`;
  }
  // Not over yet, but too close: said at saving, as the one already over is. Counted with
  // the parts as they are saved (one typed and not yet added is in).
  const short = overloadOf(next.units, editor);
  if (short) {
    return `«${clipName(next.title)}» pide ${span(short.asked)} y antes de esa hora solo quedan unos ${span(short.available)} libres.`;
  }
  // The hours are there, but another delivery has them: said, with its name.
  return crowdedNote(editor, next, activity);
}

/** Writes the task, says what is worth saying, and closes the sheet. */
function commit(editor: TaskEditorState, next: AppTask, activity: Activity | undefined) {
  editor.dispatch({ type: "saveTask", task: next, activity });
  const note = savedNote(editor, next, activity);
  if (note) editor.showToast(note);
  editor.onSaved?.(next);
  editor.done();
}

export function saveTask(editor: TaskEditorState) {
  if (editor.gone) return;
  editor.setTried(true);
  const parts = readParts(editor);
  const due =
    editor.kind === "deliverable" ? fromLocalInput(editor.tz, editor.deadline) : undefined;
  const rangeBad = deadlineBad(editor, due);
  // Every problem is drawn at once; the focus goes to the first one in the form.
  const blockers = [
    editor.startBlocked,
    editor.hoursBlocked,
    !!(editor.habit.times || editor.habit.minutes),
    editor.hoursRead.problems.length > 0,
    editor.titleMissing,
    editor.titleLong,
    editor.activityMissing,
    editor.newNameLong,
    editor.nameMissing,
    editor.routineClash,
    rangeBad,
    !!parts.pendingError,
  ];
  if (blockers.some(Boolean)) {
    editor.setFocusTick((n) => n + 1);
    return;
  }
  const { actId, activity } = chooseActivity(editor);
  commit(editor, buildTask(editor, parts, due, actId), activity);
}
