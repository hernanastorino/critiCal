import { useState } from "react";
import { addDays, localParts, type StartAfter, zonedInstant } from "../engine.js";
import { dayDate } from "../format.js";
import { FieldRow, SelectField, TextField } from "./ui/field.js";

type Mode = "inherit" | "now" | "date" | "in" | "before";

const modeOf = (v: StartAfter | undefined | null, inherits: boolean): Mode =>
  !v ? (inherits ? "inherit" : "now") : "now" in v ? "now" : "date" in v ? "date" : "before";

/** A rule in a few words, for «Igual que la materia (…)». */
export function describeStart(rule: StartAfter, tz: string): string {
  if ("now" in rule) return "ya";
  if ("daysBefore" in rule) return `${rule.daysBefore} días antes de la entrega`;
  return `desde el ${dayDate(tz, zonedInstant(tz, rule.date, 720))}`;
}

/** Whole days from 0 to a year, or undefined. */
const count = (s: string) => {
  // Blank is not 0: an emptied field must not silently mean «today».
  if (s.trim() === "") return undefined;
  const n = Number(s);
  return Number.isInteger(n) && n >= 0 && n <= 365 ? n : undefined;
};

interface Typed {
  mode: Mode;
  date: string;
  days: string;
  inDays: string;
}

/** The rule what was typed stands for; `null` when it is not valid yet. */
function ruleOf(t: Typed, inherits: boolean, today: string): StartAfter | undefined | null {
  if (t.mode === "inherit") return undefined;
  // «Ya» against a materia rule has to be said explicitly.
  if (t.mode === "now") return inherits ? { now: true } : undefined;
  if (t.mode === "date") return t.date ? { date: t.date } : null;
  const before = t.mode === "before";
  const n = count(before ? t.days : t.inDays);
  if (n === undefined) return null;
  return before ? { daysBefore: n } : { date: addDays(today, n) };
}

function isBad({ mode, date, days, inDays }: Typed) {
  if (mode === "in") return count(inDays) === undefined;
  if (mode === "before") return count(days) === undefined;
  return mode === "date" && !date;
}

const initialDate = (v: StartAfter | undefined | null, today: string) =>
  v && "date" in v ? v.date : addDays(today, 7);

const initialDays = (v: StartAfter | undefined | null) =>
  v && "daysBefore" in v ? String(v.daysBefore) : "4";

/** «Dentro de N días», with the day it lands on. */
function inDaysInput(tz: string, today: string, value: string, type: (v: string) => void) {
  const n = count(value);
  return (
    <span className="inline">
      <span>Dentro de</span>
      <input
        inputMode="numeric"
        aria-label="Dentro de cuántos días"
        aria-invalid={n === undefined ? true : undefined}
        value={value}
        onChange={(e) => {
          type(e.target.value);
        }}
      />
      <span>
        días
        {n === undefined
          ? ""
          : ` (desde el ${dayDate(tz, zonedInstant(tz, addDays(today, n), 720))})`}
      </span>
    </span>
  );
}

function daysBeforeInput(value: string, type: (v: string) => void) {
  return (
    <span className="inline">
      <input
        inputMode="numeric"
        aria-label="Cuántos días antes de la entrega"
        aria-invalid={count(value) === undefined ? true : undefined}
        value={value}
        onChange={(e) => {
          type(e.target.value);
        }}
      />
      <span>días antes de la entrega</span>
    </span>
  );
}

/**
 * «Puedo empezar» (SPEC §18.7): right away, from a date, in N days (saved as that date,
 * so it does not move each day) or N days before the deadline (moves with it).
 * `null` means what was typed is not valid yet: the form must not save it as «Ya».
 */
export function StartAfterField({
  value,
  onChange,
  tz,
  now,
  label = "Puedo empezar",
  inherited,
  invalid,
  describedBy,
  summary,
}: {
  value: StartAfter | undefined | null;
  onChange: (v: StartAfter | undefined | null) => void;
  tz: string;
  now: number;
  label?: string;
  /** A task of a materia with a rule: that rule, in words; «Igual que la materia» is offered. */
  inherited?: string;
  /** The form says this field is wrong (its own text is `describedBy`): marked, focusable. */
  invalid?: boolean;
  describedBy?: string;
  /** The form already announces its errors in one summary: no alert of its own here. */
  summary?: boolean;
}) {
  const today = localParts(tz, now).date;
  const [mode, setMode] = useState<Mode>(modeOf(value, inherited !== undefined));
  const [date, setDate] = useState(() => initialDate(value, today));
  const [days, setDays] = useState(() => initialDays(value));
  const [inDays, setInDays] = useState("10");
  const emit = (m: Mode, d = date, b = days, i = inDays) => {
    onChange(ruleOf({ mode: m, date: d, days: b, inDays: i }, inherited !== undefined, today));
  };
  const bad = isBad({ mode, date, days, inDays });
  return (
    <div className="start-after">
      <FieldRow>
        <SelectField
          label={label}
          grow={2}
          invalid={invalid}
          errorId={describedBy}
          value={mode}
          onChange={(e) => {
            const m = e.target.value as Mode;
            setMode(m);
            emit(m);
          }}
        >
          {inherited !== undefined && (
            <option value="inherit">Igual que la materia ({inherited})</option>
          )}
          <option value="now">Ya</option>
          <option value="date">Desde una fecha</option>
          <option value="in">Dentro de unos días</option>
          <option value="before">Unos días antes de la entrega</option>
        </SelectField>
        {mode === "date" && (
          <TextField
            label="Desde el día"
            type="date"
            value={date}
            min="2000-01-01"
            invalid={!date}
            onChange={(e) => {
              setDate(e.target.value);
              emit("date", e.target.value);
            }}
          />
        )}
      </FieldRow>
      {mode === "in" &&
        inDaysInput(tz, today, inDays, (v) => {
          setInDays(v);
          emit("in", date, days, v);
        })}
      {mode === "before" &&
        daysBeforeInput(days, (v) => {
          setDays(v);
          emit("before", date, v);
        })}
      {bad && (
        <p className="meta flush" role={summary ? undefined : "alert"}>
          {mode === "date" ? "Elegí un día." : "Poné un número entero de días, de 0 a 365."}
        </p>
      )}
    </div>
  );
}
