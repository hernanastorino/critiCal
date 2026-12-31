import { dropEditorDraftOf } from "../drafts.js";
import { clipName } from "../format.js";
import type { AppData, AppTask, PlanVersion } from "../model.js";
import {
  GONE_KEYS,
  type RecurrenceChange,
  settleSnapshot,
  snapshotOf,
  type useStore,
} from "../store.js";
import type { useToast } from "./Toast.js";

/** What taking a weekly silo away, or pausing it, needs. */
export interface Repeat {
  data: AppData;
  task: AppTask;
  live: AppTask;
  dispatch: ReturnType<typeof useStore>["dispatch"];
  toast: ReturnType<typeof useToast>;
  setAsk: (v: null) => void;
  onClose: () => void;
  onGone?: () => void;
}

const focusRow = (id: string) => {
  requestAnimationFrame(() =>
    document.querySelector<HTMLElement>(`[data-task="${CSS.escape(id)}"]`)?.focus(),
  );
};

function removeSilo(c: Repeat, change: "deleteAll" | "endFromToday") {
  const { data, task, dispatch } = c;
  // Taken at the tap, with «Deshacer» (SPEC §14): the task, its records, blocks and pins
  // come back exactly as they were. The records go with the task in the database (the
  // cascade) and come back as new rows, so nothing is written twice.
  const before = snapshotOf(data, GONE_KEYS, [task]);
  dispatch({ type: "recurrence", taskId: task.id, change }, (after) => {
    settleSnapshot(before, after);
  });
  c.toast.show(
    change === "deleteAll"
      ? `${clipName(task.title)} eliminada, con lo registrado`
      : `${clipName(task.title)} eliminada de hoy en adelante`,
    {
      undo: () => {
        dispatch({ type: "restoreState", before });
        focusRow(task.id);
      },
    },
  );
  c.setAsk(null);
  // What was being edited of it goes too (a draft kept for a reload).
  dropEditorDraftOf(task.id);
  c.onClose();
  // The row that opened this is gone: focus goes where the caller says.
  requestAnimationFrame(() => {
    const at = document.activeElement;
    if (!at || at === document.body || !at.isConnected) c.onGone?.();
  });
}

function pauseSilo(c: Repeat, change: "pause" | "skipWeek") {
  const { data, task, dispatch } = c;
  // With «Deshacer», like taking it away: the silo and the plan come back as they were.
  const before = snapshotOf(data, ["plan"], [c.live]);
  const entries: PlanVersion[] = [];
  dispatch({ type: "recurrence", taskId: task.id, change }, (after) => {
    settleSnapshot(before, after);
    const had = data.planHistory ?? [];
    entries.splice(0, entries.length, ...(after.planHistory ?? []).filter((v) => !had.includes(v)));
  });
  c.toast.show(
    change === "pause"
      ? `${clipName(task.title)} en pausa`
      : `${clipName(task.title)} salteada esta semana`,
    {
      undo: () => {
        dispatch({ type: "restoreState", before, entries });
        focusRow(task.id);
      },
    },
  );
  c.setAsk(null);
  c.onClose();
}

export function applyRepeat(c: Repeat, change: RecurrenceChange) {
  if (change === "deleteAll" || change === "endFromToday") removeSilo(c, change);
  else if (change === "pause" || change === "skipWeek") pauseSilo(c, change);
  else {
    c.dispatch({ type: "recurrence", taskId: c.task.id, change });
    c.setAsk(null);
    if (change !== "resume") c.onClose();
  }
}
