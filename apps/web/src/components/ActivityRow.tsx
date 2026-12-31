import { useEffect, useRef, useState } from "react";
import { useDraft } from "../drafts.js";
import type { Activity } from "../engine.js";
import { minutesToHhmm, parseClock, parseHoursText } from "../format.js";
import { useFreshSave } from "../freshSave.js";
import { isBlank, NAME_MAX, stripInvisible } from "../limits.js";
import { nextColor, PALETTE } from "../model.js";
import { useStore } from "../store.js";
import { sameName, studyOf, subjectsOf } from "../subjects.js";
import {
  clampMinutes,
  Field,
  focusFirstInvalid,
  isFigure,
  isWhole,
  Problem,
  ProblemSlot,
  toHours,
  Unsaved,
} from "./fields.js";
import { StartAfterField } from "./StartAfterField.js";
import { useToast } from "./Toast.js";
import { Actions, TextField } from "./ui/field.js";

/** What the materia form holds, as typed. */
interface ActivityForm {
  name: string;
  academic: boolean;
  from: string;
  to: string;
}

/** Why minutes typed in the form are not valid (a figure within the range), or null. */
function minutesProblem(v: string, lo: number, hi: number, what: string): string | null {
  // «60,5» is not rounded to 61 behind the back: whole minutes only.
  if (isFigure(v) && !isWhole(v)) return `${what}: solo números enteros, de ${lo} a ${hi} min.`;
  const n = isWhole(v) ? Number(v) : Number.NaN;
  return n >= lo && n <= hi ? null : `${what} va de ${lo} a ${hi} min.`;
}

/** What is wrong with each number of the materia form (nothing is fixed behind the back). */
function numberProblems(form: { max: string; min: string }) {
  return {
    max: minutesProblem(form.max, 30, 480, "La sesión máxima"),
    min: minutesProblem(form.min, 30, 480, "El bloque mínimo"),
  };
}

/** The materia as saved from its form (colour and «puedo empezar» are set by the caller). */
function savedActivity(
  activity: Activity,
  form: ActivityForm,
  maxSession: number,
  minBlock: number,
): Activity {
  return {
    ...activity,
    name: stripInvisible(form.name) || activity.name,
    academic: form.academic,
    maxSessionMinutes: maxSession,
    minBlockMinutes: minBlock,
    preferred:
      form.from.trim() && form.to.trim()
        ? { start: parseClock(form.from) ?? 0, end: windowEnd(form.from, form.to) ?? 0 }
        : undefined,
  };
}

/**
 * The form as it reads after saving: what was really stored (20 and 25 minutes become
 * 30 and 30).
 */
function savedForm<F extends ActivityForm>(form: F, maxSession: number, minBlock: number): F {
  return {
    ...form,
    // «24:00» is stored as midnight and shown as a time field can hold it.
    to:
      form.from.trim() && form.to.trim()
        ? minutesToHhmm(windowEnd(form.from, form.to) ?? 0)
        : form.to,
    max: String(maxSession),
    min: String(minBlock),
  };
}

/**
 * Where the window ends, in minutes: «hasta» may be midnight, written «24:00» or «00:00»
 * after a start (the model keeps 1440 for it), and is otherwise read like any time.
 */
function windowEnd(from: string, to: string): number | null {
  if (["24", "24:0", "24:00"].includes(to.trim())) return 1440;
  const end = parseClock(to);
  const start = parseClock(from);
  return end === 0 && start !== null && start > 0 ? 1440 : end;
}

/**
 * The «Prefiero desde / hasta» window is two real times (read like everywhere: «7» is
 * 07:00), the first before the second, and both or none. `from` and `to` say which field
 * the error is about.
 */
function windowError(
  from: string,
  to: string,
): { message: string; from: boolean; to: boolean } | null {
  const [hasFrom, hasTo] = [from.trim() !== "", to.trim() !== ""];
  const badFrom = hasFrom && parseClock(from) === null;
  const badTo = hasTo && windowEnd(from, to) === null;
  if (badFrom || badTo) return { message: "Hora inválida.", from: badFrom, to: badTo };
  // One field alone would be dropped on saving without a word.
  if (hasFrom !== hasTo) {
    return hasFrom
      ? { message: "Poné también hasta qué hora.", from: false, to: true }
      : { message: "Poné también desde qué hora.", from: true, to: false };
  }
  const [a, b] = [parseClock(from), windowEnd(from, to)];
  return a !== null && b !== null && a >= b
    ? { message: "«Prefiero desde» tiene que ser antes de «hasta».", from: true, to: true }
    : null;
}

/** A name that says something, and that no other materia or rutina has. */
function nameError(name: string, repeated: boolean): string | null {
  if (isBlank(name)) return "Poné un nombre.";
  return repeated ? "Ya hay una materia o rutina con ese nombre." : null;
}

