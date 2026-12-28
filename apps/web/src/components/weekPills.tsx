import { isTentative, normalize } from "../calendars.js";
import { localParts, MINUTE, type PlanBlock, zonedInstant } from "../engine.js";
import { time, weekdayShort } from "../format.js";
import { isPinned, onFixedOrTrip } from "../planning.js";
import { subjectFor } from "../subjects.js";
import { RepeatIcon } from "./icons.js";
import { position } from "./weekGeometry.js";
import { colorOf, type Drag, PAST_SAID, titleOf } from "./weekModel.js";
import { drop, dropMeal, keyMove, keyStepMeal, type Mover } from "./weekMoves.js";
import {
  cancelPress,
  endsDrag,
  type Gesture,
  movePress,
  releasePress,
  startPress,
  type usePastPress,
} from "./weekPress.js";
import { type Bubble, type Item, type MealBubble, mealKey, mealName } from "./weekShared.js";

type Meal = MealBubble["meal"];
type EventItem = Extract<Item, { kind: "event" }>;
type BlockItem = Extract<Item, { kind: "block" }>;
type Lanes = Map<string, { col: number; cols: number }>;
type Gaps = Map<string, { up: number; down: number }>;

/** Everything the pills of a day are drawn and handled with. */
export interface PillContext extends Mover, Gesture {
  meals: Meal[];
  skipped: Meal[];
  sleptIds: Set<string>;
  past: ReturnType<typeof usePastPress>;
  bubble: Bubble | null;
  mealBubble: MealBubble | null;
  openBubble: (e: React.MouseEvent<HTMLElement>, item: Item) => void;
  openMeal: (e: React.MouseEvent | React.PointerEvent, meal: Meal, skipped?: boolean) => void;
  focusId: string | null;
  toFocus: React.RefObject<HTMLButtonElement | null>;
}

