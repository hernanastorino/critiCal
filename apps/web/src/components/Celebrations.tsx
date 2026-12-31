import { useEffect, useRef } from "react";
import { clipName } from "../format.js";
import { isUndoCopy, progress, standingCheckIns } from "../planning.js";
import { useStore } from "../store.js";
import { useToast } from "./Toast.js";

/** Titles of the deliveries that were open in `before` and are closed in `now`. */
export function justClosed(
  before: Map<string, number>,
  now: Map<string, { title: string; left: number }>,
) {
  const closed: string[] = [];
  for (const [id, { title, left }] of now) {
    if (left === 0 && (before.get(id) ?? 0) > 0) closed.push(title);
  }
  return closed;
}

type Data = ReturnType<typeof useStore>["data"];
type Open = Map<string, { title: string; left: number }>;

/** What is left of each delivery and its size; habits and empty ones do not count. */
function measure(data: Data) {
  const open: Open = new Map();
  const sizes = new Map<string, number>();
  for (const p of progress(data, Date.now())) {
    if (p.task.kind === "habit" || p.totalMinutes <= 0) continue;
    open.set(p.task.id, { title: p.task.title, left: p.remainingMinutes });
    sizes.set(p.task.id, p.totalMinutes);
  }
  return { open, sizes };
}

/** What was open before, without the ones whose estimate changed. */
function sameSize(
  left: Map<string, number> | null,
  resized: Map<string, number>,
  sizes: Map<string, number>,
) {
  const before = left && new Map(left);
  for (const [id, total] of sizes)
    if (resized.has(id) && resized.get(id) !== total) before?.delete(id);
  return before;
}

/** The check-ins that just came in for the delivery called `title`. */
function justIn(data: Data, open: Open, title: string, seen: Set<string> | null) {
  const taskId = [...open].find(([, v]) => v.title === title)?.[0];
  return standingCheckIns(data).filter((c) => c.taskId === taskId && !seen?.has(c.id));
}

/**
 * Roy celebrates when a silo reaches 100 % (SPEC §18.1): a delivery closed, whatever
 * screen did it. Habits start over every week, so they do not count. Nothing at start-up.
 */
export function Celebrations() {
  const { data, dispatch } = useStore();
  const toast = useToast();
  const left = useRef<Map<string, number> | null>(null);
  const totals = useRef<Map<string, number>>(new Map());
  const seenCheckIns = useRef<Set<string> | null>(null);
  const lastNotice = useRef(toast.current);
  useEffect(() => {
    // The notice of what was just done, if it came along with this change.
    const own = toast.current === lastNotice.current ? null : toast.current;
    lastNotice.current = toast.current;
    const { open: now, sizes } = measure(data);
    // A smaller estimate can leave nothing to do, but nobody finished it: no cheering.
    const resized = totals.current;
    totals.current = sizes;
    const before = sameSize(left.current, resized, sizes);
    const seen = seenCheckIns.current;
    seenCheckIns.current = new Set(data.checkIns.map((c) => c.id));
    left.current = new Map([...now].map(([id, v]) => [id, v.left]));
    if (!before) return;
    const [first] = justClosed(before, now);
    if (!first) return;
    // Undo is the one of the notice of what closed it, which this one goes in place of; with
    // none, it takes back the check-in that closed it, only if one just came in for it.
    const incoming = justIn(data, now, first, seen);
    // What came in is only a copy or a retirement (an undo): that is not a new delivery.
    if (incoming.length > 0 && incoming.every((c) => isUndoCopy(data, c))) return;
    const fresh = incoming.at(-1);
    const undoFresh =
      fresh &&
      (() => {
        dispatch({ type: "undoCheckIn", id: fresh.id });
      });
    toast.show(`${clipName(first)}: entrega cerrada. Bien ahí.`, {
      roy: "festejo",
      undo: own?.undo ?? undoFresh,
      over: own,
    });
  }, [data, toast, dispatch]);
  return null;
}
