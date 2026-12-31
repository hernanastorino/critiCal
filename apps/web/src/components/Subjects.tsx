import { useEffect, useState } from "react";
import { dropDrafts, dropEditorDraftOf } from "../drafts.js";
import type { Activity } from "../engine.js";
import { clipName } from "../format.js";
import type { PlanVersion } from "../model.js";
import { type RemovedActivity, removedWith, useStore } from "../store.js";
import { keptRoutinesOf } from "../subjects.js";
import { isTermSubject, pastSubjectIds } from "../subjectTerm.js";
import { ActivityRow } from "./ActivityRow.js";
import { Section } from "./Section.js";
import type { PageId } from "./Settings.js";
import { UNDO_MS, useToast } from "./Toast.js";
import { Actions } from "./ui/field.js";

/**
 * What was deleted while the notice is up: several in a row share one «Deshacer», so none
 * is lost because the next notice replaced its own. Kept outside the component: closing
 * and reopening Ajustes in between must not forget them.
 */
const recent: { current: { removed: RemovedActivity; at: number }[] } = { current: [] };

/** Deleting several in a row is one notice that grows, not a pile. */
const REMOVED_KEY = Symbol("removed activities");

/** The notice of a delete: what went, and what stays as a rutina. */
function removedText(
  all: RemovedActivity[],
  activity: Activity,
  silos: number,
  stays: ReturnType<typeof keptRoutinesOf>,
) {
  if (all.length > 1)
    return `${all.length} eliminadas: ${all.map((r) => clipName(r.activity.name, 24)).join(", ")}`;
  const withSilos = silos ? `, con ${silos === 1 ? "su silo" : `sus ${silos} silos`}` : "";
  return `${clipName(activity.name)} eliminada${withSilos}${staysText(stays)}`;
}

function staysText(stays: ReturnType<typeof keptRoutinesOf>) {
  if (stays.length === 0) return "";
  const names = stays.map((t) => `«${clipName(t.title, 24)}»`).join(", ");
  return `. ${names} ${stays.length === 1 ? "sigue como rutina" : "siguen como rutinas"}`;
}

/** Above the materias: what the colour is for, or where to create the first one. */
function subjectsNotes(none: boolean, hasPast: boolean, onOpen?: (page: PageId) => void) {
  return (
    <>
      <p className="meta">Cada una tiene su color en la semana y en los silos.</p>
      {none && (
        <p className="meta" id="subjects-empty" tabIndex={-1}>
          {hasPast
            ? "No tenés materias de este cuatrimestre. Las de antes están en «Ver anteriores»; las nuevas se crean en «Inicio de cuatrimestre»."
            : "No tenés materias. Se crean en «Inicio de cuatrimestre»."}
        </p>
      )}
      {none && onOpen && (
        <Actions>
          <button
            type="button"
            className="btn"
            onClick={() => {
              onOpen("semester");
            }}
          >
            Ir a Inicio de cuatrimestre
          </button>
        </Actions>
      )}
    </>
  );
}

