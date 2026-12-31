import { type ReactNode, useRef, useState } from "react";
import { localParts } from "../engine.js";
import { clipName, dayDate, hours } from "../format.js";
import type { AppData, AppTask, PlanVersion } from "../model.js";
import { lackText, needOf } from "../need.js";
import { earliestStartOf, endOfWeek, focusWeekAt, progress, wakingDay } from "../planning.js";
import { type RecurrenceChange, useStore } from "../store.js";
import { ActionSheet } from "./ActionSheet.js";
import { ConfirmDiscard } from "./ConfirmDiscard.js";
import { focusFirstInvalid, isFigure, isWhole, Problem } from "./fields.js";
import { Marks } from "./icons.js";
import { useModal } from "./modal.js";
import { RepartirTask } from "./Repartir.js";
import { useToast } from "./Toast.js";
import { applyRepeat } from "./taskDetailRepeat.js";
import {
  dueNote,
  partsList,
  startNote,
  topicsFields,
  type Unit,
  weeklyText,
} from "./taskDetailViews.js";
import { Actions, TextField } from "./ui/field.js";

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

type Data = ReturnType<typeof useStore>["data"];

/** A weekly one speaks of the week the plan works on: this one, or the next once planned. */
function weekOf(
  data: Data,
  task: AppTask,
  now: number,
  routineWeek: ReturnType<typeof useStore>["routineWeek"],
) {
  const weekAt = focusWeekAt(data, now);
  const weekly =
    task.kind === "habit"
      ? progress(data, now, weekAt).find((x) => x.task.id === task.id)
      : undefined;
  const weeklyLabel = weeklyText(routineWeek(task.id, weekAt), weekly, weekAt === now);
  // A routine takes no more than what it lacks this week (the same figure «faltan» shows);
  // with nothing lacking, or switched off, there is nothing to log.
  return { weeklyLabel, weeklyLeft: weekly?.remainingMinutes };
}

function logProblems(
  typed: { minutes: string; topics: string; topicsDone: string },
  limits: { left: number | undefined; dayMax: number; estimate: number | undefined },
) {
  const { left, dayMax, estimate } = limits;
  const badMinutes = minutesError(typed.minutes, Math.min(left ?? dayMax, dayMax));
  const badTopics = topicsError(typed.topics, estimate);
  const badDone = topicsDoneError(typed.topicsDone, typed.topics, estimate);
  const invalid = !!(badMinutes || badTopics || badDone);
  return { badMinutes, badTopics, badDone, invalid };
}

/** Records what was typed; false when nothing was. */
function saveLog(
  c: {
    task: AppTask;
    dispatch: ReturnType<typeof useStore>["dispatch"];
    toast: ReturnType<typeof useToast>;
  },
  typed: {
    minutes: string;
    topics: string;
    topicsDone: string;
    units: string[];
    reopen: string[];
  },
): boolean {
  const { task, dispatch } = c;
  const { units, reopen } = typed;
  const total = typed.topics.trim() === "" ? 0 : Number(typed.topics);
  const logged = Number(typed.minutes.replace(",", ".")) || 0;
  if (nothingTyped(logged, total, units, reopen)) return false;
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
      topicsDone: Number(typed.topicsDone) || 0,
    },
    (after) => {
      made = after.planHistory?.at(-1);
    },
  );
  c.toast.show(savedText(logged, task.title, partsStillOpen(task, units)), {
    undo: () => {
      if (made) dispatch({ type: "undoPlan", only: made });
    },
  });
  return true;
}

/** What can be ticked or counted besides the minutes. */
function progressFields(
  task: AppTask,
  parts: () => ReactNode,
  topics: Parameters<typeof topicsFields>[0],
) {
  if (task.units.length > 0) return parts();
  return task.kind === "habit" ? null : topicsFields(topics);
}

/** Which parts read as done, counting what was ticked or unticked here. */
function partTicks(
  units: string[],
  setUnits: (v: string[]) => void,
  reopen: string[],
  setReopen: (v: string[]) => void,
) {
  const isDone = (u: Unit) => (u.doneAt ? !reopen.includes(u.id) : units.includes(u.id));
  const toggle = (u: Unit, checked: boolean) => {
    // One already done is taken back, not marked again.
    const set = u.doneAt ? setReopen : setUnits;
    const list = u.doneAt ? reopen : units;
    const on = u.doneAt ? !checked : checked;
    set(on ? [...list, u.id] : list.filter((x) => x !== u.id));
  };
  return { isDone, toggle };
}

function footer(v: {
  task: AppTask;
  onEdit: () => void;
  onShare: () => void;
  /** Absent when there is nothing to log. */
  onSave?: () => void;
  invalid: boolean;
}) {
  return (
    <Actions>
      <div className="row">
        <button type="button" className="btn" onClick={v.onEdit}>
          Editar
        </button>
        {(v.task.kind !== "habit" || v.task.study) && (
          <button type="button" className="btn" onClick={v.onShare}>
            Repartir tiempo
          </button>
        )}
        {v.onSave && (
          <button
            type="button"
            className="btn primary"
            aria-disabled={v.invalid ? true : undefined}
            onClick={v.onSave}
          >
            Guardar avance
          </button>
        )}
      </div>
    </Actions>
  );
}

