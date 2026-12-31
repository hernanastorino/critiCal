import type { Activity } from "../engine.js";
import { dayDate, hours } from "../format.js";
import { isBlank, NAME_MAX, TITLE_MAX } from "../limits.js";
import type { AppData, AppTask, Unit } from "../model.js";
import { shortfall } from "../need.js";
import { awakeUntil, earliestStartOf, refreshPlan } from "../planning.js";
import { withTrial } from "../repartir.js";
import { type HoursForm, readHours } from "../routineHours.js";
import { sameName } from "../subjects.js";
import {
  awakeWeekMinutes,
  estimateProblem,
  habitProblems,
  minimumProblem,
  partsTotalProblem,
  slotNote,
  typedHours,
} from "../taskForm.js";
import { fromHours } from "./fields.js";
import { AFTER_DUE, fromLocalInput } from "./taskEditorModel.js";

/** The task as typed, to try on the plan. */
export interface Trial {
  kind: AppTask["kind"];
  startAfter: AppTask["startAfter"] | null;
  deadline: string;
  estimateIn: string;
  minimumIn: string;
  task: AppTask | undefined;
  activityId: string;
  title: string;
  priority: number;
  units: Unit[];
  data: AppData;
  now: number;
  tz: string;
}

function trialTask(t: Trial, due: number): AppTask {
  const { task, activityId, title, kind, priority, units, startAfter } = t;
  return {
    ...(task ?? {
      id: "nueva",
      activityId,
      title: title || "Nueva",
      kind,
      priority,
      status: "active" as const,
      units,
    }),
    deadline: due,
    // As save computes it: with parts, their sum.
    estimateMinutes: fromHours(t.estimateIn),
    minMinutes: fromHours(t.minimumIn),
    activityId,
    startAfter: startAfter ?? undefined,
  };
}

/**
 * §18.7: with a late start the minimum may no longer fit; say so before saving (the
 * inbox then offers the options of §5.6). Checked on the plan as it would be.
 */
export function startWarningFor(t: Trial): string | null {
  const { kind, startAfter, deadline, data, now, tz } = t;
  // (null: a number still being typed; the field says what is wrong.)
  if (kind !== "deliverable" || startAfter === null) return null;
  const due = fromLocalInput(tz, deadline);
  if (!Number.isFinite(due)) return null;
  const trial = trialTask(t, due);
  // Its own rule or, without one, its materia's.
  const from = earliestStartOf(data, trial);
  if (from === undefined) return null;
  if (from >= due) return AFTER_DUE;
  const lacking = shortfall(refreshPlan(withTrial(data, trial), now).result).get(trial.id);
  return lacking
    ? `Empezando ${from !== undefined ? `el ${dayDate(tz, from)}` : "así"} no llegás al mínimo: faltarían ${hours(lacking)}. Se guarda igual y la Bandeja te da opciones.`
    : null;
}

/** A silo that cannot fit the hours there are until its date (said, saved all the same). */
export function overloadOf(
  list: Unit[],
  {
    kind,
    tz,
    deadline,
    estimate,
    data,
    now,
  }: {
    kind: AppTask["kind"];
    tz: string;
    deadline: string;
    estimate: string;
    data: AppData;
    now: number;
  },
) {
  if (kind !== "deliverable") return null;
  const due = fromLocalInput(tz, deadline);
  if (!Number.isFinite(due) || due <= now) return null;
  // Only what is still to do: a part left out or already done asks for no time.
  const asked =
    list.length > 0
      ? list
          .filter((u) => !u.skipped && u.doneAt === undefined)
          .reduce((n, u) => n + u.estimateMinutes, 0)
      : fromHours(estimate);
  const available = awakeUntil(data, now, due);
  return asked > available ? { asked, available } : null;
}

