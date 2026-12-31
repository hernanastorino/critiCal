import { useEffect, useId, useMemo, useRef, useState } from "react";
import { isBlank } from "../limits.js";
import { type AppTask, newId } from "../model.js";
import { useStore } from "../store.js";
import { focusFirstInvalid } from "./fields.js";
import { useModal } from "./modal.js";
import { useToast } from "./Toast.js";
import {
  habitChecks,
  hoursChecks,
  nameChecks,
  overloadOf,
  routineHoursCheck,
  startWarningFor,
  type Trial,
} from "./taskEditorChecks.js";
import {
  AFTER_DUE,
  activityChoices,
  type EditorForm,
  fromLocalInput,
  initialForm,
  keptForm,
  offeredActivities,
} from "./taskEditorModel.js";
import {
  useBasicFields,
  useDateChecks,
  useEditorClose,
  useHoursFields,
  useParts,
} from "./useTaskEditorFields.js";
import { useUndoable } from "./useUndoable.js";

export interface TaskEditorProps {
  task?: AppTask;
  /** Which screen opened it: where a reload brings it back. */
  origin?: "silos" | "inbox" | "preferences";
  onClose: () => void;
  /** Called only when the user saves (not when closing without changes). */
  onSaved?: (task: AppTask) => void;
}

/** What the form holds now, as a draft keeps it. */
function formNow(
  basic: ReturnType<typeof useBasicFields>,
  parts: ReturnType<typeof useParts>,
  hours: ReturnType<typeof useHoursFields>,
  startAfter: AppTask["startAfter"] | null,
): EditorForm {
  return {
    title: basic.title,
    picked: basic.picked,
    newActivity: basic.newActivity,
    kind: basic.kind,
    deadline: basic.deadline,
    estimate: hours.estimate,
    minimum: hours.minimum,
    sessions: basic.sessions,
    sessionMin: basic.sessionMin,
    priority: basic.priority,
    units: parts.units,
    isExam: basic.isExam,
    dayBefore: basic.dayBefore,
    unitTitle: parts.unitTitle,
    startAfter: startAfter === null ? "typing" : (startAfter ?? null),
    hoursForm: basic.hoursForm,
  };
}

function useStartWarning(t: Trial) {
  const {
    kind,
    startAfter,
    deadline,
    estimateIn,
    minimumIn,
    task,
    activityId,
    title,
    priority,
    units,
    data,
    now,
    tz,
  } = t;
  return useMemo(
    () =>
      startWarningFor({
        kind,
        startAfter,
        deadline,
        estimateIn,
        minimumIn,
        task,
        activityId,
        title,
        priority,
        units,
        data,
        now,
        tz,
      }),
    [
      kind,
      startAfter,
      deadline,
      estimateIn,
      minimumIn,
      task,
      activityId,
      title,
      priority,
      units,
      data,
      now,
      tz,
    ],
  );
}

/** The form's values as the person left them, or as the task has them. */
function useFormValues({ task, origin = "silos" }: TaskEditorProps) {
  const { data, now } = useStore();
  const { offered, firstActivity } = offeredActivities(data, now, task);
  // What the form is when untouched, and what it was left as (a draft of this same task).
  const base = useRef<EditorForm>(initialForm(data, now, task, firstActivity)).current;
  const kept = useRef<EditorForm | null>(keptForm(origin, task)).current;
  const start = { ...base, ...kept };
  const basic = useBasicFields(start);
  const choice = activityChoices(data, offered, task, basic.kind, basic.picked);
  const parts = useParts(start);
  const dates = useDateChecks(kept, task);
  const { kind, isExam } = basic;
  const hours = useHoursFields({
    data,
    task,
    base,
    kept,
    units: parts.units,
    kind,
    isExam,
    activityId: choice.activityId,
  });
  return { base, origin, ...basic, ...choice, ...parts, ...dates, ...hours, basic, parts, hours };
}

/** What is wrong with what the form holds. */
function checksOf(v: ReturnType<typeof useFormValues>, data: Trial["data"], task?: AppTask) {
  const { kind, activityId, sessionMin } = v;
  const hours = hoursChecks({
    kind,
    units: v.units,
    partsMinutes: v.partsMinutes,
    estimateIn: v.estimateIn,
    minimumIn: v.minimumIn,
    quiet: !v.hoursEdited && !v.tried,
  });
  const { habit, rounding } = habitChecks({
    data,
    kind,
    activityId,
    sessions: v.sessions,
    sessionMin,
  });
  const routine = routineHoursCheck({
    data,
    task,
    kind,
    activityId,
    hoursForm: v.hoursForm,
    sessionMin,
    minutesProblem: habit.minutes,
  });
  const names = nameChecks({
    data,
    kind,
    activityId,
    title: v.title,
    newActivity: v.newActivity,
  });
  return {
    ...hours,
    habit,
    rounding,
    ...routine,
    ...names,
    titleMissing: isBlank(v.title),
  };
}