/** The weekly hours as typed, and whether they can be saved. */
function weeklyCheck(weekly: string, studies: boolean) {
  const hours = parseHoursText(weekly);
  const blank = weekly.trim() === "";
  // Blank means none; at most a whole week.
  const hoursOk = !studies || blank || (hours >= 0 && hours <= 168);
  // Something above zero that rounds to no minute would be dropped without a word.
  const hoursTiny = hoursOk && studies && !blank && hours > 0 && hours * 60 < 1;
  return { hours, hoursOk, hoursTiny };
}

/** The two session lengths of the form, and what is wrong with them. */
function sessionCheck(form: { max: string; min: string }, activity: Activity) {
  const maxSession = clampMinutes(form.max, 30, 480) ?? activity.maxSessionMinutes;
  const minBlock = clampMinutes(form.min, 30, 480) ?? activity.minBlockMinutes;
  // A minimum block longer than a session could never be planned, nor a window that ends
  // before it starts. Each message sits right under the fields it is about.
  const numbers = numberProblems(form);
  const blockProblem =
    !numbers.max && !numbers.min && minBlock > maxSession
      ? "El bloque mínimo no puede ser más largo que la sesión máxima."
      : null;
  return { maxSession, minBlock, numbers, blockProblem };
}

function weeklyProblem(hoursOk: boolean, hoursTiny: boolean) {
  if (!hoursOk) return "Poné horas de 0 a 168 (3, 3,5, 3h15 o 3:15).";
  return hoursTiny
    ? "Menos de 1 minuto a la semana no se planea: poné 0 para no estudiar o al menos 0,02 h."
    : null;
}

type RowForm = ActivityForm & { color: string; max: string; min: string };
type Start = Activity["startAfter"] | null;

interface RowFields {
  activity: Activity;
  id: string;
  form: RowForm;
  setForm: (f: RowForm) => void;
  taken: Set<string>;
  nameProblem: string | null;
  numbers: ReturnType<typeof numberProblems>;
  blockProblem: string | null;
  windowProblem: ReturnType<typeof windowError>;
  studies: boolean;
  weekly: string;
  setWeekly: (v: string) => void;
  hoursOk: boolean;
  hoursTiny: boolean;
  startAfter: Start | undefined;
  setStartAfter: (v: Start | undefined) => void;
  tz: string;
  now: number;
  dirty: boolean;
  invalid: boolean;
  busy: boolean;
  named: string;
  onSave: (row: Element | null) => void;
  onDelete: () => void;
  onPast?: () => void;
}

function colorChips({ form, setForm, taken }: RowFields) {
  return (
    <fieldset className="swatches" aria-label="Color">
      {PALETTE.map((c) => {
        const used = taken.has(c.toLowerCase());
        const on = form.color === c;
        return (
          <button
            key={c}
            type="button"
            aria-pressed={on}
            // Another subject's colour would be silently reassigned on save.
            disabled={used}
            aria-label={`Color ${c}${used ? " (ya usado)" : ""}`}
            className={`swatch big${on ? " on" : ""}${used ? " taken" : ""}`}
            style={{ background: c }}
            onClick={() => {
              setForm({ ...form, color: c });
            }}
          />
        );
      })}
    </fieldset>
  );
}

/** Sessions and preferred hours, each pair with its messages under it. */
function sessionFields(v: RowFields) {
  const { id: key, form, setForm, numbers, blockProblem, windowProblem } = v;
  return (
    <>
      <div className="grid2">
        <Field
          label="Sesión máxima"
          unit="min"
          invalid={!!(numbers.max || blockProblem)}
          errorId={numbers.max ? `${key}-max-error` : `${key}-block-error`}
          value={form.max}
          onChange={(e) => {
            setForm({ ...form, max: e.target.value });
          }}
        />
        <Field
          label="Bloque mínimo"
          unit="min"
          invalid={!!(numbers.min || blockProblem)}
          errorId={numbers.min ? `${key}-min-error` : `${key}-block-error`}
          value={form.min}
          onChange={(e) => {
            setForm({ ...form, min: e.target.value });
          }}
        />
        <Field
          label="Prefiero desde"
          type="time"
          invalid={!!windowProblem?.from}
          errorId={`${key}-window-error`}
          value={form.from}
          onChange={(e) => {
            setForm({ ...form, from: e.target.value });
          }}
        />
        <Field
          label="hasta"
          type="time"
          invalid={!!windowProblem?.to}
          errorId={`${key}-window-error`}
          value={form.to}
          onChange={(e) => {
            setForm({ ...form, to: e.target.value });
          }}
        />
      </div>
      <ProblemSlot>
        <Problem id={`${key}-max-error`} text={numbers.max} />
        <Problem id={`${key}-min-error`} text={numbers.min} />
        <Problem id={`${key}-block-error`} text={blockProblem} />
        <Problem id={`${key}-window-error`} text={windowProblem?.message ?? null} />
      </ProblemSlot>
    </>
  );
}

