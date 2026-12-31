import { dayDate, dueDate, hours } from "../format.js";
import { routineWeekText } from "../friendly.js";
import type { AppTask } from "../model.js";
import type { useStore } from "../store.js";
import { Problem } from "./fields.js";
import { FieldRow, TextField } from "./ui/field.js";

export type Unit = AppTask["units"][number];

/** What a weekly silo says of the week the plan works on. */
export function weeklyText(
  routine: ReturnType<ReturnType<typeof useStore>["routineWeek"]>,
  weekly: { remainingMinutes: number } | undefined,
  thisWeek: boolean,
): string | undefined {
  if (routine) return routineWeekText(routine);
  if (!weekly) return undefined;
  const left =
    weekly.remainingMinutes > 0 ? `faltan ${hours(weekly.remainingMinutes)}` : "ya está completa";
  return `${thisWeek ? "Esta semana" : "La semana próxima"}: ${left}`;
}

export function dueNote(
  tz: string,
  deadline: number | undefined,
  remaining: number | undefined,
  now: number,
) {
  if (!deadline) return deadline;
  const overdue = deadline <= now && (remaining ?? 0) > 0;
  return ` · ${overdue ? "Venció " : ""}${dueDate(tz, deadline, now)}`;
}

/** «Puedo empezar» still ahead. */
export function startNote(
  tz: string,
  startsAt: number | undefined,
  deadline: number | undefined,
  now: number,
) {
  if (startsAt === undefined || startsAt <= now) return false;
  if (deadline !== undefined && startsAt >= deadline) {
    return (
      <p className="meta">
        Empieza el {dayDate(tz, startsAt)}, después de la entrega: el plan no le da tiempo. Cambiá
        «Puedo empezar» en la tarea o en su materia.
      </p>
    );
  }
  return (
    <p className="meta">
      Empezás el {dayDate(tz, startsAt)}, como pusiste en «Puedo empezar»: antes el plan no le da
      tiempo.
    </p>
  );
}

export function partsList(
  parts: Unit[],
  done: number,
  isDone: (u: Unit) => boolean,
  onToggle: (u: Unit, checked: boolean) => void,
) {
  return (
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
              onToggle(u, e.target.checked);
            }}
          />
          {u.title}
        </label>
      ))}
    </div>
  );
}

export function topicsFields(v: {
  topics: string;
  setTopics: (t: string) => void;
  topicsDone: string;
  setTopicsDone: (t: string) => void;
  badTopics: string | null;
  badDone: string | null;
}) {
  return (
    <>
      <FieldRow>
        <TextField
          label="En total"
          unit="temas"
          inputMode="numeric"
          value={v.topics}
          onChange={(e) => {
            v.setTopics(e.target.value);
          }}
          placeholder="10"
          invalid={!!v.badTopics}
          errorId="topics-error"
        />
        <TextField
          label="Llevo hechos"
          unit="temas"
          inputMode="numeric"
          value={v.topicsDone}
          onChange={(e) => {
            v.setTopicsDone(e.target.value);
          }}
          placeholder="6"
          invalid={!!v.badDone}
          errorId="done-error"
        />
      </FieldRow>
      <Problem id="topics-error" text={v.badTopics} />
      <Problem id="done-error" text={v.badDone} />
    </>
  );
}
