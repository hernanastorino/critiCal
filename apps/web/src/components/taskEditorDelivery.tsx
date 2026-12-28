import { learnedNote } from "../learnedDefaults.js";
import { deadlineMaxYear } from "../limits.js";
import type { Unit } from "../model.js";
import { durationLabel, partsSummary } from "../taskForm.js";
import { Marks } from "./icons.js";
import { describeStart, StartAfterField } from "./StartAfterField.js";
import { DeadlineNotes, FieldError } from "./taskEditorFields.js";
import { AFTER_DUE } from "./taskEditorModel.js";
import { FieldRow, QuantityInput, TextField } from "./ui/field.js";
import type { TaskEditorState } from "./useTaskEditor.js";

interface Props {
  editor: TaskEditorState;
}

function DeadlineField({ editor }: Props) {
  const { deadline, setDeadline, deadlineError, setDeadlineError, setDeadlineUnreal, now } = editor;
  return (
    <TextField
      label="Fecha límite"
      type="datetime-local"
      value={deadline}
      min="2000-01-01T00:00"
      max={`${deadlineMaxYear(now)}-12-31T23:59`}
      invalid={!!deadlineError}
      errorId="deadline-error"
      onChange={(e) => {
        const v = e.target.value;
        setDeadline(v);
        setDeadlineUnreal(e.target.validity.badInput);
        // A year past the last one is said now, not only when saving (the layout
        // would jump under the finger then). Earlier years pass while it is typed.
        const year = Number(/^(\d{4,6})-/.exec(v)?.[1]);
        setDeadlineError(
          year > deadlineMaxYear(now)
            ? `Elegí una fecha entre el 1/1/2000 y el 31/12/${deadlineMaxYear(now)}.`
            : null,
        );
      }}
    />
  );
}

function StartField({ editor }: Props) {
  const { startAfter, setStartAfter, tz, now, materiaStart, startWarning, alertRole } = editor;
  const late = startWarning === AFTER_DUE;
  return (
    <>
      <StartAfterField
        value={startAfter}
        onChange={setStartAfter}
        tz={tz}
        now={now}
        inherited={materiaStart ? describeStart(materiaStart, tz) : undefined}
        invalid={late}
        describedBy="start-error"
        summary={editor.shown > 1}
      />
      {late && (
        <p className="meta problem" id="start-error" role={alertRole}>
          {startWarning}
        </p>
      )}
      {startWarning && !late && (
        <p className="meta" role="status">
          {startWarning}
        </p>
      )}
    </>
  );
}

function ExamFields({ editor }: Props) {
  const { examId, isExam, setIsExam, dayBefore, setDayBefore } = editor;
  return (
    <>
      <label className="check" htmlFor={examId}>
        <input
          id={examId}
          type="checkbox"
          aria-labelledby={`${examId}-label`}
          checked={isExam}
          onChange={(e) => {
            setIsExam(e.target.checked);
          }}
        />
        <span id={`${examId}-label`}>
          Es un parcial: repaso espaciado (una semana, tres días y un día antes)
        </span>
      </label>
      {isExam && (
        <label className="check">
          <input
            type="checkbox"
            checked={dayBefore}
            onChange={(e) => {
              setDayBefore(e.target.checked);
            }}
          />
          <span>El día anterior, solo esta materia</span>
        </label>
      )}
    </>
  );
}

function EstimateFields({ editor }: Props) {
  const { units, partsMinutes, estimateIn, minimumIn, suggested, alertRole } = editor;
  const { estimateShown, minimumShown, learned, isExam, setEstimate, setMinimum } = editor;
  return (
    <>
      <FieldRow>
        <TextField
          label="Estimación"
          unit="h"
          inputMode="text"
          value={units.length > 0 ? durationLabel(partsMinutes) : estimateIn}
          disabled={units.length > 0}
          className={suggested ? "suggested" : undefined}
          invalid={!!estimateShown}
          errorId="estimate-error"
          onChange={(e) => {
            setEstimate(e.target.value);
          }}
        />
        <TextField
          label="Mínimo"
          unit="h"
          inputMode="text"
          value={minimumIn}
          className={suggested ? "suggested" : undefined}
          invalid={!!minimumShown}
          errorId="minimum-error"
          onChange={(e) => {
            setMinimum(e.target.value);
          }}
        />
      </FieldRow>
      {suggested && learned && <p className="meta">{learnedNote(learned, isExam)}</p>}
      <FieldError id="estimate-error" text={estimateShown} role={alertRole} />
      <FieldError id="minimum-error" text={minimumShown} role={alertRole} />
    </>
  );
}

