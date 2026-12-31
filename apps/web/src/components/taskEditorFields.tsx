import { clipName, span } from "../format.js";
import { NAME_MAX, TITLE_MAX } from "../limits.js";
import { PALETTE } from "../model.js";
import { Help } from "./fields.js";
import { hoursSummary, RoutineHours } from "./RoutineHours.js";
import { Actions, FieldRow, SelectField, TextField } from "./ui/field.js";
import type { TaskEditorState } from "./useTaskEditor.js";
import { PLAN_KEYS } from "./useUndoable.js";

interface Props {
  editor: TaskEditorState;
}

/** What is wrong with a field, read with it (nothing when it is fine). */
export function FieldError({
  id,
  text,
  role,
}: {
  id: string;
  text: string | null;
  /** Only when it is the one error: with several, a summary is the one announcement. */
  role?: "alert";
}) {
  return text ? (
    <p className="meta problem" id={id} role={role}>
      {text}
    </p>
  ) : null;
}

function KindButton({
  editor,
  kind,
  text,
}: Props & { kind: "deliverable" | "habit"; text: string }) {
  const on = editor.kind === kind;
  return (
    <button
      type="button"
      aria-pressed={on}
      className={`btn small${on ? " primary" : ""}`}
      onClick={() => {
        editor.setKind(kind);
      }}
    >
      {text}
    </button>
  );
}

export function KindToggle({ editor }: Props) {
  return (
    <div className="row kind-toggle">
      <KindButton editor={editor} kind="deliverable" text="Entrega / parcial" />
      <KindButton editor={editor} kind="habit" text="Hábito semanal" />
    </div>
  );
}

export function NameField({ editor, onEnter }: Props & { onEnter: () => void }) {
  const { title, setTitle, titleLong, alertRole, kind } = editor;
  const bad = (editor.tried && editor.titleMissing) || titleLong;
  return (
    <>
      <TextField
        label="Nombre"
        value={title}
        invalid={bad}
        errorId="title-error"
        onChange={(e) => {
          setTitle(e.target.value);
        }}
        onKeyDown={(e) => {
          // Enter saves, unless it only confirms an IME character.
          if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          onEnter();
        }}
        placeholder={kind === "habit" ? "Leer 30 min" : "Parcial Física I"}
      />
      {bad && (
        <FieldError
          id="title-error"
          text={titleLong ? `Como máximo ${TITLE_MAX} caracteres` : "Poné un nombre"}
          role={alertRole}
        />
      )}
    </>
  );
}

