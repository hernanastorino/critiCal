import { type CSSProperties, useState } from "react";
import { localParts, MINUTE, zonedInstant } from "../engine.js";
import { clipName, dayAndTime, hhmmToMinutes, time, weekdayShort } from "../format.js";
import { eventsUnder, mealOutOfOrder, wakingDay } from "../planning.js";
import { useStore } from "../store.js";
import { BubbleDialog, cardTop } from "./BubbleDialog.js";
import { FieldRow, TextField } from "./ui/field.js";
import { awakeSaid, MEAL_ORDER_SAID, type MealBubble, mealName } from "./weekShared.js";

/**
 * A meal's time and why it is there; move it that day to any time, skip it that day
 * («Hoy no»), or go to where its usual time is set.
 */
export function MealCard({
  bubble,
  onClose,
  onSettings,
  onSaid,
  onRestore,
}: {
  bubble: MealBubble;
  /** Brings back a meal skipped for that day. */
  onRestore: (meal: MealBubble["meal"]) => void;
  onClose: () => void;
  onSettings: () => void;
  /** Tells what was done (the app offers its «Deshacer»); `at` is where the meal was. */
  onSaid: (said: string, at?: number) => void;
}) {
  const { data, now, dispatch } = useStore();
  const tz = data.settings.timezone;
  const { meal } = bubble;
  const past = meal.at.end <= now;
  const kind = meal.kind;
  const name = mealName(meal);
  const [at, setAt] = useState(time(tz, meal.at.start));
  const left = Math.min(Math.max(16, bubble.x - 130), window.innerWidth - 276);
  const top = cardTop(bubble.y, 260);
  // Within that day's waking hours, whole: a meal at 00:30 or one at 23:59 that runs
  // past bedtime would fall off the calendar.
  // As the planner sees that day: a holiday's routine, a late night's wake-up.
  const { wake, bed } = wakingDay(data, now, meal.date);
  const length = (meal.at.end - meal.at.start) / MINUTE;
  // Minutes since that day's midnight: a time before waking up that still fits before
  // bedtime is after midnight (00:30 in a day awake until 02:00 is 24:30).
  const minuteOf = (hhmm: string) => {
    const m = hhmmToMinutes(hhmm);
    return m < wake && m + 1440 + length <= bed ? m + 1440 : m;
  };
  const [moveError, setMoveError] = useState<string | null>(null);
  // The events at its time: it can be eaten during them, and then it is not drawn.
  const under = eventsUnder(data, meal.at);
  const underName = namesOf(under);
  const today = meal.date === localParts(tz, now).date;
  const dayWord = today ? "Hoy" : `El ${weekdayShort(tz, meal.at.start)}`;
  const choose = (
    choice: { start?: number; skip?: boolean; during?: { start: number; end: number } },
    said: string,
  ) => {
    if (!kind) return;
    const before = data.mealChoices?.find((c) => c.date === meal.date && c.kind === kind);
    // Skipping a meal that was moved, or eating it during an event, keeps its time, to
    // come back to it.
    const kept = choice.skip || choice.during ? before?.start : undefined;
    dispatch({
      type: "mealChoice",
      date: meal.date,
      kind,
      ...(kept !== undefined ? { start: kept } : {}),
      ...choice,
    });
    onClose();
    onSaid(said, meal.at.start);
  };
  const style = { left, top, ["--c" as string]: "var(--meal)" };
  if (bubble.skipped)
    return skippedCard({
      name,
      dayWord,
      style,
      onClose,
      onRestore: () => {
        onRestore(meal);
      },
    });
  const moveTo = () => {
    if (!kind || !at) return;
    const start = minuteOf(at);
    // The same time is no move.
    if (zonedInstant(tz, meal.date, start) === meal.at.start) {
      onClose();
      return;
    }
    if (start < wake || start + length > bed) {
      setMoveError(awakeSaid({ wake, bed }, length));
      return;
    }
    if (mealOutOfOrder(data, now, meal.date, kind, start, length)) {
      setMoveError(MEAL_ORDER_SAID);
      return;
    }
    choose({ start }, `${name} a las ${at}, solo ese día`);
  };
  const eatDuring = () => {
    const midnight = zonedInstant(tz, meal.date, 0);
    const minute = (t: number) => Math.round((t - midnight) / MINUTE);
    choose(
      { during: { start: minute(meal.at.start), end: minute(meal.at.end) } },
      `${name} durante ${underName} · vuelve si ese rato queda libre`,
    );
  };
  const skip = () => {
    choose(
      { skip: true },
      `${dayWord} no ${name.toLowerCase()} · ${
        today ? "reacomodá hoy para usar ese rato" : "el plan usa ese rato"
      }`,
    );
  };
  return (
    <BubbleDialog label={name} onClose={onClose} style={style}>
      <div className="bubble">
        <h3>{name}</h3>
        <p>
          {dayAndTime(tz, meal.at.start)} – {time(tz, meal.at.end)}
        </p>
        {whyThere(meal, tz)}
        {past && <p className="meta">Ya pasó: no se puede mover ni sacar.</p>}
        {kind && !past && (
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                moveTo();
              }}
            >
              <FieldRow>
                <TextField
                  label="Mover a"
                  name={`Mover ${name.toLowerCase()} a`}
                  type="time"
                  className="time-field"
                  value={at}
                  invalid={!!moveError}
                  onChange={(e) => {
                    setAt(e.target.value);
                    setMoveError(null);
                  }}
                />
                <button type="submit" className="btn small" disabled={!at}>
                  Mover
                </button>
              </FieldRow>
            </form>
            {moveError && (
              <p className="meta" role="alert">
                {moveError}
              </p>
            )}
            <div className="row">
              <button type="button" className="btn small" onClick={skip}>
                {dayWord} no {name.toLowerCase()}
              </button>
              {under.length > 0 && (
                <button
                  type="button"
                  className="btn small"
                  aria-label={`${name} durante ${underName}`}
                  onClick={eatDuring}
                >
                  Durante {underName}
                </button>
              )}
              {meal.chosen && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => {
                    choose({}, `${name} vuelve a su hora de siempre`);
                  }}
                >
                  A su hora
                </button>
              )}
            </div>
          </>
        )}
        <button type="button" className="more link-btn" onClick={onSettings}>
          Cambiar hora y duración de siempre ›
        </button>
      </div>
    </BubbleDialog>
  );
}

