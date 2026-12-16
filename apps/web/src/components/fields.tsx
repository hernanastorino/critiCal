// Small pieces shared by the forms of Ajustes.
import { useEffect, useRef, useState } from "react";
import { parseHoursText } from "../format.js";
import { TextField, type Unit } from "./ui/field.js";

/** What is typed and not saved yet: it stays until saved, even if Ajustes is closed. */
export function Unsaved({ show = true }: { show?: boolean }) {
  // Always there, empty until needed: the button under it does not move with the first letter.
  return <p className="meta unsaved">{show ? "Cambios sin guardar" : " "}</p>;
}

/**
 * Moves focus to the first field marked invalid inside `root`, so a refused save does
 * not leave it on the page (a disabled button takes it away; a tap on a button does not
 * focus it in Safari). Returns whether there was one.
 */
export function focusFirstInvalid(root: Element | null | undefined): boolean {
  const bad = root?.querySelector<HTMLElement>('[aria-invalid="true"]');
  bad?.focus();
  return !!bad;
}

/**
 * For a save whose errors appear after the tap: `ask(button)` focuses the first invalid
 * field once the errors have been drawn.
 */
export function useFocusInvalid(): (from: Element | null) => void {
  const [n, setN] = useState(0);
  const root = useRef<Element | null>(null);
  useEffect(() => {
    // The nearest box around the button that holds an invalid field: the button may sit in
    // its own group (Actions), apart from the fields.
    for (let box = root.current?.parentElement; n && box; box = box.parentElement) {
      if (focusFirstInvalid(box)) return;
    }
  }, [n]);
  return (from) => {
    root.current = from;
    setN((c) => c + 1);
  };
}

// Two decimals: every whole minute survives a save (105 min → 1.75 h → 105).
/** A whole number of minutes within [min, max] from a field, or undefined if not one. */
/** A plain non-negative figure as typed in a form («2», «1,5»): no letters, signs or exponents. */
export const isFigure = (v: string) => /^\s*\d+(?:[.,]\d+)?\s*$/.test(v);

/** A whole number as typed («3»): no decimals, signs, letters or exponents. */
export const isWhole = (v: string) => /^\s*\d+\s*$/.test(v);

// «3,5» reads as 3.5; «0x10» or «1e2» are not figures.
export const clampMinutes = (v: string, min: number, max: number) => {
  if (!isFigure(v)) return undefined;
  const n = Math.round(Number(v.replace(",", ".")));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : undefined;
};

export const toHours = (m: number) => String(Math.round((m / 60) * 100) / 100);
export const fromHours = (v: string) => Math.max(0, Math.round(parseHoursText(v) * 60) || 0);

/**
 * A field of Ajustes: the app's one TextField (components/ui/field.tsx) with the props these
 * forms share. A quantity passes its `unit`, drawn inside the box, never in the label.
 */
export function Field({
  label,
  name,
  type = "text",
  value,
  onChange,
  invalid,
  errorId = "week-error",
  help,
  helpId,
  hours,
  unit,
  className,
}: {
  label: string;
  /** What a screen reader says when several fields share the same visible label. */
  name?: string;
  type?: string;
  value: string;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  /** The field the error shown below is about. */
  invalid?: boolean;
  /** The id of the error text shown for it. */
  errorId?: string;
  /** A short line under the field, only for what its label cannot say. */
  help?: string;
  /** The id of a help line shown apart from the field (a full row under its pair in a grid). */
  helpId?: string;
  /** An hours field: it reads «3h15» and «3:15», so it opens the text keyboard, not the numeric one. */
  hours?: boolean;
  /** The unit of the quantity, inside the field at the right. */
  unit?: Unit;
  className?: string;
}) {
  // Hours take «1h 30»; any other text field here holds a plain number.
  const textMode = hours ? "text" : "numeric";
  return (
    <TextField
      label={label}
      name={name}
      type={type}
      value={value}
      onChange={onChange}
      invalid={invalid}
      errorId={errorId}
      help={help}
      describedBy={helpId}
      unit={unit}
      className={className}
      inputMode={type === "text" ? textMode : undefined}
    />
  );
}

/** The ids a field is described by (its error, then its help), or undefined when none. */
export const describedBy = (...ids: (string | undefined)[]) =>
  ids.filter(Boolean).join(" ") || undefined;

/** The help line under a field: short, and tied to it with `aria-describedby`. */
export function Help({ id, text, wide }: { id: string; text: string; wide?: boolean }) {
  return (
    <small id={id} className={`meta field-help${wide ? " field-help-wide" : ""}`}>
      {text}
    </small>
  );
}

/** Planning rules that apply to every day. */

/** A form error, right under its fields; empty when there is none. */
/** Keeps the place of one line of messages, so a message coming or going moves nothing below. */
export function ProblemSlot({ children }: { children: React.ReactNode }) {
  return <div className="problem-slot">{children}</div>;
}

export function Problem({ id, text }: { id: string; text: string | null }) {
  return text ? (
    <p id={id} className="meta problem" role="alert">
      {text}
    </p>
  ) : null;
}
