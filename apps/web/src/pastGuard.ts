import type { PlanBlock } from "./engine.js";
import type { AppData } from "./model.js";

const sameBlock = (a: PlanBlock, b: PlanBlock) =>
  a.id === b.id && a.taskId === b.taskId && a.start === b.start && a.end === b.end;

/**
 * What already happened in critiCal's own plan never changes (SPEC §5, «El pasado no se recalcula»): no action and no
 * re-plan creates, moves or brings back a block before `now`. Blocks that ended stay exactly
 * as they were (unless their task is gone); a block can only start before `now` if it was
 * already there, as it was. The calendars' events are not plan blocks: an external change
 * still shows in the past as the calendar says.
 */
export function keepPast(before: AppData, after: AppData, now: number): AppData {
  const tasks = new Set(after.tasks.map((t) => t.id));
  const kept = (b: PlanBlock) => tasks.has(b.taskId) || after.plan.some((a) => a.id === b.id);
  const ended = before.plan.filter((b) => b.end <= now && kept(b));
  const ahead = after.plan.filter(
    (b) => b.end > now && (b.start >= now || before.plan.some((o) => sameBlock(o, b))),
  );
  const endedAfter = after.plan.filter((b) => b.end <= now);
  const unchanged =
    ahead.length + endedAfter.length === after.plan.length &&
    ended.length === endedAfter.length &&
    ended.every((b) => endedAfter.some((a) => sameBlock(a, b)));
  if (unchanged) return after;
  return { ...after, plan: [...ended, ...ahead].sort((a, b) => a.start - b.start) };
}
