import { useId, useState } from "react";
import { isFigure } from "./fields.js";
import { QuantityInput } from "./ui/field.js";

type Problem = "bad" | "capped" | null;
type Change = "clear" | { minutes: number } | null;

/** What leaving a minutes field does: the change to make, the note to show, whether the draft is done. */
function settleMinutes(draft: string, value: number | undefined, canClear: boolean) {
  const none: { change: Change; problem: Problem; done: boolean } = {
    change: null,
    problem: null,
    done: true,
  };
  if (draft.trim() === "") {
    return canClear && value !== undefined ? { ...none, change: "clear" as const } : none;
  }
  // Not minutes: the field says so instead of quietly going back.
  if (!isFigure(draft)) return { ...none, problem: "bad" as Problem, done: false };
  // Whole minutes up to a day: «12.5», «1e9» or «99999» would not even fit a backup.
  const n = Math.round(Number(draft.replace(",", ".")));
  const minutes = Math.min(1440, n);
  return {
    change: minutes === value ? null : { minutes },
    problem: (n > 1440 ? "capped" : null) as Problem,
    done: true,
  };
}

const problemText = (problem: "bad" | "capped") =>
  problem === "bad" ? "Minutos de 0 a 1440, solo cifras." : "El máximo es 1440 minutos (un día).";

/** What the field says about itself: marked and tied to its note while there is one. */
const minutesAttrs = (problem: Problem, errorId: string) => ({
  "aria-invalid": problem === "bad" ? true : undefined,
  "aria-describedby": problem ? errorId : undefined,
  title: problem === "bad" ? "Poné minutos de 0 a 1440, solo cifras" : undefined,
});

/** Makes the change a settled field asks for. */
function applyChange(change: Change, onCommit: (minutes: number) => void, onClear?: () => void) {
  if (change === "clear") onClear?.();
  else if (change) onCommit(change.minutes);
}

const blurOnEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
  if (e.key === "Enter") e.currentTarget.blur();
};

/** The note under a minutes field, on a line of its own: next to it, it squeezed the row's name. */
function MinutesNote({ problem, id }: { problem: Problem; id: string }) {
  if (!problem) return null;
  return (
    <span className="meta flush problem full-line last" id={id} role="alert">
      {problemText(problem)}
    </span>
  );
}

/**
 * Minutes field: shows the stored value until the user types; from then on their draft
 * wins, so a time computed meanwhile never replaces what is being typed, and an
 * untouched field never turns a computed time into a manual one. Emptied, it forgets the
 * value when the row has `onClear`; past a day it says where the limit is.
 */
export function MinutesInput({
  label,
  value,
  placeholder,
  onCommit,
  onClear,
}: {
  label: string;
  value: number | undefined;
  /** What the plan uses when nothing is saved (an estimate, or the way back's minutes). */
  placeholder?: number;
  onCommit: (minutes: number) => void;
  onClear?: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem>(null);
  const errorId = useId();
  const commit = () => {
    if (draft === null) return;
    const settled = settleMinutes(draft, value, !!onClear);
    setProblem(settled.problem);
    if (!settled.done) return;
    applyChange(settled.change, onCommit, onClear);
    setDraft(null);
  };
  const typing = (text: string) => {
    setProblem(null);
    setDraft(text);
  };
  return (
    <>
      <QuantityInput
        name={label}
        unit="min"
        // Text, not number: Safari drops a decimal comma from number fields (12,5 → 125).
        type="text"
        inputMode="decimal"
        {...minutesAttrs(problem, errorId)}
        value={draft ?? (value === undefined ? "" : String(value))}
        placeholder={placeholder === undefined ? undefined : String(placeholder)}
        onChange={(e) => {
          typing(e.target.value);
        }}
        onBlur={commit}
        onKeyDown={blurOnEnter}
      />
      <MinutesNote problem={problem} id={errorId} />
    </>
  );
}
