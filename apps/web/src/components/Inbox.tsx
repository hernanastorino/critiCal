import { type RefObject, useEffect, useRef, useState } from "react";
import { useSync } from "../Connected.js";
import { visibleEvents } from "../calendars.js";
import type { OptionKind, PlanBlock, PlanOption } from "../engine.js";
import { REPLANNED_TOAST } from "../friendly.js";
import { inboxCards } from "../inbox.js";
import { lateNight } from "../lateNight.js";
import { type AppTask, undoable } from "../model.js";
import { newSpots } from "../places.js";
import {
  applyOption,
  DECISIONS_SHOWN_MS,
  inboxResult,
  mealOffers,
  refreshPlan,
} from "../planning.js";
import { preferenceMisfits } from "../preferredHours.js";
import { useStore } from "../store.js";
import { newClassTitles, pendingSplits, unassignedTasks, unsortedActivities } from "../subjects.js";
import { BlockSheet } from "./BlockSheet.js";
import { HeaderSettings } from "./HeaderSettings.js";
import { LateNightCard } from "./inboxCards.js";
import {
  appliedSection,
  displacedSection,
  optionsSection,
  recommendationsSection,
} from "./inboxChoices.js";
import { useKeepFocus } from "./inboxFocus.js";
import { pendingSection, useParts } from "./inboxPending.js";
import {
  clashSection,
  mealsSection,
  offersSection,
  pinsSection,
  proposalsSection,
} from "./inboxPlan.js";
import {
  classesSection,
  emptyNote,
  freshSection,
  movedSection,
  splitsSection,
  unassignedSection,
  unsortedSection,
  whereSection,
} from "./inboxQuestions.js";
import { earlySection, misfitSection, reviewSection, routineShortSection } from "./inboxReview.js";
import { noteClosed } from "./modal.js";
import { RepartirTask } from "./Repartir.js";
import { editorDraft, TaskEditor } from "./TaskEditor.js";
import { useToast } from "./Toast.js";
import { PLAN_KEYS, useInboxAnswers, useUndoable } from "./useUndoable.js";

export { ANSWER_GUARD_MS } from "./inboxPending.js";

/** The options that open «Repartir tiempo» with what they would leave, instead of applying it. */
const SPLITS: ReadonlySet<OptionKind> = new Set([
  "lower-minimum",
  "minimum-only",
  "minimum-viable",
  "prioritize",
]);

/** Said when the options to choose from go away by themselves: the plan fits again. */
export const OPTIONS_GONE = "Ya no hace falta elegir: el plan alcanza";

type Store = ReturnType<typeof useStore>;
type Data = Store["data"];

/** «Repartir tiempo» with what an option would leave, to adjust before accepting. */
function useSplit() {
  const { data, now } = useStore();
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
  return { splitting, setSplitting, split };
}

const movedOf = (data: Data) =>
  (data.movedEvents ?? []).flatMap((m) => {
    const event = data.events.find((e) => e.id === m.eventId);
    return event ? [{ ...m, event }] : [];
  });

/** Options that go away by themselves (the plan fits now) are said, not just dropped. */
function useOptionsGone(count: number, feasible: boolean, toast: ReturnType<typeof useToast>) {
  const hadOptions = useRef(count);
  const chose = useRef(false);
  useEffect(() => {
    const before = hadOptions.current;
    hadOptions.current = count;
    // Never over another notice (an «Ignorar» that made the plan fit keeps its «Deshacer»).
    if (before > 0 && count === 0 && !chose.current && feasible && !toast.current) {
      toast.show(OPTIONS_GONE);
    }
    if (count === 0) chose.current = false;
  }, [count, feasible, toast]);
  return chose;
}

/**
 * Only decisions something can still be undone in (free-time ones never had tasks), from the
 * last week: older ones are archived. One about a routine holds for its week only, so it
 * goes when that week ends.
 */
function shownDecisions(data: Data, now: number) {
  return (data.applied ?? []).filter((d) => {
    if (d.at <= now - DECISIONS_SHOWN_MS) return false;
    const weeks = Object.values(d.skipUntil ?? {});
    if (weeks.length > 0 && weeks.every((until) => until <= now)) return false;
    return d.before.length === 0 || undoable(data, d).length > 0;
  });
}

/** Addresses being timed now, and the most there were at once: «Calculando traslados 3 de 8». */
function useLookProgress(offline: boolean, unlocated: Store["unlocated"]) {
  const looking = offline ? 0 : unlocated.filter((u) => u.lookup).length;
  // Adjusting state while rendering settles at once: `seen` catches up with `lookTotal`.
  const [seen, setSeen] = useState(0);
  const lookTotal = looking === 0 ? 0 : Math.max(seen, looking);
  if (lookTotal !== seen) setSeen(lookTotal);
  return { looking, lookTotal };
}

/**
 * «Deshacer» on the notice of an answer brings its card back; the notice that held the
 * focus is gone then, so the card (or the title) takes it instead of <body>.
 */
function useRestoredFocus(
  listRef: RefObject<HTMLDivElement | null>,
  titleRef: RefObject<HTMLHeadingElement | null>,
) {
  const [restored, setRestored] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the refs are stable
  useEffect(() => {
    if (restored === null) return;
    setRestored(null);
    const card = listRef.current?.querySelector<HTMLElement>(
      `[data-block-id="${CSS.escape(restored)}"]`,
    );
    (card?.querySelector<HTMLElement>("button") ?? titleRef.current)?.focus();
  }, [restored]);
  return setRestored;
}

