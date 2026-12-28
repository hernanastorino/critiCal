import { useRef, useState } from "react";
import { awakeProblem, bedPassedProblem } from "../dayLength.js";
import { localParts } from "../engine.js";
import { hhmmToMinutes, minutesToHhmm, parseClock } from "../format.js";
import { holidaysBetween } from "../holidays.js";
import { useStore } from "../store.js";
import { Problem, useFocusInvalid } from "./fields.js";
import { SettingsIcons as I } from "./icons.js";
import { Actions, FieldRow, TextField } from "./ui/field.js";

type Data = ReturnType<typeof useStore>["data"];

/** Today's wake and bed as the routine (or today's override) has them. */
function usualDay(data: Data, now: number) {
  const tz = data.settings.timezone;
  const today = localParts(tz, now).date;
  const override = data.overrides.find((o) => o.date === today);
  // Same routine the planner uses: holidays are Sundays unless turned off.
  const holiday =
    data.preferences?.holidaysOff !== false && holidaysBetween(today, today).length > 0;
  const base =
    data.settings.week[override?.asWeekday ?? (holiday ? 0 : localParts(tz, now).weekday)];
  return {
    tz,
    today,
    override,
    defaultWake: minutesToHhmm(override?.wake ?? base?.wake ?? 480),
    defaultBed: minutesToHhmm(override?.bed ?? base?.bed ?? 0),
  };
}

/** What is wrong with the hours typed for today, if anything. */
function dayProblem(
  typed: { wake: string; bed: string },
  usual: { defaultWake: string; defaultBed: string },
  minuteOfDay: number,
) {
  const { wake, bed } = typed;
  // A wake-up typed here is today's: it cannot be later than now (a night
  // shift is set up in «Mi semana»). The untouched routine time is not checked.
  const woke = parseClock(wake);
  const future =
    wake !== usual.defaultWake && woke !== null && woke > minuteOfDay
      ? `Todavía no son las ${wake}.`
      : null;
  const over = bed !== usual.defaultBed ? bedPassedProblem(wake, bed, minuteOfDay) : null;
  return future ?? awakeProblem(wake, bed) ?? over;
}

/** The fields of the «Hoy» card, kept while Ajustes is open. */
export function useToday() {
  const { data, now, dispatch } = useStore();
  const usual = usualDay(data, now);
  // Untouched fields follow the routine (e.g. holidays switched on or off here).
  const [wakeEdit, setWake] = useState<string | null>(null);
  const [bedEdit, setBed] = useState<string | null>(null);
  const wake = wakeEdit ?? usual.defaultWake;
  const bed = bedEdit ?? usual.defaultBed;
  // Shown once «Reacomodar hoy» is refused; typing in either field clears it.
  const [dayError, setDayError] = useState<string | null>(null);
  const focusInvalid = useFocusInvalid();
  const replanned = useRef(false);
  // «Hoy» edited and not applied counts like a draft: Escape, ✕ and the backdrop ask first.
  const edited = wake !== usual.defaultWake || bed !== usual.defaultBed;
  const apply = (button: HTMLButtonElement, done: () => void) => {
    const problem = dayProblem({ wake, bed }, usual, localParts(usual.tz, now).minuteOfDay);
    if (problem) {
      setDayError(problem);
      // The fields are marked once drawn: the first one gets the focus then.
      focusInvalid(button);
      return;
    }
    // A double tap would apply it twice (two «Deshacer» for one change).
    if (replanned.current) return;
    replanned.current = true;
    dispatch({
      type: "override",
      // Keep whatever else today's override says (its routine).
      override: {
        ...usual.override,
        date: usual.today,
        wake: hhmmToMinutes(wake),
        bed: hhmmToMinutes(bed),
      },
    });
    done();
  };
  const type = (set: (v: string) => void, value: string) => {
    set(value);
    setDayError(null);
  };
  return {
    wake,
    bed,
    dayError,
    edited,
    apply,
    typeWake: (v: string) => {
      type(setWake, v);
    },
    typeBed: (v: string) => {
      type(setBed, v);
    },
  };
}

export function todayCard(t: ReturnType<typeof useToday>, done: () => void) {
  return (
    <div className="card today">
      <h3>
        <I.sun /> Hoy
      </h3>
      <p className="meta">Si cambia, el día se reacomoda.</p>
      <FieldRow>
        <TextField
          label="Me levanté a las"
          className="time-field"
          type="time"
          value={t.wake}
          invalid={!!t.dayError}
          errorId="day-error"
          onChange={(e) => {
            t.typeWake(e.target.value);
          }}
        />
        <TextField
          label="Me acuesto a las"
          className="time-field"
          type="time"
          value={t.bed}
          invalid={!!t.dayError}
          errorId="day-error"
          onChange={(e) => {
            t.typeBed(e.target.value);
          }}
        />
      </FieldRow>
      <Problem id="day-error" text={t.dayError} />
      <Actions>
        <button
          type="button"
          className="btn primary"
          onClick={(e) => {
            t.apply(e.currentTarget, done);
          }}
        >
          Reacomodar hoy
        </button>
      </Actions>
    </div>
  );
}
