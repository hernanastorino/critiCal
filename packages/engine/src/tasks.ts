import type { Board, Prepared } from "./board.js";
import type { ScheduleInput } from "./scheduler.js";
import { ownFrozen } from "./surroundings.js";
import { addDays, localParts } from "./time.js";
import { type Activity, type DayOverride, MINUTE, type Settings, type Task } from "./types.js";

/** Work already placed or done, on each day's subject cap and per-task cap. */
export function countWork(
  board: Board,
  input: ScheduleInput,
  overrideByDate: Map<string, DayOverride>,
): void {
  const { settings } = input;
  const { slotMinutes } = settings;
  for (const b of input.frozen ?? []) {
    for (let t = b.start; t < b.end; t += slotMinutes * MINUTE) {
      const piece = Math.min(slotMinutes, (b.end - t) / MINUTE);
      board.count(logicalDate(settings, overrideByDate, t), b.taskId, b.activityId, piece);
    }
  }

  // Work already behind (before `now`) only counts toward its task's cap for that day.
  for (const b of input.pastWork ?? []) {
    for (let t = b.start; t < b.end; t += slotMinutes * MINUTE) {
      const piece = Math.min(slotMinutes, (b.end - t) / MINUTE);
      board.countTask(logicalDate(settings, overrideByDate, t), b.taskId, piece);
    }
  }
}

/** What a task asks of the plan, in whole slots, without what it already holds frozen. */
function prepareTask(
  input: ScheduleInput,
  task: Task,
  activity: Activity,
  done: Prepared["done"],
): Prepared {
  const { slotMinutes } = input.settings;
  const frozenMinutes = ownFrozen(input, task.id).reduce(
    (sum, b) => sum + (b.end - b.start) / MINUTE,
    0,
  );
  const chunkMinutes = task.sessionMinutes ?? activity.minBlockMinutes;
  // Sessions land on whole slots (45 min on 30-min slots take 60): what a task asks is
  // counted in those, or its last session would be left out for 15 minutes.
  const chunkSlots = Math.max(
    1,
    (task.sessionMinutes ? Math.ceil : Math.round)(chunkMinutes / slotMinutes),
  );
  const whole = task.sessionMinutes ? chunkSlots * slotMinutes : 0;
  const inSlots = (m: number) => {
    if (task.exactMinutes) return Math.ceil(m / slotMinutes) * slotMinutes;
    return whole > 0 && whole !== chunkMinutes ? Math.ceil(m / chunkMinutes) * whole : m;
  };
  const min = Math.max(0, inSlots(task.minRemainingMinutes) - frozenMinutes);
  const target = Math.max(min, inSlots(task.remainingMinutes) - frozenMinutes);
  return {
    index: 0,
    task,
    activity,
    min,
    target,
    frozenMinutes,
    chunkSlots,
    done,
  };
}

/** The tasks in the order they are placed. Those with the same id share what is placed. */
export function prepare(
  input: ScheduleInput,
  activityById: ReadonlyMap<string, Activity>,
): Prepared[] {
  const counters = new Map<string, Prepared["done"]>();
  const prepared = input.tasks.map((task) => {
    const done = counters.get(task.id) ?? { minutes: 0 };
    counters.set(task.id, done);
    const activity = activityById.get(task.activityId);
    if (!activity)
      throw new Error(`Task ${task.id} references unknown activity ${task.activityId}`);
    return prepareTask(input, task, activity, done);
  });
  prepared.sort((a, b) => a.task.deadline - b.task.deadline || b.task.priority - a.task.priority);
  prepared.forEach((p, i) => {
    p.index = i;
  });
  return prepared;
}

/** The wake-up date an instant belongs to (after-midnight time counts for the day before). */
function logicalDate(
  settings: Settings,
  overrides: Map<string, DayOverride>,
  instant: number,
): string {
  const p = localParts(settings.timezone, instant);
  const override = overrides.get(p.date);
  // A holiday planned as a Sunday also wakes up on Sunday's time.
  const wake = override?.wake ?? settings.week[override?.asWeekday ?? p.weekday]?.wake ?? 0;
  return p.minuteOfDay < wake ? addDays(p.date, -1) : p.date;
}
