import { useEffect, useId, useRef, useState } from "react";
import { useSync } from "../Connected.js";
import { subjectName, visibleEvents } from "../calendars.js";
import { dropDrafts, dropEditorDraftOf } from "../drafts.js";
import {
  type Activity,
  localParts,
  MINUTE,
  type OptionKind,
  type PlanBlock,
  type PlanOption,
  zonedInstant,
} from "../engine.js";
import {
  clipName,
  dayAndTime,
  dayDate,
  hhmmToMinutes,
  hours,
  minutesToHhmm,
  parseClock,
  time,
} from "../format.js";
import {
  displacedText,
  FREE_TODAY,
  mealNoRoom,
  type NoFitKind,
  noFit,
  optionLine,
  optionsTitle,
  optionTitle,
  REPLANNED_TOAST,
} from "../friendly.js";
import { EAT, inboxCards } from "../inbox.js";
import { lateNight } from "../lateNight.js";
import { isBlank } from "../limits.js";
import { type AppTask, type Place, undoable } from "../model.js";
import { aliasRoom, newSpots, noAliasRoom, placeNamed, spotFor, spotKey } from "../places.js";
import {
  applyOption,
  DECISIONS_SHOWN_MS,
  earlyTripText,
  endOfDay,
  inboxResult,
  MEAL_NAMES,
  mealOffers,
  onlyImpossibleLeft,
  refreshPlan,
  weekEnding,
} from "../planning.js";
import { hoursRange, preferenceMisfits } from "../preferredHours.js";
import { hoursTooShort } from "../routineHours.js";
import { GONE_KEYS, useStore } from "../store.js";
import {
  keptRoutinesOf,
  newClassTitles,
  pendingSplits,
  unassignedTasks,
  unsortedActivities,
} from "../subjects.js";
import { BlockSheet } from "./BlockSheet.js";
import { Problem } from "./fields.js";
import { HeaderSettings } from "./HeaderSettings.js";
import { Marks } from "./icons.js";
import { useKeepFocus } from "./inboxFocus.js";
import { Loading } from "./Loading.js";
import { noteClosed } from "./modal.js";
import { PlaceSearch } from "./PlaceSearch.js";
import { RepartirTask } from "./Repartir.js";
import { type RoyAnim, RoyLine } from "./Roy.js";
import { SubjectSearch } from "./SubjectSearch.js";
import { editorDraft, TaskEditor } from "./TaskEditor.js";
import { useToast } from "./Toast.js";
import { FieldRow, TextField } from "./ui/field.js";
import { useCheckIn } from "./useCheckIn.js";
import { buzz, swipeAnswer } from "./useSwipe.js";
import { PLAN_KEYS, useInboxAnswers, useUndoable } from "./useUndoable.js";

/** The options that open «Repartir tiempo» with what they would leave, instead of applying it. */
const SPLITS: ReadonlySet<OptionKind> = new Set([
  "lower-minimum",
  "minimum-only",
  "minimum-viable",
  "prioritize",
]);

/** Taps on «Hecho», «No hecho» or «Elegir» this soon after an answer are ignored (the list moved). */
export const ANSWER_GUARD_MS = 600;

/** What a plan B leaves for today: Roy rests when there is nothing left (SPEC §18.1). */
function ProposalToday({ text }: { text: string }) {
  return text ? <p className="meta">{text}</p> : <RoyLine anim="reposo">{FREE_TODAY}</RoyLine>;
}

const noFitKind = (t: AppTask, activities: Activity[], slot: number): NoFitKind => {
  if (t.kind !== "habit") return "dated";
  if (t.study) return "study";
  const activity = activities.find((a) => a.id === t.activityId);
  // A franja too short for one session is the cause, not the number of times.
  const session = t.sessionMinutes ?? activity?.minBlockMinutes ?? 0;
  if (activity?.kind === "rutina" && hoursTooShort(activity.validHours, session, slot))
    return "hours";
  // A habit made from Silos is not in Rutinas: it is edited where it was made.
  return activity?.kind === "rutina" ? "routine" : "habit";
};