/** How many fields say something is wrong. */
function shownProblems(
  v: ReturnType<typeof useFormValues>,
  c: ReturnType<typeof checksOf>,
  startWarning: string | null,
) {
  const { tried } = v;
  return [
    tried && c.titleMissing,
    c.titleLong,
    tried && c.activityMissing,
    c.newNameLong,
    v.activityId === "new" && tried && (c.nameMissing || c.routineClash),
    !!v.deadlineError,
    !!c.estimateShown,
    !!c.minimumShown,
    !!v.unitError,
    !!c.partsError,
    !!c.habit.times,
    !!c.habit.minutes,
    c.hoursRead.problems.length > 0,
    v.kind === "deliverable" && v.startAfter === null,
    startWarning === AFTER_DUE,
  ].filter(Boolean).length;
}

/** When the delivery is due as typed, and whether that is over already. */
function dueOf(kind: AppTask["kind"], tz: string, deadline: string, now: number) {
  const dueNow = kind === "deliverable" ? fromLocalInput(tz, deadline) : Number.NaN;
  return { dueNow, deadlinePast: Number.isFinite(dueNow) && dueNow <= now };
}

/** Everything the task editor's sheet shows and does, but saving. */
export function useTaskEditor(props: TaskEditorProps) {
  const { task, onClose, onSaved } = props;
  const { data, now, dispatch } = useStore();
  const examId = useId();
  const toast = useToast();
  const answer = useUndoable();
  const tz = data.settings.timezone;
  const v = useFormValues(props);
  // A new habit is a routine: the form is Ajustes > Rutinas', saved by the same code.
  const newRoutine = !task && v.kind === "habit";
  const materiaStart = data.activities.find((a) => a.id === v.activityId)?.startAfter;
  /** Bumped by a refused save: once the errors are drawn, the focus goes to the first one. */
  const [focusTick, setFocusTick] = useState(0);

  const sheet = useRef<HTMLDivElement>(null);
  // Ids made once per form: a second tap on «Guardar» before the sheet is gone saves
  // the same task over itself instead of adding another one.
  const freshIds = useRef({ task: newId(), activity: newId() });
  const routineDirty = newRoutine && v.routineDraft[3];
  const close = useEditorClose({
    form: formNow(v.basic, v.parts, v.hours, v.startAfter),
    base: v.base,
    origin: v.origin,
    task,
    data,
    routineDirty,
    onClose,
    say: toast.show,
  });
  const justOpened = useModal(sheet, close.askClose);
  useEffect(() => {
    if (focusTick) focusFirstInvalid(sheet.current);
  }, [focusTick]);

  const startWarning = useStartWarning({
    kind: v.kind,
    startAfter: v.startAfter,
    deadline: v.deadline,
    estimateIn: v.estimateIn,
    minimumIn: v.minimumIn,
    task,
    activityId: v.activityId,
    title: v.title,
    priority: v.priority,
    units: v.units,
    data,
    now,
    tz,
  });

  const checks = checksOf(v, data, task);
  // §18.7: the start must be before the deadline; a number not valid yet is not «Ya».
  const startBlocked =
    v.kind === "deliverable" && (v.startAfter === null || startWarning === AFTER_DUE);
  const shown = shownProblems(v, checks, startWarning);
  return {
    ...v,
    ...checks,
    ...close,
    ...dueOf(v.kind, tz, v.deadline, now),
    task,
    data,
    now,
    tz,
    dispatch,
    showToast: toast.show,
    answer,
    examId,
    onSaved,
    newRoutine,
    routineDirty,
    materiaStart,
    setFocusTick,
    sheet,
    freshIds,
    justOpened,
    startWarning,
    startBlocked,
    overload: overloadOf(v.units, { ...v, tz, data, now }),
    shown,
    // One error is announced by its own text; several, by one summary (not one alert each).
    alertRole: shown === 1 ? ("alert" as const) : undefined,
  };
}

export type TaskEditorState = ReturnType<typeof useTaskEditor>;
