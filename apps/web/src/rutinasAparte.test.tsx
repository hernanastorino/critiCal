import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "./App.js";
import { withNewIds } from "./backupIds.js";
import { dropBadExtras } from "./backupNamed.js";
import { ActivitySettings, Routines } from "./components/Preferences.js";
import { ToastProvider } from "./components/Toast.js";
import { demoData } from "./demo.js";
import { clearDrafts } from "./drafts.js";
import { forgetImport } from "./importUndo.js";
import type { AppData, AppTask, CheckIn } from "./model.js";
import { progress } from "./planning.js";
import { diffData } from "./remote.js";
import { reducer, StoreProvider } from "./store.js";
import {
  boundRoutines,
  keptRoutinesOf,
  pendingSplits,
  splitRoutineId,
  splitRoutines,
} from "./subjects.js";
import { isPastSubject } from "./subjectTerm.js";

// «Rutinas aparte» (SPEC §18): a weekly habit that hung from a materia is a rutina of its own.
const NOW = Date.UTC(2026, 10, 2, 20); // Monday 17:00 in Montevideo

const abuela: AppTask = {
  id: "abuela",
  activityId: "calc",
  title: "Ir a ver a la abuela",
  kind: "habit",
  estimateMinutes: 0,
  minMinutes: 240,
  sessionsPerWeek: 2,
  sessionMinutes: 120,
  priority: 2,
  status: "active",
  units: [],
};
const record: CheckIn = {
  id: "c-abuela",
  blockId: "b-abuela",
  taskId: "abuela",
  status: "done",
  minutesDone: 120,
  unitIds: [],
  createdAt: NOW - 86_400_000,
};

/** The demo as old data has it: a rutina hanging from the materia Cálculo II. */
const bound = (extra: Partial<AppData> = {}): AppData => {
  const d = demoData(NOW);
  return {
    ...d,
    activities: d.activities.map((a) => (a.id === "calc" ? { ...a, kind: "materia" } : a)),
    tasks: [...d.tasks, abuela],
    checkIns: [...d.checkIns, record],
    ...extra,
  };
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  clearDrafts();
  forgetImport();
  localStorage.setItem("critical.mode", "demo");
});
afterEach(cleanup);