/** Said when the options to choose from go away by themselves: the plan fits again. */
export const OPTIONS_GONE = "Ya no hace falta elegir: el plan alcanza";

/** Roy has this size in every «Elegí» card (SPEC §18.12). */
const ELEGI_ROY = 56;

/** Roy, small, in a pose of its own for each kind of option (SPEC §18.12). */
const OPTION_POSE: Record<OptionKind, RoyAnim> = {
  drop: "desarmado",
  "lower-minimum": "oruga",
  proportional: "cascada",
  "use-free-time": "puente",
  "minimum-only": "oruga",
  "move-event": "vayvuelve",
  "minimum-viable": "oruga",
  prioritize: "cascada",
  "start-earlier": "reposo",
};

/** The inbox: everything waiting on the user (questions, proposals, clashes, options). */
export function Inbox({
  onDay,
  onWeek,
  onRoutine,
  onSettings,
}: {
  onDay?: (date: string) => void;
  onWeek?: () => void;
  /** Opens Ajustes on that routine, to edit it. */
  onRoutine?: (activityId: string, page?: "subjects" | "routines") => void;
  /** Opens Ajustes; Liquid Glass has a gear here, as in its mockup (SPEC §19). */
  onSettings?: () => void;
}) {
  const {
    data,
    now,
    pending,
    decisions,
    unlocated,
    pinShort,
    routineShort,
    earlyTrips,
    clashes,
    missedMeals,
    dispatch,
  } = useStore();
  const plan = inboxResult(useStore().result);
  const offline = !!useSync()?.status.offline;
  const toast = useToast();
  const tz = data.settings.timezone;
  const [open, setOpen] = useState<PlanBlock | null>(null);
  // «Repartir tiempo» with what an option would leave, to adjust before accepting.
  const [splitting, setSplitting] = useState<{
    task: AppTask;
    initial: AppTask;
    optionId: string;
  } | null>(null);
  const split = (o: PlanOption) => {
    const task = data.tasks.find((t) => t.id === o.taskId);
    if (!task) return false;
    const after = applyOption(data, refreshPlan(data, now).input, o, now).tasks.find(
      (t) => t.id === task.id,
    );
    if (!after) return false;
    setSplitting({ task, initial: after, optionId: o.id });
    return true;
  };
  const [editing, setEditing] = useState<AppTask | null>(() => {
    const d = editorDraft("inbox");
    return (d && data.tasks.find((t) => t.id === d.taskId)) || null;
  });
  const titleOf = (b: PlanBlock) => data.tasks.find((t) => t.id === b.taskId)?.title ?? "Bloque";
  const colorOf = (b: PlanBlock) => data.activities.find((a) => a.id === b.activityId)?.color;
  const review = data.tasks.filter((t) => t.needsReview && t.status === "active");
  const moves = (data.movedEvents ?? []).flatMap((m) => {
    const event = data.events.find((e) => e.id === m.eventId);
    return event ? [{ ...m, event }] : [];
  });
  // Tasks that fit nowhere even alone: the Bandeja names them as the cause.
  const noFits = decisions.noFits.flatMap((id) => data.tasks.filter((t) => t.id === id));
  // Options that go away by themselves (the plan fits now) are said, not just dropped.
  const optionCount = decisions.options.length;
  const hadOptions = useRef(optionCount);
  const chose = useRef(false);
  useEffect(() => {
    const before = hadOptions.current;
    hadOptions.current = optionCount;
    // Never over another notice (an «Ignorar» that made the plan fit keeps its «Deshacer»).
    if (before > 0 && optionCount === 0 && !chose.current && plan.feasible && !toast.current) {
      toast.show(OPTIONS_GONE);
    }
    if (optionCount === 0) chose.current = false;
  }, [optionCount, plan.feasible, toast]);
  const late = lateNight(data, now);
  // Addresses timed by themselves: the user says what to do with them.
  const fresh = newSpots(data, visibleEvents(data), now);
  const classes = newClassTitles(data);
  const unassigned = unassignedTasks(data);
  const unsorted = unsortedActivities(data);
  const splits = pendingSplits(data);
  const misfits = preferenceMisfits(data);
  const offers = mealOffers(data, now);
  // Only decisions something can still be undone in (free-time ones never had tasks),
  // from the last week: older ones are archived. One about a routine holds for its week
  // only, so it goes when that week ends.
  const applied = (data.applied ?? []).filter((d) => {
    if (d.at <= now - DECISIONS_SHOWN_MS) return false;
    const weeks = Object.values(d.skipUntil ?? {});
    if (weeks.length > 0 && weeks.every((until) => until <= now)) return false;
    return d.before.length === 0 || undoable(data, d).length > 0;
  });
  const empty =
    inboxCards({
      data,
      now,
      pending,
      unlocated,
      pinShort,
      routineShort,
      earlyTrips,
      clashes,
      missedMeals,
      asked: {
        choose: decisions.hasOptions,
        recommendations: decisions.recommendations,
        displaced: decisions.displaced,
      },
    }).length === 0;

  // Addresses being timed now, and the most there were at once: «Calculando traslados 3 de 8».
  const looking = offline ? 0 : unlocated.filter((u) => u.lookup).length;
  // Adjusting state while rendering settles at once: `seen` catches up with `lookTotal`.
  const [seen, setSeen] = useState(0);
  const lookTotal = looking === 0 ? 0 : Math.max(seen, looking);
  if (lookTotal !== seen) setSeen(lookTotal);

  const titleRef = useRef<HTMLHeadingElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const keepFocus = useKeepFocus(listRef, titleRef);

  // «Deshacer» on the notice of an answer brings its card back; the notice that held the
  // focus is gone then, so the card (or the title) takes it instead of <body>.
  const [restored, setRestored] = useState<string | null>(null);
  useEffect(() => {
    if (restored === null) return;
    setRestored(null);
    const card = listRef.current?.querySelector<HTMLElement>(
      `[data-block-id="${CSS.escape(restored)}"]`,
    );
    (card?.querySelector<HTMLElement>("button") ?? titleRef.current)?.focus();
  }, [restored]);

  // Answers that are taken at the tap and offer «Deshacer»; undoing gives the focus back.
  const answers = useInboxAnswers(setRestored);
  const mealAnswer = useUndoable();
  const mealKeys = [...PLAN_KEYS, "mealChoices"] as const;

  // The list reflows after each answer: a second tap right after lands on the next item.
  const lastAnswer = useRef(0);
  const answer = useCheckIn(setRestored);
  // The card that is asking which parts were done (tasks with parts only, SPEC §3).
  const [choosing, setChoosing] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const pendingParts = (b: PlanBlock) =>
    data.tasks.find((t) => t.id === b.taskId)?.units.filter((u) => !u.doneAt) ?? [];
  const justAnswered = () => Date.now() - lastAnswer.current < ANSWER_GUARD_MS;
  const quick = (b: PlanBlock, status: "done" | "missed") => {
    if (justAnswered()) return;
    lastAnswer.current = Date.now();
    buzz();
    if (status === "done" && pendingParts(b).length > 0) {
      setPicked([]);
      setChoosing(b.id);
      return;
    }
    answer(b, status);
  };
  const confirmParts = (b: PlanBlock) => {
    setChoosing(null);
    answer(b, "done", { unitIds: picked });
  };

  return (
    <div className="screen inbox">
      <div className="header">
        <h1 ref={titleRef} tabIndex={-1}>
          Bandeja
        </h1>
        <HeaderSettings onSettings={onSettings} />
      </div>
      <div
        className="scroll"
        ref={listRef}
        onClickCapture={(e) => {
          keepFocus(e);
          // An answer makes the list move up: the second tap of a double tap would land on
          // the button that comes under the finger, so it is not taken.
          if (e.target instanceof Element && e.target.closest("button")) noteClosed();
        }}
        onKeyDownCapture={(e) => {
          if (e.key === "Enter" && e.target instanceof HTMLInputElement) keepFocus(e);
        }}
      >
        {empty && (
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
        )}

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
        {late && <LateNightCard key={`${late.date}@${late.assumedWake}`} late={late} />}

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

        {fresh.length > 0 && <div className="section-title">Direcciones nuevas</div>}
        {fresh.map((n) => (
          <WhereCard key={`new:${n.key}`} item={{ ...n, lookup: false }} />
        ))}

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

        {unassigned.length > 0 && <div className="section-title">¿De qué materia es?</div>}
        {unassigned.map((t) => (
          <div key={t.id} className="card" data-block-id={`subject:${t.id}`}>
            <div className="title">{t.title}</div>
            <p className="meta">
              {t.deadline ? `${dayAndTime(tz, t.deadline)} · ` : ""}se planifica igual mientras
              tanto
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

        {splits.length > 0 && <div className="section-title">Rutinas aparte</div>}
        {splits.map(({ routine, from }) => (
          <SplitCard key={routine.id} routine={routine} from={from} />
        ))}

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
              {t.deadline ? dayAndTime(tz, t.deadline) : ""} · le planifico{" "}
              {hours(t.estimateMinutes)} (mínimo {hours(t.minMinutes)})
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

        {earlyTrips.length > 0 && <div className="section-title">Traslado antes de levantarte</div>}
        {earlyTrips.map((t) => (
          <div key={t.event.id} className="card" data-block-id={t.event.id}>
            <div className="title">
              {clipName(t.event.title)} · {dayAndTime(tz, t.event.start)}
            </div>
            <p className="meta">{earlyTripText(tz, t)}</p>
          </div>
        ))}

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
                    answers.moveEvent(
                      event,
                      moveTo,
                      dayAndTime(tz, moveTo.start),
                      `clash:${pin.id}`,
                    );
                  }}
                >
                  Mover {event.title}
                </button>
              )}
            </div>
          </div>
        ))}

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

        {decisions.options.length > 0 && (
          <>
            <div className="section-title">{optionsTitle(plan.feasible)} · elegí</div>
            {noFits.map((t) => (
              <div key={t.id} className="card" style={{ ["--c" as string]: "var(--warn)" }}>
                <div className="title">«{t.title}» no entra</div>
                <RoyLine anim="hombros" size={ELEGI_ROY} uniform>
                  {noFit(
                    t.title,
                    noFitKind(t, data.activities, data.settings.slotMinutes),
                    weekEnding(tz, now),
                  )}
                </RoyLine>
              </div>
            ))}
            {decisions.options.map((o) => (
              <div
                key={o.id}
                className="card"
                style={{ ["--c" as string]: o.result.feasible ? "var(--ok)" : "var(--warn)" }}
              >
                <div className="title">{optionTitle(o)}</div>
                <RoyLine anim={OPTION_POSE[o.kind]} size={ELEGI_ROY} uniform>
                  {optionLine(
                    o,
                    plan.feasible,
                    // What fits nowhere stays short whatever the option: say so, not «llegás».
                    onlyImpossibleLeft(o, decisions.impossible)
                      ? data.tasks
                          .filter(
                            (t) =>
                              decisions.impossible.includes(t.id) &&
                              o.result.status.some((s) => s.taskId === t.id),
                          )
                          .map((t) => t.title)
                      : null,
                  )}
                </RoyLine>
                <button
                  type="button"
                  className="btn small"
                  aria-label={`Elegir: ${optionTitle(o)}`}
                  onClick={() => {
                    // The options that are left move up: a double tap must not choose two.
                    if (justAnswered()) return;
                    lastAnswer.current = Date.now();
                    if (SPLITS.has(o.kind) && split(o)) return;
                    chose.current = true;
                    // The decision is recorded as it is made: «Deshacer» takes that one back.
                    let made: string | undefined;
                    dispatch({ type: "applyOption", optionId: o.id }, (after) => {
                      made = (after.applied ?? [])
                        .filter((d) => d.id.startsWith(`${o.id}@`))
                        .at(-1)?.id;
                    });
                    toast.show(REPLANNED_TOAST, {
                      roy: "festejo",
                      undo: () => {
                        if (made) dispatch({ type: "undoDecision", id: made });
                      },
                    });
                  }}
                >
                  Elegir
                </button>
              </div>
            ))}
          </>
        )}

        {decisions.recommendations.map((r) => (
          <div
            key={r.id}
            className="card"
            data-focus-title
            style={{ ["--c" as string]: "var(--warn)" }}
          >
            <div className="title">Sugerencia</div>
            <p className="meta">{r.message}</p>
            <button
              type="button"
              className="btn small"
              onClick={() => {
                dispatch({ type: "relaxContext", until: endOfDay(tz, now) });
                toast.show("Hoy se mezclan más materias.", {
                  undo: () => {
                    dispatch({ type: "undoPlan" });
                  },
                });
              }}
            >
              Hacelo por hoy
            </button>
          </div>
        ))}

        {decisions.displaced.length > 0 && (
          <div className="section-title">Una rutina nueva le saca tiempo</div>
        )}
        {decisions.displaced.map((d) => (
          <div key={d.taskId} className="card" style={{ ["--c" as string]: "var(--warn)" }}>
            <div className="title">{clipName(d.title)}</div>
            <p className="meta">{displacedText(d)}</p>
          </div>
        ))}

        {applied.length > 0 && <div className="section-title">Decisiones que tomaste</div>}
        {applied.map((d) => (
          <div key={d.id} className="card">
            <div className="title">{d.label}</div>
            <p className="meta">{dayAndTime(tz, d.at)}</p>
            <button
              type="button"
              className="btn small"
              aria-label={`Deshacer: ${d.label}`}
              onClick={() => {
                dispatch({ type: "undoDecision", id: d.id });
                toast.show(`Deshecho: ${clipName(d.label, 60)}`);
              }}
            >
              Deshacer
            </button>
          </div>
        ))}

        {pending.length > 0 && <div className="section-title">¿Cómo te fue?</div>}
        {pending.map((b) => (
          <div
            key={b.id}
            className="card swipeable"
            data-block-id={b.id}
            style={{ ["--c" as string]: colorOf(b) }}
            {...swipeAnswer((status) => {
              quick(b, status);
            })}
          >
            <button
              type="button"
              className="title"
              onClick={() => {
                setOpen(b);
              }}
              style={{ textAlign: "left" }}
            >
              {titleOf(b)} ›
            </button>
            <p className="meta">
              {dayAndTime(tz, b.start)} – {time(tz, b.end)} · {hours((b.end - b.start) / MINUTE)}
            </p>
            {choosing === b.id ? (
              <>
                <div className="row" style={{ flexWrap: "wrap" }}>
                  {pendingParts(b).map((u) => (
                    <button
                      key={u.id}
                      type="button"
                      className={`chip part-chip${picked.includes(u.id) ? " on" : ""}`}
                      aria-pressed={picked.includes(u.id)}
                      onClick={() => {
                        // A double tap on ✓ must not land on the part that appears under it.
                        if (justAnswered()) return;
                        setPicked(
                          picked.includes(u.id)
                            ? picked.filter((x) => x !== u.id)
                            : [...picked, u.id],
                        );
                      }}
                    >
                      {u.title}
                    </button>
                  ))}
                </div>
                <div className="row">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setChoosing(null);
                    }}
                  >
                    Volver
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={picked.length === 0}
                    onClick={() => {
                      confirmParts(b);
                    }}
                  >
                    Anotar hecho
                  </button>
                </div>
              </>
            ) : (
              <div className="row">
                <button
                  type="button"
                  className="btn done"
                  aria-label={`Hecho: ${titleOf(b)}, ${dayAndTime(tz, b.start)}`}
                  onClick={() => {
                    quick(b, "done");
                  }}
                >
                  <Marks.done />
                </button>
                <button
                  type="button"
                  className="btn"
                  aria-label={`Hice una parte: ${titleOf(b)}, ${dayAndTime(tz, b.start)}`}
                  onClick={() => {
                    setOpen(b);
                  }}
                >
                  <Marks.partial />
                </button>
                <button
                  type="button"
                  className="btn missed"
                  aria-label={`No hecho: ${titleOf(b)}, ${dayAndTime(tz, b.start)}`}
                  onClick={() => {
                    quick(b, "missed");
                  }}
                >
                  <Marks.missed />
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
      {editing && (
        <TaskEditor
          origin="inbox"
          task={editing}
          onClose={() => {
            setEditing(null);
          }}
          onSaved={(t) => {
            dispatch({ type: "review", taskId: t.id, keep: true });
          }}
        />
      )}
      {splitting && (
        <RepartirTask
          task={splitting.task}
          initial={splitting.initial}
          optionId={splitting.optionId}
          message={REPLANNED_TOAST}
          onDone={() => {
            chose.current = true;
          }}
          onUndone={() => titleRef.current?.focus()}
          onClose={() => {
            keepFocus.rearm();
            setSplitting(null);
          }}
        />
      )}
      {open && (
        <BlockSheet
          item={{ kind: "block", id: open.id, start: open.start, end: open.end, block: open }}
          onUndone={setRestored}
          onClose={() => {
            keepFocus.rearm();
            setOpen(null);
          }}
        />
      )}
    </div>
  );
}

/** Why the address is not located yet: only a guess was found, or nothing at all. */
function failedNote(guessed: boolean): string {
  return guessed ? " · no la encontré exacta" : " · no encontré esa dirección";
}

/** What the minutes already in the field are: worked out from home, or a guess. */
function prefillHint(computed: number | undefined, basis: string | undefined): string | null {
  if (computed !== undefined)
    return `Calculé ${String(computed)} min desde casa. Dejalos o cambialos, y tocá «Usar».`;
  if (basis) return `Sugerido: lo que tardás hasta «${basis}». Revisalo y tocá «Usar».`;
  return null;
}

/**
 * Where an event happens, when its address could not be timed or was timed by itself
 * (a «Dirección nueva»): a saved place (found by typing), the minutes from home (the ones
 * worked out, or typed here; optionally saved as a new place), or no trip.
 */
function WhereCard({
  item,
  later,
}: {
  item: ReturnType<typeof useStore>["unlocated"][number];
  /** Not timed yet only for lack of connection: it will be, unless answered here. */
  later?: boolean;
}) {
  const { data } = useStore();
  const undoable = useUndoable();
  const toast = useToast();
  /** What the event says becomes an alias of `place`, if it has room for one more. */
  const locate = (place: Place, message: string) => {
    if (!aliasRoom(place, item.text)) {
      toast.show(noAliasRoom(place));
      return;
    }
    undoable(message, { type: "locate", text: item.text, placeId: place.id }, [
      ...PLAN_KEYS,
      "spots",
      "places",
    ]);
  };
  const tz = data.settings.timezone;
  const spot = spotFor(data, item.event.location);
  const failed = spot?.failed;
  // Worked out by the server for a new address: the plan already counts it.
  const computed = spot && !failed && spot.fresh ? spot.minutes : undefined;
  // Minutes to a guess of where the address is: in the field until something is typed.
  const suggested = spot?.suggested;
  const basis = spot?.basis;
  const suggestion = suggested !== undefined && basis ? { suggested, basis } : undefined;
  const [typedText, setMinutes] = useState<string | null>(null);
  const prefill = computed ?? suggestion?.suggested;
  const minutes = typedText ?? (prefill === undefined ? "" : String(prefill));
  const hint = typedText === null ? prefillHint(computed, suggestion?.basis) : null;
  // An id without spaces: «Instituto Anglo» would split aria-describedby in two.
  const helpId = useId();
  const [save, setSave] = useState(false);
  const [name, setName] = useState("");
  // «12,5» and «12.5» are both 13 minutes.
  const typed = Math.round(Number(minutes.replace(",", ".")));
  const valid = /^\s*\d+(?:[.,]\d+)?\s*$/.test(minutes) && typed <= 1440;
  const takenId = `${helpId}-taken`;
  // «Abuela» is already a place: likely this same one, written another way.
  const takenBy = save ? placeNamed(data.places ?? [], name) : undefined;
  const taken = takenBy !== undefined;
  const blank = save && isBlank(name);
  const canUse = valid && !(blank || taken);
  // «Usar» is off for lack of a name: say so once the name was touched or the minutes are there.
  const nameMissing = blank && (name !== "" || valid);
  const use = () => {
    if (!canUse) return;
    const key = spotKey(item.text);
    const message = save
      ? `«${name.trim()}» guardado como lugar`
      : `${String(typed)} min para «${item.event.title}»`;
    const keys = [...PLAN_KEYS, "spots", "places", "travelTimes"] as const;
    // The worked-out minutes, untouched: they stay as computed, only no longer asked about.
    if (computed !== undefined && typed === computed) {
      undoable(message, save ? { type: "saveSpot", key, name } : { type: "keepSpot", key }, [
        ...keys,
      ]);
      return;
    }
    undoable(
      message,
      save
        ? {
            type: "batch",
            label: `guardar ${clipName(name.trim(), 24)}`,
            actions: [
              { type: "spotMinutes", text: item.text, minutes: typed },
              { type: "saveSpot", key, name },
            ],
          }
        : {
            type: "spotMinutes",
            text: item.text,
            minutes: typed,
            label: `usar ${typed} min para ${clipName(item.event.title, 24)}`,
          },
      [...keys],
    );
  };
  const onEnter = (e: React.KeyboardEvent) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    use();
  };
  return (
    <div className="card">
      <div className="title">{item.event.title}</div>
      <p className="meta">
        {dayAndTime(tz, item.event.start)}
        {item.event.location
          ? ` · ${item.event.location.length > 120 ? `${item.event.location.slice(0, 120)}…` : item.event.location}`
          : " · sin ubicación"}
        {failed ? failedNote(suggestion !== undefined) : ""}
        {later ? " · sin conexión: lo calculo al volver, o respondé acá" : ""}
      </p>
      <PlaceSearch
        label={`Lugar de ${item.event.title}`}
        onPick={(place) => {
          locate(place, `«${clipName(item.event.title)}» es en ${place.name}`);
        }}
      />
      <FieldRow>
        <TextField
          label="O desde casa"
          unit="min"
          name={`O desde casa (min) para ${item.event.title.slice(0, 40)}`}
          type="text"
          inputMode="decimal"
          value={minutes}
          onKeyDown={onEnter}
          invalid={minutes.trim() !== "" && !valid}
          describedBy={helpId}
          onChange={(e) => {
            setMinutes(e.target.value);
          }}
        />
        <button type="button" className="btn small" disabled={!canUse} onClick={use}>
          Usar
        </button>
      </FieldRow>
      <p
        className={minutes.trim() !== "" && !valid ? "meta problem" : "meta"}
        id={helpId}
        role={minutes.trim() !== "" && !valid ? "alert" : undefined}
      >
        {minutes.trim() !== "" && !valid
          ? "Poné minutos de 0 a 1440, solo cifras (12,5 se guarda como 13)."
          : (hint ?? "Minutos de 0 a 1440; con coma o punto se redondea.")}
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={save}
          aria-label={`Guardar como lugar la dirección de ${item.event.title.slice(0, 40)}`}
          onChange={(e) => {
            setSave(e.target.checked);
          }}
        />
        <span>Guardar como lugar</span>
      </label>
      {save && (
        <TextField
          label="Nombre del lugar"
          // Ticking «Guardar como lugar» goes straight to typing the name.
          inputRef={(el) => el?.focus()}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
          onKeyDown={onEnter}
          invalid={taken || nameMissing}
          errorId={takenId}
          placeholder="Casa de Clara"
        />
      )}
      {(taken || nameMissing) && (
        <p className="meta problem" id={takenId} role="alert">
          {takenBy
            ? `Ya tenés «${takenBy.name}». Si es el mismo lugar, sumá esta dirección a ese.`
            : "Poné un nombre para el lugar."}
        </p>
      )}
      {takenBy && (
        <button
          type="button"
          className="btn small"
          onClick={() => {
            locate(takenBy, `Dirección sumada a «${takenBy.name}»`);
          }}
        >
          Es «{clipName(takenBy.name, 24)}»
        </button>
      )}
      <button
        type="button"
        className="btn small"
        onClick={() => {
          undoable(
            "Sin traslado para este evento",
            { type: "locate", text: item.text, placeId: null },
            [...PLAN_KEYS, "noTravel", "spots"],
          );
        }}
      >
        No hace falta traslado
      </button>
    </div>
  );
}

