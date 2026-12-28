import { useRef, useState } from "react";
import { dropEditorDraftOf } from "../drafts.js";
import { localParts } from "../engine.js";
import { clipName, dayDate, dueDate, hours } from "../format.js";
import { routineWeekText } from "../friendly.js";
import type { AppData, AppTask, PlanVersion } from "../model.js";
import { lackText, needOf } from "../need.js";
import { earliestStartOf, endOfWeek, focusWeekAt, progress, wakingDay } from "../planning.js";
import {
  GONE_KEYS,
  type RecurrenceChange,
  settleSnapshot,
  snapshotOf,
  useStore,
} from "../store.js";
import { ActionSheet } from "./ActionSheet.js";
import { ConfirmDiscard } from "./ConfirmDiscard.js";
import { focusFirstInvalid, isFigure, isWhole, Problem } from "./fields.js";
import { Marks } from "./icons.js";
import { useModal } from "./modal.js";
import { RepartirTask } from "./Repartir.js";
import { useToast } from "./Toast.js";
import { Actions, FieldRow, TextField } from "./ui/field.js";

/** What deleting a silo may change, to put back exactly on «Deshacer». */

/** Each topic becomes a unit, so a typo like 1e9 must not allocate a billion. */
export const MAX_TOPICS = 500;

/** The most minutes one record can hold: the hours awake in a day (a day has no more study). */
export function maxLogMinutes(data: AppData, now: number): number {
  const day = wakingDay(data, now, localParts(data.settings.timezone, now).date);
  return Math.min(1440, day.bed - day.wake);
}

/** What is wrong with the minutes typed in the log, if anything (empty is fine: 0). */
/**
 * What the notice says once progress is saved. A task with parts counts what is left by
 * the parts: minutes alone do not lower «Faltan», and the notice says so (SPEC §18 punto 26).
 */
function savedText(logged: number, title: string, partsOpen: boolean): string {
  if (logged > 0 && partsOpen)
    return `Anotaste ${hours(logged)}. Marcá las partes que terminaste para que baje lo que falta.`;
  return logged > 0
    ? `Avance guardado: ${hours(logged)} en ${clipName(title)}`
    : `Avance guardado en ${clipName(title)}`;
}

/** Why a weekly silo is not running right now, if it is not. */
function offText(live: AppTask, tz: string, now: number): string | null {
  if (live.paused) return "Pausado hasta que lo reactives.";
  if ((live.skipUntil ?? 0) > now) {
    return `Salteado esta semana · vuelve el ${dayDate(tz, live.skipUntil as number)}.`;
  }
  return null;
}

/** A routine with nothing lacking this week, or switched off, has nothing to log. */
function nothingToLog(task: AppTask, off: boolean, weeklyLeft: number | undefined): boolean {
  if (task.paused) return true;
  return task.kind === "habit" && (off || weeklyLeft === 0);
}

export function minutesError(text: string, max = 1440): string | null {
  if (text.trim() === "") return null;
  const ok = isFigure(text) && Number(text.replace(",", ".")) <= max;
  if (!ok) return `Poné minutos de 0 a ${max}, solo cifras.`;
  return isWhole(text) ? null : "Poné solo minutos enteros, sin decimales.";
}

/** What is wrong with the topics in total typed in the log, if anything (empty is fine). */
export function topicsError(
  text: string,
  estimateMinutes = Number.POSITIVE_INFINITY,
): string | null {
  if (text.trim() === "") return null;
  const n = Number(text);
  if (!(isWhole(text) && n >= 1 && n <= MAX_TOPICS)) {
    return `Poné de 1 a ${MAX_TOPICS} temas, en cifras enteras.`;
  }
  // Each topic is a part of at least a minute.
  return n > Math.max(1, estimateMinutes)
    ? `Con ${Math.max(1, estimateMinutes)} min estimados entran como mucho ${Math.max(1, estimateMinutes)} temas (cada uno de al menos 1 min).`
    : null;
}

/** What is wrong with the topics done typed in the log, given the total typed. */
export function topicsDoneError(
  done: string,
  total: string,
  estimateMinutes?: number,
): string | null {
  if (done.trim() === "") return null;
  if (!isWhole(done)) return "Poné los temas hechos en cifras enteras, de 0 hasta el total.";
  if (total.trim() === "" || topicsError(total, estimateMinutes))
    return "Poné primero los temas en total.";
  return Number(done) > Number(total) ? "No pueden ser más que los temas en total." : null;
}

