import { subjectName } from "../calendars.js";
import { dayAndTime } from "../format.js";
import type { AppTask } from "../model.js";
import type { newSpots } from "../places.js";
import type { useStore } from "../store.js";
import type { newClassTitles, pendingSplits, unsortedActivities } from "../subjects.js";
import { SplitCard } from "./inboxCards.js";
import { Loading } from "./Loading.js";
import { SubjectSearch } from "./SubjectSearch.js";
import type { useInboxAnswers } from "./useUndoable.js";
import { WhereCard } from "./WhereCard.js";

type Store = ReturnType<typeof useStore>;
type Data = Store["data"];
type Answers = ReturnType<typeof useInboxAnswers>;
type Move = NonNullable<Data["movedEvents"]>[number] & { event: Data["events"][number] };

export function emptyNote({ onWeek }: { onWeek?: () => void }) {
  return (
    <>
      {
        // An empty screen says what goes here and where to go next (SPEC §14).
        <div className="empty">
          <p>Todo al día ✓</p>
          <p className="meta">
            Acá aparece lo que necesita una decisión tuya: eventos para mover, comidas sin lugar y
            cómo te fue.
          </p>
          {onWeek && (
            <button type="button" className="btn" onClick={onWeek}>
              Ver mi semana
            </button>
          )}
        </div>
      }
    </>
  );
}

export function movedSection({
  moves,
  tz,
  answers,
}: {
  moves: Move[];
  tz: string;
  answers: Answers;
}) {
  return (
    <>
      {moves.length > 0 && <div className="section-title">Para mover en tu calendario</div>}
      {moves.map((m) => (
        <div key={m.eventId} className="card" data-block-id={`moved:${m.eventId}`}>
          <div className="title">{m.event.title}</div>
          <p className="meta">
            Planifico con este evento el {dayAndTime(tz, m.start)}: movelo en tu calendario (de
            {` ${dayAndTime(tz, m.from)}`}). Cuando lo muevas, esto desaparece solo.
          </p>
          <button
            type="button"
            className="btn small"
            onClick={() => {
              answers.unmoveEvent(m.event);
            }}
          >
            Volver a su horario
          </button>
        </div>
      ))}
    </>
  );
}

export function whereSection({
  unlocated,
  offline,
  lookTotal,
  looking,
}: {
  unlocated: Store["unlocated"];
  offline: boolean;
  lookTotal: number;
  looking: number;
}) {
  return (
    <>
      {unlocated.length > 0 && <div className="section-title">¿Dónde es?</div>}
      {unlocated.map((u) =>
        // Offline it cannot be timed yet: the user may answer meanwhile.
        u.lookup && !offline ? (
          <div key={u.key} className="card">
            <div className="title">{u.event.title}</div>
            <p className="meta">Calculando el traslado a «{u.event.location}»…</p>
            {lookTotal > 1 && (
              <Loading
                kind="travel"
                inline
                progress={{ done: lookTotal - looking, total: lookTotal }}
              />
            )}
          </div>
        ) : (
          <WhereCard key={u.key} item={u} later={u.lookup} />
        ),
      )}
    </>
  );
}

export function freshSection({ fresh }: { fresh: ReturnType<typeof newSpots> }) {
  return (
    <>
      {fresh.length > 0 && <div className="section-title">Direcciones nuevas</div>}
      {fresh.map((n) => (
        <WhereCard key={`new:${n.key}`} item={{ ...n, lookup: false }} />
      ))}
    </>
  );
}

export function classesSection({
  classes,
  tz,
  answers,
}: {
  classes: ReturnType<typeof newClassTitles>;
  tz: string;
  answers: Answers;
}) {
  return (
    <>
      {classes.length > 0 && <div className="section-title">Clases nuevas en tu calendario</div>}
      {classes.map((c) => (
        <div key={c.key} className="card" data-block-id={c.key}>
          <div className="title">{c.title}</div>
          <p className="meta">
            {dayAndTime(tz, c.event.start)} · ¿es una materia o un evento suelto (una charla, un
            trámite)?
          </p>
          <div className="row">
            <button
              type="button"
              className="btn small"
              onClick={() => {
                answers.classAs(c, "materia");
              }}
            >
              Es una materia
            </button>
            <button
              type="button"
              className="btn small"
              onClick={() => {
                answers.classAs(c, "event");
              }}
            >
              Evento suelto
            </button>
          </div>
          <SubjectSearch
            label={`Otra clase de una materia: ${c.title}`}
            onPick={(a) => {
              answers.classOf(c, a);
            }}
          />
        </div>
      ))}
    </>
  );
}

export function unassignedSection({
  unassigned,
  tz,
  answers,
}: {
  unassigned: AppTask[];
  tz: string;
  answers: Answers;
}) {
  return (
    <>
      {unassigned.length > 0 && <div className="section-title">¿De qué materia es?</div>}
      {unassigned.map((t) => (
        <div key={t.id} className="card" data-block-id={`subject:${t.id}`}>
          <div className="title">{t.title}</div>
          <p className="meta">
            {t.deadline ? `${dayAndTime(tz, t.deadline)} · ` : ""}se planifica igual mientras tanto
          </p>
          <SubjectSearch
            label={`Materia de ${t.title}`}
            onPick={(a) => {
              answers.assign(t, a);
            }}
          />
          <button
            type="button"
            className="btn small"
            onClick={() => {
              answers.newSubject(t, subjectName(t.title));
            }}
          >
            Nueva materia: {subjectName(t.title)}
          </button>
        </div>
      ))}
    </>
  );
}

export function splitsSection({ splits }: { splits: ReturnType<typeof pendingSplits> }) {
  return (
    <>
      {splits.length > 0 && <div className="section-title">Rutinas aparte</div>}
      {splits.map(({ routine, from }) => (
        <SplitCard key={routine.id} routine={routine} from={from} />
      ))}
    </>
  );
}

export function unsortedSection({
  unsorted,
  answers,
}: {
  unsorted: ReturnType<typeof unsortedActivities>;
  answers: Answers;
}) {
  return (
    <>
      {unsorted.length > 0 && <div className="section-title">Ordenar tus actividades</div>}
      {unsorted.map((a) => (
        <div
          key={a.id}
          className="card"
          data-block-id={a.id}
          style={{ ["--c" as string]: a.color }}
        >
          <div className="title">{a.name}</div>
          <p className="meta">
            ¿Es una materia, una rutina (como el gimnasio) o parte de otra materia (una de sus
            entregas)?
          </p>
          <div className="row">
            <button
              type="button"
              className="btn small"
              onClick={() => {
                answers.sort(a, "materia");
              }}
            >
              Materia
            </button>
            <button
              type="button"
              className="btn small"
              onClick={() => {
                answers.sort(a, "rutina");
              }}
            >
              Rutina
            </button>
          </div>
          <SubjectSearch
            label={`Juntar ${a.name} con una materia`}
            exclude={a.id}
            onPick={(m) => {
              answers.merge(a, m);
            }}
          />
        </div>
      ))}
    </>
  );
}