/** The weight typed for a part: none, or a percentage. */
function weightOf(typed: string) {
  const n = Math.round(Number(typed));
  return typed.trim() === "" || !Number.isFinite(n) ? undefined : Math.min(100, Math.max(0, n));
}

function PartRow({ editor, unit: u }: Props & { unit: Unit }) {
  const { units, setUnits } = editor;
  return (
    <div className="check">
      <span style={{ flex: 1, textDecoration: u.doneAt ? "line-through" : undefined }}>
        {u.title}
      </span>
      <span>{u.estimateMinutes} min</span>
      <QuantityInput
        name={`Peso de ${u.title} en el examen (%)`}
        unit="%"
        inputMode="numeric"
        placeholder="peso"
        value={u.weight === undefined ? "" : String(u.weight)}
        onChange={(e) => {
          const weight = weightOf(e.target.value);
          setUnits(units.map((x) => (x.id === u.id ? { ...x, weight } : x)));
        }}
      />
      {u.skipped && <span className="meta">afuera</span>}
      <button
        type="button"
        aria-label={`Quitar ${u.title}`}
        onClick={() => {
          setUnits(units.filter((x) => x.id !== u.id));
        }}
      >
        <Marks.close />
      </button>
    </div>
  );
}

function NewPart({ editor }: Props) {
  const { unitInput, unitTitle, setUnitTitle, unitError, setUnitError, partsError, addUnit } =
    editor;
  return (
    <FieldRow>
      <TextField
        label="Nueva parte"
        name="Nueva parte: nombre y minutos entre paréntesis"
        grow={3}
        inputRef={unitInput}
        value={unitTitle}
        invalid={Boolean(unitError) || Boolean(partsError)}
        errorId={unitError ? "unit-error" : "parts-error"}
        onChange={(e) => {
          setUnitTitle(e.target.value);
          setUnitError(null);
        }}
        onKeyDown={(e) => {
          // Enter that confirms an IME character is not «add».
          if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          addUnit();
        }}
        placeholder="Práctico 5 (60)"
      />
      <button type="button" className="btn small" onClick={addUnit}>
        Agregar
      </button>
    </FieldRow>
  );
}

function PartsFields({ editor }: Props) {
  const { units, partsMinutes, partsError, unitError, alertRole } = editor;
  return (
    <fieldset className="field parts">
      <legend>Partes (opcional)</legend>
      <span className="meta flush">Con peso, si no llegás quedan afuera las que menos pesan.</span>
      {units.map((u) => (
        <PartRow key={u.id} editor={editor} unit={u} />
      ))}
      <NewPart editor={editor} />
      {partsSummary(partsMinutes) && (
        <p className="meta flush" id="parts-sum" role="status">
          {partsSummary(partsMinutes)}
        </p>
      )}
      {partsError && !unitError && (
        <p className="meta problem" id="parts-error" role={alertRole}>
          {partsError}
        </p>
      )}
      {unitError && (
        <p className="meta problem" id="unit-error" role={alertRole}>
          {unitError}
        </p>
      )}
    </fieldset>
  );
}

/** What only an entrega or a parcial has: date, start, hours and parts. */
export function DeliveryFields({ editor, onShare }: Props & { onShare: () => void }) {
  return (
    <>
      <DeadlineField editor={editor} />
      <DeadlineNotes editor={editor} />
      <StartField editor={editor} />
      <ExamFields editor={editor} />
      <EstimateFields editor={editor} />
      <button type="button" className="btn" disabled={editor.hoursBlocked} onClick={onShare}>
        Repartir tiempo
      </button>
      <PartsFields editor={editor} />
    </>
  );
}
