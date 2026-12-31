import { useEffect, useRef, useState } from "react";
import { SHEET_PREFIX, writeSheetDraft } from "../drafts.js";
import { learnedHours } from "../learnedDefaults.js";
import { type AppTask, newId, type Unit } from "../model.js";
import type { HoursForm } from "../routineHours.js";
import type { useStore } from "../store.js";
import { hoursField, parseUnit } from "../taskForm.js";
import { useRoutineDraft } from "./RoutineForm.js";
import {
  type EditorDraft,
  type EditorForm,
  initialStartAfter,
  shownHours,
} from "./taskEditorModel.js";

/** The fields that do not depend on one another, starting from `start`. */
export function useBasicFields(start: EditorForm) {
  const [title, setTitle] = useState(start.title);
  const [picked, setActivityId] = useState(start.picked);
  const [newActivity, setNewActivity] = useState(start.newActivity);
  const [kind, setKind] = useState<AppTask["kind"]>(start.kind);
  const routineDraft = useRoutineDraft(`${SHEET_PREFIX}routine`);
  const [deadline, setDeadline] = useState(start.deadline);
  const [sessions, setSessions] = useState(start.sessions);
  const [sessionMin, setSessionMin] = useState(start.sessionMin);
  const [priority, setPriority] = useState(start.priority);
  const [isExam, setIsExam] = useState(start.isExam);
  const [dayBefore, setDayBefore] = useState(start.dayBefore);
  const [hoursForm, setHoursForm] = useState<HoursForm>(start.hoursForm);
  return {
    title,
    setTitle,
    picked,
    setActivityId,
    newActivity,
    setNewActivity,
    kind,
    setKind,
    routineDraft,
    deadline,
    setDeadline,
    sessions,
    setSessions,
    sessionMin,
    setSessionMin,
    priority,
    setPriority,
    isExam,
    setIsExam,
    dayBefore,
    setDayBefore,
    hoursForm,
    setHoursForm,
  };
}

/** The parts of a delivery, and the one being typed. */
export function useParts(start: EditorForm) {
  const [units, setUnits] = useState<Unit[]>(start.units);
  const [unitTitle, setUnitTitle] = useState(start.unitTitle);
  const [unitError, setUnitError] = useState<string | null>(null);
  const unitInput = useRef<HTMLInputElement>(null);
  const addUnit = () => {
    const parsed = parseUnit(unitTitle);
    if (!parsed) return;
    if ("error" in parsed) {
      setUnitError(parsed.error);
      // The tap left the focus on the button: it goes to the field that has the error.
      unitInput.current?.focus();
      return;
    }
    setUnits([...units, { id: newId(), title: parsed.title, estimateMinutes: parsed.minutes }]);
    setUnitTitle("");
    setUnitError(null);
  };
  return { units, setUnits, unitTitle, setUnitTitle, unitError, setUnitError, unitInput, addUnit };
}

/** What saving and typing left to say: tried, the date's problem and «no earlier than». */
export function useDateChecks(kept: EditorForm | null, task: AppTask | undefined) {
  /** Saving was tried: an empty name is said now (not before the first try). */
  const [tried, setTried] = useState(false);
  const [deadlineError, setDeadlineError] = useState<string | null>(null);
  /** The browser holds a date it cannot read (31/02, 24:00): its value is empty, but typed. */
  const [deadlineUnreal, setDeadlineUnreal] = useState(false);
  // `undefined` is «Ya» and `null` a number still being typed.
  const [startAfter, setStartAfter] = useState<AppTask["startAfter"] | null>(
    initialStartAfter(kept, task),
  );
  return {
    tried,
    setTried,
    deadlineError,
    setDeadlineError,
    deadlineUnreal,
    setDeadlineUnreal,
    startAfter,
    setStartAfter,
  };
}

/** The hours proposed for a new delivery from the earlier ones of its materia. */
function proposedHours(
  data: ReturnType<typeof useStore>["data"],
  task: AppTask | undefined,
  kind: AppTask["kind"],
  isExam: boolean,
  activityId: string,
) {
  if (task || kind !== "deliverable") return null;
  const materia = activityId === "new" || !activityId ? undefined : activityId;
  return learnedHours(data.tasks, isExam, materia);
}

/**
 * The total and the minimum hours. Hours the form proposes (from the earlier ones) follow the
 * materia and «Es un parcial» until they are typed.
 */
