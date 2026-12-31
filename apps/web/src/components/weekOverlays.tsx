import type { Dispatch, SetStateAction } from "react";
import type { PlanBlock } from "../engine.js";
import { RELEASED_TOAST } from "../friendly.js";
import { useStore } from "../store.js";
import { BubbleCard } from "./BubbleCard.js";
import { MealCard } from "./MealCard.js";
import type { PageId } from "./Settings.js";
import type { useToast } from "./Toast.js";
import type { PinWatch } from "./weekMoves.js";
import { type Bubble, type Item, type MealBubble, mealName } from "./weekShared.js";

/** For taps and VoiceOver, which has no other way out; the keyboard has Escape. */
function Scrim({ onClose }: { onClose: () => void }) {
  return (
    <button type="button" className="scrim" aria-label="Cerrar" tabIndex={-1} onClick={onClose} />
  );
}

export function BlockBubbleLayer({
  bubble,
  setBubble,
  setOpen,
  setFocusId,
  pinAt,
  watch,
  flash,
  toaster,
}: {
  bubble: Bubble;
  setBubble: (next: Bubble | null) => void;
  setOpen: Dispatch<SetStateAction<Item | null>>;
  setFocusId: Dispatch<SetStateAction<string | null>>;
  pinAt: (block: PlanBlock, start: number) => string;
  watch: React.RefObject<PinWatch | null>;
  flash: (message: string, undo?: () => void) => void;
  toaster: ReturnType<typeof useToast>;
}) {
  const { dispatch } = useStore();
  const close = () => {
    setBubble(null);
  };
  return (
    <>
      <Scrim onClose={close} />
      <BubbleCard
        bubble={bubble}
        onClose={close}
        onOpen={() => {
          setOpen(bubble.item);
          setBubble(null);
        }}
        onRelease={(blockId) => {
          dispatch({ type: "unpin", blockId });
          setBubble(null);
          flash(RELEASED_TOAST);
        }}
        onPin={(block) => {
          setBubble(null);
          // The block gets a new id: focus goes to the pinned one, not to the page.
          setFocusId(pinAt(block, block.start));
          // The same «Deshacer» as a drag: a pinned block goes back to the plan.
          flash("Fijado acá · el resto se acomoda alrededor", watch.current?.undo);
        }}
        onPinRun={(run) => {
          setBubble(null);
          dispatch({ type: "pinAll", blockIds: run.map((x) => x.id) });
          flash(`Fijaste ${run.length} bloques · el resto se acomoda alrededor`, () => {
            toaster.clear();
            dispatch({ type: "undoPlan" });
          });
        }}
      />
    </>
  );
}

export function MealBubbleLayer({
  bubble,
  setMealBubble,
  sayMeal,
  onSettings,
}: {
  bubble: MealBubble;
  setMealBubble: (next: MealBubble | null) => void;
  sayMeal: (said: string, at?: number) => void;
  onSettings: (page?: PageId) => void;
}) {
  const { data, dispatch } = useStore();
  const close = () => {
    setMealBubble(null);
  };
  const restore = (m: MealBubble["meal"]) => {
    const kind = m.kind;
    if (!kind) return;
    const had = data.mealChoices?.find((c) => c.date === m.date && c.kind === kind)?.start;
    dispatch({ type: "mealChoice", date: m.date, kind, start: had });
    sayMeal(
      `${mealName(m)} otra vez a ${had !== undefined ? "la hora que le habías puesto" : "su hora"}`,
    );
  };
  return (
    <>
      <Scrim onClose={close} />
      <MealCard
        bubble={bubble}
        onSaid={sayMeal}
        onRestore={restore}
        onClose={close}
        onSettings={() => {
          setMealBubble(null);
          // Meal times live in «Mi semana».
          onSettings("week");
        }}
      />
    </>
  );
}
