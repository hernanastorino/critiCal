// The form parts of the whole app, in one place (SPEC §14, «Formularios: un solo sistema»).
// Built on Vercel's UI SDK (@ui-sdk/react): its Field wires the label, the description and the
// errors to the control (`for`, `aria-labelledby`, `aria-describedby`), and its InputGroup holds
// the unit inside the box. The look is ours: styles.css styles the parts by their `data-slot`,
// glass.css restyles them for Liquid Glass. A change here reaches every field of the app.
import {
  FieldDescription,
  FieldLabel,
  Field as SdkField,
  useFieldControl,
} from "@ui-sdk/react/field";
import { Input, InputGroup } from "@ui-sdk/react/input";
import type { ComponentProps, ReactNode, Ref } from "react";

/** The unit of a quantity, drawn inside its field at the right («3 h», «15 min»). */
export type Unit = "h" | "min" | "%" | "km" | "por semana" | "temas";

/** How a unit is read out: «Estudio semanal (h)» stays the field's name for VoiceOver. */
const SPOKEN = new Map<Unit, string>([
  ["h", "(h)"],
  ["min", "(min)"],
  ["%", "(%)"],
  ["km", "(km)"],
  ["por semana", "por semana"],
  ["temas", "(temas)"],
]);

interface Common {
  /** What the field is, short: the unit goes in `unit`, never in the label. */
  label: ReactNode;
  /** A screen reader's name when several fields share the same visible label. */
  name?: string;
  /** One short line under the field, only for what the label cannot say. */
  help?: ReactNode;
  /** The field the error shown apart (a `Problem`) is about. */
  invalid?: boolean;
  /** The id of that error. */
  errorId?: string;
  /** Ids of other texts that describe it (a help line shared by a row). */
  describedBy?: string;
  /** How much of a row it takes, against the other fields of the row (1 by default). */
  grow?: 1 | 2 | 3;
  /** Its own line in a row on a narrow phone, beside the others from 480 px. */
  wide?: boolean;
  /** A class for the field's box (its outer element). */
  className?: string;
}

export type TextFieldProps = Common & {
  /** The unit, inside the field at the right. */
  unit?: Unit;
  inputRef?: Ref<HTMLInputElement>;
  /** What is typed: a field of the app always holds text. */
  value?: string;
  defaultValue?: string;
} & Omit<
    ComponentProps<"input">,
    "name" | "ref" | "value" | "defaultValue" | "aria-invalid" | "aria-describedby"
  >;

const ids = (...list: (string | false | undefined)[]) =>
  list.filter(Boolean).join(" ") || undefined;

const boxClass = ({ grow, wide, className }: Pick<Common, "grow" | "wide" | "className">) =>
  ["field", grow && grow > 1 ? `grow-${grow}` : "", wide ? "wide-narrow" : "", className]
    .filter(Boolean)
    .join(" ");

/** The visible label, with the unit kept in its name for screen readers. */
function Label({ label, unit }: { label: ReactNode; unit?: Unit }) {
  return (
    <FieldLabel>
      {label}
      {unit && <span className="sr-only"> {SPOKEN.get(unit)}</span>}
    </FieldLabel>
  );
}

/** A text, number, hour or date field: label above, unit inside, help under it. */
export function TextField({
  label,
  name,
  help,
  invalid,
  errorId,
  describedBy,
  grow,
  wide,
  className,
  unit,
  inputRef,
  ...input
}: TextFieldProps) {
  const control = (
    <Input
      {...input}
      ref={inputRef}
      aria-label={name}
      aria-invalid={invalid ? true : undefined}
      aria-describedby={ids(invalid && errorId, describedBy)}
    />
  );
  return (
    <SdkField className={boxClass({ grow, wide, className })} invalid={invalid}>
      <Label label={label} unit={unit} />
      {unit ? (
        <InputGroup>
          {control}
          <span className="field-unit" aria-hidden="true">
            {unit}
          </span>
        </InputGroup>
      ) : (
        control
      )}
      {help && <FieldDescription className="field-help">{help}</FieldDescription>}
    </SdkField>
  );
}

/** The phone's own select, joined to the field around it like the UI SDK's controls. */
function NativeSelect(props: ComponentProps<"select">) {
  const field = useFieldControl();
  return <select {...(field ? field.props(props) : props)} />;
}

export type SelectFieldProps = Common & {
  selectRef?: Ref<HTMLSelectElement>;
  children: ReactNode;
} & Omit<ComponentProps<"select">, "name" | "ref" | "aria-invalid" | "aria-describedby">;

/** A native select with the same label, help and spacing as every other field. */
export function SelectField({
  label,
  name,
  help,
  invalid,
  errorId,
  describedBy,
  grow,
  wide,
  className,
  selectRef,
  children,
  ...select
}: SelectFieldProps) {
  return (
    <SdkField className={boxClass({ grow, wide, className })} invalid={invalid}>
      <Label label={label} />
      <NativeSelect
        {...select}
        ref={selectRef}
        aria-label={name}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={ids(invalid && errorId, describedBy)}
      >
        {children}
      </NativeSelect>
      {help && <FieldDescription className="field-help">{help}</FieldDescription>}
    </SdkField>
  );
}

/** The phone's own slider, joined to the field around it like the UI SDK's controls. */
function NativeRange(props: ComponentProps<"input">) {
  const field = useFieldControl();
  const range = { ...props, type: "range" };
  return <input {...(field ? field.props(range) : range)} />;
}

/** A slider with its label above, spaced like every other field. */
export function RangeField({
  label,
  className,
  ...input
}: { label: ReactNode; className?: string } & Omit<ComponentProps<"input">, "type">) {
  return (
    <SdkField className={boxClass({ className })}>
      <FieldLabel>{label}</FieldLabel>
      <NativeRange {...input} />
    </SdkField>
  );
}

/**
 * A small quantity inside a row of its own (a check row, a list item): no visible label, the
 * row says what it is, but the same box and unit as every field. `name` is what it is read as,
 * whole: the unit inside the box is only drawn.
 */
export function QuantityInput({
  name,
  unit,
  className,
  inputRef,
  ...input
}: {
  name: string;
  unit: Unit;
  className?: string;
  inputRef?: Ref<HTMLInputElement>;
  value?: string;
  defaultValue?: string;
} & Omit<ComponentProps<"input">, "name" | "ref" | "value" | "defaultValue">) {
  return (
    <InputGroup className={["quantity", className].filter(Boolean).join(" ")}>
      <Input {...input} ref={inputRef} aria-label={name} />
      <span className="field-unit" aria-hidden="true">
        {unit}
      </span>
    </InputGroup>
  );
}

/**
 * Fields side by side, with the same gap everywhere. They go on to a second line when they
 * do not fit (large text), and their boxes line up at the bottom whatever their label's length.
 */
export function FieldRow({
  children,
  className,
  top,
  ...div
}: { children: ReactNode; top?: boolean } & ComponentProps<"div">) {
  return (
    <div {...div} className={["field-row", top ? "top" : "", className].filter(Boolean).join(" ")}>
      {children}
    </div>
  );
}

/** The buttons that close a form: full width, one under the other, the same air everywhere. */
export function Actions({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={["actions", className].filter(Boolean).join(" ")}>{children}</div>;
}