export function useHoursFields({
  data,
  task,
  base,
  kept,
  units,
  kind,
  isExam,
  activityId,
}: {
  data: ReturnType<typeof useStore>["data"];
  task: AppTask | undefined;
  base: EditorForm;
  kept: EditorForm | null;
  units: Unit[];
  kind: AppTask["kind"];
  isExam: boolean;
  activityId: string;
}) {
  const start = { ...base, ...kept };
  const [estimate, setEstimateTyped] = useState(start.estimate);
  const [minimum, setMinimumTyped] = useState(start.minimum);
  // The minimum is the person's once they type it (or it comes from a task or a draft that
  // had it changed); until then it follows the total down (never above it).
  const minimumTouched = useRef(!!task || (!!kept && kept.minimum !== base.minimum));
  // Once the user touches the hours (or a draft brings them back) they are theirs.
  const hoursTouched = useRef(!!task || !!kept);
  /** Hours typed in this session of the form: empty ones from a draft are not scolded before. */
  const [hoursEdited, setHoursEdited] = useState(false);
  const setEstimate = (v: string) => {
    hoursTouched.current = true;
    setHoursEdited(true);
    setEstimateTyped(v);
  };
  const setMinimum = (v: string) => {
    hoursTouched.current = true;
    minimumTouched.current = true;
    setHoursEdited(true);
    setMinimumTyped(v);
  };
  const learned = proposedHours(data, task, kind, isExam, activityId);
  // Hours the form proposes (from the earlier ones) and the user has not touched yet.
  const suggested = !!learned && !hoursTouched.current;
  const learnedKey = learned ? `${learned.estimateMinutes}/${learned.minMinutes}` : "fixed";
  // Changing the materia or «Es un parcial» re-proposes the hours, until they are typed.
  // With both hours erased there is nothing of theirs to keep: it proposes again.
  const hoursErased = useRef(false);
  hoursErased.current = !estimate.trim() && !minimum.trim();
  const proposeKey = `${learnedKey}|${isExam}|${activityId}`;
  const proposedBefore = useRef<string | null>(null);
  useEffect(() => {
    // Not when it opens (a draft with empty hours stays as it was), only on a change.
    const first = proposedBefore.current === null;
    proposedBefore.current = proposeKey;
    if (first || (hoursTouched.current && !hoursErased.current) || kind !== "deliverable") return;
    const [e, m] = learnedKey === "fixed" ? [240, 120] : learnedKey.split("/").map(Number);
    setEstimateTyped(hoursField(e as number));
    setMinimumTyped(hoursField(m as number));
  }, [learnedKey, kind, proposeKey]);
  return {
    estimate,
    minimum,
    setEstimate,
    setMinimum,
    hoursEdited,
    learned,
    suggested,
    ...shownHours(units, estimate, minimum, minimumTouched.current),
  };
}

/**
 * The draft of the sheet, and how it closes: the draft follows what is typed (a reload brings
 * it back) and goes when it is saved or discarded. Closing with something typed asks first;
 * with nothing changed it just closes.
 */
export function useEditorClose({
  form,
  base,
  origin,
  task,
  data,
  routineDirty,
  onClose,
  say: show,
}: {
  form: EditorForm;
  base: EditorForm;
  origin: string;
  task: AppTask | undefined;
  data: ReturnType<typeof useStore>["data"];
  /** A new routine typed in the sheet asks too (its draft is not the editor's form). */
  routineDirty: boolean;
  onClose: () => void;
  say: (message: string) => void;
}) {
  const [asking, setAsking] = useState(false);
  const formKey = JSON.stringify(form);
  const dirty = formKey !== JSON.stringify(base);
  useEffect(() => {
    writeSheetDraft(
      "editor",
      dirty
        ? ({ origin, taskId: task?.id ?? null, form: JSON.parse(formKey) } satisfies EditorDraft)
        : null,
    );
  }, [formKey, dirty, origin, task?.id]);
  /** Closed for good: saved, archived or discarded. */
  const done = () => {
    writeSheetDraft("editor", null);
    onClose();
  };
  // The task was deleted meanwhile (from its detail, or with its materia): nothing is left to
  // edit, and saving must not bring it back.
  const live = task && data.tasks.find((t) => t.id === task.id);
  const gone = !!task && (!live || (live.kind === "habit" && live.status !== "active"));
  const closing = useRef(onClose);
  closing.current = onClose;
  const say = useRef(show);
  say.current = show;
  useEffect(() => {
    if (!gone) return;
    writeSheetDraft("editor", null);
    say.current("Esta tarea ya no existe.");
    closing.current();
  }, [gone]);
  // An edit reads the database first: another tab may have deleted the task (SPEC §18.25).
  const existed = useRef(!!task && !gone).current;
  const askClose = () => {
    dirty || routineDirty ? setAsking(true) : done();
  };
  return { asking, setAsking, askClose, done, gone, existed };
}