const nothingSaid = (empty: boolean) => (
  <Problem
    id="no-progress"
    text={empty ? "No anotaste avance: poné minutos, temas o marcá partes." : null}
  />
);

const hasTyped = (texts: string[], lists: string[][]) =>
  texts.some(Boolean) || lists.some((l) => l.length > 0);

const nothingTyped = (logged: number, total: number, units: string[], reopen: string[]) =>
  logged <= 0 && total === 0 && units.length === 0 && reopen.length === 0;

/** Minutes were logged but no part was ticked while some remain. */
const partsStillOpen = (task: AppTask, units: string[]) =>
  units.length === 0 && task.units.some((u) => !u.doneAt && !u.skipped);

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
  const { weeklyLabel, weeklyLeft } = weekOf(data, task, now, routineWeek);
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
    applyRepeat({ data, task, live, dispatch, toast, setAsk, onClose, onGone }, change);
  };
  const offState = offText(live, tz, now);
  const sheet = useRef<HTMLDivElement>(null);
  // Typed or marked and not saved: closing (✕, Escape, the backdrop) asks first, like the editors.
  const [discarding, setDiscarding] = useState(false);
  const pending = hasTyped([minutes, topics, topicsDone], [units, reopen]);
  const askClose = () => {
    pending ? setDiscarding(true) : onClose();
  };
  const justOpened = useModal(sheet, askClose);
  const closed = nothingToLog(live, !!offState, weeklyLeft);
  const { badMinutes, badTopics, badDone, invalid } = logProblems(
    { minutes, topics, topicsDone },
    { left: weeklyLeft, dayMax: maxLogMinutes(data, now), estimate: task.estimateMinutes },
  );
  // Saved with nothing written: said, and it stays open (until something changes).
  const form = JSON.stringify([minutes, topics, topicsDone, units, reopen]);
  const [emptyAt, setEmptyAt] = useState<string | null>(null);
  const parts = live.units;
  const { isDone, toggle } = partTicks(units, setUnits, reopen, setReopen);
  const done = parts.filter(isDone).length;

  const save = () => {
    if (invalid) {
      focusFirstInvalid(sheet.current);
      return;
    }
    const logged = { minutes, topics, topicsDone, units, reopen };
    if (!saveLog({ task, dispatch, toast }, logged)) {
      setEmptyAt(form);
      return;
    }
    onClose();
  };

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
          {dueNote(tz, task.deadline, p?.remainingMinutes, now)}
        </p>
        {startNote(tz, startsAt, task.deadline, now)}

        {!closed && (
          <>
            <div className="section-title">Registrar avance</div>
            <MinutesField value={minutes} error={badMinutes} onChange={setMinutes} />
            {progressFields(task, () => partsList(parts, done, isDone, toggle), {
              topics,
              setTopics,
              topicsDone,
              setTopicsDone,
              badTopics,
              badDone,
            })}
          </>
        )}
        {footer({
          task,
          onEdit,
          onShare: () => {
            setSharing(true);
          },
          onSave: closed ? undefined : save,
          invalid,
        })}
        {nothingSaid(emptyAt === form)}

        {(task.kind === "habit" || offState) && repeatSection(offState, repeat, setAsk)}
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
      {askSheet(ask, task, tz, now, repeat, () => {
        setAsk(null);
      })}
    </>
  );
}

function repeatSection(
  offState: string | null,
  repeat: (change: RecurrenceChange) => void,
  setAsk: (v: "off" | "delete") => void,
) {
  return (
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
  );
}

function pauseSheet(
  task: AppTask,
  backOn: string,
  repeat: (change: RecurrenceChange) => void,
  onCancel: () => void,
) {
  return (
    <ActionSheet
      title={`Pausar ${task.title}`}
      message="Las semanas anteriores no cambian."
      onCancel={onCancel}
      options={[
        {
          label: "Solo esta semana",
          detail: `Vuelve el ${backOn}`,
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
  );
}

function deleteSheet(
  title: string,
  repeat: (change: RecurrenceChange) => void,
  onCancel: () => void,
) {
  return (
    <ActionSheet
      title={`Eliminar ${title}`}
      message="Es un silo que se repite cada semana."
      onCancel={onCancel}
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
  );
}

function askSheet(
  ask: "off" | "delete" | null,
  task: AppTask,
  tz: string,
  now: number,
  repeat: (change: RecurrenceChange) => void,
  onCancel: () => void,
) {
  if (ask === "off") {
    return pauseSheet(task, dayDate(tz, endOfWeek(tz, now)), repeat, onCancel);
  }
  return ask === "delete" && deleteSheet(task.title, repeat, onCancel);
}
