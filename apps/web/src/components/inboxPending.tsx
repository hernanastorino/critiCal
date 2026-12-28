import { useRef, useState } from "react";
import { MINUTE, type PlanBlock } from "../engine.js";
import { dayAndTime, hours, time } from "../format.js";
import { useStore } from "../store.js";
import { Marks } from "./icons.js";
import { useCheckIn } from "./useCheckIn.js";
import { buzz, swipeAnswer } from "./useSwipe.js";

/** Taps on «Hecho», «No hecho» or «Elegir» this soon after an answer are ignored (the list moved). */
export const ANSWER_GUARD_MS = 600;

type TitleOf = (b: PlanBlock) => string;

/** The quick answers of the «¿Cómo te fue?» cards, and the parts being ticked on one. */
export function useParts(onUndone: (blockId: string) => void) {
  const { data } = useStore();
  // The list reflows after each answer: a second tap right after lands on the next item.
  const lastAnswer = useRef(0);
  const answer = useCheckIn(onUndone);
  // The card that is asking which parts were done (tasks with parts only, SPEC §3).
  const [choosing, setChoosing] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const pendingParts = (b: PlanBlock) =>
    data.tasks.find((t) => t.id === b.taskId)?.units.filter((u) => !u.doneAt) ?? [];
  const justAnswered = () => Date.now() - lastAnswer.current < ANSWER_GUARD_MS;
  const quick = (b: PlanBlock, status: "done" | "missed") => {
    if (justAnswered()) return;
    lastAnswer.current = Date.now();
    buzz();
    if (status === "done" && pendingParts(b).length > 0) {
      setPicked([]);
      setChoosing(b.id);
      return;
    }
    answer(b, status);
  };
  const confirmParts = (b: PlanBlock) => {
    setChoosing(null);
    answer(b, "done", { unitIds: picked });
  };
  return {
    lastAnswer,
    choosing,
    setChoosing,
    picked,
    setPicked,
    pendingParts,
    justAnswered,
    quick,
    confirmParts,
  };
}

export type Parts = ReturnType<typeof useParts>;

function partPicker(b: PlanBlock, parts: Parts) {
  const { picked, setPicked, setChoosing, pendingParts, justAnswered, confirmParts } = parts;
  return (
    <>
      <div className="row" style={{ flexWrap: "wrap" }}>
        {pendingParts(b).map((u) => (
          <button
            key={u.id}
            type="button"
            className={`chip part-chip${picked.includes(u.id) ? " on" : ""}`}
            aria-pressed={picked.includes(u.id)}
            onClick={() => {
              // A double tap on ✓ must not land on the part that appears under it.
              if (justAnswered()) return;
              setPicked(
                picked.includes(u.id) ? picked.filter((x) => x !== u.id) : [...picked, u.id],
              );
            }}
          >
            {u.title}
          </button>
        ))}
      </div>
      <div className="row">
        <button
          type="button"
          className="btn"
          onClick={() => {
            setChoosing(null);
          }}
        >
          Volver
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={picked.length === 0}
          onClick={() => {
            confirmParts(b);
          }}
        >
          Anotar hecho
        </button>
      </div>
    </>
  );
}

function answerRow(
  b: PlanBlock,
  x: {
    tz: string;
    title: string;
    quick: Parts["quick"];
    setOpen: (b: PlanBlock) => void;
  },
) {
  const { tz, title, quick, setOpen } = x;
  return (
    <div className="row">
      <button
        type="button"
        className="btn done"
        aria-label={`Hecho: ${title}, ${dayAndTime(tz, b.start)}`}
        onClick={() => {
          quick(b, "done");
        }}
      >
        <Marks.done />
      </button>
      <button
        type="button"
        className="btn"
        aria-label={`Hice una parte: ${title}, ${dayAndTime(tz, b.start)}`}
        onClick={() => {
          setOpen(b);
        }}
      >
        <Marks.partial />
      </button>
      <button
        type="button"
        className="btn missed"
        aria-label={`No hecho: ${title}, ${dayAndTime(tz, b.start)}`}
        onClick={() => {
          quick(b, "missed");
        }}
      >
        <Marks.missed />
      </button>
    </div>
  );
}

export function pendingSection({
  pending,
  tz,
  titleOf,
  colorOf,
  parts,
  setOpen,
}: {
  pending: PlanBlock[];
  tz: string;
  titleOf: TitleOf;
  colorOf: (b: PlanBlock) => string | undefined;
  parts: Parts;
  setOpen: (b: PlanBlock) => void;
}) {
  const { choosing, quick } = parts;
  return (
    <>
      {pending.length > 0 && <div className="section-title">¿Cómo te fue?</div>}
      {pending.map((b) => (
        <div
          key={b.id}
          className="card swipeable"
          data-block-id={b.id}
          style={{ ["--c" as string]: colorOf(b) }}
          {...swipeAnswer((status) => {
            quick(b, status);
          })}
        >
          <button
            type="button"
            className="title"
            onClick={() => {
              setOpen(b);
            }}
            style={{ textAlign: "left" }}
          >
            {titleOf(b)} ›
          </button>
          <p className="meta">
            {dayAndTime(tz, b.start)} – {time(tz, b.end)} · {hours((b.end - b.start) / MINUTE)}
          </p>
          {choosing === b.id
            ? partPicker(b, parts)
            : answerRow(b, { tz, title: titleOf(b), quick: parts.quick, setOpen })}
        </div>
      ))}
    </>
  );
}
