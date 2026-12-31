import { DEFAULTS } from "../calendars.js";
import { useDraft } from "../drafts.js";
import type { DetectedKind, Effort } from "../model.js";
import { useStore } from "../store.js";
import { detectedProblem, detectedToReset } from "../taskForm.js";
import { fromHours, Problem, toHours, Unsaved, useFocusInvalid } from "./fields.js";
import { Section } from "./Section.js";
import { useToast } from "./Toast.js";
import { Actions, TextField } from "./ui/field.js";
import { PLAN_KEYS, useUndoable } from "./useUndoable.js";

const KINDS: { kind: DetectedKind; label: string }[] = [
  { kind: "parcial", label: "Parcial / examen" },
  { kind: "entrega", label: "Entrega" },
  { kind: "presentacion", label: "Presentación / defensa" },
];

/** Default effort for tasks created from calendar events. */
export function DetectedDefaults() {
  const { data, dispatch } = useStore();
  const current = (k: DetectedKind): Effort => data.preferences?.importDefaults?.[k] ?? DEFAULTS[k];
  const [form, setForm, saved, dirty] = useDraft("detected", () =>
    Object.fromEntries(
      KINDS.map(({ kind }) => [
        kind,
        { estimate: toHours(current(kind).estimate), min: toHours(current(kind).min) },
      ]),
    ),
  );
  const toast = useToast();
  const answer = useUndoable();
  const ask = useFocusInvalid();
  const problems = Object.fromEntries(
    KINDS.map(({ kind }) => [
      kind,
      detectedProblem(form[kind]?.estimate ?? "0", form[kind]?.min ?? "0"),
    ]),
  );
  const save = (button: HTMLElement) => {
    if (KINDS.some(({ kind }) => problems[kind])) {
      ask(button);
      return;
    }
    const importDefaults = Object.fromEntries(
      KINDS.map(({ kind }) => [
        kind,
        {
          estimate: fromHours(form[kind]?.estimate ?? "0"),
          min: fromHours(form[kind]?.min ?? "0"),
          priority: current(kind).priority,
        },
      ]),
    );
    dispatch({ type: "preferences", preferences: { ...data.preferences, importDefaults } });
    saved(form);
    toast.show("Horas guardadas");
  };
  const resetDetected = () => {
    const n = detectedToReset(data);
    if (n === 0) {
      dispatch({ type: "resetDetected" });
      toast.show("No hay nada detectado para cambiar");
      return;
    }
    answer(
      `${n} ${n === 1 ? "tarea detectada vuelve" : "tareas detectadas vuelven"} a estas horas`,
      { type: "resetDetected" },
      PLAN_KEYS,
      { tasks: data.tasks.filter((t) => t.sourceEventId) },
    );
  };
  const formByKind = new Map(Object.entries(form));
  return (
    <Section>
      <p className="meta">Lo que te planifico para cada evaluación nueva de tus calendarios.</p>
      {KINDS.map(({ kind, label }) => {
        const values = formByKind.get(kind);
        const problem = problems[kind];
        const set = (key: "estimate" | "min", value: string) => {
          setForm({ ...form, [kind]: { ...form[kind], [key]: value } as never });
        };
        const bad = (key: "estimate" | "min") => problem?.fields.includes(key);
        return (
          <div key={kind}>
            <div className="grid3">
              <span className="grid3-label">{label}</span>
              <TextField
                label="Total"
                name={`Horas de ${label}`}
                unit="h"
                inputMode="text"
                value={values?.estimate}
                invalid={bad("estimate")}
                errorId={`detected-${kind}`}
                onChange={(e) => {
                  set("estimate", e.target.value);
                }}
              />
              <TextField
                label="Mínimo"
                name={`Mínimo de ${label}`}
                unit="h"
                inputMode="text"
                value={values?.min}
                invalid={bad("min")}
                errorId={`detected-${kind}`}
                onChange={(e) => {
                  set("min", e.target.value);
                }}
              />
            </div>
            <Problem id={`detected-${kind}`} text={problem?.text ?? null} />
          </div>
        );
      })}
      <Unsaved show={dirty} />
      <Actions>
        <button
          type="button"
          className="btn primary"
          onClick={(e) => {
            save(e.currentTarget);
          }}
        >
          Guardar horas
        </button>
        <button type="button" className="btn" onClick={resetDetected}>
          Aplicar a las evaluaciones que ya tengo
        </button>
      </Actions>
    </Section>
  );
}