/** After a late night: when did you get up? Until answered the plan assumes your usual sleep. */
function LateNightCard({ late }: { late: NonNullable<ReturnType<typeof lateNight>> }) {
  const { data, now } = useStore();
  const undoable = useUndoable();
  const tz = data.settings.timezone;
  const [wake, setWake] = useState(minutesToHhmm(late.assumedWake));
  const [problem, setProblem] = useState<string | null>(null);
  const errorId = useId();
  return (
    <div className="card">
      <div className="title">¿A qué hora te levantaste?</div>
      <p className="meta">
        Anoche «{late.event.title}» terminó a las {time(tz, late.event.end)}. Mientras tanto
        planifico como si hubieras dormido tus horas de siempre.
      </p>
      <FieldRow>
        <TextField
          label="Me levanté a las"
          type="time"
          className="time-field"
          value={wake}
          invalid={!!problem}
          errorId={errorId}
          onChange={(e) => {
            setWake(e.target.value);
            setProblem(null);
          }}
        />
        <button
          type="button"
          className="btn small"
          disabled={!wake}
          onClick={() => {
            // Like Ajustes → Hoy: the card asks about today, so it cannot be later than now.
            const woke = parseClock(wake);
            if (woke !== null && woke > localParts(tz, now).minuteOfDay) {
              setProblem(`Todavía no son las ${minutesToHhmm(woke)}.`);
              return;
            }
            const own = data.overrides.find((o) => o.date === late.date);
            const at = minutesToHhmm(hhmmToMinutes(wake));
            undoable(
              `Anotado: te levantaste a las ${at}`,
              {
                type: "override",
                override: { ...own, date: late.date, wake: hhmmToMinutes(wake) },
                label: `Me levanté a las ${at}`,
              },
              [...PLAN_KEYS, "overrides"],
            );
          }}
        >
          Guardar hora
        </button>
      </FieldRow>
      <Problem id={errorId} text={problem} />
    </div>
  );
}

