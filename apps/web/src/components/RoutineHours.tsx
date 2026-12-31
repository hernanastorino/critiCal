import { useEffect, useRef, useState } from "react";
import {
  formOfWeek,
  HOURS_DAYS,
  type HoursForm,
  type HoursProblem,
  WEEK_STEP,
  type WeekDay,
  weekOfForm,
} from "../routineHours.js";

/** What the problems say, as one announcement: its own text when there is one, else a summary. */
export function hoursSummary(problems: HoursProblem[]): string | null {
  if (problems.length === 0) return null;
  return problems.length === 1
    ? (problems[0]?.text ?? null)
    : `Revisá los horarios: ${problems.map((p) => p.text).join(" ")}`;
}

/** Height of an hour in the week, in px: the whole day (0 to 24) fits a phone. */
const HOUR_PX = 14;
const DAY = 1440;
const HOUR_MARKS = [0, 3, 6, 9, 12, 15, 18, 21, 24];

/** «7:00», «22:30», «24:00»: what the block says and the screen reader reads. */
export const weekClock = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;

type Side = "start" | "end" | "move";

/** Where a drag of `side` by `delta` minutes leaves a franja, inside the day and never shorter than `min`. */
export function dragFranja(d: WeekDay, side: Side, delta: number, min: number): WeekDay {
  if (side === "start") return { ...d, start: Math.max(0, Math.min(d.start + delta, d.end - min)) };
  if (side === "end") return { ...d, end: Math.min(DAY, Math.max(d.end + delta, d.start + min)) };
  const move = Math.max(-d.start, Math.min(delta, DAY - d.end));
  return { ...d, start: d.start + move, end: d.end + move };
}

/** The arrow keys move a side, or the whole block, one step. */
const keyDelta = (key: string) =>
  key === "ArrowUp" ? -WEEK_STEP : key === "ArrowDown" ? WEEK_STEP : 0;

function Handle({
  corner,
  label,
  color,
  onDown,
  onKey,
}: {
  corner: "start" | "end";
  label: string;
  color: string;
  onDown: React.PointerEventHandler;
  onKey: React.KeyboardEventHandler;
}) {
  return (
    <button
      type="button"
      className={`week-handle week-handle-${corner}`}
      aria-label={label}
      onPointerDown={onDown}
      onKeyDown={onKey}
    >
      <span style={{ borderColor: color }} />
    </button>
  );
}

/**
 * The hours a routine may go, as a week (SPEC §18, «Horario en que puede ir la rutina»): one
 * block a day that drags by its corners (start, end) or whole, in steps of 30 minutes; a tap
 * on a day's name turns the day off, so the plan never puts the routine there. The chain joins
 * the days: moving one moves every day that goes. It writes the same `HoursForm` as before, so
 * reading, checking and saving stay in `readHours`.
 */
