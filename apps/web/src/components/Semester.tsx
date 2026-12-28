import { useStore } from "../store.js";
import { hasClasses, subjectsOf } from "../subjects.js";
import { withoutPast } from "../subjectTerm.js";
import { useFocusInvalid } from "./fields.js";
import { Section, useSectionOpen } from "./Section.js";
import { datesFields, holidaysNote, useSemesterDates } from "./semesterDates.js";
import { examFields, useExamDraft, useExamForm } from "./semesterExams.js";
import { subjectFields, useSubjectCheck, useSubjectForm } from "./semesterSubjects.js";
import { useToast } from "./Toast.js";
import { useTapOnce } from "./useTapOnce.js";

/** Inicio de cuatrimestre: dates, holidays in between, subjects and exams in one go. */
export function Semester() {
  const { data, now, dispatch } = useStore();
  const tz = data.settings.timezone;
  const dates = useSemesterDates();
  const subjectForm = useSubjectForm();
  const examDraft = useExamDraft();
  const toast = useToast();
  const once = useTapOnce();
  // The calendar's titles are only worked out once its screen is on view.
  const open = useSectionOpen();
  // Dates are saved with their button; the rest is typed for a button below.
  const unsaved = dates.unsaved || subjectForm.unsaved || examDraft[3];
  const holidaysOn = data.preferences?.holidaysOff !== false;
  // The parcial is for a materia of this cuatrimestre: the ones in «Anteriores» are not offered.
  const subjects = withoutPast(data, subjectsOf(data), now);
  const examForm = useExamForm(examDraft, subjects);
  const askFocus = useFocusInvalid();
  const subjectCheck = useSubjectCheck(subjectForm);

  const prefs = (patch: Partial<NonNullable<typeof data.preferences>>) => {
    dispatch({ type: "preferences", preferences: { ...data.preferences, ...patch } });
  };

  return (
    <Section>
      {open && (
        <>
          {datesFields(dates, {
            now,
            tz,
            askFocus,
            toast,
            save: (start, end) => {
              prefs({ semester: { start, end } });
            },
          })}

          <label className="check">
            <input
              type="checkbox"
              checked={holidaysOn}
              onChange={(e) => {
                prefs({ holidaysOff: e.target.checked ? undefined : false });
              }}
            />
            <span>Los feriados se planifican como domingo</span>
          </label>
          {holidaysNote(dates, tz)}

          <div className="title form-title">Materias</div>
          <p className="meta">{subjects.map((a) => a.name).join(", ") || "Todavía ninguna."}</p>
          <p className="meta">
            {hasClasses(data)
              ? "Las clases nuevas de tu calendario de clases aparecen en la Bandeja."
              : "Marcá tu calendario de clases como «Clases (materias)» en Calendarios para sumarlas solas."}
          </p>
          {subjectFields(subjectForm, subjectCheck, {
            data,
            dispatch,
            askFocus,
            toast,
            once,
          })}
          {unsaved && <p className="meta unsaved">Cambios sin guardar</p>}

          {subjects.length > 0 &&
            examFields(examForm, subjects, { dispatch, askFocus, toast, once, tz, now })}
        </>
      )}
    </Section>
  );
}