function studyField(v: RowFields) {
  return (
    <>
      {v.studies && (
        <Field
          label="Estudio semanal"
          unit="h"
          hours
          help="Aparte de parciales y entregas."
          invalid={!v.hoursOk || v.hoursTiny}
          errorId={`${v.id}-hours-error`}
          value={v.weekly}
          onChange={(e) => {
            v.setWeekly(e.target.value);
          }}
        />
      )}
      <Problem id={`${v.id}-hours-error`} text={weeklyProblem(v.hoursOk, v.hoursTiny)} />
    </>
  );
}

function rowButtons(v: RowFields) {
  return (
    <Actions>
      <button
        type="button"
        className="btn primary"
        aria-disabled={v.invalid ? true : undefined}
        aria-busy={v.busy || undefined}
        onClick={(e) => {
          v.onSave(e.currentTarget.closest(".activity-row"));
        }}
      >
        {v.busy ? "Guardando…" : `Guardar${v.named}`}
      </button>
      <button type="button" className="btn danger" onClick={v.onDelete}>
        Eliminar{v.named}
      </button>
      {v.onPast && (
        <button type="button" className="btn" onClick={v.onPast}>
          Ya no la curso
        </button>
      )}
    </Actions>
  );
}

/** What an open row holds. */
function activityFields(v: RowFields) {
  const { activity, id: key, form, setForm, nameProblem } = v;
  return (
    <div>
      <TextField
        label="Nombre"
        name="Nombre de la materia"
        maxLength={NAME_MAX}
        value={form.name}
        invalid={!!nameProblem}
        errorId={`${key}-name-error`}
        onChange={(e) => {
          setForm({ ...form, name: e.target.value });
        }}
      />
      <ProblemSlot>
        <Problem id={`${key}-name-error`} text={nameProblem} />
      </ProblemSlot>
      {colorChips(v)}
      {sessionFields(v)}
      {studyField(v)}
      {activity.kind !== "rutina" && (
        <>
          <StartAfterField
            label="Sus entregas y parciales, puedo empezarlos"
            value={v.startAfter}
            onChange={v.setStartAfter}
            tz={v.tz}
            now={v.now}
          />
          <p className="meta">Vale para todas sus tareas, salvo las que digan otra cosa.</p>
        </>
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={form.academic}
          onChange={(e) => {
            setForm({ ...form, academic: e.target.checked });
          }}
        />
        Es estudio (respeta «nada de estudio desde»)
      </label>
      <Unsaved show={v.dirty} />
      {rowButtons(v)}
    </div>
  );
}

function rowForm(activity: Activity) {
  const { preferred } = activity;
  return {
    name: activity.name,
    color: activity.color,
    academic: activity.academic,
    max: String(activity.maxSessionMinutes),
    min: String(activity.minBlockMinutes),
    from: preferred ? minutesToHhmm(preferred.start) : "",
    to: preferred ? minutesToHhmm(preferred.end) : "",
  };
}

/** What is being typed in a row, kept as drafts, and whether the row is open. */
function useRowDrafts(activity: Activity, open0: boolean | undefined) {
  const { data } = useStore();
  const key = `activity:${activity.id}`;
  const [startAfter, setStartAfter, startSaved, startDirty] = useDraft<
    Activity["startAfter"] | null
  >(`${key}:start`, () => activity.startAfter);
  const [form, setForm, formSaved, formDirty] = useDraft(key, () => rowForm(activity));
  // A materia's weekly study is its weekly silo, if it has one.
  const study = studyOf(data, activity);
  const studyHours = study ? toHours(study.minMinutes) : "";
  const [weekly, setWeekly, weeklySaved, weeklyDirty] = useDraft(`${key}:weekly`, () => studyHours);
  const dirty = formDirty || weeklyDirty || startDirty;
  // A draft waiting there opens the row on it.
  const [open, setOpen] = useState(dirty || !!open0);
  return {
    key,
    startAfter,
    setStartAfter,
    startSaved,
    form,
    setForm,
    formSaved,
    studyHours,
    weekly,
    setWeekly,
    weeklySaved,
    dirty,
    open,
    setOpen,
  };
}

/** Everything wrong, or not, with what a row holds. */
function checkRow(
  data: ReturnType<typeof useStore>["data"],
  activity: Activity,
  form: RowForm,
  weekly: string,
  startAfter: Start | undefined,
) {
  const others = data.activities.filter((a) => a.id !== activity.id);
  const taken = new Set(others.map((a) => a.color.toLowerCase()));
  const studies = subjectsOf(data).some((a) => a.id === activity.id);
  const { hours, hoursOk, hoursTiny } = weeklyCheck(weekly, studies);
  // Two «Nadar» would be told apart by nothing (adding one is refused the same way).
  const repeated = others.some((a) => sameName(a.name, form.name));
  const { maxSession, minBlock, numbers, blockProblem } = sessionCheck(form, activity);
  const windowProblem = windowError(form.from, form.to);
  const nameProblem = nameError(form.name, repeated);
  const numberProblem = numbers.max ?? numbers.min;
  const problem = nameProblem ?? numberProblem ?? blockProblem ?? windowProblem?.message;
  const invalid = !hoursOk || hoursTiny || !!problem || startAfter === null;
  return {
    taken,
    studies,
    hours,
    hoursOk,
    hoursTiny,
    maxSession,
    minBlock,
    numbers,
    blockProblem,
    windowProblem,
    nameProblem,
    invalid,
  };
}

export function ActivityRow({
  activity,
  open0,
  onRemove,
  onPast,
}: {
  activity: Activity;
  open0?: boolean;
  onRemove: () => void;
  /** «Ya no la curso»: to «Anteriores» by hand (materias only). */
  onPast?: () => void;
}) {
  const { data, now, dispatch } = useStore();
  const toast = useToast();
  const drafts = useRowDrafts(activity, open0);
  const { key, startAfter, setStartAfter, startSaved, form, setForm, formSaved } = drafts;
  const { studyHours, weekly, setWeekly, weeklySaved, dirty, open, setOpen } = drafts;
  const check = checkRow(data, activity, form, weekly, startAfter);
  const { taken, studies, hours, maxSession, minBlock, invalid } = check;
  // Brought back from a draft: saving first reads the database again (SPEC §18.21).
  const restored = useRef(dirty).current;
  const toSave = (): Activity => ({
    ...savedActivity(activity, form, maxSession, minBlock),
    // Another form may have taken this colour meanwhile.
    color: taken.has(form.color.toLowerCase())
      ? nextColor(data.activities.filter((a) => a.id !== activity.id))
      : form.color,
    startAfter: activity.kind === "rutina" ? undefined : (startAfter ?? undefined),
  });
  // Saved before: it is read again first, and one another tab deleted is not written back.
  const existed = useRef(data.activities.some((a) => a.id === activity.id)).current;
  const goneText =
    activity.kind === "rutina" ? "Esta rutina ya no existe." : "Esta materia ya no existe.";
  // Waiting for the fresh read: if the row disappears in the meantime (deleted elsewhere), it says so.
  const waitingRead = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only at the unmount
  useEffect(
    () => () => {
      if (waitingRead.current) toast.show(goneText);
    },
    [],
  );
  const submit = (parent: Element | null) => {
    waitingRead.current = false;
    if (existed && !data.activities.some((a) => a.id === activity.id)) {
      toast.show(goneText);
      setOpen(false);
      return;
    }
    // The last test repeats part of `invalid` so the type of `startAfter` is narrowed.
    if (invalid || startAfter === null) {
      focusFirstInvalid(parent);
      return;
    }
    dispatch({ type: "saveActivity", activity: toSave() });
    if (studies && weekly !== studyHours)
      dispatch({
        type: "weeklyStudy",
        activityId: activity.id,
        minutes: Math.round(hours * 60),
      });
    // Reopened, it shows what was saved.
    startSaved(startAfter ?? undefined);
    weeklySaved(weekly);
    formSaved(savedForm(form, maxSession, minBlock));
    setOpen(false);
  };
  const saveRead = useFreshSave(restored, submit, existed);
  const saveFresh = (parent: Element | null) => {
    waitingRead.current = true;
    saveRead(parent);
  };
  const saved = activity.name;
  // A long name would wrap the button onto two lines.
  const named = saved.length > 24 ? "" : ` ${saved}`;
  return (
    <div className="activity-row">
      <button
        type="button"
        className="activity-head"
        data-activity-head={activity.id}
        onClick={() => {
          setOpen(!open);
        }}
        aria-expanded={open}
      >
        <span className="swatch" style={{ background: activity.color }} />
        {activity.name}
        {activity.kind && <span className="meta flush nowrap"> · {activity.kind}</span>}
        <span className="meta flush activity-chevron" aria-hidden="true">
          {open ? "▲" : "▼"}
        </span>
      </button>
      {open &&
        activityFields({
          ...check,
          activity,
          id: key,
          form,
          setForm,
          weekly,
          setWeekly,
          startAfter,
          setStartAfter,
          tz: data.settings.timezone,
          now,
          dirty,
          busy: saveRead.busy,
          named,
          onSave: saveFresh,
          onDelete: () => {
            // What was being typed for it goes too.
            startSaved(activity.startAfter);
            weeklySaved(studyHours);
            onRemove();
          },
          onPast,
        })}
    </div>
  );
}
