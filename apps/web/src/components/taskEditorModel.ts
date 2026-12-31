import { readSheetDraft } from "../drafts.js";
import { type Activity, addDays, localParts, zonedInstant } from "../engine.js";
import { isHhmm, minutesToHhmm } from "../format.js";
import { learnedHours } from "../learnedDefaults.js";
import { isRealDate } from "../limits.js";
import type { AppData, AppTask, Unit } from "../model.js";
import { editedMinimum } from "../need.js";
import { openSheet } from "../repartir.js";
import { formOfHours, type HoursForm } from "../routineHours.js";
import { pastSubjectIds } from "../subjectTerm.js";
import { hoursField, typedHours } from "../taskForm.js";

const toLocalInput = (tz: string, t: number) => {
  const p = localParts(tz, t);
  return `${p.date}T${minutesToHhmm(p.minuteOfDay)}`;
};

/** The date and time of a field that is not a real one (2026-02-30, 24:00): never reinterpreted. */
export const unrealLocalInput = (v: string) => {
  if (!v) return false;
  const [date, hhmm] = v.split("T");
  return !isRealDate(date) || !isHhmm(hhmm ?? "");
};

/** NaN for a cleared, malformed or impossible field. */
export const fromLocalInput = (tz: string, v: string) => {
  const [date, hhmm] = v.split("T");
  if (!date || !hhmm || unrealLocalInput(v)) return Number.NaN;
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return zonedInstant(tz, date, h * 60 + m);
};

/** A new delivery is due at the end of the day three days out (23:59, as the demos do). */
export function defaultDeadline(tz: string, now: number): number {
  return zonedInstant(tz, addDays(localParts(tz, now).date, 3), 23 * 60 + 59);
}

export const AFTER_DUE =
  "Tiene que ser antes de la entrega: con esa fecha el plan no le da tiempo.";

/** What the editor holds, as kept in a draft (nothing sensitive: titles, hours, dates). */
export interface EditorForm {
  title: string;
  picked: string;
  newActivity: string;
  kind: AppTask["kind"];
  deadline: string;
  estimate: string;
  minimum: string;
  sessions: string;
  sessionMin: string;
  priority: number;
  units: Unit[];
  isExam: boolean;
  dayBefore: boolean;
  unitTitle: string;
  /** `null` is «Ya», `"typing"` a number still being typed (not valid yet). */
  startAfter: AppTask["startAfter"] | "typing" | null;
  hoursForm: HoursForm;
}

/** A draft kept for an editor, and what it was opened from (so a reload reopens it). */
export interface EditorDraft {
  origin: string;
  /** The task being edited, `null` for a new one. */
  taskId: string | null;
  form: EditorForm;
}

/** The editor to bring back after a reload: the draft kept, when it is of this screen. */
export function editorDraft(origin: string): EditorDraft | null {
  const d = readSheetDraft<EditorDraft>("editor");
  return d && d.origin === origin ? d : null;
}

/** What was typed in the draft kept of this same task, if any. */
export function keptForm(origin: string, task: AppTask | undefined): EditorForm | null {
  const d = readSheetDraft<EditorDraft>("editor");
  return d && d.origin === origin && d.taskId === (task?.id ?? null) ? d.form : null;
}

/** The minimum the form shows: the one «Repartir tiempo» shows (never above its total). */
const shownMinimum = (task: AppTask): number =>
  task.units.length > 0 ? openSheet(task).min : editedMinimum(task);

/**
 * The materias and routines offered, and the materia a new task starts on: the only one
 * there is, else none is chosen yet. Materias in «Anteriores» are not offered (SPEC §18),
 * unless the task is already theirs.
 */
export function offeredActivities(data: AppData, now: number, task: AppTask | undefined) {
  const past = pastSubjectIds(data, now);
  const offered = data.activities.filter((a) => !past.has(a.id) || a.id === task?.activityId);
  const materias = offered.filter((a) => a.kind !== "rutina");
  const firstActivity = materias.length === 1 ? materias[0]?.id : undefined;
  return { offered, firstActivity };
}