function pastList(
  past: Activity[],
  open: boolean,
  setOpen: (v: boolean) => void,
  onShow: (a: Activity) => void,
) {
  return (
    <>
      <button
        type="button"
        className="btn past-toggle"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        {open ? "Ocultar anteriores" : `Ver anteriores (${past.length})`}
      </button>
      {open && (
        <section className="past-subjects" aria-label="Materias anteriores">
          <p className="meta">
            Sin clases ni entregas por delante: no se planifican. Vuelven solas si aparece una clase
            o una entrega nueva.
          </p>
          {past.map((a) => (
            <div key={a.id} className="activity-row past-subject">
              <span className="activity-head" data-activity-head={a.id} tabIndex={-1}>
                <span className="swatch" style={{ background: a.color }} />
                {a.name}
              </span>
              <button
                type="button"
                className="btn past-subject-action"
                onClick={() => {
                  onShow(a);
                }}
              >
                Volver a mostrar
              </button>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

/** Per-subject colour and study rules. */
export function ActivitySettings({
  onOpen,
  openId,
  routines = false,
}: {
  onOpen?: (page: PageId) => void;
  /** A row that starts open (the Bandeja sends you to edit one). */
  openId?: string;
  /**
   * The rutinas' rows (colour, sessions, preferred hours), shown in «Rutinas»: a rutina is not
   * a materia, so «Materias» lists only the rest (SPEC §18, «Rutinas aparte»).
   */
  routines?: boolean;
}) {
  const { data, now, dispatch } = useStore();
  const toast = useToast();
  // A routine left without its silo (old data) is not in «Rutinas» either.
  const all = data.activities.filter((a) =>
    routines
      ? a.kind === "rutina" &&
        data.tasks.some((t) => t.activityId === a.id && t.kind === "habit" && t.status === "active")
      : a.kind !== "rutina",
  );
  // Materias with nothing ahead go to «Anteriores» (SPEC §18): out of the list, a tap away.
  const pastIds = pastSubjectIds(data, now);
  const subjects = all.filter((a) => !pastIds.has(a.id));
  const past = all.filter((a) => pastIds.has(a.id));
  const [showPast, setShowPast] = useState(false);
  const show = (a: Activity, shown: boolean) => {
    let made: PlanVersion | undefined;
    dispatch({ type: "subjectShown", activityId: a.id, shown }, (after) => {
      made = after.planHistory?.at(-1);
    });
    toast.show(
      shown ? `${clipName(a.name)} volvió a Materias` : `${clipName(a.name)} pasó a Anteriores`,
      {
        undo: () => {
          if (made) dispatch({ type: "undoPlan", only: made });
        },
      },
    );
  };
  /** Where focus goes once a row is gone: the next (or previous) row, else the empty note. */
  const [focusId, setFocusId] = useState<string | null>(null);
  useEffect(() => {
    if (!focusId) return;
    const target =
      focusId === "empty"
        ? document.getElementById("subjects-empty")
        : document.querySelector<HTMLElement>(`[data-activity-head="${focusId}"]`);
    target?.focus();
    setFocusId(null);
  }, [focusId]);
  const remove = (activity: Activity) => {
    const removed = removedWith(data, activity.id);
    if (!removed) return;
    const at0 = subjects.findIndex((a) => a.id === activity.id);
    const near = subjects[at0 + 1] ?? subjects[at0 - 1];
    setFocusId(near ? near.id : "empty");
    const at = Date.now();
    // Only the ones still gone: a different demo or one already back is not part of this.
    const stillGone = (r: { removed: RemovedActivity; at: number }) =>
      at - r.at < UNDO_MS && !data.activities.some((a) => a.id === r.removed.activity.id);
    recent.current = [...recent.current.filter(stillGone), { removed, at }];
    dispatch({ type: "deleteActivity", activityId: activity.id });
    // What was being typed for it, or for its silos, goes with it.
    dropDrafts(`activity:${activity.id}`);
    for (const t of removed.tasks) dropEditorDraftOf(t.id);
    const all = recent.current.map((r) => r.removed);
    // Its rutinas stay as rutinas of their own (SPEC §18, «Rutinas aparte»).
    const stays = keptRoutinesOf(data, activity.id);
    toast.show(removedText(all, activity, removed.tasks.length - stays.length, stays), {
      replaces: REMOVED_KEY,
      undo: () => {
        recent.current = [];
        // The last deleted goes back first, so each lands where it was.
        for (const r of [...all].reverse()) dispatch({ type: "restoreActivity", removed: r });
        // The row that came back (the one just deleted) takes the focus the delete moved.
        requestAnimationFrame(() =>
          document
            .querySelector<HTMLElement>(`[data-activity-head="${CSS.escape(activity.id)}"]`)
            ?.focus(),
        );
      },
    });
  };
  const rows = (
    <>
      {!routines && subjectsNotes(subjects.length === 0, past.length > 0, onOpen)}
      {subjects.map((a) => (
        <ActivityRow
          key={a.id}
          activity={a}
          open0={a.id === openId}
          onRemove={() => {
            remove(a);
          }}
          onPast={
            isTermSubject(a)
              ? () => {
                  show(a, false);
                }
              : undefined
          }
        />
      ))}
      {past.length > 0 &&
        pastList(past, showPast, setShowPast, (a) => {
          show(a, true);
        })}
    </>
  );
  // Inside «Rutinas» the rows sit in that screen's own card.
  return routines ? rows : <Section>{rows}</Section>;
}