/** How the card calls what is at the meal's time. */
const namesOf = (under: ReturnType<typeof eventsUnder>) =>
  under.length === 1 ? `«${clipName(under.at(0)?.title ?? "", 24)}»` : "esos eventos";

/** Why the meal is at this time, when it is not at its usual one. */
function whyThere(meal: MealBubble["meal"], tz: string) {
  if (meal.chosen) return <p>La pusiste vos a esta hora, solo este día.</p>;
  if (meal.overlapping)
    return (
      <p>
        No hay un rato libre cerca de las {time(tz, meal.preferred.start)}: quedó encima de lo fijo.
        Dejala ahí o movela a cualquier hora.
      </p>
    );
  return (
    meal.at.start !== meal.preferred.start && (
      <p>
        Se corrió de las {time(tz, meal.preferred.start)}: a esa hora hay algo fijo o un bloque
        fijado.
      </p>
    )
  );
}

/** A meal skipped for that day: the card offers to bring it back. */
function skippedCard({
  name,
  dayWord,
  style,
  onClose,
  onRestore,
}: {
  name: string;
  dayWord: string;
  style: CSSProperties;
  onClose: () => void;
  onRestore: () => void;
}) {
  return (
    <BubbleDialog label={name} onClose={onClose} style={style}>
      <div className="bubble">
        <h3>{name}</h3>
        <p>
          {dayWord} no {name.toLowerCase()}
        </p>
        <div className="row">
          <button
            type="button"
            className="btn small"
            onClick={() => {
              onClose();
              onRestore();
            }}
          >
            Volver a ponerlo
          </button>
        </div>
      </div>
    </BubbleDialog>
  );
}