/** Hours that are not figures, or a minimum above the estimate, are said, never fixed. */
export function hoursChecks({
  kind,
  units,
  partsMinutes,
  estimateIn,
  minimumIn,
  quiet,
}: {
  kind: AppTask["kind"];
  units: Unit[];
  partsMinutes: number;
  estimateIn: string;
  minimumIn: string;
  /** Empty hours from a restored draft are said once typed or saving is tried. */
  quiet: boolean;
}) {
  const deliverable = kind === "deliverable";
  const partsError = deliverable ? partsTotalProblem(partsMinutes) : null;
  // With parts the hours field only shows their sum: what is wrong is said with the parts.
  const estimateError =
    deliverable && units.length === 0 ? estimateProblem(estimateIn, partsMinutes) : null;
  // With hours that are not a figure there is nothing to compare the minimum to: only the
  // first problem is said («１２» is not a figure, and does not make the minimum «mayor»).
  const minimumError = deliverable
    ? minimumProblem(
        minimumIn,
        Number.isNaN(typedHours(estimateIn)) ? Number.POSITIVE_INFINITY : typedHours(estimateIn),
      )
    : null;
  const unsaid = (value: string, error: string | null) => (quiet && !value.trim() ? null : error);
  return {
    partsError,
    estimateError,
    minimumError,
    hoursBlocked: !!(estimateError || minimumError || partsError),
    estimateShown: unsaid(estimateIn, estimateError),
    minimumShown: unsaid(minimumIn, minimumError),
  };
}

/** A habit's times and minutes: whole, and what fits in the waking hours of a week. */
export function habitChecks({
  data,
  kind,
  activityId,
  sessions,
  sessionMin,
}: {
  data: AppData;
  kind: AppTask["kind"];
  activityId: string;
  sessions: string;
  sessionMin: string;
}) {
  const routineAct = data.activities.find((a) => a.id === activityId)?.kind === "rutina";
  const habit =
    kind === "habit"
      ? habitProblems(sessions, sessionMin, awakeWeekMinutes(data.settings.week), routineAct)
      : { times: null, minutes: null };
  const rounding =
    routineAct && !habit.minutes ? slotNote(Number(sessionMin), data.settings.slotMinutes) : null;
  return { habit, rounding };
}

/** A routine's valid hours are edited with its habit (not for a new one: Rutinas has them). */
export function routineHoursCheck({
  data,
  task,
  kind,
  activityId,
  hoursForm,
  sessionMin,
  minutesProblem,
}: {
  data: AppData;
  task: AppTask | undefined;
  kind: AppTask["kind"];
  activityId: string;
  hoursForm: HoursForm;
  sessionMin: string;
  minutesProblem: string | null;
}) {
  const ownRoutine: Activity | undefined = data.activities.find(
    (a) => a.id === task?.activityId && a.kind === "rutina" && a.id === activityId,
  );
  const hoursRead =
    ownRoutine && kind === "habit"
      ? readHours(
          hoursForm,
          minutesProblem ? undefined : Number(sessionMin),
          data.settings.slotMinutes,
        )
      : { hours: undefined, problems: [] };
  return { ownRoutine, hoursRead };
}

/** What is wrong with the names: missing, too long, or a routine's. */
export function nameChecks({
  data,
  kind,
  activityId,
  title,
  newActivity,
}: {
  data: AppData;
  kind: AppTask["kind"];
  activityId: string;
  title: string;
  newActivity: string;
}) {
  const isNew = activityId === "new";
  return {
    nameMissing: isNew && isBlank(newActivity),
    activityMissing: activityId === "",
    // Names are said to be too long, never cut without a word.
    titleLong: title.length > TITLE_MAX,
    newNameLong: isNew && newActivity.length > NAME_MAX,
    // An entrega is never filed under a routine: a new materia may not take a routine's name.
    routineClash:
      isNew &&
      kind === "deliverable" &&
      data.activities.some((a) => a.kind === "rutina" && sameName(a.name, newActivity)),
  };
}
