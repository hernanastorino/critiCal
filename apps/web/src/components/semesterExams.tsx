import { type MouseEvent, useState } from "react";
import { DEFAULTS } from "../calendars.js";
import { useDraft } from "../drafts.js";
import type { Activity } from "../engine.js";
import { localParts, zonedInstant } from "../engine.js";
import { clipName } from "../format.js";
import { dateError, deadlineMaxYear, isBlank, TITLE_MAX } from "../limits.js";
import { type AppTask, newId } from "../model.js";
import { useStore } from "../store.js";
import { Problem, type useFocusInvalid } from "./fields.js";
import type { useToast } from "./Toast.js";
import { Actions, FieldRow, SelectField, TextField } from "./ui/field.js";
import type { useTapOnce } from "./useTapOnce.js";

/** A saved cuatrimestre leaves out dates before it starts or after it ends. */
function outsideSemester(
  date: string,
  semester: { start: string; end: string } | undefined,
): string | null {
  if (!date || !semester?.start || !semester.end) return null;
  return date < semester.start || date > semester.end
    ? "Esa fecha cae fuera del cuatrimestre."
    : null;
}

const titleError = (title: string, tried: boolean) =>
  isBlank(title) && (title !== "" || tried) ? "Poné un título." : null;

function examProblems(
  exam: { activityId: string; title: string; date: string },
  c: {
    tried: boolean;
    today: string;
    now: number;
    semester: { start: string; end: string } | undefined;
  },
) {
  const { tried } = c;
  const dateProblem =
    dateError(exam.date, c.now) ??
    (exam.date && exam.date < c.today ? "Esa fecha ya pasó." : null) ??
    outsideSemester(exam.date, c.semester) ??
    (tried && !exam.date ? "Poné la fecha." : null);
  const titleProblem = titleError(exam.title, tried);
  const subjectProblem = tried && !exam.activityId ? "Elegí una materia." : null;
  return { dateProblem, titleProblem, subjectProblem };
}

export function useExamDraft() {
  return useDraft("semester:exam", () => ({
    activityId: "",
    title: "Parcial",
    date: "",
  }));
}

/** The parcial being typed, and what is wrong with it. */
export function useExamForm(draft: ReturnType<typeof useExamDraft>, subjects: Activity[]) {
  const { data, now } = useStore();
  const today = localParts(data.settings.timezone, now).date;
  const [typedExam, setExam, saved] = draft;
  // A kept draft may name a materia that is gone since.
  const exam = subjects.some((a) => a.id === typedExam.activityId)
    ? typedExam
    : { ...typedExam, activityId: "" };
  const [tried, setTried] = useState(false);
  const problems = examProblems(exam, {
    tried,
    today,
    now,
    semester: data.preferences?.semester,
  });
  const edit = (patch: Partial<typeof exam>) => {
    setExam({ ...exam, ...patch });
    setTried(false);
  };
  return { exam, edit, saved, setTried, ...problems };
}

type ExamForm = ReturnType<typeof useExamForm>;

interface Context {
  dispatch: ReturnType<typeof useStore>["dispatch"];
  askFocus: ReturnType<typeof useFocusInvalid>;
  toast: ReturnType<typeof useToast>;
  once: ReturnType<typeof useTapOnce>;
  tz: string;
  now: number;
}

function newExam(exam: ExamForm["exam"], tz: string): AppTask {
  const d = DEFAULTS.parcial;
  return {
    id: newId(),
    activityId: exam.activityId,
    title: exam.title.trim(),
    kind: "deliverable",
    // A parcial, examen or prueba gets spaced review; an entrega does not.
    exam: /\b(parcial|examen|prueba|final)\b/i.test(exam.title) || undefined,
    deadline: zonedInstant(tz, exam.date, 8 * 60),
    estimateMinutes: d.estimate,
    minMinutes: d.min,
    priority: d.priority,
    status: "active",
    units: [],
  };
}

function addNow(f: ExamForm, c: Context, button: HTMLButtonElement) {
  const { exam } = f;
  if (!exam.activityId || !exam.date || isBlank(exam.title)) {
    f.setTried(true);
    c.askFocus(button);
    return;
  }
  if (f.dateProblem) {
    c.askFocus(button);
    return;
  }
  const task = newExam(exam, c.tz);
  c.dispatch({ type: "saveTask", task });
  f.saved({ ...exam, date: "" });
  // Saved as asked, but said (as in the task editor): a deadline already over gets no time.
  c.toast.show(
    task.deadline !== undefined && task.deadline <= c.now
      ? `«${clipName(task.title)}» quedó con la fecha ya vencida: el plan no le reserva tiempo.`
      : `${clipName(task.title)} agregado`,
  );
}

function examInputs(f: ExamForm, subjects: Activity[], now: number) {
  const { exam } = f;
  return (
    <FieldRow>
      <SelectField
        label="De la materia"
        value={exam.activityId}
        invalid={!!f.subjectProblem}
        errorId="semester-exam-subject-error"
        onChange={(e) => {
          f.edit({ activityId: e.target.value });
        }}
      >
        <option value="">Elegí…</option>
        {subjects.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </SelectField>
      <TextField
        label="Qué"
        value={exam.title}
        maxLength={TITLE_MAX}
        invalid={!!f.titleProblem}
        errorId="semester-exam-title-error"
        onChange={(e) => {
          f.edit({ title: e.target.value });
        }}
      />
      <TextField
        label="Fecha"
        wide
        type="date"
        value={exam.date}
        min="2000-01-01"
        max={`${deadlineMaxYear(now)}-12-31`}
        invalid={!!f.dateProblem}
        errorId="semester-exam-error"
        onChange={(e) => {
          f.edit({ date: e.target.value });
        }}
      />
    </FieldRow>
  );
}

export function examFields(f: ExamForm, subjects: Activity[], c: Context) {
  const add = (e: MouseEvent<HTMLButtonElement>) => {
    const button = e.currentTarget;
    const { exam } = f;
    // Two taps in the same instant add one entrega, not two.
    c.once(`exam:${exam.activityId}:${exam.date}:${exam.title}`, () => {
      addNow(f, c, button);
    });
  };
  return (
    <>
      <div className="title form-title">Parciales y entregas</div>
      {examInputs(f, subjects, c.now)}
      <Problem id="semester-exam-subject-error" text={f.subjectProblem} />
      <Problem id="semester-exam-title-error" text={f.titleProblem} />
      <Problem id="semester-exam-error" text={f.dateProblem} />
      <Actions>
        <button
          type="button"
          className="btn"
          aria-disabled={f.dateProblem || f.titleProblem ? true : undefined}
          onClick={add}
        >
          Agregar
        </button>
      </Actions>
    </>
  );
}
