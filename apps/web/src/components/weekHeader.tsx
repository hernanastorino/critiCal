import { time } from "../format.js";
import { importToUndo, takeBackImport, undoImportExtras } from "../importUndo.js";
import type { AppData, PlanVersion } from "../model.js";
import { useStore } from "../store.js";
import { SyncDot } from "./Calendars.js";
import {
  CheckIcon,
  ChevronLeft,
  ChevronRight,
  EditIcon,
  GearIcon,
  ReplanIcon,
  UndoIcon,
} from "./icons.js";
import type { useReplan, useWeekOffset } from "./weekHooks.js";
import { changedWeek, DONE_MS } from "./weekModel.js";

type Week = ReturnType<typeof useWeekOffset>;
type Replan = ReturnType<typeof useReplan<PlanVersion>>;

/** The week shown: its days and years, and the text a reader is told. */
interface Range {
  days: string;
  year: string;
  label: string;
}

/** What the header's buttons work with. */
interface HeaderProps {
  week: Week;
  range: Range;
  dates: string[];
  titleRef: React.RefObject<HTMLHeadingElement | null>;
  editing: boolean;
  onEdit: () => void;
  editRef: React.RefObject<HTMLButtonElement | null>;
  replan: Replan;
  spoken: string;
  setSpoken: (said: string) => void;
  flash: (message: string) => void;
  undoRef: React.RefObject<HTMLButtonElement | null>;
  onSettings: () => void;
}

function RangeTitle({ week, range, titleRef }: HeaderProps) {
  const { offset, setOffset } = week;
  const text = (
    <>
      {range.days}
      {range.year && <span className="range-year">{range.year}</span>}
    </>
  );
  return (
    <h1 ref={titleRef} tabIndex={-1} className={`range${offset === 0 ? " current" : ""}`}>
      {offset === 0 ? (
        <span className="range-stack">{text}</span>
      ) : (
        <button
          type="button"
          className="range-today"
          title="Volver a esta semana"
          aria-label={`${range.label}. Ir a hoy`}
          onClick={() => {
            setOffset(0);
            // The button goes with the other week: the title keeps the focus.
            requestAnimationFrame(() => titleRef.current?.focus());
          }}
        >
          {range.days}
          {/* Says the title is tappable: back to this week, from any other one. */}
          <span className="range-year">
            {range.year && `${range.year} · `}
            <span className="range-back">Ir a hoy</span>
          </span>
        </button>
      )}
    </h1>
  );
}

/** The arrow to the week before (`step` -1) or after (1). */
function WeekArrow({ week, step }: { week: Week; step: -1 | 1 }) {
  const { offset, setOffset, inRange } = week;
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label={step < 0 ? "Semana anterior" : "Semana siguiente"}
      aria-disabled={inRange(offset + step) ? undefined : true}
      onClick={() => {
        if (inRange(offset + step)) setOffset(offset + step);
      }}
    >
      {step < 0 ? <ChevronLeft /> : <ChevronRight />}
    </button>
  );
}

function ReplanButton({ replan, setSpoken, flash }: HeaderProps) {
  const { data, now, dispatch } = useStore();
  const tz = data.settings.timezone;
  const { replanning, replanned, replanRef, replanTimer, replanWatch } = replan;
  const finish = (changed: boolean, at: number) => {
    replan.setReplanning(false);
    // Nothing moved: say so, and no tick for a change that did not happen.
    if (!changed) {
      flash("Ya estaba acomodada");
      setSpoken("Ya estaba acomodada");
      replanRef.current?.focus();
      return;
    }
    replan.setReplanned(true);
    setSpoken(`Semana reacomodada · ${time(tz, at)}`);
    replanTimer.current = setTimeout(() => {
      replan.setReplanned(false);
    }, DONE_MS);
  };
  const start = () => {
    if (replanning) return;
    clearTimeout(replanTimer.current);
    replan.setReplanned(false);
    // Emptied first, so a second replan in the same minute is announced again.
    setSpoken("");
    replan.setReplanning(true);
    const run = { from: data.planHistory?.at(-1), changed: false };
    replanWatch.current = run;
    dispatch({ type: "replanWeek" });
    const at = now;
    replanTimer.current = setTimeout(() => {
      finish(run.changed, at);
    }, 600);
  };
  return (
    <button
      type="button"
      className={`icon-btn replan${replanning ? " spinning" : ""}${replanned ? " done" : ""}`}
      ref={replanRef}
      aria-label="Reacomodar semana"
      // aria-disabled, not disabled: a disabled button drops the keyboard focus.
      aria-disabled={replanning || undefined}
      onClick={start}
    >
      {replanned ? <CheckIcon /> : <ReplanIcon />}
    </button>
  );
}

