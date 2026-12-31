import { useId, useState } from "react";
import { dropDrafts, dropEditorDraftOf } from "../drafts.js";
import { type Activity, localParts } from "../engine.js";
import { clipName, hhmmToMinutes, minutesToHhmm, parseClock, time } from "../format.js";
import type { lateNight } from "../lateNight.js";
import { GONE_KEYS, useStore } from "../store.js";
import { keptRoutinesOf } from "../subjects.js";
import { Problem } from "./fields.js";
import { FieldRow, TextField } from "./ui/field.js";
import { PLAN_KEYS, useUndoable } from "./useUndoable.js";

/** After a late night: when did you get up? Until answered the plan assumes your usual sleep. */
export function LateNightCard({ late }: { late: NonNullable<ReturnType<typeof lateNight>> }) {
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
export function SplitCard({ routine, from }: { routine: Activity; from: Activity }) {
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