function applyChoice(
  o: PlanOption,
  dispatch: Store["dispatch"],
  toast: ReturnType<typeof useToast>,
) {
  // The decision is recorded as it is made: «Deshacer» takes that one back.
  let made: string | undefined;
  dispatch({ type: "applyOption", optionId: o.id }, (after) => {
    made = (after.applied ?? []).filter((d) => d.id.startsWith(`${o.id}@`)).at(-1)?.id;
  });
  toast.show(REPLANNED_TOAST, {
    roy: "festejo",
    undo: () => {
      if (made) dispatch({ type: "undoDecision", id: made });
    },
  });
}

const captureFocus = (keepFocus: ReturnType<typeof useKeepFocus>) => ({
  onClickCapture: (e: React.MouseEvent<HTMLElement>) => {
    keepFocus(e);
    // An answer makes the list move up: the second tap of a double tap would land on
    // the button that comes under the finger, so it is not taken.
    if (e.target instanceof Element && e.target.closest("button")) noteClosed();
  },
  onKeyDownCapture: (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === "Enter" && e.target instanceof HTMLInputElement) keepFocus(e);
  },
});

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
  const { splitting, setSplitting, split } = useSplit();
  const [editing, setEditing] = useState<AppTask | null>(() => {
    const d = editorDraft("inbox");
    return (d && data.tasks.find((t) => t.id === d.taskId)) || null;
  });
  const titleOf = (b: PlanBlock) => data.tasks.find((t) => t.id === b.taskId)?.title ?? "Bloque";
  const colorOf = (b: PlanBlock) => data.activities.find((a) => a.id === b.activityId)?.color;
  const review = data.tasks.filter((t) => t.needsReview && t.status === "active");
  const moves = movedOf(data);
  // Tasks that fit nowhere even alone: the Bandeja names them as the cause.
  const noFits = decisions.noFits.flatMap((id) => data.tasks.filter((t) => t.id === id));
  const chose = useOptionsGone(decisions.options.length, plan.feasible, toast);
  const late = lateNight(data, now);
  // Addresses timed by themselves: the user says what to do with them.
  const fresh = newSpots(data, visibleEvents(data), now);
  const classes = newClassTitles(data);
  const unassigned = unassignedTasks(data);
  const unsorted = unsortedActivities(data);
  const splits = pendingSplits(data);
  const misfits = preferenceMisfits(data);
  const offers = mealOffers(data, now);
  const applied = shownDecisions(data, now);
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

  const { looking, lookTotal } = useLookProgress(offline, unlocated);

  const titleRef = useRef<HTMLHeadingElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const keepFocus = useKeepFocus(listRef, titleRef);

  const setRestored = useRestoredFocus(listRef, titleRef);

  // Answers that are taken at the tap and offer «Deshacer»; undoing gives the focus back.
  const answers = useInboxAnswers(setRestored);
  const mealAnswer = useUndoable();
  const mealKeys = [...PLAN_KEYS, "mealChoices"] as const;

  const parts = useParts(setRestored);
  const choose = (o: PlanOption) => {
    // The options that are left move up: a double tap must not choose two.
    if (parts.justAnswered()) return;
    parts.lastAnswer.current = Date.now();
    if (SPLITS.has(o.kind) && split(o)) return;
    chose.current = true;
    applyChoice(o, dispatch, toast);
  };

  return (
    <div className="screen inbox">
      <div className="header">
        <h1 ref={titleRef} tabIndex={-1}>
          Bandeja
        </h1>
        <HeaderSettings onSettings={onSettings} />
      </div>
      <div className="scroll" ref={listRef} {...captureFocus(keepFocus)}>
        {empty && emptyNote({ onWeek })}

        {movedSection({ moves, tz, answers })}
        {late && <LateNightCard key={`${late.date}@${late.assumedWake}`} late={late} />}

        {whereSection({ unlocated, offline, lookTotal, looking })}

        {freshSection({ fresh })}

        {classesSection({ classes, tz, answers })}

        {unassignedSection({ unassigned, tz, answers })}

        {splitsSection({ splits })}

        {unsortedSection({ unsorted, answers })}

        {reviewSection({ review, data, tz, answers, setEditing })}

        {misfitSection({ misfits, onRoutine })}

        {routineShortSection({ routineShort, data, onRoutine })}

        {earlySection({ earlyTrips, tz })}

        {proposalsSection({ data, now, tz, titleOf, answers })}

        {clashSection({ clashes, tz, titleOf, answers })}

        {pinsSection({ pinShort, data, tz, titleOf, answers })}

        {mealsSection({ missedMeals, tz, onDay })}

        {offersSection({ offers, tz, mealAnswer, mealKeys })}

        {optionsSection({ decisions, noFits, data, plan, tz, now, choose })}

        {recommendationsSection({ decisions, dispatch, toast, tz, now })}

        {displacedSection({ decisions })}

        {appliedSection({ applied, tz, dispatch, toast })}

        {pendingSection({ pending, tz, titleOf, colorOf, parts, setOpen })}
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
