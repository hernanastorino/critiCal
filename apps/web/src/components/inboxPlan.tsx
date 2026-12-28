import type { PlanBlock } from "../engine.js";
import { MINUTE, zonedInstant } from "../engine.js";
import { dayAndTime, dayDate, hours, time } from "../format.js";
import { FREE_TODAY, mealNoRoom } from "../friendly.js";
import { EAT } from "../inbox.js";
import { endOfDay, MEAL_NAMES, type mealOffers } from "../planning.js";
import type { useStore } from "../store.js";
import { Marks } from "./icons.js";
import { RoyLine } from "./Roy.js";
import type { useInboxAnswers, useUndoable } from "./useUndoable.js";

type Store = ReturnType<typeof useStore>;
type Data = Store["data"];
type Answers = ReturnType<typeof useInboxAnswers>;
type TitleOf = (b: PlanBlock) => string;

/** What a plan B leaves for today: Roy rests when there is nothing left (SPEC §18.1). */
function ProposalToday({ text }: { text: string }) {
  return text ? <p className="meta">{text}</p> : <RoyLine anim="reposo">{FREE_TODAY}</RoyLine>;
}

export function proposalsSection({
  data,
  now,
  tz,
  titleOf,
  answers,
}: {
  data: Data;
  now: number;
  tz: string;
  titleOf: TitleOf;
  answers: Answers;
}) {
  return (
    <>
      {data.proposals.length > 0 && <div className="section-title">Cambios para hoy</div>}
      {data.proposals.map((p) => (
        <div key={p.id} className="card" data-block-id={p.id}>
          <div className="title">{p.message}</div>
          <ProposalToday
            text={p.plan
              .filter((b) => b.start >= now && b.start < endOfDay(tz, now))
              .map((b) => `${titleOf(b)} ${time(tz, b.start)}`)
              .join(" · ")}
          />
          <div className="row">
            <button
              type="button"
              className="btn"
              onClick={() => {
                answers.reject(p);
              }}
            >
              Dejar como está
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                answers.accept(p);
              }}
            >
              Reacomodar
            </button>
          </div>
        </div>
      ))}
    </>
  );
}

export function clashSection({
  clashes,
  tz,
  titleOf,
  answers,
}: {
  clashes: Store["clashes"];
  tz: string;
  titleOf: TitleOf;
  answers: Answers;
}) {
  return (
    <>
      {clashes.length > 0 && <div className="section-title">Fijados que chocan</div>}
      {clashes.map(({ pin, event, moveTo }) => (
        <div
          key={pin.id}
          className="card"
          data-block-id={`clash:${pin.id}`}
          style={{ ["--c" as string]: "var(--warn)" }}
        >
          <div className="title">
            <Marks.pinned /> {titleOf(pin)} · {dayAndTime(tz, pin.start)}
          </div>
          <p className="meta">
            {moveTo
              ? `Está sobre ${event.title}, que se puede mover. ¿Lo paso al ${dayAndTime(tz, moveTo.start)}?`
              : `Choca con ${event.title}. Lo dejé donde lo pusiste; movelo o soltalo.`}
          </p>
          <div className="row">
            <button
              type="button"
              className="btn small"
              onClick={() => {
                answers.release(pin.id, `clash:${pin.id}`);
              }}
            >
              Soltar (que el plan decida)
            </button>
            {moveTo && (
              <button
                type="button"
                className="btn small primary"
                onClick={() => {
                  answers.moveEvent(event, moveTo, dayAndTime(tz, moveTo.start), `clash:${pin.id}`);
                }}
              >
                Mover {event.title}
              </button>
            )}
          </div>
        </div>
      ))}
    </>
  );
}

export function pinsSection({
  pinShort,
  data,
  tz,
  titleOf,
  answers,
}: {
  pinShort: Store["pinShort"];
  data: Data;
  tz: string;
  titleOf: TitleOf;
  answers: Answers;
}) {
  return (
    <>
      {pinShort.short.length > 0 && (
        <>
          <div className="section-title">Lo que fijaste no te deja llegar</div>
          <div
            className="card"
            data-block-id="pins"
            style={{ ["--c" as string]: "var(--critical)" }}
          >
            <p className="meta">
              Con los bloques fijados faltan{" "}
              {pinShort.short
                .map(
                  (s) =>
                    `${hours(s.minutes)} de ${data.tasks.find((t) => t.id === s.taskId)?.title ?? "una tarea"}`,
                )
                .join(", ")}
              . Movelos o soltá alguno para que el plan lo acomode.
            </p>
            {pinShort.pins.map((pin) => (
              <div key={pin.id} className="check">
                <span style={{ flex: 1 }}>
                  <Marks.pinned /> {titleOf(pin)} · {dayAndTime(tz, pin.start)}
                </span>
                <button
                  type="button"
                  className="btn small"
                  onClick={() => {
                    answers.release(pin.id, "pins");
                  }}
                >
                  Soltar
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </>
  );
}

export function mealsSection({
  missedMeals,
  tz,
  onDay,
}: {
  missedMeals: Store["missedMeals"];
  tz: string;
  onDay?: (date: string) => void;
}) {
  return (
    <>
      {missedMeals.length > 0 && <div className="section-title">Comidas sin lugar</div>}
      {missedMeals.map((m) => (
        <div
          key={`${m.date}-${m.kind ?? m.preferred.start}`}
          className="card"
          style={{ ["--c" as string]: "var(--meal)" }}
        >
          <div className="title">
            Sin lugar para {m.kind ? EAT[m.kind] : "comer"} · {dayDate(tz, m.preferred.start)}
          </div>
          <RoyLine anim="puente">{mealNoRoom(time(tz, (m.at ?? m.preferred).start))}</RoyLine>
          {onDay && (
            <button
              type="button"
              className="btn small"
              onClick={() => {
                onDay(m.date);
              }}
            >
              Ver el día
            </button>
          )}
        </div>
      ))}
    </>
  );
}

export function offersSection({
  offers,
  tz,
  mealAnswer,
  mealKeys,
}: {
  offers: ReturnType<typeof mealOffers>;
  tz: string;
  mealAnswer: ReturnType<typeof useUndoable>;
  mealKeys: Parameters<ReturnType<typeof useUndoable>>[2];
}) {
  return (
    <>
      {offers.map((o) => {
        const name = MEAL_NAMES[o.kind];
        const here = Math.round((o.at.start - zonedInstant(tz, o.date, 0)) / MINUTE);
        return (
          <div
            key={`offer-${o.date}-${o.kind}`}
            className="card"
            style={{ ["--c" as string]: "var(--meal)" }}
          >
            <div className="title">
              ¿Movés {name} a {time(tz, o.to)}? · {dayDate(tz, o.at.start)}
            </div>
            <div className="row">
              <button
                type="button"
                className="btn small"
                aria-label={`Mover ${name} a ${time(tz, o.to)}`}
                onClick={() => {
                  mealAnswer(
                    `${name} a las ${time(tz, o.to)}, solo ese día`,
                    {
                      type: "mealChoice",
                      date: o.date,
                      kind: o.kind,
                      start: o.minute,
                      asked: true,
                    },
                    mealKeys,
                  );
                }}
              >
                Mover
              </button>
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  mealAnswer(
                    `${name} queda a las ${time(tz, o.at.start)}, solo ese día`,
                    {
                      type: "mealChoice",
                      date: o.date,
                      kind: o.kind,
                      start: here,
                      asked: true,
                      label: `dejar ${name} ahí`,
                    },
                    mealKeys,
                  );
                }}
              >
                Dejarla ahí
              </button>
            </div>
          </div>
        );
      })}
    </>
  );
}