export function RoutineHours({
  form,
  onChange,
  problems,
  errorId,
  color = "#12A150",
  sessionMinutes,
}: {
  form: HoursForm;
  onChange: (f: HoursForm) => void;
  problems: HoursProblem[];
  errorId: string;
  /** The routine's colour, for its blocks. */
  color?: string;
  /** A franja never gets shorter than a session (whole steps). */
  sessionMinutes?: number;
}) {
  const seen = weekOfForm(form);
  const [linked, setLinked] = useState(seen.linked);
  const [selected, setSelected] = useState(1);
  const days = seen.days;
  // What was last written: two keys before a render both count (no stale week).
  const latest = useRef(days);
  latest.current = days;
  const min = Math.max(
    WEEK_STEP,
    Math.ceil((Number.isFinite(sessionMinutes) ? (sessionMinutes ?? 0) : 0) / WEEK_STEP) *
      WEEK_STEP,
  );
  const write = (next: WeekDay[], together = linked) => {
    latest.current = next;
    onChange(formOfWeek(next, together));
  };
  // A side or the whole block changes: on its day, or on every day that goes when joined.
  const apply = (weekday: number, side: Side, delta: number, from = latest.current) => {
    const base = from.at(weekday);
    if (!base) return;
    const moved = dragFranja(base, side, delta, min);
    write(
      from.map((d, w) =>
        w === weekday || (linked && d.on) ? { ...d, start: moved.start, end: moved.end } : d,
      ),
    );
    setSelected(weekday);
  };
  // The drag: pointer moves anywhere on the page count from where it went down.
  const drag = useRef<{ weekday: number; side: Side; y: number; days: WeekDay[] } | null>(null);
  const applyRef = useRef(apply);
  applyRef.current = apply;
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const g = drag.current;
      if (!g) return;
      const steps = Math.round(((e.clientY - g.y) * 60) / HOUR_PX / WEEK_STEP);
      applyRef.current(g.weekday, g.side, steps * WEEK_STEP, g.days);
    };
    const up = () => {
      drag.current = null;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, []);
  const down = (weekday: number, side: Side) => (e: React.PointerEvent) => {
    e.preventDefault();
    drag.current = { weekday, side, y: e.clientY, days };
    setSelected(weekday);
  };
  const key = (weekday: number, side: Side) => (e: React.KeyboardEvent) => {
    const delta = keyDelta(e.key);
    if (!delta) return;
    e.preventDefault();
    apply(weekday, side, delta);
  };
  const toggle = (weekday: number) => {
    const day = days.at(weekday);
    if (!day) return;
    // Back on while joined, a day takes the franja of the others.
    const other = days.find((d, w) => w !== weekday && d.on);
    const next = days.map((d, w) =>
      w !== weekday
        ? d
        : !d.on && linked && other
          ? { on: true, start: other.start, end: other.end }
          : { ...d, on: !d.on },
    );
    write(next);
    setSelected(weekday);
  };
  const toggleLink = () => {
    const together = !linked;
    setLinked(together);
    // Joining them: every day that goes takes the franja of the day last touched.
    const last = days.at(selected);
    const ref = last?.on ? last : days.find((d) => d.on);
    const next =
      together && ref
        ? days.map((d) => (d.on ? { ...d, start: ref.start, end: ref.end } : d))
        : days;
    write(next, together);
  };
  const shown = days.at(selected);
  const dayName = HOURS_DAYS.find((d) => d.weekday === selected)?.name ?? "";
  const readout = !shown
    ? ""
    : shown.on
      ? `${dayName.charAt(0).toUpperCase()}${dayName.slice(1)}: de ${weekClock(shown.start)} a ${weekClock(shown.end)}${linked ? ", todos los días igual" : ""}`
      : `${dayName.charAt(0).toUpperCase()}${dayName.slice(1)}: no va`;
  const height = 24 * HOUR_PX;
  return (
    <fieldset
      className="routine-hours routine-week"
      aria-describedby={problems.length ? errorId : undefined}
    >
      <legend>Horario en que puede ir la rutina</legend>
      <button
        type="button"
        className="routine-week-link"
        aria-pressed={linked}
        aria-label="Mismo horario todos los días"
        onClick={toggleLink}
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1" />
          <path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1" />
        </svg>
      </button>
      <div className="routine-week-grid">
        <span />
        {HOURS_DAYS.map((d) => {
          const on = !!days.at(d.weekday)?.on;
          return (
            <button
              key={d.weekday}
              type="button"
              className="routine-week-day"
              aria-pressed={on}
              aria-label={`${d.name}: ${on ? "va" : "no va"}`}
              onClick={() => {
                toggle(d.weekday);
              }}
            >
              {d.short.charAt(0)}
            </button>
          );
        })}
        <div className="routine-week-hours" style={{ height }} aria-hidden="true">
          {HOUR_MARKS.map((h) => (
            <span key={h} style={{ top: h * HOUR_PX }}>
              {h}
            </span>
          ))}
        </div>
        {HOURS_DAYS.map((d) => {
          const day = days.at(d.weekday);
          const on = !!day?.on;
          return (
            <div
              key={d.weekday}
              className={`routine-week-col${on ? "" : " off"}`}
              style={{ height, ["--hour" as string]: `${HOUR_PX * 3}px` }}
            >
              {day && on && (
                <div
                  className={`routine-week-block${selected === d.weekday ? " selected" : ""}`}
                  style={{
                    top: (day.start / 60) * HOUR_PX,
                    height: ((day.end - day.start) / 60) * HOUR_PX,
                    background: color,
                    ["--c" as string]: color,
                  }}
                >
                  <Handle
                    corner="start"
                    color={color}
                    label={`Inicio, ${d.name}: ${weekClock(day.start)}`}
                    onDown={down(d.weekday, "start")}
                    onKey={key(d.weekday, "start")}
                  />
                  <button
                    type="button"
                    className="week-move"
                    aria-label={`Mover ${d.name}: de ${weekClock(day.start)} a ${weekClock(day.end)}`}
                    onPointerDown={down(d.weekday, "move")}
                    onKeyDown={key(d.weekday, "move")}
                  >
                    <span>{weekClock(day.start)}</span>
                    <span>{weekClock(day.end)}</span>
                  </button>
                  <Handle
                    corner="end"
                    color={color}
                    label={`Fin, ${d.name}: ${weekClock(day.end)}`}
                    onDown={down(d.weekday, "end")}
                    onKey={key(d.weekday, "end")}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
      <p className="meta routine-week-readout" aria-live="polite">
        {readout}
      </p>
    </fieldset>
  );
}
