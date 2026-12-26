import type { CheckIn } from "./model.js";

/** Oldest first: by date, then by id (rows come back in any order). */
const byDate = (a: CheckIn, b: CheckIn) =>
  a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

type Answer = Pick<CheckIn, "status" | "minutesDone" | "unitIds">;

/** Whether two records say the same of their block. */
export const sameAnswer = (a: Answer, b: Answer) =>
  a.status === b.status &&
  a.minutesDone === b.minutesDone &&
  JSON.stringify(a.unitIds) === JSON.stringify(b.unitIds);

/** `standing` (the answers of one block, oldest first) after the record `c`. */
function withNext(standing: CheckIn[], c: CheckIn): CheckIn[] {
  if (c.status === "retired") return [];
  if (c.origin !== "undo") return [...standing, c];
  // A copy of an earlier answer: the ones after that one were taken back. Two devices that
  // undo the same answer write two copies: the second one takes nothing more back.
  const back = standing.slice(0, -1).findLastIndex((x) => sameAnswer(x, c));
  if (back >= 0) return standing.slice(0, back + 1);
  return standing.length > 0 ? standing : [c];
}

/**
 * The answers of each block that were not taken back, oldest first (the last one stands).
 * The log only grows and an undo writes a copy (SPEC §3): here the copies are read as what
 * they mean, so every answer is the record the person wrote.
 */
export function answersByBlock(records: readonly CheckIn[]): Map<string, CheckIn[]> {
  const blocks = new Map<string, CheckIn[]>();
  for (const c of [...records].sort(byDate)) {
    blocks.set(c.blockId, withNext(blocks.get(c.blockId) ?? [], c));
  }
  return blocks;
}

/** The answer that stands on each block, as the person wrote it (with its own date). */
export const standingAnswers = (records: readonly CheckIn[]): CheckIn[] =>
  [...answersByBlock(records).values()].flatMap((list) => list.slice(-1));
