// Writing what this device has that the database lacks.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Dispatch, SetStateAction } from "react";
import {
  applyWrites,
  type Chunk,
  diffData,
  isLostAccess,
  isMissingParent,
  isPermanent,
  type Writes,
  withoutDeleted,
} from "./data.js";
import type { AppData } from "./model.js";
import { loadData } from "./remote.js";
import { ACCESS_LOST, nothing, type SyncStatus, saveRefused, withArrived } from "./syncShared.js";

export interface FlushContext {
  client: SupabaseClient;
  uid: string;
  latest: { current: AppData | null };
  stored: { current: AppData | null };
  arrived: { current: Chunk[] };
  replace: { current: ((d: AppData) => void) | null };
  partial: { current: boolean };
  alive: { current: boolean };
  setStatus: Dispatch<SetStateAction<SyncStatus>>;
  owned: (d: AppData) => AppData;
  restoreFromServer: () => Promise<boolean>;
  keep: (uid: string, data: AppData, stored: AppData | null) => unknown;
}

/** What one save has seen so far. */
export interface Tally {
  wrote: boolean;
  rebased: boolean;
  rejected: number;
  /** The screen still shows what the database refused. */
  refusedShown: boolean;
  others: boolean;
  stuck: boolean;
}

/** "again": there may be more to write; "stop": this is not a save. */
type Step = "again" | "done" | "stop";

/** Writes until nothing is pending; false when what is pending could not count as saved. */
export async function writePending(ctx: FlushContext, tally: Tally): Promise<boolean> {
  for (;;) {
    const step = await writeOnce(ctx, tally);
    if (step !== "again") return step === "done";
  }
}

async function writeOnce(ctx: FlushContext, tally: Tally): Promise<Step> {
  const target = ctx.latest.current;
  if (!target) return "done";
  // Nothing to compare with yet: the database may lack these changes, so this
  // is not a save (and must not release the unsaved hold).
  if (ctx.stored.current === null) return "stop";
  const writes = diffData(ctx.stored.current, target);
  const mark = ctx.arrived.current.length;
  if (nothing(writes)) return afterRefusal(ctx, tally);
  try {
    await applyWrites(ctx.client, writes);
  } catch (e) {
    const step = await recover(ctx, tally, target, writes, e);
    if (step) return step;
  }
  ctx.stored.current = withArrived(target, ctx.arrived.current, mark);
  tally.wrote = true;
  if (ctx.alive.current && !ctx.partial.current)
    void ctx.keep(ctx.uid, ctx.latest.current ?? target, ctx.stored.current);
  return "again";
}

// What the database refused goes back to how it was on screen (SPEC §14):
// everything it took is saved, so its copy is exactly what this device should
// show. An edit made while reading it is written too, and then read again.
async function afterRefusal(ctx: FlushContext, tally: Tally): Promise<Step> {
  if (!tally.refusedShown || (await ctx.restoreFromServer().catch(() => true))) return "done";
  return "again";
}

/** What to do about a failed write; nothing when the refused part was handled. */
async function recover(
  ctx: FlushContext,
  tally: Tally,
  target: AppData,
  writes: Writes,
  e: unknown,
): Promise<Step | undefined> {
  // Another device deleted a task or subject this copy still writes to: drop
  // them here too and retry once. The baseline stays, so only this device's
  // own pending changes are written; the server's copy just says what is gone,
  // and the next reload brings everything else.
  if (!tally.rebased && isMissingParent(e)) {
    tally.rebased = true;
    if (await pruneDeleted(ctx, target)) return "again";
  }
  // The invitation was taken away: nothing more is written, and the app asks again.
  if (isLostAccess(e)) {
    ctx.setStatus((s) => ({ ...s, lostAccess: true }));
    window.dispatchEvent(new Event(ACCESS_LOST));
    return "stop";
  }
  if (!isPermanent(e)) throw e;
  const r = await saveRefused(ctx.client, ctx.stored.current as AppData, target, writes, e);
  tally.rejected += r.refused;
  tally.refusedShown = true;
  tally.others ||= r.others;
  tally.stuck ||= r.stuck;
  return undefined;
}

async function pruneDeleted(ctx: FlushContext, target: AppData): Promise<boolean> {
  const server = ctx.owned(await loadData(ctx.client));
  const current = ctx.latest.current ?? target;
  const pruned = withoutDeleted(
    ctx.stored.current as AppData,
    server,
    ctx.latest.current ?? target,
  );
  if (pruned === current) return false;
  ctx.latest.current = pruned;
  ctx.replace.current?.(pruned);
  return true;
}

/** Tells on screen what the database did not take. */
export function reportRejected(setStatus: FlushContext["setStatus"], tally: Tally): void {
  if (tally.rejected <= 0) return;
  setStatus((s) => ({
    ...s,
    rejected: (s.rejected ?? 0) + tally.rejected,
    rejectedOthers: tally.others || undefined,
    stuck: tally.stuck || undefined,
  }));
}