/** «Le dediqué» (minutes), with its error and the note about breaks. */
function MinutesField({
  value,
  error,
  onChange,
}: {
  value: string;
  error: string | null;
  onChange: (text: string) => void;
}) {
  return (
    <>
      <TextField
        label="Le dediqué"
        unit="min"
        inputMode="numeric"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
        }}
        placeholder="40"
        invalid={!!error}
        errorId="minutes-error"
      />
      <Problem id="minutes-error" text={error} />
    </>
  );
}

/** Silo detail: what is left and a quick "this is how far I got" log. */
export function TaskDetail({
  task,
  onEdit,
  onClose,
  onGone,
}: {
  task: AppTask;
  onEdit: () => void;
  onClose: () => void;
  /** Where the focus goes once the silo is deleted (its row is gone). */
  onGone?: () => void;
}) {
  const { data, now, dispatch, routineWeek } = useStore();
  const toast = useToast();
  const startsAt = earliestStartOf(data, task);
  const tz = data.settings.timezone;
  const p = progress(data, now).find((x) => x.task.id === task.id);
  const need = needOf(data, now, task.id);
  // A weekly one speaks of the week the plan works on: this one, or the next once planned.
  const weekAt = focusWeekAt(data, now);
  const weekly =
    task.kind === "habit"
      ? progress(data, now, weekAt).find((x) => x.task.id === task.id)
      : undefined;
  const routine = routineWeek(task.id, weekAt);
  const weeklyLabel = routine
    ? routineWeekText(routine)
    : weekly
      ? `${weekAt === now ? "Esta semana" : "La semana próxima"}: ${weekly.remainingMinutes > 0 ? `faltan ${hours(weekly.remainingMinutes)}` : "ya está completa"}`
      : undefined;
  // A routine takes no more than what it lacks this week (the same figure «faltan» shows);
  // with nothing lacking, or switched off, there is nothing to log.
  const weeklyLeft = weekly?.remainingMinutes;
  const [minutes, setMinutes] = useState("");
  const [topics, setTopics] = useState("");
  const [topicsDone, setTopicsDone] = useState("");
  const [units, setUnits] = useState<string[]>([]);
  /** Parts already done that were unchecked here. */
  const [reopen, setReopen] = useState<string[]>([]);
  const [ask, setAsk] = useState<"off" | "delete" | null>(null);
  const [sharing, setSharing] = useState(false);
  const live = data.tasks.find((t) => t.id === task.id) ?? task;
  const repeat = (change: RecurrenceChange) => {
    if (change === "deleteAll" || change === "endFromToday") {
      // Taken at the tap, with «Deshacer» (SPEC §14): the task, its records, blocks and pins
      // come back exactly as they were. The records go with the task in the database (the
      // cascade) and come back as new rows, so nothing is written twice.
      const before = snapshotOf(data, GONE_KEYS, [task]);
      dispatch({ type: "recurrence", taskId: task.id, change }, (after) => {
        settleSnapshot(before, after);
      });
      toast.show(
        change === "deleteAll"
          ? `${clipName(task.title)} eliminada, con lo registrado`
          : `${clipName(task.title)} eliminada de hoy en adelante`,
        {
          undo: () => {
            dispatch({ type: "restoreState", before });
            requestAnimationFrame(() =>
              document.querySelector<HTMLElement>(`[data-task="${CSS.escape(task.id)}"]`)?.focus(),
            );
          },
        },
      );
      setAsk(null);
      // What was being edited of it goes too (a draft kept for a reload).
      dropEditorDraftOf(task.id);
      onClose();
      // The row that opened this is gone: focus goes where the caller says.
      requestAnimationFrame(() => {
        const at = document.activeElement;
        if (!at || at === document.body || !at.isConnected) onGone?.();
      });
      return;
    }
    if (change === "pause" || change === "skipWeek") {
      // With «Deshacer», like taking it away: the silo and the plan come back as they were.
      const before = snapshotOf(data, ["plan"], [live]);
      const entries: PlanVersion[] = [];
      dispatch({ type: "recurrence", taskId: task.id, change }, (after) => {
        settleSnapshot(before, after);
        const had = data.planHistory ?? [];
        entries.splice(
          0,
          entries.length,
          ...(after.planHistory ?? []).filter((v) => !had.includes(v)),
        );
      });
      toast.show(
        change === "pause"
          ? `${clipName(task.title)} en pausa`
          : `${clipName(task.title)} salteada esta semana`,
        {
          undo: () => {
            dispatch({ type: "restoreState", before, entries });
            requestAnimationFrame(() =>
              document.querySelector<HTMLElement>(`[data-task="${CSS.escape(task.id)}"]`)?.focus(),
            );
          },
        },
      );
      setAsk(null);
      onClose();
      return;
    }
    dispatch({ type: "recurrence", taskId: task.id, change });
    setAsk(null);
    if (change !== "resume") onClose();
  };
  const offState = offText(live, tz, now);
  const sheet = useRef<HTMLDivElement>(null);
  // Typed or marked and not saved: closing (✕, Escape, the backdrop) asks first, like the editors.
  const [discarding, setDiscarding] = useState(false);
  const pending = !!(minutes || topics || topicsDone || units.length || reopen.length);
  const askClose = () => {
    pending ? setDiscarding(true) : onClose();
  };
  const justOpened = useModal(sheet, askClose);
  const closed = nothingToLog(live, !!offState, weeklyLeft);
  const dayMax = maxLogMinutes(data, now);
  const badMinutes = minutesError(minutes, Math.min(weeklyLeft ?? dayMax, dayMax));
  const badTopics = topicsError(topics, task.estimateMinutes);
  const badDone = topicsDoneError(topicsDone, topics, task.estimateMinutes);
  const invalid = !!(badMinutes || badTopics || badDone);
  // Saved with nothing written: said, and it stays open (until something changes).
  const form = JSON.stringify([minutes, topics, topicsDone, units, reopen]);
  const [emptyAt, setEmptyAt] = useState<string | null>(null);
  const parts = live.units;
  const isDone = (u: AppTask["units"][number]) =>
    u.doneAt ? !reopen.includes(u.id) : units.includes(u.id);
  const done = parts.filter(isDone).length;

  return (
    <>
      {/* For taps; the keyboard and VoiceOver have ✕ and Escape. */}
      <button
        type="button"
        className="scrim dim"
        aria-hidden="true"
        tabIndex={-1}
        onClick={() => {
          if (!justOpened()) askClose();
        }}
      />
      <div ref={sheet} className="sheet" role="dialog" aria-modal="true" aria-label={task.title}>
        <button type="button" className="sheet-close" aria-label="Cerrar" onClick={askClose}>
          <Marks.close />
        </button>
        {/* A very long title (imported or seeded) is cut at three lines: it must not push the form away. */}
        <h2
          style={{
            overflowWrap: "anywhere",
            display: "-webkit-box",
            WebkitBoxOrient: "vertical",
            WebkitLineClamp: 3,
            overflow: "hidden",
          }}
        >
          {task.title}
        </h2>
        <p className="meta">
          {weeklyLabel ?? (need && lackText(need, task))}
          {task.deadline &&
            ` · ${task.deadline <= now && (p?.remainingMinutes ?? 0) > 0 ? "Venció " : ""}${dueDate(tz, task.deadline, now)}`}
        </p>
        {startsAt !== undefined &&
          startsAt > now &&
          (task.deadline !== undefined && startsAt >= task.deadline ? (
            <p className="meta">
              Empieza el {dayDate(tz, startsAt)}, después de la entrega: el plan no le da tiempo.
              Cambiá «Puedo empezar» en la tarea o en su materia.
            </p>
          ) : (
            <p className="meta">
              Empezás el {dayDate(tz, startsAt)}, como pusiste en «Puedo empezar»: antes el plan no
              le da tiempo.
            </p>
          ))}

        {!closed && <div className="section-title">Registrar avance</div>}
        {!closed && <MinutesField value={minutes} error={badMinutes} onChange={setMinutes} />}
        {closed ? null : task.units.length > 0 ? (
          <div className="field">
            <span>
              Partes hechas ({done} de {parts.length})
            </span>
            {parts.map((u) => (
              <label key={u.id} className="check part">
                <input
                  type="checkbox"
                  checked={isDone(u)}
                  onChange={(e) => {
                    // One already done is taken back, not marked again.
                    const set = u.doneAt ? setReopen : setUnits;
                    const list = u.doneAt ? reopen : units;
                    const on = u.doneAt ? !e.target.checked : e.target.checked;
                    set(on ? [...list, u.id] : list.filter((x) => x !== u.id));
                  }}
                />
                {u.title}
              </label>
            ))}
          </div>
        ) : task.kind === "habit" ? null : (
          <>
            <FieldRow>
              <TextField
                label="En total"
                unit="temas"
                inputMode="numeric"
                value={topics}
                onChange={(e) => {
                  setTopics(e.target.value);
                }}
                placeholder="10"
                invalid={!!badTopics}
                errorId="topics-error"
              />
              <TextField
                label="Llevo hechos"
                unit="temas"
                inputMode="numeric"
                value={topicsDone}
                onChange={(e) => {
                  setTopicsDone(e.target.value);
                }}
                placeholder="6"
                invalid={!!badDone}
                errorId="done-error"
              />
            </FieldRow>
            <Problem id="topics-error" text={badTopics} />
            <Problem id="done-error" text={badDone} />
          </>
        )}
        <Actions>
          <div className="row">
            <button type="button" className="btn" onClick={onEdit}>
              Editar
            </button>
            {(task.kind !== "habit" || task.study) && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setSharing(true);
                }}
              >
                Repartir tiempo
              </button>
            )}
            {!closed && (
              <button
                type="button"
                className="btn primary"
                aria-disabled={invalid ? true : undefined}
                onClick={() => {
                  if (invalid) {
                    focusFirstInvalid(sheet.current);
                    return;
                  }
                  const total = topics.trim() === "" ? 0 : Number(topics);
                  const logged = Number(minutes.replace(",", ".")) || 0;
                  if (logged <= 0 && total === 0 && units.length === 0 && reopen.length === 0) {
                    setEmptyAt(form);
                    return;
                  }
                  // «Deshacer» (the notice and the header's ↶) takes back this very version.
                  let made: PlanVersion | undefined;
                  dispatch(
                    {
                      type: "logProgress",
                      taskId: task.id,
                      minutes: logged,
                      unitIds: units,
                      reopenUnitIds: reopen,
                      topics: total || undefined,
                      topicsDone: Number(topicsDone) || 0,
                    },
                    (after) => {
                      made = after.planHistory?.at(-1);
                    },
                  );
                  const partsOpen =
                    units.length === 0 && task.units.some((u) => !u.doneAt && !u.skipped);
                  toast.show(savedText(logged, task.title, partsOpen), {
                    undo: () => {
                      if (made) dispatch({ type: "undoPlan", only: made });
                    },
                  });
                  onClose();
                }}
              >
                Guardar avance
              </button>
            )}
          </div>
        </Actions>
        <Problem
          id="no-progress"
          text={emptyAt === form ? "No anotaste avance: poné minutos, temas o marcá partes." : null}
        />

        {(task.kind === "habit" || offState) && (
          <div className="repeat">
            <div className="section-title">Se repite cada semana</div>
            {offState && <p className="state">{offState}</p>}
            <div className="row">
              {offState ? (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    repeat("resume");
                  }}
                >
                  Reactivar
                </button>
              ) : (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setAsk("off");
                  }}
                >
                  Pausar…
                </button>
              )}
              <button
                type="button"
                className="btn danger"
                onClick={() => {
                  setAsk("delete");
                }}
              >
                Eliminar…
              </button>
            </div>
          </div>
        )}
      </div>
      {discarding && (
        <ConfirmDiscard
          onDiscard={onClose}
          onKeep={() => {
            setDiscarding(false);
          }}
        />
      )}
      {sharing && (
        <RepartirTask
          task={live}
          onClose={() => {
            setSharing(false);
          }}
        />
      )}
      {ask === "off" && (
        <ActionSheet
          title={`Pausar ${task.title}`}
          message="Las semanas anteriores no cambian."
          onCancel={() => {
            setAsk(null);
          }}
          options={[
            {
              label: "Solo esta semana",
              detail: `Vuelve el ${dayDate(tz, endOfWeek(tz, now))}`,
              onPick: () => {
                repeat("skipWeek");
              },
            },
            {
              label: "Hasta que lo reactive",
              onPick: () => {
                repeat("pause");
              },
            },
          ]}
        />
      )}
      {ask === "delete" && (
        <ActionSheet
          title={`Eliminar ${task.title}`}
          message="Es un silo que se repite cada semana."
          onCancel={() => {
            setAsk(null);
          }}
          options={[
            {
              label: "Eliminar de hoy en adelante",
              detail: "Las semanas anteriores quedan en tu historial",
              danger: true,
              onPick: () => {
                repeat("endFromToday");
              },
            },
            {
              label: "Eliminar todo",
              detail: "También borra lo registrado en semanas anteriores",
              danger: true,
              onPick: () => {
                repeat("deleteAll");
              },
            },
          ]}
        />
      )}
    </>
  );
}
