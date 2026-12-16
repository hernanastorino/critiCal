import { HOURS_DAYS, type HoursField, type HoursForm, type HoursProblem } from "../routineHours.js";
import { FieldRow, TextField } from "./ui/field.js";

/** What the problems say, as one announcement: its own text when there is one, else a summary. */
export function hoursSummary(problems: HoursProblem[]): string | null {
  if (problems.length === 0) return null;
  return problems.length === 1
    ? (problems[0]?.text ?? null)
    : `Revisá los horarios: ${problems.map((p) => p.text).join(" ")}`;
}

function Pair({
  label,
  name,
  value,
  onChange,
  problems,
  field,
  errorId,
  onEnter,
  canBeOff = false,
}: {
  label?: string;
  name: string;
  value: HoursField;
  onChange: (v: HoursField) => void;
  problems: HoursProblem[];
  field: string;
  errorId: string;
  onEnter?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  /** A day of its own can be «No ese día»: the routine does not go that day. */
  canBeOff?: boolean;
}) {
  const bad = (side: "from" | "to") => problems.some((p) => p.field === `${field}-${side}`);
  const set = (side: "from" | "to", v: string) => {
    onChange(side === "from" ? { ...value, from: v } : { ...value, to: v });
  };
  return (
    <FieldRow className="fields">
      {label && <span className="grid3-label hours-day">{label}</span>}
      {(["from", "to"] as const).map((side) => (
        <TextField
          key={side}
          label={side === "from" ? "Desde" : "Hasta"}
          name={[side === "from" ? "Desde" : "Hasta", name].filter(Boolean).join(", ")}
          inputMode="numeric"
          placeholder={side === "from" ? "7:00" : "19:30"}
          value={value.off ? "" : side === "from" ? value.from : value.to}
          disabled={value.off}
          invalid={bad(side)}
          errorId={errorId}
          onKeyDown={onEnter}
          onChange={(e) => {
            set(side, e.target.value);
          }}
        />
      ))}
      {canBeOff && (
        <label className="day-off">
          <input
            type="checkbox"
            checked={!!value.off}
            aria-label={`No ese día: ${name}`}
            onChange={(e) => {
              onChange({ ...value, off: e.target.checked });
            }}
          />
          <span aria-hidden="true">No</span>
        </label>
      )}
    </FieldRow>
  );
}

/**
 * The valid hours of a routine: «Desde» and «Hasta» for every day, and «Distinto según el
 * día» to give some days their own. Empty is no limit. The errors come from `readHours`;
 * they are one announcement (`errorId`), written by the form that holds this.
 */
export function RoutineHours({
  form,
  onChange,
  problems,
  errorId,
  onEnter,
}: {
  form: HoursForm;
  onChange: (f: HoursForm) => void;
  problems: HoursProblem[];
  errorId: string;
  onEnter?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
}) {
  return (
    <fieldset className="routine-hours">
      <legend className="meta">Horario válido (vacío: a cualquier hora)</legend>
      <Pair
        name={form.perDay ? "los demás días" : "todos los días"}
        value={form.all}
        onChange={(all) => {
          onChange({ ...form, all });
        }}
        problems={problems}
        field="all"
        errorId={errorId}
        onEnter={onEnter}
      />
      <label className="check">
        <input
          type="checkbox"
          checked={form.perDay}
          onChange={(e) => {
            onChange({ ...form, perDay: e.target.checked });
          }}
        />
        <span>Distinto según el día</span>
      </label>
      {form.perDay && (
        <>
          <p className="meta routine-hours-note">
            Un día vacío usa el horario de arriba. «No»: ese día la rutina no va.
          </p>
          {HOURS_DAYS.map((d) => (
            <Pair
              key={d.weekday}
              label={d.short}
              name={d.name}
              value={form.days[d.weekday] ?? { from: "", to: "" }}
              onChange={(v) => {
                onChange({ ...form, days: form.days.map((x, i) => (i === d.weekday ? v : x)) });
              }}
              problems={problems}
              field={`day-${d.weekday}`}
              errorId={errorId}
              onEnter={onEnter}
              canBeOff
            />
          ))}
        </>
      )}
    </fieldset>
  );
}