describe("separar las rutinas de las materias", () => {
  it("la rutina queda sola con su nombre, sus veces y su historia; la materia, igual", () => {
    const before = bound();
    const after = splitRoutines(before);
    const id = splitRoutineId("abuela");
    const routine = after.activities.find((a) => a.id === id);
    expect(routine).toMatchObject({
      name: "Ir a ver a la abuela",
      kind: "rutina",
      academic: false,
    });
    const task = after.tasks.find((t) => t.id === "abuela");
    // The same silo: only where it hangs from changes.
    expect(task).toEqual({ ...abuela, activityId: id });
    expect(after.checkIns).toContainEqual(record);
    // The materia and its other silos stay.
    expect(after.activities.find((a) => a.id === "calc")).toEqual(
      before.activities.find((a) => a.id === "calc"),
    );
    expect(after.tasks.find((t) => t.id === "parcial-calc")?.activityId).toBe("calc");
    expect(after.routineSplits).toEqual([{ routine: id, from: "calc" }]);
    expect(boundRoutines(after)).toEqual([]);
    // Done once: the same data again changes nothing.
    expect(splitRoutines(after)).toBe(after);
  });

  it("el estudio semanal de una materia no es una rutina", () => {
    const study = { ...abuela, id: "estudio", title: "Estudio Cálculo II", study: true };
    const legacy = { ...abuela, id: "legacy", title: "Estudio Cálculo II" };
    const d = bound({ tasks: [...demoData(NOW).tasks, study, legacy] });
    expect(splitRoutines(d)).toBe(d);
  });

  it("un hábito ya terminado o borrado queda como historia de la materia", () => {
    const d = bound({ tasks: [...demoData(NOW).tasks, { ...abuela, status: "done" }] });
    expect(splitRoutines(d)).toBe(d);
  });

  it("una actividad vieja que solo tiene hábitos ya es una rutina: queda como está", () => {
    const d = demoData(NOW);
    const old = {
      ...d,
      activities: [
        ...d.activities,
        {
          id: "deporte",
          name: "Deporte",
          color: "#123456",
          academic: false,
          maxSessionMinutes: 90,
          minBlockMinutes: 60,
        },
      ],
      tasks: [...d.tasks, { ...abuela, activityId: "deporte" }],
    };
    expect(splitRoutines(old)).toBe(old);
  });

  it("los ids son los mismos en cada dispositivo y en el servidor, y distintos por cuenta", () => {
    const a = splitRoutines(bound(), "user-1");
    const b = splitRoutines(bound(), "user-1");
    expect(a.activities.map((x) => x.id)).toEqual(b.activities.map((x) => x.id));
    expect(splitRoutineId("abuela", "user-1")).not.toBe(splitRoutineId("abuela", "user-2"));
  });

  it("el refresco la separa y la guarda (la base recibe la rutina y el silo movido)", () => {
    const before = bound();
    const after = reducer(before, { type: "refresh", now: NOW });
    const id = after.tasks.find((t) => t.id === "abuela")?.activityId;
    expect(after.activities.find((a) => a.id === id)?.kind).toBe("rutina");
    const writes = diffData(before, after);
    const rows = (table: string) => writes.upserts.find((u) => u.table === table)?.rows ?? [];
    expect(rows("activities").some((r) => r.id === id && r.kind === "rutina")).toBe(true);
    expect(rows("tasks").some((r) => r.id === "abuela" && r.activity_id === id)).toBe(true);
    const state = rows("settings")[0]?.state as AppData | undefined;
    expect(state?.routineSplits).toEqual([{ routine: id, from: "calc" }]);
  });

  it("si la materia pasa a Anteriores, la rutina se sigue planificando", () => {
    const d = reducer(bound(), { type: "refresh", now: NOW });
    const hidden = reducer(d, { type: "subjectShown", activityId: "calc", shown: false, now: NOW });
    expect(isPastSubject(hidden, "calc", NOW)).toBe(true);
    expect(progress(hidden, NOW).some((p) => p.task.id === "abuela")).toBe(true);
    expect(hidden.plan.some((b) => b.taskId === "abuela" && b.start > NOW)).toBe(true);
  });

  it("una respuesta sobre una materia o rutina que ya no está se va sola", () => {
    const d = reducer(bound(), { type: "refresh", now: NOW });
    const gone = reducer(d, { type: "deleteActivity", activityId: "calc", now: NOW });
    expect(gone.routineSplits).toBeUndefined();
    expect(gone.tasks.some((t) => t.id === "abuela")).toBe(true);
  });

  it("una copia de seguridad la guarda (con ids nuevos) y descarta una rota", () => {
    const d = reducer(bound(), { type: "refresh", now: NOW });
    const read = dropBadExtras({
      ...d,
      routineSplits: [...(d.routineSplits ?? []), { routine: 3 }],
    } as unknown as Record<string, unknown>);
    expect(read.data.routineSplits).toEqual(d.routineSplits);
    expect(read.dropped.join(" ")).toContain("rutinas separadas de una materia");
    const moved = withNewIds(d);
    const routine = moved.activities.find((a) => a.name === "Ir a ver a la abuela");
    const calc = moved.activities.find((a) => a.name === "Cálculo II");
    expect(moved.routineSplits).toEqual([{ routine: routine?.id, from: calc?.id }]);
  });
});

