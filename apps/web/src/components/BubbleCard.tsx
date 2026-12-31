import type { CSSProperties } from "react";
import type { PlanBlock } from "../engine.js";
import { dayAndTime, hours, time } from "../format.js";
import { routineWeekText } from "../friendly.js";
import type { AppEvent } from "../model.js";
import {
  isPinned,
  MEAL_NAMES,
  mealsDuring,
  progress,
  shownTotal,
  sleptBlockIds,
  standingCheckIns,
} from "../planning.js";
import { useStore } from "../store.js";
import { BubbleDialog, cardTop } from "./BubbleDialog.js";
import { EventTrip, PlaceClash } from "./EventTrip.js";
import { Marks } from "./icons.js";
import type { Bubble, Item } from "./weekShared.js";

export function BubbleCard({
  bubble,
  onOpen,
  onRelease,
  onPin,
  onPinRun,
  onClose,
}: {
  bubble: Bubble;
  onClose: () => void;
  onOpen: () => void;
  onRelease: (blockId: string) => void;
  onPin: (block: PlanBlock) => void;
  /** «Fijar acá» on a run: every block of it, where it is. */
  onPinRun: (run: PlanBlock[]) => void;
}) {
  const store = useStore();
  const { data } = store;
  const tz = data.settings.timezone;
  const { item } = bubble;
  const left = Math.min(Math.max(16, bubble.x - 130), window.innerWidth - 276);
  const top = cardTop(bubble.y, 150);

  if (item.kind === "event")
    return eventBubble(
      item,
      tz,
      { left, top, ["--c" as string]: "var(--ink-soft)" },
      {
        onClose,
        onOpen,
      },
    );
  const b = item.block;
  const { heading, task, activity, titles } = bubbleNames(data, item);
  return (
    <BubbleDialog
      label={heading}
      onClose={onClose}
      style={{ left, top, ["--c" as string]: activity?.color }}
    >
      <button type="button" className="bubble" onClick={onOpen}>
        <h3>{heading}</h3>
        <p>
          {activity?.name} · {dayAndTime(tz, item.start)} – {time(tz, item.end)}
          {item.run && ` · ${item.run.length} bloques seguidos`}
        </p>
        {titles === task?.title && progressLine(store, b)}
        {statusLines(store, item)}
      </button>
      {item.run
        ? runPinRow(item.run, item.start > store.now, onPinRun)
        : item.start > store.now && blockPinRow(b, onRelease, onPin)}
    </BubbleDialog>
  );
}

type BlockItem = Extract<Item, { kind: "block" }>;
type Store = ReturnType<typeof useStore>;

/** The card of an event: its time and place, its meals and its trip. */
function eventBubble(
  item: Extract<Item, { kind: "event" }>,
  tz: string,
  style: CSSProperties,
  on: { onClose: () => void; onOpen: () => void },
) {
  return (
    <BubbleDialog label={item.event.title} onClose={on.onClose} style={style}>
      <button type="button" className="bubble" onClick={on.onOpen}>
        <h3>{item.event.title}</h3>
        <p>
          {dayAndTime(tz, item.start)} – {time(tz, item.end)}
        </p>
        {item.event.location && <p>{item.event.location}</p>}
        <p className="more">Abrir evento ›</p>
      </button>
      <PlaceClash event={item.event} />
      <EventMeals event={item.event} />
      <EventTrip event={item.event} />
    </BubbleDialog>
  );
}

/** What a block's card calls it. */
function bubbleNames(data: Store["data"], item: BlockItem) {
  const b = item.block;
  const task = data.tasks.find((t) => t.id === b.taskId);
  const activity = data.activities.find((a) => a.id === b.activityId);
  // A run of blocks may mix tasks of the activity: all their names, the progress of a single one.
  const titles = [
    ...new Set(
      (item.run ?? [b]).map((x) => data.tasks.find((t) => t.id === x.taskId)?.title ?? "Bloque"),
    ),
  ].join(" · ");
  // Spaced review before an exam: the heading says so.
  const heading = b.review ? `Repaso · ${titles}` : titles;
  return { task, activity, titles, heading };
}