/** Takes back the last change of the plan, going to the week it was in. */
function undoChange(
  { data, dispatch }: Pick<ReturnType<typeof useStore>, "data" | "dispatch">,
  { week, dates, titleRef, undoRef, flash, setSpoken }: HeaderProps,
  lastChange: string,
) {
  const tz = data.settings.timezone;
  const last = (data.planHistory ?? []).length === 1;
  // What the change touched, if it is in another week: go there, so the
  // undo is seen and not blind.
  const where = changedWeek(
    data.planHistory?.at(-1),
    { pins: data.pins ?? [], meals: data.mealChoices ?? [] },
    tz,
  );
  const away = where && !dates.includes(where) ? where : null;
  dispatch({ type: "undoPlan" });
  if (away) week.setOffset(week.weekOffset(away));
  flash(`Deshecho: ${lastChange}${away ? ` · semana del ${week.weekLabel(away)}` : ""}`);
  setSpoken("");
  // The focus stays on the button; once it hides (the last change) it goes to
  // the week's title, never to the page.
  requestAnimationFrame(() => (last ? titleRef : undoRef).current?.focus());
}

function takeBack(
  dispatch: ReturnType<typeof useStore>["dispatch"],
  { flash, setSpoken }: HeaderProps,
  imported: AppData,
) {
  takeBackImport();
  void undoImportExtras();
  dispatch({ type: "replace", data: imported });
  flash("Deshecho: cargar un respaldo");
  setSpoken("");
}

/** What «Deshacer» would take back, as shown (cut) and as read (whole). */
function lastChangeOf(data: AppData, imported: unknown) {
  if (imported) return { shown: "cargar un respaldo", full: "cargar un respaldo" };
  const version = data.planHistory?.at(-1);
  return { shown: version?.label, full: version?.fullLabel ?? version?.label };
}

// Always there (hidden when empty) so the buttons never shift under the finger.
function UndoButton(props: HeaderProps) {
  const { data, dispatch } = useStore();
  // An import is the last change until something else is changed.
  const imported = importToUndo(data);
  const { shown, full } = lastChangeOf(data, imported);
  return (
    <button
      type="button"
      className={`icon-btn${shown ? "" : " placeholder"}`}
      aria-label={full ? `Deshacer: ${full}` : undefined}
      title={shown ? `Deshacer: ${shown}` : undefined}
      ref={props.undoRef}
      data-header-undo=""
      aria-hidden={shown ? undefined : true}
      tabIndex={shown ? undefined : -1}
      disabled={!shown}
      onClick={() => {
        if (!shown) return;
        if (imported) takeBack(dispatch, props, imported);
        else undoChange({ data, dispatch }, props, shown);
      }}
    >
      <UndoIcon />
    </button>
  );
}

export function WeekHeader(props: HeaderProps) {
  const { week, range, editing, onEdit, editRef, spoken, onSettings } = props;
  return (
    <div className="header">
      {/* The week and its arrows stay tight; the tools share the rest of the bar. */}
      <div className="week-nav">
        <WeekArrow week={week} step={-1} />
        <RangeTitle {...props} />
        <span className="sr-only" aria-live="polite">
          {/* The week shown, also when the arrows come back to this one. */}
          {range.label}
        </span>
        <WeekArrow week={week} step={1} />
      </div>
      <div className="week-tools">
        <button
          type="button"
          className={`icon-btn${editing ? " active" : ""}`}
          aria-label="Modo edición"
          ref={editRef}
          aria-pressed={editing}
          onClick={onEdit}
        >
          <EditIcon />
        </button>
        <ReplanButton {...props} />
        <span className="sr-only" role="status">
          {spoken}
        </span>
        <UndoButton {...props} />
        <SyncDot onClick={onSettings} />
        <button type="button" className="icon-btn" aria-label="Ajustes" onClick={onSettings}>
          <GearIcon />
        </button>
      </div>
    </div>
  );
}

export function EditBanner({ onDone }: { onDone: () => void }) {
  return (
    <div className="edit-banner">
      <span role="status">
        {/* Liquid Glass shows one short line; the full help stays for screen readers. */}
        <span className="edit-hint-short" aria-hidden="true">
          Arrastrá un bloque para moverlo.
        </span>
        <span className="edit-hint-long">
          Arrastrá los bloques o usá las flechas del teclado. Quedan fijados y el resto se
          reacomoda.
        </span>
      </span>
      <button type="button" className="btn small" onClick={onDone}>
        Terminar edición
      </button>
    </div>
  );
}
