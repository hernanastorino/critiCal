import type { Activity } from "../engine.js";
import { clipName } from "../format.js";
import { RELEASED_TOAST, REPLANNED_TOAST } from "../friendly.js";
import type { AppData, AppEvent, AppTask, PlanVersion, Proposal } from "../model.js";
import { MEAL_OVER_STUDY } from "../planning.js";
import { leftAfterUndo, settleSnapshot, snapshotOf, useStore } from "../store.js";
import { useToast } from "./Toast.js";

type Doing = Parameters<ReturnType<typeof useStore>["dispatch"]>[0];

/** What each kind of answer may change, to put back on «Deshacer». */
export const PLAN_KEYS = ["plan", "pins", "applied"] as const satisfies readonly (keyof AppData)[];
export const SORT_KEYS = [
  "activities",
  "tasks",
  "notSubjects",
  ...PLAN_KEYS,
] as const satisfies readonly (keyof AppData)[];
const MOVE_KEYS = [...PLAN_KEYS, "movedEvents"] as const;
export const PROPOSAL_KEYS = [
  "plan",
  "proposals",
  "tentativeHoldUntil",
  "planHistory",
] as const satisfies readonly (keyof AppData)[];

/**
 * An answer taken at the tap, with a notice that offers «Deshacer» (SPEC §14): undoing
 * puts back exactly what the answer changed, and nothing else.
 */
export function useUndoable(onBack?: (key: string) => void) {
  const { data, dispatch } = useStore();
  const toast = useToast();
  return (
    message: string,
    doing: Doing | readonly Doing[],
    keys: readonly (keyof AppData)[],
    opts: { tasks?: readonly AppTask[]; key?: string; roy?: "festejo" } = {},
  ) => {
    const before = snapshotOf(data, keys, opts.tasks);
    const steps = Array.isArray(doing) ? (doing as readonly Doing[]) : [doing as Doing];
    // The entries the answer left in the header's «Deshacer»: taking it back here takes them out.
    const entries: PlanVersion[] = [];
    steps.forEach((step, i) => {
      dispatch(
        step,
        i === steps.length - 1
          ? (after) => {
              settleSnapshot(before, after);
              const had = data.planHistory ?? [];
              entries.splice(
                0,
                entries.length,
                ...(after.planHistory ?? []).filter((v) => !had.includes(v)),
              );
            }
          : undefined,
      );
    });
    toast.show(message, {
      roy: opts.roy,
      undo: () => {
        let said = false;
        dispatch({ type: "restoreState", before, entries }, (now) => {
          // Runs inside the reducer (and may run twice): the notice waits for it to end.
          const left = leftAfterUndo(now, before);
          if (said || left.length === 0) return;
          said = true;
          queueMicrotask(() => {
            toast.show(`No se pudo deshacer todo: quedó ${left.join("; ")}`);
          });
        });
        if (opts.key) onBack?.(opts.key);
      },
    });
  };
}

/** The answers of the Bandeja that are taken at the tap and can be undone. */
export function useInboxAnswers(onBack: (key: string) => void) {
  const answer = useUndoable(onBack);
  return {
    classAs: (c: { key: string; title: string }, as: "materia" | "event") => {
      answer(
        `«${c.title}» es ${as === "materia" ? "una materia" : "un evento suelto"}`,
        { type: "classTitle", title: c.title, as },
        SORT_KEYS,
        { key: c.key },
      );
    },
    sort: (a: Activity, as: "materia" | "rutina") => {
      answer(
        `«${a.name}» es ${as === "materia" ? "una materia" : "una rutina"}`,
        { type: "sortActivity", activityId: a.id, as },
        SORT_KEYS,
        { key: a.id },
      );
    },
    classOf: (c: { key: string; title: string }, a: Activity) => {
      answer(
        `«${c.title}» es de ${a.name}`,
        { type: "classOf", title: c.title, activityId: a.id },
        SORT_KEYS,
        { key: c.key },
      );
    },
    assign: (t: AppTask, a: Activity) => {
      answer(
        `«${t.title}» es de ${a.name}`,
        { type: "assignSubject", taskId: t.id, activityId: a.id },
        SORT_KEYS,
        { key: `subject:${t.id}` },
      );
    },
    newSubject: (t: AppTask, name: string) => {
      answer(
        `«${t.title}» es de ${name}, una materia nueva`,
        { type: "newSubject", name, taskId: t.id },
        SORT_KEYS,
        { key: `subject:${t.id}` },
      );
    },
    release: (blockId: string, key: string) => {
      answer(RELEASED_TOAST, { type: "unpin", blockId }, PLAN_KEYS, { key });
    },
    moveEvent: (event: AppEvent, to: { start: number; end: number }, when: string, key: string) => {
      answer(
        `«${clipName(event.title)}» pasa al ${when}`,
        { type: "moveEvent", eventId: event.id, ...to },
        MOVE_KEYS,
        { key },
      );
    },
    unmoveEvent: (event: AppEvent) => {
      answer(
        `«${clipName(event.title)}» vuelve a su horario`,
        { type: "unmoveEvent", eventId: event.id },
        MOVE_KEYS,
        { key: `moved:${event.id}` },
      );
    },
    merge: (a: Activity, into: Activity) => {
      answer(
        `«${a.name}» juntada con ${into.name}`,
        { type: "mergeActivity", activityId: a.id, into: into.id },
        SORT_KEYS,
        { key: a.id },
      );
    },
    ignore: (t: AppTask) => {
      answer(`«${t.title}» ignorada`, { type: "review", taskId: t.id, keep: false }, PLAN_KEYS, {
        tasks: [t],
        key: t.id,
      });
    },
    keep: (t: AppTask) => {
      answer(`«${t.title}» planificada`, { type: "review", taskId: t.id, keep: true }, PLAN_KEYS, {
        tasks: [t],
        key: t.id,
      });
    },
    accept: (p: Proposal) => {
      answer(REPLANNED_TOAST, { type: "acceptProposal", id: p.id }, PROPOSAL_KEYS, {
        key: p.id,
        roy: "festejo",
      });
    },
    reject: (p: Proposal) => {
      // Study never goes on top of a meal (§5.1): leaving a meal where it is takes that block out.
      const said = p.message.startsWith(MEAL_OVER_STUDY)
        ? "La comida queda; saqué el bloque que tenía encima"
        : "Todo sigue como estaba";
      answer(said, { type: "rejectProposal", id: p.id }, PROPOSAL_KEYS, {
        key: p.id,
      });
    },
  };
}
