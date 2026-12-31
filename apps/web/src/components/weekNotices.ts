import { useEffect, useRef } from "react";
import { hours } from "../format.js";
import type { PlanVersion } from "../model.js";
import type { useStore } from "../store.js";
import type { useToast } from "./Toast.js";
import { titleOfTask } from "./weekModel.js";
import type { PinWatch } from "./weekMoves.js";

type Store = ReturnType<typeof useStore>;
type Toaster = ReturnType<typeof useToast>;

/** What a pin just made is worth saying, once the store shows it. */
function pinSaid(
  w: PinWatch,
  { data, pinShort, clashes }: Pick<Store, "data" | "pinShort" | "clashes">,
) {
  const worse = pinShort.short.filter((s) => s.minutes > (w.before.get(s.taskId) ?? 0));
  // Offered to move only when the inbox has somewhere to move it (not under way, room).
  const offer = clashes.some((c) => c.pin.id === w.id && c.moveTo);
  return [
    w.note,
    w.flexible &&
      `Quedó sobre ${w.flexible}: ${offer ? "en la Bandeja te propongo moverlo" : "revisá el choque en la Bandeja"}`,
    worse.length > 0 &&
      `Con esto no llegás: faltan ${worse.map((s) => `${hours(s.minutes)} de ${titleOfTask(data, s.taskId)}`).join(", ")}`,
  ].filter(Boolean);
}

/** The week's toasts: what is refused, and what a new pin or a meal change left behind. */
export function useWeekNotices({
  toaster,
  data,
  pinShort,
  clashes,
  dispatch,
  titleRef,
}: {
  toaster: Toaster;
  data: Store["data"];
  pinShort: Store["pinShort"];
  clashes: Store["clashes"];
  dispatch: Store["dispatch"];
  titleRef: React.RefObject<HTMLHeadingElement | null>;
}) {
  const flash = (message: string, undo?: () => void, version?: PlanVersion, tone?: "alert") => {
    toaster.show(message, { undo, tag: version, tone });
  };
  /** A move or a drop that cannot be: the only notices drawn in red. */
  const refuse = (message: string) => {
    flash(message, undefined, undefined, "alert");
  };

  /**
   * A pin just made, to tell right away if it puts a minimum out of reach, which pins it
   * gave back to the plan (`note`) and which flexible event it landed on.
   */
  const watch = useRef<PinWatch | null>(null);
  // Once the plan changes again, a drop's undo would take back the wrong thing.
  const latest = data.planHistory?.at(-1);
  /** The newest plan version as of the last render, for an undo that runs later. */
  const latestRef = useRef(latest);
  latestRef.current = latest;
  useEffect(() => {
    const tag = toaster.current?.tag;
    if (tag && tag !== latest) toaster.clear(tag);
  }, [toaster, latest]);
  /** What a meal change says once the store shows it: the toast carries its undo. */
  const mealSaid = useRef<{ said: string; at?: number } | null>(null);
  /** `at`: where the meal was, so «Deshacer» gives the focus back to it. */
  const sayMeal = (said: string, at?: number) => {
    mealSaid.current = { said, at };
  };
  useEffect(() => {
    const heard = mealSaid.current;
    if (!heard) return;
    const { said, at } = heard;
    mealSaid.current = null;
    flash(
      said,
      () => {
        toaster.clear();
        // Only this change: if another one came after (this screen may be gone), nothing.
        dispatch({ type: "undoPlan", only: latest });
        // The notice that held the focus goes away: the meal that came back (or the
        // title) takes it, never the page.
        if (at !== undefined)
          requestAnimationFrame(() =>
            (
              document.querySelector<HTMLElement>(`.pill.meal[data-at="${at}"]:not(.skipped)`) ??
              titleRef.current
            )?.focus(),
          );
      },
      latest,
    );
  });

  useEffect(() => {
    const w = watch.current;
    if (!w) return;
    watch.current = null;
    // A drop the store turned down left nothing to tell.
    if (!data.pins?.some((p) => p.id === w.id)) return;
    const said = pinSaid(w, { data, pinShort, clashes });
    // The pin itself saved the latest plan version.
    if (said.length > 0) flash(said.join(" · "), w.undo, latest, "alert");
  });

  return { flash, refuse, watch, latestRef, sayMeal };
}