/** How much of the task is left, and whether it is at risk. */
function progressLine({ data, now, routineWeek }: Store, b: PlanBlock) {
  const p = progress(data, now).find((x) => x.task.id === b.taskId);
  if (!p) return false;
  // A routine says what its week holds, the same as the Bandeja and Ajustes.
  const routine = routineWeek(b.taskId, b.start);
  return (
    <p>
      {routine
        ? routineWeekText(routine)
        : `Faltan ${hours(p.remainingMinutes)} de ${hours(shownTotal(p))}`}
      {b.level === "critical" && (
        <>
          {" "}
          <span className="tag critical">crítico</span>
        </>
      )}
      {b.level === "warn" && (
        <>
          {" "}
          <span className="tag warn">justo</span>
        </>
      )}
    </p>
  );
}

/** Slept through, pinned by hand, and what tapping the card does. */
function statusLines({ data, now }: Store, item: BlockItem) {
  const b = item.block;
  const blocks = item.run ?? [b];
  // Already registered: the sheet offers to correct it, not to mark how it went.
  const answeredIds = new Set(standingCheckIns(data).map((c) => c.blockId));
  const unanswered = blocks.some((x) => !answeredIds.has(x.id));
  return (
    <>
      {blocks.every((x) => sleptBlockIds(data).has(x.id)) && <p>No hecho · dormías</p>}
      {isPinned(b) && item.start <= now && (
        <p>
          <Marks.pinned /> Fijado por vos
        </p>
      )}
      <p className="more">
        {item.end <= now && unanswered ? "Marcar cómo te fue ›" : "Ver detalle ›"}
      </p>
    </>
  );
}

/** A block still to come: let go of its pin, or pin it where it is. */
function blockPinRow(
  b: PlanBlock,
  onRelease: (blockId: string) => void,
  onPin: (block: PlanBlock) => void,
) {
  if (isPinned(b))
    return (
      <div className="bubble-pin">
        <span>
          <Marks.pinned /> Fijado por vos
        </span>
        <button
          type="button"
          className="btn small"
          onClick={() => {
            onRelease(b.id);
          }}
        >
          Soltar
        </button>
      </div>
    );
  return (
    <div className="bubble-pin">
      <span>Lo puso el plan</span>
      <button
        type="button"
        className="btn small"
        onClick={() => {
          onPin(b);
        }}
      >
        Fijar acá
      </button>
    </div>
  );
}

/** The same for a run of blocks: all of it, while none is pinned. */
function runPinRow(run: PlanBlock[], future: boolean, onPinRun: (run: PlanBlock[]) => void) {
  if (!future || run.some(isPinned)) return false;
  return (
    <div className="bubble-pin">
      <span>Los puso el plan</span>
      <button
        type="button"
        className="btn small"
        onClick={() => {
          onPinRun(run);
        }}
      >
        Fijar acá
      </button>
    </div>
  );
}

/** Meal names by kind, read without a computed key. */
const MEAL_LABELS = new Map(Object.entries(MEAL_NAMES));

/**
 * The meals eaten during this event (not drawn while an event is at their time), each
 * with a way to show it again.
 */
function EventMeals({ event }: { event: AppEvent }) {
  const { data, now, dispatch } = useStore();
  const meals = mealsDuring(data, event).filter((m) => m.at.end > now);
  if (meals.length === 0) return null;
  return (
    <div>
      {meals.map((m) => {
        const name = MEAL_LABELS.get(m.kind) ?? "Comida";
        const her = m.kind === "cena" || m.kind === "merienda";
        return (
          <div key={`${m.date}-${m.kind}`} className="bubble-pin">
            <span>{name} durante este evento</span>
            <button
              type="button"
              className="btn small"
              aria-label={`Volver a mostrar ${name.toLowerCase()}`}
              onClick={() => {
                dispatch({
                  type: "mealChoice",
                  date: m.date,
                  kind: m.kind,
                  ...(m.start !== undefined ? { start: m.start } : {}),
                  label: `volver a mostrar ${name.toLowerCase()}`,
                });
              }}
            >
              {her ? "Mostrarla" : "Mostrarlo"}
            </button>
          </div>
        );
      })}
    </div>
  );
}