/** The first word of a title, drawn inside a tall block in the Liquid Glass look (glass.css). */
export function shortTitle(title: string): string {
  // A long word keeps its first four letters, as the mockup writes «Prog» or «Lab».
  const word = title.trim().split(/[\s(]/)[0] ?? "";
  return word.length > 8 ? word.slice(0, 4) : word;
}

/** A tall block's short name (glass.css draws it); none on a block to review or slept through. */
function PillLabel({ title, review, slept }: { title: string; review?: boolean; slept: boolean }) {
  if (review || slept) return null;
  return (
    <span className="pill-label" aria-hidden="true">
      {shortTitle(title)}
    </span>
  );
}

/** The class names of a pill: the fixed ones plus those whose condition holds. */
const classes = (base: string, extra: [unknown, string][]) =>
  base + extra.map(([on, name]) => (on ? ` ${name}` : "")).join("");

const preventMenu = (e: React.MouseEvent) => {
  e.preventDefault();
};

/** A meal or a block that has begun does not move: the arrows say why. */
const pastArrows = (ctx: PillContext) => (e: React.KeyboardEvent) => {
  if (!e.key.startsWith("Arrow")) return;
  e.preventDefault();
  ctx.refuse(PAST_SAID);
};

interface PillState {
  /** Not begun yet: it may be dragged. */
  future: boolean;
  /** Editing, and it may move. */
  movable: boolean;
  /** The press under way, when it is on this pill. */
  live: Drag | null;
}

function pillState(ctx: PillContext, id: string, future: boolean): PillState {
  return {
    future,
    movable: ctx.editing && future,
    live: ctx.drag?.id === id ? ctx.drag : null,
  };
}

const span = (ctx: PillContext, at: { start: number; end: number }) =>
  `${weekdayShort(ctx.tz, at.start)} ${time(ctx.tz, at.start)} a ${time(ctx.tz, at.end)}`;

function tripPill(ctx: PillContext, d: string, t: { start: number; end: number }) {
  const style = position(ctx, d, t);
  if (!style) return null;
  return (
    <div
      key={`${d}-trip-${t.start}`}
      data-at={t.start}
      role="img"
      aria-label={`Traslado, ${span(ctx, t)}`}
      className={`pill travel${t.end <= ctx.now ? " past" : ""}`}
      style={style}
    />
  );
}

function skippedPill(ctx: PillContext, d: string, m: Meal) {
  const style = position(ctx, d, m.at);
  if (!style || !m.kind) return null;
  const female = m.kind === "cena" || m.kind === "merienda";
  return (
    <button
      key={`${d}-skip-${mealKey(m)}`}
      data-at={m.at.start}
      type="button"
      aria-label={`${mealName(m)} ${female ? "sacada" : "sacado"} ese día, ${weekdayShort(ctx.tz, m.at.start)} ${time(ctx.tz, m.at.start)}: volver a ${female ? "ponerla" : "ponerlo"}`}
      className="pill meal skipped"
      style={style}
      // One touch asks; bringing it back is the card's button.
      onClick={(e) => {
        ctx.openMeal(e, m, true);
      }}
    />
  );
}

function mealNote(ctx: PillContext, m: Meal) {
  if (m.chosen) return ", movido por vos";
  return m.at.start !== m.preferred.start
    ? `, corrido de las ${time(ctx.tz, m.preferred.start)}`
    : "";
}

function mealLabel(ctx: PillContext, m: Meal) {
  const over = m.overlapping || (m.chosen && onFixedOrTrip(ctx.data, m.at));
  return `${mealName(m)}, ${span(ctx, m.at)}${mealNote(ctx, m)}${over ? ", encima de algo fijo" : ""}`;
}

function mealPressDown(ctx: PillContext, m: Meal, key: string, { future }: PillState) {
  if (future)
    return (e: React.PointerEvent<HTMLElement>) => {
      startPress(ctx, e, key, (m.at.end - m.at.start) / MINUTE, m);
    };
  return m.kind ? ctx.past.start : undefined;
}

function mealPressUp(ctx: PillContext, m: Meal, key: string, { future, live }: PillState) {
  if (live)
    return (e: React.PointerEvent<HTMLElement>) => {
      releasePress(ctx, e, live, key, {
        open: () => {
          ctx.openMeal(e, m);
        },
        drop: (x, y) => {
          dropMeal(ctx, m, live, x, y);
          return null;
        },
      });
    };
  return !future ? ctx.past.end : undefined;
}

function mealPointer(ctx: PillContext, m: Meal, key: string, state: PillState) {
  const { future, live } = state;
  const still = !future ? ctx.past.end : undefined;
  return {
    onPointerDown: mealPressDown(ctx, m, key, state),
    onPointerMove: live
      ? (e: React.PointerEvent<HTMLElement>) => {
          movePress(ctx, ctx, e, live);
        }
      : m.kind && !future
        ? ctx.past.move
        : undefined,
    onPointerLeave: still,
    onPointerCancel: live
      ? () => {
          cancelPress(ctx);
        }
      : still,
    onPointerUp: mealPressUp(ctx, m, key, state),
  };
}

function mealKeys(ctx: PillContext, m: Meal, { future, movable }: PillState) {
  if (ctx.editing && !future && m.kind) return pastArrows(ctx);
  if (!movable) return undefined;
  return (e: React.KeyboardEvent) => {
    // Up and down move it by one slot, within its day.
    const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (step === undefined || !m.kind) return;
    e.preventDefault();
    keyStepMeal(ctx, m, m.kind, step);
  };
}

function mealPill(ctx: PillContext, d: string, m: Meal, lane: Lanes, gaps: Gaps) {
  const key = mealKey(m);
  const style = position(ctx, d, m.at, lane.get(`m:${key}`), gaps.get(`m:${key}`));
  if (!style) return null;
  // One that is over cannot be moved or skipped, nor dragged.
  const state = pillState(ctx, key, m.at.start > ctx.now && !!m.kind);
  const selected = ctx.mealBubble && mealKey(ctx.mealBubble.meal) === key;
  return (
    <button
      key={`${d}-${key}`}
      data-at={m.at.start}
      type="button"
      aria-label={mealLabel(ctx, m)}
      className={classes("pill meal", [
        [m.overlapping, "over"],
        [m.at.end <= ctx.now, "past"],
        [state.movable, "movable"],
        [state.live?.active, "dragging"],
        [selected, "selected"],
      ])}
      style={style}
      {...mealPointer(ctx, m, key, state)}
      onKeyDown={mealKeys(ctx, m, state)}
      onContextMenu={state.future ? preventMenu : undefined}
      onClick={(e) => {
        // The click that ends a long-press drag is not a tap.
        if (endsDrag(ctx, e, key)) return;
        // Pointer taps on movable meals open from onPointerUp.
        if (!state.movable || e.detail === 0) ctx.openMeal(e, m);
      }}
    />
  );
}

/** The colour of the materia an event is of, if it names one. */
function eventColor(ctx: PillContext, title: string) {
  return (
    subjectFor(ctx.data, title) ??
    ctx.data.activities.find((a) => a.academic && normalize(title).includes(normalize(a.name)))
  )?.color;
}

function eventPill(ctx: PillContext, d: string, item: EventItem, style: React.CSSProperties) {
  const { event } = item;
  // A part of an event that started another day says it goes on here.
  const goesOn =
    localParts(ctx.tz, item.start).date === d
      ? ""
      : `, sigue el ${weekdayShort(ctx.tz, zonedInstant(ctx.tz, d, 720))}`;
  return (
    <button
      key={`${d}-${item.id}`}
      data-at={item.start}
      type="button"
      aria-label={`${event.title}, ${span(ctx, item)}${goesOn}${isTentative(event) ? ", tentativo" : ""}`}
      className={classes("pill fixed", [
        [!event.busy, "free"],
        [isTentative(event), "tentative"],
        [item.end <= ctx.now, "past"],
        [ctx.bubble?.item.id === item.id, "selected"],
      ])}
      style={{ ...style, ["--fc" as string]: eventColor(ctx, event.title) }}
      onClick={(e) => {
        ctx.openBubble(e, item);
      }}
    >
      <PillLabel title={event.title} review={false} slept={false} />
    </button>
  );
}

/** While dragging: the plan's blocks under the landing spot, which it will move. */
function displaced({ drag, tz, now }: PillContext, b: PlanBlock) {
  if (!drag?.active || !drag.target) return false;
  const ghostStart = zonedInstant(tz, drag.target.date, drag.target.minute);
  return (
    b.id !== drag.id &&
    b.start > now &&
    b.start < ghostStart + drag.minutes * MINUTE &&
    b.end > ghostStart
  );
}

function levelNote(ctx: PillContext, b: PlanBlock) {
  if (ctx.sleptIds.has(b.id)) return ", no hecho: dormías";
  if (b.level === "critical") return ", crítico: no llega a tiempo";
  return b.level === "warn" ? ", justo de tiempo" : "";
}

function blockLabel(ctx: PillContext, item: BlockItem) {
  const b = item.block;
  const run = item.run ? `, ${item.run.length} bloques seguidos` : "";
  return `${b.review ? "Repaso · " : ""}${titleOf(ctx.data, b)}, ${span(ctx, item)}${run}${isPinned(b) ? ", fijado" : ""}${levelNote(ctx, b)}`;
}

function blockClass(ctx: PillContext, item: BlockItem, { movable, live }: PillState) {
  const b = item.block;
  return classes(`pill planned ${b.level ?? "ok"}`, [
    [item.end <= ctx.now, "past"],
    [ctx.sleptIds.has(b.id), "slept"],
    [isPinned(b), "pinned"],
    [movable, "movable"],
    [live?.active, "dragging"],
    [displaced(ctx, b), "displaced"],
    [item.run, "run"],
    [b.review, "review"],
    [ctx.bubble?.item.id === item.id, "selected"],
  ]);
}

function blockPressDown(ctx: PillContext, item: BlockItem, { future }: PillState) {
  const b = item.block;
  // A run of blocks is not dragged: editing shows each one apart.
  if (future && !item.run)
    return (e: React.PointerEvent<HTMLElement>) => {
      startPress(ctx, e, b.id, (b.end - b.start) / MINUTE);
    };
  return ctx.editing && !future ? ctx.past.start : undefined;
}

function blockPressUp(ctx: PillContext, item: BlockItem, { future, live }: PillState) {
  const b = item.block;
  if (live)
    return (e: React.PointerEvent<HTMLElement>) => {
      releasePress(ctx, e, live, b.id, {
        open: () => {
          ctx.openBubble(e, item);
        },
        drop: (x, y) => drop(ctx, b, live, x, y),
      });
    };
  return ctx.editing && !future ? ctx.past.end : undefined;
}

function blockPointer(ctx: PillContext, item: BlockItem, state: PillState) {
  const { future, live } = state;
  const over = ctx.editing && !future;
  const still = over ? ctx.past.end : undefined;
  return {
    onPointerDown: blockPressDown(ctx, item, state),
    onPointerMove: live
      ? (e: React.PointerEvent<HTMLElement>) => {
          movePress(ctx, ctx, e, live);
        }
      : over
        ? ctx.past.move
        : undefined,
    onPointerLeave: still,
    onPointerCancel: live
      ? () => {
          cancelPress(ctx);
        }
      : still,
    onPointerUp: blockPressUp(ctx, item, state),
  };
}

function blockKeys(ctx: PillContext, b: PlanBlock, { future, movable }: PillState) {
  if (ctx.editing && !future) return pastArrows(ctx);
  if (!movable) return undefined;
  return (e: React.KeyboardEvent) => {
    // Arrows move by one slot (up/down) or one day (left/right).
    const slot = ctx.data.settings.slotMinutes * MINUTE;
    const step = {
      ArrowUp: -slot,
      ArrowDown: slot,
      ArrowLeft: -24 * 60 * MINUTE,
      ArrowRight: 24 * 60 * MINUTE,
    }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    keyMove(ctx, b, step);
  };
}

/** What a block shows inside: that it was slept through, its short name, the review mark. */
function BlockMarks({ title, review, slept }: { title: string; review?: boolean; slept: boolean }) {
  return (
    <>
      {slept && (
        <span className="slept-label" aria-hidden="true">
          dormías
        </span>
      )}
      <PillLabel title={title} review={review} slept={slept} />
      {review && !slept && (
        <span className="rev-ic" data-testid="rev-ic">
          <RepeatIcon />
        </span>
      )}
    </>
  );
}

function blockPill(ctx: PillContext, d: string, item: BlockItem, style: React.CSSProperties) {
  const b = item.block;
  const state = pillState(ctx, b.id, item.start > ctx.now);
  return (
    <button
      key={`${d}-${item.id}`}
      data-at={item.start}
      type="button"
      data-level={b.level}
      aria-label={blockLabel(ctx, item)}
      className={blockClass(ctx, item, state)}
      style={{ ...style, ["--c" as string]: colorOf(ctx.data, b) }}
      {...blockPointer(ctx, item, state)}
      ref={b.id === ctx.focusId ? ctx.toFocus : undefined}
      onKeyDown={blockKeys(ctx, b, state)}
      onContextMenu={state.future ? preventMenu : undefined}
      onClick={(e) => {
        // The click that ends a long-press drag is not a tap, however late it
        // arrives (a slow phone may still be replanning after the drop).
        if (endsDrag(ctx, e, b.id)) return;
        // Pointer taps on movable blocks open from onPointerUp; keyboard clicks (detail 0) here.
        if (!state.movable || e.detail === 0) ctx.openBubble(e, item);
      }}
    >
      <BlockMarks title={titleOf(ctx.data, b)} review={b.review} slept={ctx.sleptIds.has(b.id)} />
    </button>
  );
}

function itemPill(ctx: PillContext, d: string, item: Item, lane: Lanes, gaps: Gaps) {
  const style = position(ctx, d, item, lane.get(`i:${item.id}`), gaps.get(`i:${item.id}`));
  if (!style) return null;
  return item.kind === "event" ? eventPill(ctx, d, item, style) : blockPill(ctx, d, item, style);
}

/** The blocks of a day by start time, so a screen reader reads them in the order of the day. */
function inReadingOrder(groups: (React.ReactElement | null)[][]) {
  return groups
    .flat()
    .filter((el): el is React.ReactElement<{ "data-at": number }> => el !== null)
    .sort((a, b) => a.props["data-at"] - b.props["data-at"]);
}

/** Everything drawn in the column of day `d`: trips, meals, events and blocks. */
export function dayPills(ctx: PillContext, d: string, lane: Lanes, gaps: Gaps) {
  return inReadingOrder([
    ctx.trips.map((t) => tripPill(ctx, d, t)),
    ctx.skipped.map((m) => skippedPill(ctx, d, m)),
    ctx.meals.map((m) => mealPill(ctx, d, m, lane, gaps)),
    ctx.items.map((item) => itemPill(ctx, d, item, lane, gaps)),
  ]);
}
