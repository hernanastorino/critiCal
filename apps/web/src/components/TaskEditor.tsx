import { useState } from "react";
import { useFreshSave } from "../freshSave.js";
import { hoursField, typedHours } from "../taskForm.js";
import { ConfirmDiscard } from "./ConfirmDiscard.js";
import { Marks } from "./icons.js";
import { Repartir } from "./Repartir.js";
import { emptyRoutineDraft, RoutineForm } from "./RoutineForm.js";
import { DeliveryFields } from "./taskEditorDelivery.js";
import {
  EditorActions,
  HabitNotes,
  HabitRow,
  KindToggle,
  MateriaSelect,
  NameField,
  NewMateriaField,
  PriorityField,
  RoutineHoursFields,
} from "./taskEditorFields.js";
import { saveTask } from "./taskEditorSave.js";
import { type TaskEditorProps, type TaskEditorState, useTaskEditor } from "./useTaskEditor.js";

export { defaultDeadline, type EditorDraft, editorDraft } from "./taskEditorModel.js";

/** The fields of a delivery or of a materia's habit, and the buttons that save them. */
function EditorBody({
  editor,
  save,
  onShare,
}: {
  editor: TaskEditorState;
  save: ReturnType<typeof useFreshSave<undefined>>;
  onShare: () => void;
}) {
  const { kind, activityId, routineHabit, ownRoutine, shown } = editor;
  return (
    <>
      <NameField
        editor={editor}
        onEnter={() => {
          save(undefined);
        }}
      />
      {!routineHabit && <MateriaSelect editor={editor} />}
      {activityId === "new" && <NewMateriaField editor={editor} />}
      {kind === "deliverable" ? (
        <DeliveryFields editor={editor} onShare={onShare} />
      ) : (
        <HabitRow editor={editor} />
      )}
      {kind === "habit" && <HabitNotes editor={editor} />}
      {ownRoutine && kind === "habit" && <RoutineHoursFields editor={editor} />}
      <PriorityField editor={editor} />
      {shown > 1 && (
        <p className="meta problem" role="alert">
          Hay {shown} campos para corregir: están marcados arriba.
        </p>
      )}
      <EditorActions
        editor={editor}
        busy={save.busy}
        onSave={() => {
          save(undefined);
        }}
      />
    </>
  );
}

/** «Repartir tiempo» for the task as the form has it. */
function SharingSheet({ editor, onClose }: { editor: TaskEditorState; onClose: () => void }) {
  const { task, freshIds, activityId, title, kind, priority, dueNow, now } = editor;
  const { units, partsMinutes, estimate, minimumIn } = editor;
  return (
    <Repartir
      task={{
        ...(task ?? {
          id: freshIds.current.task,
          activityId,
          title: title || "Nueva",
          kind,
          priority,
          status: "active" as const,
        }),
        deadline: Number.isFinite(dueNow) ? dueNow : now + 86_400_000,
        estimateMinutes:
          units.length > 0 ? partsMinutes : Math.round(typedHours(estimate) * 60) || 0,
        minMinutes: Math.round(typedHours(minimumIn) * 60) || 0,
        units,
      }}
      onClose={onClose}
      onAccept={(next) => {
        editor.setEstimate(hoursField(next.estimateMinutes));
        editor.setMinimum(hoursField(next.minMinutes));
        editor.setUnits(next.units);
        onClose();
      }}
    />
  );
}

export function TaskEditor(props: TaskEditorProps) {
  const { task } = props;
  const state = useTaskEditor(props);
  const [sharing, setSharing] = useState(false);
  const save = useFreshSave<undefined>(
    false,
    () => {
      saveTask(state);
    },
    state.existed,
  );
  const { sheet, askClose, justOpened, newRoutine, routineDraft, done } = state;

  return (
    <>
      {/* For taps; the keyboard and VoiceOver have ✕ and Escape. */}
      <button
        type="button"
        className="scrim dim"
        aria-hidden="true"
        tabIndex={-1}
        onClick={() => {
          if (!justOpened()) askClose();
        }}
      />
      <div
        ref={sheet}
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label={task ? "Editar" : "Nueva actividad"}
      >
        <button type="button" className="sheet-close" aria-label="Cerrar" onClick={askClose}>
          <Marks.close />
        </button>
        <h2>{task ? "Editar" : "Nueva"}</h2>
        {!task && <KindToggle editor={state} />}
        {newRoutine ? (
          <RoutineForm state={routineDraft} onAdded={done} />
        ) : (
          <EditorBody
            editor={state}
            save={save}
            onShare={() => {
              setSharing(true);
            }}
          />
        )}
      </div>
      {state.asking && (
        <ConfirmDiscard
          onDiscard={() => {
            if (state.routineDirty) routineDraft[2](emptyRoutineDraft());
            done();
          }}
          onKeep={() => {
            state.setAsking(false);
          }}
        />
      )}
      {sharing && (
        <SharingSheet
          editor={state}
          onClose={() => {
            setSharing(false);
          }}
        />
      )}
    </>
  );
}