describe("la Bandeja pregunta una vez por la materia", () => {
  const openInbox = (data: AppData = bound()) => {
    render(<App fixedNow={NOW} initial={() => data} />);
    fireEvent.click(screen.getByRole("button", { name: /^Bandeja/ }));
  };

  it("«Dejar la materia» deja todo y no vuelve a preguntar", () => {
    openInbox();
    expect(
      screen.getByText(/Ahora es una rutina aparte.*Antes colgaba de Cálculo II/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dejar la materia" }));
    expect(screen.queryByText("Rutinas aparte")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Semana/ }));
    fireEvent.click(screen.getByLabelText("Ajustes"));
    fireEvent.click(screen.getByRole("button", { name: /^Rutinas/ }));
    expect(
      screen.getByRole("button", { name: /^Ir a ver a la abuela, 2 por semana/ }),
    ).toBeTruthy();
  });

  it("«Borrar la materia» la borra con lo suyo, deja la rutina y se puede deshacer", () => {
    openInbox();
    fireEvent.click(screen.getByRole("button", { name: "Borrar la materia y su silo" }));
    expect(screen.queryByText("Rutinas aparte")).toBeNull();
    expect(screen.getByText(/Cálculo II eliminada, con su silo/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    expect(screen.getByText("Rutinas aparte")).toBeTruthy();
  });
});

describe("el hábito de una rutina no se cuelga de una materia", () => {
  it("al editarlo no se elige materia", () => {
    render(<App fixedNow={NOW} initial={() => demoData(NOW)} />);
    fireEvent.click(screen.getByLabelText("Ajustes"));
    fireEvent.click(screen.getByRole("button", { name: /^Rutinas/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Gym, 3 por semana/ }));
    fireEvent.click(screen.getByRole("button", { name: "Editar" }));
    const editor = screen.getByRole("dialog", { name: "Editar" });
    expect(within(editor).queryByLabelText("Materia o actividad")).toBeNull();
  });

  it("lo que espera respuesta: la rutina y la materia de la que salió", () => {
    const pending = pendingSplits(reducer(bound(), { type: "refresh", now: NOW }));
    expect(pending.map((p) => [p.routine.name, p.from.name])).toEqual([
      ["Ir a ver a la abuela", "Cálculo II"],
    ]);
  });
});

describe("borrar una materia nunca se lleva una rutina", () => {
  const kindless = (): AppData => {
    // A materia of no kind waiting in «Ordenar» (with classes) is not split before: it still
    // hangs from it when it is deleted.
    const d = bound();
    return {
      ...d,
      activities: d.activities.map((a) => (a.id === "calc" ? { ...a, kind: undefined } : a)),
    };
  };

  it("la rutina que todavía colgaba de ella queda sola, con su nombre y su historia", () => {
    const d = kindless();
    expect(keptRoutinesOf(d, "calc").map((t) => t.id)).toEqual(["abuela"]);
    const after = reducer(d, { type: "deleteActivity", activityId: "calc", now: NOW });
    expect(after.activities.some((a) => a.id === "calc")).toBe(false);
    expect(after.tasks.some((t) => t.id === "parcial-calc")).toBe(false);
    const task = after.tasks.find((t) => t.id === "abuela");
    const routine = after.activities.find((a) => a.id === task?.activityId);
    expect(routine).toMatchObject({ name: "Ir a ver a la abuela", kind: "rutina" });
    expect(after.checkIns).toContainEqual(record);
    expect(after.plan.some((b) => b.taskId === "abuela" && b.start > NOW)).toBe(true);
  });

  it("su estudio semanal sí se va con ella", () => {
    const study = { ...abuela, id: "estudio", title: "Estudio Cálculo II", study: true };
    const d = { ...kindless(), tasks: [...demoData(NOW).tasks, study] };
    const after = reducer(d, { type: "deleteActivity", activityId: "calc", now: NOW });
    expect(after.tasks.some((t) => t.id === "estudio")).toBe(false);
  });

  it("deshacer trae la materia y no duplica la rutina", () => {
    const d = kindless();
    const after = reducer(d, { type: "deleteActivity", activityId: "calc", now: NOW });
    const back = reducer(after, { type: "undoPlan", now: NOW });
    expect(back.activities.some((a) => a.id === "calc")).toBe(true);
    expect(back.tasks.filter((t) => t.id === "abuela")).toHaveLength(1);
    expect(back.tasks.find((t) => t.id === "parcial-calc")?.activityId).toBe("calc");
  });

  it("borrar una rutina sí la borra", () => {
    const d = reducer(bound(), { type: "refresh", now: NOW });
    const id = splitRoutineId("abuela");
    const after = reducer(d, { type: "deleteActivity", activityId: id, now: NOW });
    expect(after.tasks.some((t) => t.id === "abuela")).toBe(false);
  });

  it("Ajustes › Materias lo dice al eliminar", () => {
    // With a class schedule, a materia of no kind waits in «Ordenar» and is not split first.
    const classes = (): AppData => ({
      ...kindless(),
      calendars: [
        { id: "icloud:work", source: "icloud", externalId: "work", name: "Work", role: "clases" },
      ],
    });
    render(<App fixedNow={NOW} initial={classes} />);
    fireEvent.click(screen.getByLabelText("Ajustes"));
    fireEvent.click(screen.getByRole("button", { name: /^Materias/ }));
    fireEvent.click(screen.getByText("Cálculo II"));
    fireEvent.click(screen.getByRole("button", { name: /^Eliminar/ }));
    expect(screen.getByText(/«Ir a ver a la abuela» sigue como rutina/)).toBeTruthy();
  });
});

describe("a rutina is not a materia in Ajustes", () => {
  it("«Materias» lists no rutina, and «Rutinas» keeps their colour and hours", () => {
    const d = demoData(NOW);
    const gym = d.activities.find((a) => a.kind === "rutina");
    expect(gym).toBeTruthy();
    const head = () => document.querySelector(`[data-activity-head="${gym?.id}"]`);
    const name = gym?.name ?? "";
    const { unmount } = render(
      <StoreProvider initial={() => d} persist={false} fixedNow={NOW}>
        <ToastProvider>
          <ActivitySettings />
        </ToastProvider>
      </StoreProvider>,
    );
    expect(document.querySelector("[data-activity-head]")).toBeTruthy();
    expect(head()).toBeNull();
    unmount();
    render(
      <StoreProvider initial={() => d} persist={false} fixedNow={NOW}>
        <ToastProvider>
          <Routines />
        </ToastProvider>
      </StoreProvider>,
    );
    expect(name).toBe("Gym");
    fireEvent.click(screen.getByRole("button", { name: /^Gym\W+rutina/ }));
    expect(screen.getByRole("button", { name: `Color ${gym?.color}` })).toBeTruthy();
    expect(screen.getByLabelText("Prefiero desde")).toBeTruthy();
  });
});
