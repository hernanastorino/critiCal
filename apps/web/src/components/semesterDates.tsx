import { useState } from "react";
import { useDraft } from "../drafts.js";
import { addDays, localParts, zonedInstant } from "../engine.js";
import { dayDate } from "../format.js";
import { holidaysBetween } from "../holidays.js";
import { dateError, deadlineMaxYear } from "../limits.js";
import { useStore } from "../store.js";
import { focusFirstInvalid, Problem, type useFocusInvalid } from "./fields.js";
import type { useToast } from "./Toast.js";
import { Actions, FieldRow, TextField } from "./ui/field.js";

/** The longest a semester may last: a year (an end typed with the wrong year says so). */
const SEMESTER_MAX_DAYS = 366;

const noDate = "Esa fecha no existe.";

interface Dates {
  start: string;
  end: string;
  today: string;
  startProblem: string | null;
  endProblem: string | null;
}

/** What is wrong with the two dates together, if anything. */
function rangeError({ start, end, today, startProblem, endProblem }: Dates): string | null {
  if (start && end && end < start) return "«Termina» no puede ser anterior a «Empieza».";
  const length = lengthError(start, end, startProblem || endProblem);
  if (length) return length;
  if (end && !endProblem && end < today)
    return "Ese cuatrimestre ya terminó: poné una fecha de «Termina» de hoy en adelante.";
  return null;
}

function lengthError(start: string, end: string, problem: string | null): string | null {
  if (!start || !end || problem) return null;
  if (end > addDays(start, SEMESTER_MAX_DAYS))
    return "Un cuatrimestre dura como mucho 12 meses: revisá la fecha de «Termina».";
  // One day is not a cuatrimestre, and one already over plans nothing.
  return end === start
    ? "Un cuatrimestre dura más de un día: «Termina» tiene que ser después de «Empieza»."
    : null;
}

function dateProblem(unreal: boolean, date: string, now: number, missing: string, tried: boolean) {
  return (unreal ? noDate : dateError(date, now)) ?? (tried && !date ? missing : null);
}

/** The two dates of the cuatrimestre, as typed, and what is wrong with them. */
export function useSemesterDates() {
  const { data, now } = useStore();
  const today = localParts(data.settings.timezone, now).date;
  const semester = data.preferences?.semester;
  const [start, setStart, startSaved] = useDraft("semester:start", () => semester?.start ?? today);
  const [end, setEnd, endSaved] = useDraft("semester:end", () => semester?.end ?? "");
  // Dates are saved with their button.
  const unsaved = start !== (semester?.start ?? today) || end !== (semester?.end ?? "");
  // Both dates are needed: an empty start would mean "from year 0".
  /** A date the browser holds but cannot read (31/02): its value is empty, though typed. */
  const [unreal, setUnreal] = useState({ start: false, end: false });
  /** A save was tried with something left empty: what is missing is said now. */
  const [tried, setTried] = useState(false);
  const startProblem = dateProblem(unreal.start, start, now, "Poné la fecha de inicio.", tried);
  const endProblem = dateProblem(unreal.end, end, now, "Poné la fecha en que termina.", tried);
  const rangeProblem = rangeError({ start, end, today, startProblem, endProblem });
  const type = (which: "start" | "end", input: HTMLInputElement) => {
    (which === "start" ? setStart : setEnd)(input.value);
    setTried(false);
    setUnreal((u) => ({ ...u, [which]: input.validity.badInput }));
  };
  return {
    start,
    end,
    startSaved,
    endSaved,
    unsaved,
    startProblem,
    endProblem,
    rangeProblem,
    type,
    setTried,
  };
}

type DatesForm = ReturnType<typeof useSemesterDates>;

interface Context {
  now: number;
  tz: string;
  askFocus: ReturnType<typeof useFocusInvalid>;
  toast: ReturnType<typeof useToast>;
  save: (start: string, end: string) => void;
}

function saveDates(d: DatesForm, c: Context, button: HTMLButtonElement) {
  if (!d.start || !d.end) {
    d.setTried(true);
    c.askFocus(button);
    return;
  }
  if (d.rangeProblem || d.startProblem || d.endProblem) {
    focusFirstInvalid(button.closest(".card"));
    return;
  }
  c.save(d.start, d.end);
  d.startSaved(d.start);
  d.endSaved(d.end);
  c.toast.show("Fechas guardadas");
}

export function datesFields(d: DatesForm, c: Context) {
  const max = `${deadlineMaxYear(c.now)}-12-31`;
  const invalid = d.rangeProblem || d.startProblem || d.endProblem;
  return (
    <>
      <FieldRow>
        <TextField
          label="Empieza"
          type="date"
          value={d.start}
          min="2000-01-01"
          max={max}
          invalid={!!d.startProblem}
          errorId="semester-start-error"
          onChange={(e) => {
            d.type("start", e.target);
          }}
        />
        <TextField
          label="Termina"
          type="date"
          value={d.end}
          min="2000-01-01"
          max={max}
          invalid={Boolean(d.rangeProblem) || Boolean(d.endProblem)}
          errorId={d.endProblem ? "semester-end-date-error" : "semester-end-error"}
          onChange={(e) => {
            d.type("end", e.target);
          }}
        />
      </FieldRow>
      <Problem id="semester-start-error" text={d.startProblem} />
      <Problem id="semester-end-date-error" text={d.endProblem} />
      <Problem id="semester-end-error" text={d.rangeProblem} />
      <Actions>
        <button
          type="button"
          className="btn"
          aria-disabled={invalid ? true : undefined}
          onClick={(e) => {
            saveDates(d, c, e.currentTarget);
          }}
        >
          Guardar fechas
        </button>
      </Actions>
    </>
  );
}

/** The holidays inside the dates typed, once they make sense. */
export function holidaysNote(d: DatesForm, tz: string) {
  const { start, end } = d;
  const valid = start && end && end >= start && !d.startProblem && !d.endProblem;
  const holidays = valid ? holidaysBetween(start, end) : [];
  return (
    holidays.length > 0 && (
      <p className="meta">
        Feriados:{" "}
        {holidays.map((h) => `${dayDate(tz, zonedInstant(tz, h.date, 720))} ${h.name}`).join(" · ")}
      </p>
    )
  );
}
