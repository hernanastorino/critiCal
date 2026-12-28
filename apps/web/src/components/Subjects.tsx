import { useEffect, useRef, useState } from "react";
import { dropDrafts, dropEditorDraftOf, useDraft } from "../drafts.js";
import type { Activity } from "../engine.js";
import { clipName, minutesToHhmm, parseClock, parseHoursText } from "../format.js";
import { useFreshSave } from "../freshSave.js";
import { isBlank, NAME_MAX, stripInvisible } from "../limits.js";
import { nextColor, PALETTE, type PlanVersion } from "../model.js";
import { type RemovedActivity, removedWith, useStore } from "../store.js";
import { keptRoutinesOf, sameName, studyOf, subjectsOf } from "../subjects.js";
import { isTermSubject, pastSubjectIds } from "../subjectTerm.js";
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
import { Section } from "./Section.js";
import type { PageId } from "./Settings.js";
import { StartAfterField } from "./StartAfterField.js";
import { UNDO_MS, useToast } from "./Toast.js";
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
 * What was deleted while the notice is up: several in a row share one «Deshacer», so none
 * is lost because the next notice replaced its own. Kept outside the component: closing
 * and reopening Ajustes in between must not forget them.
 */
const recent: { current: { removed: RemovedActivity; at: number }[] } = { current: [] };

/**
 * Where the window ends, in minutes: «hasta» may be midnight, written «24:00» or «00:00»
 * after a start (the model keeps 1440 for it), and is otherwise read like any time.
 */
