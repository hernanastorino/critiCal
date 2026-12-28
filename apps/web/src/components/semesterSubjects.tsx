import { type MouseEvent, type RefObject, useRef, useState } from "react";
import { useDraft } from "../drafts.js";
import type { Activity } from "../engine.js";
import { clipName, parseHoursText } from "../format.js";
import { isBlank, stripInvisible } from "../limits.js";
import { type AppTask, newId, nextColor } from "../model.js";
import { useStore } from "../store.js";
import { sameName } from "../subjects.js";
import { isPastSubject } from "../subjectTerm.js";
import { focusFirstInvalid, Problem, type useFocusInvalid } from "./fields.js";
import type { useToast } from "./Toast.js";
import { Actions, FieldRow, TextField } from "./ui/field.js";
import type { useTapOnce } from "./useTapOnce.js";

interface Context {
  dispatch: ReturnType<typeof useStore>["dispatch"];
  data: ReturnType<typeof useStore>["data"];
  askFocus: ReturnType<typeof useFocusInvalid>;
  toast: ReturnType<typeof useToast>;
  once: ReturnType<typeof useTapOnce>;
}

/** The materia being typed, and what is wrong with it. */
export function useSubjectForm() {
  const [subject, setSubject, , subjectDirty] = useDraft("semester:subject", () => "");
  const [weekly, setWeekly, , weeklyDirty] = useDraft("semester:weekly", () => "");
  const [tried, setTried] = useState(false);
  return {
    subject,
    setSubject,
    weekly,
    setWeekly,
    tried,
    setTried,
    unsaved: subjectDirty || weeklyDirty,
  };
}

type SubjectForm = ReturnType<typeof useSubjectForm>;

export function useSubjectCheck(form: SubjectForm) {
  const { data, now } = useStore();
  const { subject, weekly, tried } = form;
  const same = data.activities.find((a) => sameName(a.name, subject));
  // A materia of an earlier cuatrimestre taken again: «Agregar» brings it back (SPEC §18).
  const again = same && isPastSubject(data, same.id, now) ? same : undefined;
  const repeated = !!same && !again;
  const field = useRef<HTMLInputElement>(null);
  // Blank means no weekly silo; otherwise a figure of at most a whole week (as in Materias).
  const hoursNum = parseHoursText(weekly);
  const hoursOk = weekly.trim() === "" || (hoursNum >= 0 && hoursNum <= 168);
  // Nothing readable in it (spaces, zero-width characters): said when typed or tried.
  const nameProblem = isBlank(subject) && (subject !== "" || tried) ? "Poné un nombre." : null;
  return { again, repeated, field, hoursOk, nameProblem };
}

type Check = ReturnType<typeof useSubjectCheck>;

function clear(form: SubjectForm) {
  form.setSubject("");
  form.setWeekly("");
  form.setTried(false);
}

/** Brings back a materia of an earlier cuatrimestre. */
function showAgain(form: SubjectForm, again: Activity, c: Context) {
  const minutes = Math.round(parseHoursText(form.weekly) * 60);
  c.dispatch({
    type: "batch",
    label: `volver a mostrar ${clipName(again.name, 24)}`,
    actions: [
      { type: "subjectShown", activityId: again.id, shown: true },
      ...(form.weekly.trim()
        ? [{ type: "weeklyStudy" as const, activityId: again.id, minutes }]
        : []),
    ],
  });
  clear(form);
  c.toast.show(`${clipName(again.name)} volvió de Anteriores`);
}

function create(name: string, weekly: string, c: Context) {
  const activity = {
    id: newId(),
    name,
    color: nextColor(c.data.activities),
    academic: true,
    kind: "materia" as const,
    maxSessionMinutes: 120,
    minBlockMinutes: 60,
  };
  const hoursPerWeek = parseHoursText(weekly);
  if (!(hoursPerWeek > 0)) {
    c.dispatch({ type: "saveActivity", activity });
    return;
  }
  // A weekly minimum is a weekly silo of one-hour sessions.
  const task: AppTask = {
    id: newId(),
    activityId: activity.id,
    title: `Estudio ${name}`,
    study: true,
    kind: "habit",
    // The exact total: the plan reserves it, the last session shorter (5h30 = 5 × 1 h + 30 min).
    estimateMinutes: Math.round(hoursPerWeek * 60),
    minMinutes: Math.round(hoursPerWeek * 60),
    sessionsPerWeek: Math.ceil(hoursPerWeek),
    sessionMinutes: 60,
    priority: 2,
    status: "active",
    units: [],
  };
  c.dispatch({ type: "saveTask", task, activity });
}

function addNow(form: SubjectForm, check: Check, c: Context, button: HTMLButtonElement) {
  const name = stripInvisible(form.subject);
  if (isBlank(name)) {
    form.setTried(true);
    c.askFocus(button);
    return;
  }
  if (!check.hoursOk) {
    focusFirstInvalid(button.closest(".card"));
    return;
  }
  if (check.repeated) return;
  if (check.again) {
    showAgain(form, check.again, c);
  } else {
    create(name, form.weekly, c);
    clear(form);
    c.toast.show(`${clipName(name)} agregada`);
  }
  // The button may be gone from under the keyboard: it goes back to the name field.
  check.field.current?.focus();
}

function nameFields(form: SubjectForm, check: Check, field: RefObject<HTMLInputElement | null>) {
  const { subject, weekly } = form;
  const { repeated, nameProblem, hoursOk } = check;
  return (
    <FieldRow>
      <TextField
        label="Materia"
        grow={2}
        inputRef={field}
        value={subject}
        maxLength={60}
        invalid={Boolean(nameProblem) || (repeated && subject.trim() !== "")}
        errorId={nameProblem ? "semester-blank-error" : "semester-name-error"}
        onChange={(e) => {
          form.setSubject(e.target.value);
          form.setTried(false);
        }}
        placeholder="Física II"
      />
      <TextField
        label="Estudio semanal"
        unit="h"
        inputMode="text"
        value={weekly}
        invalid={!hoursOk}
        errorId="semester-hours-error"
        onChange={(e) => {
          form.setWeekly(e.target.value);
        }}
      />
    </FieldRow>
  );
}

export function subjectFields(form: SubjectForm, check: Check, c: Context) {
  const typed = !!form.subject.trim();
  const { again, repeated, hoursOk } = check;
  const add = (e: MouseEvent<HTMLButtonElement>) => {
    const button = e.currentTarget;
    // Two taps in the same instant add one materia, not two.
    c.once(`subject:${form.subject}`, () => {
      addNow(form, check, c, button);
    });
  };
  return (
    <>
      {nameFields(form, check, check.field)}
      <Problem
        id="semester-hours-error"
        text={hoursOk ? null : "Poné horas de 0 a 168 (3, 3,5, 3h15 o 3:15)."}
      />
      <Problem id="semester-blank-error" text={check.nameProblem} />
      <Problem
        id="semester-name-error"
        text={repeated && typed ? "Ya hay una materia o rutina con ese nombre." : null}
      />
      {again && typed && (
        <p className="meta">
          {clipName(again.name)} está en Anteriores: «Agregar materia» la vuelve a mostrar, con lo
          que tenía.
        </p>
      )}
      <Actions>
        <button
          type="button"
          className="btn"
          disabled={repeated}
          aria-disabled={hoursOk ? undefined : true}
          onClick={add}
        >
          Agregar materia
        </button>
      </Actions>
    </>
  );
}
