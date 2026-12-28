import type { MealTime, PlanBlock } from "../engine.js";
import { minutesToHhmm } from "../format.js";
import type { AppEvent } from "../model.js";
import { MEAL_NAMES } from "../planning.js";

export type Item =
  | {
      kind: "block";
      id: string;
      start: number;
      end: number;
      block: PlanBlock;
      /** Blocks of one activity that touch, drawn as one pill (the first is `block`). */
      run?: PlanBlock[];
    }
  | { kind: "event"; id: string; start: number; end: number; event: AppEvent };

export interface Bubble {
  item: Item;
  x: number;
  y: number;
}

/** A meal that the plan placed, as tapped on the calendar. */
export interface MealBubble {
  meal: MealTime & { at: { start: number; end: number } };
  x: number;
  y: number;
  /** A meal skipped for that day, shown faint: its card offers to bring it back. */
  skipped?: boolean;
}

export const mealName = (m: MealTime) => (m.kind ? MEAL_NAMES[m.kind] : "Comida");
export const mealKey = (m: MealTime) => `meal:${m.date}:${m.kind ?? m.preferred.start}`;

export const MEAL_ORDER_SAID = "Va antes o después de otra comida: la comida vuelve a su lugar";

/** A meal of `length` minutes goes whole between waking up and bedtime. */
export const awakeSaid = ({ wake, bed }: { wake: number; bed: number }, length: number) =>
  `Elegí una hora entre las ${minutesToHhmm(wake)} y las ${minutesToHhmm(bed - length)}, cuando estás despierto.`;

/** Minute of day as the axis writes it: "14" on the hour, "14:30" otherwise. */
export const clock = (m: number) => {
  const h = Math.floor(m / 60) % 24;
  return m % 60 === 0 ? `${h}` : `${h}:${String(m % 60).padStart(2, "0")}`;
};