export function MateriaSelect({ editor }: Props) {
  const { activityId, activityMissing, tried, choices, alertRole, setActivityId } = editor;
  return (
    <>
      <SelectField
        label="Materia o actividad"
        value={activityId}
        invalid={tried && activityMissing}
        errorId="pick-error"
        onChange={(e) => {
          setActivityId(e.target.value);
        }}
      >
        {activityMissing && (
          <option value="" disabled>
            Elegí…
          </option>
        )}
        {choices.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
        <option value="new">+ Nueva…</option>
      </SelectField>
      {tried && activityMissing && (
        <FieldError id="pick-error" text="Elegí la materia" role={alertRole} />
      )}
    </>
  );
}

function newNameProblem(newNameLong: boolean, nameMissing: boolean) {
  if (newNameLong) return `Como máximo ${NAME_MAX} caracteres`;
  return nameMissing ? "Poné el nombre de la materia" : "Ya tenés una rutina con ese nombre";
}

export function NewMateriaField({ editor }: Props) {
  const { newActivity, setNewActivity, newNameLong, nameMissing, alertRole } = editor;
  const bad = newNameLong || (editor.tried && (nameMissing || editor.routineClash));
  return (
    <>
      <TextField
        label="Nombre de la materia"
        value={newActivity}
        invalid={bad}
        errorId="activity-error"
        onChange={(e) => {
          setNewActivity(e.target.value);
        }}
        placeholder="Física I"
      />
      {bad && (
        <FieldError
          id="activity-error"
          text={newNameProblem(newNameLong, nameMissing)}
          role={alertRole}
        />
      )}
    </>
  );
}

export function HabitRow({ editor }: Props) {
  const { sessions, setSessions, sessionMin, setSessionMin, habit } = editor;
  return (
    <FieldRow>
      <TextField
        label="Veces"
        unit="por semana"
        inputMode="numeric"
        value={sessions}
        invalid={!!habit.times}
        errorId="times-error"
        onChange={(e) => {
          setSessions(e.target.value);
        }}
      />
      <TextField
        label="Por vez"
        unit="min"
        inputMode="numeric"
        value={sessionMin}
        invalid={!!habit.minutes}
        errorId="session-error"
        onChange={(e) => {
          setSessionMin(e.target.value);
        }}
      />
    </FieldRow>
  );
}

export function HabitNotes({ editor }: Props) {
  const { habit, rounding, alertRole } = editor;
  return (
    <>
      <FieldError id="times-error" text={habit.times} role={alertRole} />
      <FieldError id="session-error" text={habit.minutes} role={alertRole} />
      {rounding && <Help id="session-rounding" text={rounding} />}
    </>
  );
}

export function RoutineHoursFields({ editor }: Props) {
  const { hoursForm, setHoursForm, hoursRead, data, task, habit, sessionMin, alertRole } = editor;
  return (
    <>
      <RoutineHours
        form={hoursForm}
        onChange={setHoursForm}
        problems={hoursRead.problems}
        errorId="hours-error"
        color={data.activities.find((a) => a.id === task?.activityId)?.color ?? PALETTE[2]}
        sessionMinutes={habit.minutes ? undefined : Number(sessionMin)}
      />
      <FieldError id="hours-error" text={hoursSummary(hoursRead.problems)} role={alertRole} />
    </>
  );
}

export function PriorityField({ editor }: Props) {
  return (
    <SelectField
      label="Prioridad"
      value={editor.priority}
      onChange={(e) => {
        editor.setPriority(Number(e.target.value));
      }}
    >
      <option value={1}>Baja</option>
      <option value={2}>Media</option>
      <option value={3}>Alta</option>
    </SelectField>
  );
}

/** A task the app detected goes back to the hours it came with. */
function ResetButton({ editor, task }: Props & { task: NonNullable<TaskEditorState["task"]> }) {
  const { answer, data, done } = editor;
  return (
    <button
      type="button"
      className="btn"
      onClick={() => {
        answer(
          "Vuelve a las horas por defecto",
          { type: "resetDetected", taskId: task.id },
          PLAN_KEYS,
          {
            tasks: [data.tasks.find((t) => t.id === task.id) ?? task],
          },
        );
        done();
      }}
    >
      Volver a las horas por defecto
    </button>
  );
}

function ArchiveButton({ editor, task }: Props & { task: NonNullable<TaskEditorState["task"]> }) {
  const { dispatch, showToast, done } = editor;
  return (
    <button
      type="button"
      className="btn missed"
      onClick={() => {
        dispatch({ type: "saveTask", task: { ...task, status: "dropped" } });
        showToast(`${clipName(task.title)} archivada`, {
          full: `${task.title} archivada`,
          undo: () => {
            dispatch({
              type: "unarchive",
              taskId: task.id,
              status: task.status === "done" ? "done" : "active",
            });
          },
        });
        done();
      }}
    >
      Archivar
    </button>
  );
}

export function EditorActions({
  editor,
  busy,
  onSave,
}: Props & { busy: boolean; onSave: () => void }) {
  const { task, startBlocked, hoursBlocked } = editor;
  return (
    <Actions>
      {task?.sourceEventId && <ResetButton editor={editor} task={task} />}
      <div className="row">
        {task && <ArchiveButton editor={editor} task={task} />}
        <button
          type="button"
          className="btn primary"
          aria-disabled={startBlocked || hoursBlocked ? true : undefined}
          aria-busy={busy || undefined}
          onClick={onSave}
        >
          {busy ? "Guardando…" : "Guardar"}
        </button>
      </div>
    </Actions>
  );
}

/** What is said under the date: what is wrong with it, or what it means. */
export function DeadlineNotes({ editor }: Props) {
  const { deadlineError, deadlinePast, overload, alertRole } = editor;
  return (
    <>
      {deadlineError && (
        <p className="meta" id="deadline-error" role={alertRole}>
          {deadlineError}
        </p>
      )}
      {deadlinePast && !deadlineError && (
        <p className="meta" role="status">
          Esa fecha ya pasó: la entrega queda vencida y el plan no le reserva tiempo. Se puede
          guardar igual.
        </p>
      )}
      {overload && !deadlineError && (
        <p className="meta" role="status">
          No entran {span(overload.asked)} antes de esa fecha: solo quedan unos{" "}
          {span(overload.available)} libres. Se guarda igual.
        </p>
      )}
    </>
  );
}