/**
 * A rutina that came out of the materia it hung from (SPEC §18, «Rutinas aparte»): it already
 * stands alone; the person says whether the materia stays or goes (with what is left of it).
 */
function SplitCard({ routine, from }: { routine: Activity; from: Activity }) {
  const { data } = useStore();
  const answer = useUndoable();
  // What goes with the materia: never a rutina, those stay (`keptRoutinesOf`).
  const stays = new Set(keptRoutinesOf(data, from.id).map((t) => t.id));
  const silos = data.tasks.filter((t) => t.activityId === from.id && !stays.has(t.id));
  const its = silos.length === 1 ? "su silo" : `sus ${silos.length} silos`;
  const rest = silos.length === 0 ? ", sin nada más" : `, con ${its}`;
  return (
    <div className="card" data-block-id={routine.id} style={{ ["--c" as string]: routine.color }}>
      <div className="title">{routine.name}</div>
      <p className="meta">
        Ahora es una rutina aparte, en Ajustes › Rutinas, con sus veces por semana y lo que ya
        hiciste. Antes colgaba de {from.name}, que sigue en Materias{rest}. ¿La borrás y te quedás
        solo con la rutina?
      </p>
      <div className="row">
        <button
          type="button"
          className="btn small"
          onClick={() => {
            answer(
              `${clipName(from.name)} sigue en Materias`,
              { type: "keepSplit", routine: routine.id },
              ["routineSplits"],
            );
          }}
        >
          Dejar la materia
        </button>
        <button
          type="button"
          className="btn small danger"
          onClick={() => {
            answer(
              `${clipName(from.name)} eliminada${silos.length === 0 ? "" : `, con ${its}`}`,
              { type: "deleteActivity", activityId: from.id },
              [...GONE_KEYS, "removedSubjects", "routineSplits"],
              { tasks: silos },
            );
            // What was being typed for it, or for its silos, goes with it.
            dropDrafts(`activity:${from.id}`);
            for (const t of silos) dropEditorDraftOf(t.id);
          }}
        >
          {silos.length === 0 ? "Borrar la materia" : `Borrar la materia y ${its}`}
        </button>
      </div>
    </div>
  );
}