function windowEnd(from: string, to: string): number | null {
  if (/^\s*24(?::0{1,2})?\s*$/.test(to)) return 1440;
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

/** Deleting several in a row is one notice that grows, not a pile. */
const REMOVED_KEY = Symbol("removed activities");

/** Per-subject colour and study rules. */
export function ActivitySettings({
  onOpen,
  openId,
  routines = false,
}: {
  onOpen?: (page: PageId) => void;
  /** A row that starts open (the Bandeja sends you to edit one). */
  openId?: string;
  /**
   * The rutinas' rows (colour, sessions, preferred hours), shown in «Rutinas»: a rutina is not
   * a materia, so «Materias» lists only the rest (SPEC §18, «Rutinas aparte»).
   */
  routines?: boolean;
}) {
  const { data, now, dispatch } = useStore();
  const toast = useToast();
  // A routine left without its silo (old data) is not in «Rutinas» either.
  const all = data.activities.filter((a) =>
    routines
      ? a.kind === "rutina" &&
        data.tasks.some((t) => t.activityId === a.id && t.kind === "habit" && t.status === "active")
      : a.kind !== "rutina",
  );
  // Materias with nothing ahead go to «Anteriores» (SPEC §18): out of the list, a tap away.
  const pastIds = pastSubjectIds(data, now);
  const subjects = all.filter((a) => !pastIds.has(a.id));
  const past = all.filter((a) => pastIds.has(a.id));
  const [showPast, setShowPast] = useState(false);
  const show = (a: Activity, shown: boolean) => {
    let made: PlanVersion | undefined;
    dispatch({ type: "subjectShown", activityId: a.id, shown }, (after) => {
      made = after.planHistory?.at(-1);
    });
    toast.show(
      shown ? `${clipName(a.name)} volvió a Materias` : `${clipName(a.name)} pasó a Anteriores`,
      {
        undo: () => {
          if (made) dispatch({ type: "undoPlan", only: made });
        },
      },
    );
  };
  /** Where focus goes once a row is gone: the next (or previous) row, else the empty note. */
  const [focusId, setFocusId] = useState<string | null>(null);
  useEffect(() => {
    if (!focusId) return;
    const target =
      focusId === "empty"
        ? document.getElementById("subjects-empty")
        : document.querySelector<HTMLElement>(`[data-activity-head="${focusId}"]`);
    target?.focus();
    setFocusId(null);
  }, [focusId]);
  const remove = (activity: Activity) => {
    const removed = removedWith(data, activity.id);
    if (!removed) return;
    const at0 = subjects.findIndex((a) => a.id === activity.id);
    const near = subjects[at0 + 1] ?? subjects[at0 - 1];
    setFocusId(near ? near.id : "empty");
    const at = Date.now();
    // Only the ones still gone: a different demo or one already back is not part of this.
    const stillGone = (r: { removed: RemovedActivity; at: number }) =>
      at - r.at < UNDO_MS && !data.activities.some((a) => a.id === r.removed.activity.id);
    recent.current = [...recent.current.filter(stillGone), { removed, at }];
    dispatch({ type: "deleteActivity", activityId: activity.id });
    // What was being typed for it, or for its silos, goes with it.
    dropDrafts(`activity:${activity.id}`);
    for (const t of removed.tasks) dropEditorDraftOf(t.id);
    const all = recent.current.map((r) => r.removed);
    // Its rutinas stay as rutinas of their own (SPEC §18, «Rutinas aparte»).
    const stays = keptRoutinesOf(data, activity.id);
    const silos = removed.tasks.length - stays.length;
    const staysText =
      stays.length === 0
        ? ""
        : `. ${stays.map((t) => `«${clipName(t.title, 24)}»`).join(", ")} ${stays.length === 1 ? "sigue como rutina" : "siguen como rutinas"}`;
    toast.show(
      all.length > 1
        ? `${all.length} eliminadas: ${all.map((r) => clipName(r.activity.name, 24)).join(", ")}`
        : `${clipName(activity.name)} eliminada${silos ? `, con ${silos === 1 ? "su silo" : `sus ${silos} silos`}` : ""}${staysText}`,
      {
        replaces: REMOVED_KEY,
        undo: () => {
          recent.current = [];
          // The last deleted goes back first, so each lands where it was.
          for (const r of [...all].reverse()) dispatch({ type: "restoreActivity", removed: r });
          // The row that came back (the one just deleted) takes the focus the delete moved.
          requestAnimationFrame(() =>
            document
              .querySelector<HTMLElement>(`[data-activity-head="${CSS.escape(activity.id)}"]`)
              ?.focus(),
          );
        },
      },
    );
  };
  const rows = (
    <>
      {!routines && <p className="meta">Cada una tiene su color en la semana y en los silos.</p>}
      {!routines && subjects.length === 0 && (
        <p className="meta" id="subjects-empty" tabIndex={-1}>
          {past.length > 0
            ? "No tenés materias de este cuatrimestre. Las de antes están en «Ver anteriores»; las nuevas se crean en «Inicio de cuatrimestre»."
            : "No tenés materias. Se crean en «Inicio de cuatrimestre»."}
        </p>
      )}
      {!routines && subjects.length === 0 && onOpen && (
        <Actions>
          <button
            type="button"
            className="btn"
            onClick={() => {
              onOpen("semester");
            }}
          >
            Ir a Inicio de cuatrimestre
          </button>
        </Actions>
      )}
      {subjects.map((a) => (
        <ActivityRow
          key={a.id}
          activity={a}
          open0={a.id === openId}
          onRemove={() => {
            remove(a);
          }}
          onPast={
            isTermSubject(a)
              ? () => {
                  show(a, false);
                }
              : undefined
          }
        />
      ))}
      {past.length > 0 && (
        <>
          <button
            type="button"
            className="btn past-toggle"
            aria-expanded={showPast}
            onClick={() => {
              setShowPast(!showPast);
            }}
          >
            {showPast ? "Ocultar anteriores" : `Ver anteriores (${past.length})`}
          </button>
          {showPast && (
            <section className="past-subjects" aria-label="Materias anteriores">
              <p className="meta">
                Sin clases ni entregas por delante: no se planifican. Vuelven solas si aparece una
                clase o una entrega nueva.
              </p>
              {past.map((a) => (
                <div key={a.id} className="activity-row past-subject">
                  <span className="activity-head" data-activity-head={a.id} tabIndex={-1}>
                    <span className="swatch" style={{ background: a.color }} />
                    {a.name}
                  </span>
                  <button
                    type="button"
                    className="btn past-subject-action"
                    onClick={() => {
                      show(a, true);
                    }}
                  >
                    Volver a mostrar
                  </button>
                </div>
              ))}
            </section>
          )}
        </>
      )}
    </>
  );
  // Inside «Rutinas» the rows sit in that screen's own card.
  return routines ? rows : <Section>{rows}</Section>;
}

function ActivityRow({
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
  const key = `activity:${activity.id}`;
  const [startAfter, setStartAfter, startSaved, startDirty] = useDraft<
    Activity["startAfter"] | null
  >(`${key}:start`, () => activity.startAfter);
  const [form, setForm, formSaved, formDirty] = useDraft(key, () => ({
    name: activity.name,
    color: activity.color,
    academic: activity.academic,
    max: String(activity.maxSessionMinutes),
    min: String(activity.minBlockMinutes),
    from: activity.preferred ? minutesToHhmm(activity.preferred.start) : "",
    to: activity.preferred ? minutesToHhmm(activity.preferred.end) : "",
  }));
  const taken = new Set(
    data.activities.filter((a) => a.id !== activity.id).map((a) => a.color.toLowerCase()),
  );
  // A materia's weekly study is its weekly silo, if it has one.
  const study = studyOf(data, activity);
  const studyHours = study ? toHours(study.minMinutes) : "";
  const [weekly, setWeekly, weeklySaved, weeklyDirty] = useDraft(`${key}:weekly`, () => studyHours);
  const dirty = formDirty || weeklyDirty || startDirty;
  // A draft waiting there opens the row on it.
  const [open, setOpen] = useState(dirty || !!open0);
  const studies = subjectsOf(data).some((a) => a.id === activity.id);
  const hours = parseHoursText(weekly);
  // Blank means none; at most a whole week.
  const hoursOk = !studies || weekly.trim() === "" || (hours >= 0 && hours <= 168);
  // Something above zero that rounds to no minute would be dropped without a word.
  const hoursTiny = hoursOk && studies && weekly.trim() !== "" && hours > 0 && hours * 60 < 1;
  // Two «Nadar» would be told apart by nothing (adding one is refused the same way).
  const repeated = data.activities.some((a) => a.id !== activity.id && sameName(a.name, form.name));
  const maxSession = clampMinutes(form.max, 30, 480) ?? activity.maxSessionMinutes;
  const minBlock = clampMinutes(form.min, 30, 480) ?? activity.minBlockMinutes;
  // A minimum block longer than a session could never be planned, nor a window that ends
  // before it starts. Each message sits right under the fields it is about.
  const numbers = numberProblems(form);
  const blockProblem =
    !numbers.max && !numbers.min && minBlock > maxSession
      ? "El bloque mínimo no puede ser más largo que la sesión máxima."
      : null;
  const windowProblem = windowError(form.from, form.to);
  const nameProblem = nameError(form.name, repeated);
  const numberProblem = numbers.max ?? numbers.min;
  const problem = nameProblem ?? numberProblem ?? blockProblem ?? windowProblem?.message;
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
    if (!hoursOk || hoursTiny || problem || startAfter === null) {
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
      {open && (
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
          <fieldset className="swatches" aria-label="Color">
            {PALETTE.map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={form.color === c}
                // Another subject's colour would be silently reassigned on save.
                disabled={taken.has(c.toLowerCase())}
                aria-label={`Color ${c}${taken.has(c.toLowerCase()) ? " (ya usado)" : ""}`}
                className={`swatch big${form.color === c ? " on" : ""}${taken.has(c.toLowerCase()) ? " taken" : ""}`}
                style={{ background: c }}
                onClick={() => {
                  setForm({ ...form, color: c });
                }}
              />
            ))}
          </fieldset>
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
          {studies && (
            <Field
              label="Estudio semanal"
              unit="h"
              hours
              help="Aparte de parciales y entregas."
              invalid={!hoursOk || hoursTiny}
              errorId={`${key}-hours-error`}
              value={weekly}
              onChange={(e) => {
                setWeekly(e.target.value);
              }}
            />
          )}
          <Problem
            id={`${key}-hours-error`}
            text={
              hoursOk
                ? hoursTiny
                  ? "Menos de 1 minuto a la semana no se planea: poné 0 para no estudiar o al menos 0,02 h."
                  : null
                : "Poné horas de 0 a 168 (3, 3,5, 3h15 o 3:15)."
            }
          />
          {activity.kind !== "rutina" && (
            <>
              <StartAfterField
                label="Sus entregas y parciales, puedo empezarlos"
                value={startAfter}
                onChange={setStartAfter}
                tz={data.settings.timezone}
                now={now}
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
          <Unsaved show={dirty} />
          <Actions>
            <button
              type="button"
              className="btn primary"
              aria-disabled={
                !hoursOk || hoursTiny || problem || startAfter === null ? true : undefined
              }
              aria-busy={saveRead.busy || undefined}
              onClick={(e) => {
                saveFresh(e.currentTarget.closest(".activity-row"));
              }}
            >
              {saveRead.busy ? "Guardando…" : `Guardar${named}`}
            </button>
            <button
              type="button"
              className="btn danger"
              onClick={() => {
                // What was being typed for it goes too.
                startSaved(activity.startAfter);
                weeklySaved(studyHours);
                onRemove();
              }}
            >
              Eliminar{named}
            </button>
            {onPast && (
              <button type="button" className="btn" onClick={onPast}>
                Ya no la curso
              </button>
            )}
          </Actions>
        </div>
      )}
    </div>
  );
}