/** What the materia field offers for this kind of task, and what it has chosen. */
export function activityChoices(
  data: AppData,
  offered: Activity[],
  task: AppTask | undefined,
  kind: AppTask["kind"],
  picked: string,
) {
  // A rutina stands on its own (SPEC §18, «Rutinas aparte»): its habit is never moved under a
  // materia, nor anything else under it (rutinas have no parciales or entregas). The rest
  // (entregas, a materia's weekly study) go to materias only.
  const ownRoutineId = data.activities.find(
    (a) => a.id === task?.activityId && a.kind === "rutina",
  )?.id;
  const routineHabit = !!ownRoutineId && kind === "habit";
  const choices = offered.filter((a) =>
    routineHabit ? a.id === ownRoutineId : a.kind !== "rutina" || a.id === task?.activityId,
  );
  const known = picked === "new" || choices.some((a) => a.id === picked);
  return { routineHabit, choices, activityId: known ? picked : fallbackChoice(choices) };
}

/** With several to pick from, none is chosen for the person: «» until they do. */
function fallbackChoice(choices: Activity[]) {
  if (choices.length === 1) return choices[0]?.id ?? "new";
  return choices.length === 0 ? "new" : "";
}

/** A new delivery starts from the hours of the earlier ones (SPEC §18.1). */
function startingHours(data: AppData, task: AppTask | undefined, activity: string | undefined) {
  const learned = task ? null : learnedHours(data.tasks, false, activity);
  return {
    estimate: hoursField(task?.estimateMinutes ?? learned?.estimateMinutes ?? 240),
    minimum: hoursField(task ? shownMinimum(task) : (learned?.minMinutes ?? 120)),
  };
}

/**
 * What the form is when untouched. Its keys go in the order the form holds them: the two are
 * compared as text to tell whether something changed.
 */
export function initialForm(
  data: AppData,
  now: number,
  task: AppTask | undefined,
  firstActivity: string | undefined,
): EditorForm {
  const tz = data.settings.timezone;
  const proposed = startingHours(data, task, firstActivity);
  return {
    title: task?.title ?? "",
    picked: task?.activityId ?? "",
    newActivity: "",
    kind: task?.kind ?? "deliverable",
    deadline: toLocalInput(tz, task?.deadline ?? defaultDeadline(tz, now)),
    estimate: proposed.estimate,
    minimum: proposed.minimum,
    ...habitDefaults(task),
    priority: task?.priority ?? 2,
    units: task?.units ?? [],
    isExam: !!task?.exam,
    dayBefore: !!task?.dayBeforeOnly,
    unitTitle: "",
    startAfter: task?.startAfter ?? null,
    hoursForm: formOfHours(data.activities.find((a) => a.id === task?.activityId)?.validHours),
  };
}

const habitDefaults = (task: AppTask | undefined) => ({
  sessions: String(task?.sessionsPerWeek ?? 3),
  sessionMin: String(task?.sessionMinutes ?? 60),
});

/** `undefined` is «Ya» and `null` a number still being typed. */
export function initialStartAfter(
  kept: EditorForm | null,
  task: AppTask | undefined,
): AppTask["startAfter"] | null {
  if (!kept) return task?.startAfter;
  return kept.startAfter === "typing" ? null : (kept.startAfter ?? undefined);
}

/**
 * The hours as the fields show them. With parts the total is their sum (SPEC §18.18): the
 * hours field shows it, never a second number. The minimum nobody typed is the suggested one,
 * held down by the total: 1 part of 1 h is a minimum of 1 h, not the 2 h of the earlier
 * deliveries.
 */
export function shownHours(
  units: Unit[],
  estimate: string,
  minimum: string,
  minimumTouched: boolean,
) {
  const partsMinutes = units.reduce((n, u) => n + u.estimateMinutes, 0);
  const estimateIn = units.length > 0 ? hoursField(partsMinutes) : estimate;
  const totalHours = typedHours(estimateIn);
  const held = !minimumTouched && Number.isFinite(totalHours) && typedHours(minimum) > totalHours;
  const minimumIn = held ? hoursField(Math.round(totalHours * 60)) : minimum;
  return { partsMinutes, estimateIn, minimumIn };
}
