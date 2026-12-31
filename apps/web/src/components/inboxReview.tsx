import { clipName, dayAndTime, hours } from "../format.js";
import type { AppTask } from "../model.js";
import { earlyTripText } from "../planning.js";
import { hoursRange, type preferenceMisfits } from "../preferredHours.js";
import type { useStore } from "../store.js";
import type { useInboxAnswers } from "./useUndoable.js";

type Store = ReturnType<typeof useStore>;
type Data = Store["data"];
type Answers = ReturnType<typeof useInboxAnswers>;
type OnRoutine = (activityId: string, page?: "subjects" | "routines") => void;

export function reviewSection({
  review,
  data,
  tz,
  answers,
  setEditing,
}: {
  review: AppTask[];
  data: Data;
  tz: string;
  answers: Answers;
  setEditing: (t: AppTask) => void;
}) {
  return (
    <>
      {review.length > 0 && <div className="section-title">Detectado en tu calendario</div>}
      {review.map((t) => (
        <div
          key={t.id}
          className="card"
          data-block-id={t.id}
          style={{ ["--c" as string]: data.activities.find((a) => a.id === t.activityId)?.color }}
        >
          <div className="title">{t.title}</div>
          <p className="meta">
            {data.activities.find((a) => a.id === t.activityId)?.name} ·{" "}
            {t.deadline ? dayAndTime(tz, t.deadline) : ""} · le planifico {hours(t.estimateMinutes)}{" "}
            (mínimo {hours(t.minMinutes)})
          </p>
          <div className="row">
            <button
              type="button"
              className="btn"
              onClick={() => {
                answers.ignore(t);
              }}
            >
              Ignorar
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setEditing(t);
              }}
            >
              Ajustar
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                answers.keep(t);
              }}
            >
              Planificar así
            </button>
          </div>
        </div>
      ))}
    </>
  );
}

export function misfitSection({
  misfits,
  onRoutine,
}: {
  misfits: ReturnType<typeof preferenceMisfits>;
  onRoutine?: OnRoutine;
}) {
  return (
    <>
      {misfits.length > 0 && <div className="section-title">Franja de rutina</div>}
      {misfits.map((m) => (
        <div
          key={m.activity.id}
          className="card"
          data-block-id={m.activity.id}
          style={{ ["--c" as string]: m.activity.color }}
        >
          <div className="title">{m.activity.name}</div>
          <p className="meta">
            Preferís {hoursRange(m.preferred)}, pero solo puede ir {m.allowed}.
          </p>
          {onRoutine && (
            <button
              type="button"
              className="btn small"
              onClick={() => {
                onRoutine(m.activity.id, m.activity.kind === "rutina" ? "routines" : "subjects");
              }}
            >
              Editar rutina
            </button>
          )}
        </div>
      ))}
    </>
  );
}

export function routineShortSection({
  routineShort,
  data,
  onRoutine,
}: {
  routineShort: Store["routineShort"];
  data: Data;
  onRoutine?: OnRoutine;
}) {
  return (
    <>
      {routineShort.length > 0 && <div className="section-title">Rutina que no entra</div>}
      {routineShort.map((r) => (
        <div
          key={r.activityId}
          className="card"
          data-block-id={r.activityId}
          style={{ ["--c" as string]: data.activities.find((a) => a.id === r.activityId)?.color }}
        >
          <div className="title">
            {r.name}: esta semana entra {r.placed} de {r.wanted}
          </div>
          {onRoutine && (
            <button
              type="button"
              className="btn small"
              onClick={() => {
                onRoutine(r.activityId, "routines");
              }}
            >
              Editar rutina
            </button>
          )}
        </div>
      ))}
    </>
  );
}

export function earlySection({ earlyTrips, tz }: { earlyTrips: Store["earlyTrips"]; tz: string }) {
  return (
    <>
      {earlyTrips.length > 0 && <div className="section-title">Traslado antes de levantarte</div>}
      {earlyTrips.map((t) => (
        <div key={t.event.id} className="card" data-block-id={t.event.id}>
          <div className="title">
            {clipName(t.event.title)} · {dayAndTime(tz, t.event.start)}
          </div>
          <p className="meta">{earlyTripText(tz, t)}</p>
        </div>
      ))}
    </>
  );
}
