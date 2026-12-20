// «Materias anteriores» (SPEC §18): a materia with nothing ahead leaves the lists and the plan.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withNewIds } from "./backupIds.js";
import { dropBadExtras } from "./backupNamed.js";
import { Semester } from "./components/Semester.js";
import { ActivitySettings } from "./components/Subjects.js";
import { ToastProvider } from "./components/Toast.js";
import { demoData, TIMEZONE } from "./demo.js";
import { pruebasData } from "./demoPruebas.js";
import type { Activity } from "./engine.js";
import { addDays, zonedInstant } from "./engine.js";
import type { AppData, AppEvent, AppTask, CheckIn } from "./model.js";
import { refreshPlan, toEngineTasks } from "./planning.js";
import { reducer, StoreProvider, useStore } from "./store.js";
import {
  choiceUntil,
  currentReason,
  isPastSubject,
  pastSubjectIds,
  withoutPast,
} from "./subjectTerm.js";
import { weekTypeCounts } from "./weekType.js";

const at = (date: string, hhmm = "10:00") => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return zonedInstant(TIMEZONE, date, h * 60 + m);
};
/** A Tuesday in March 2027: the 1st cuatrimestre has just begun. */
const TODAY = "2027-03-09";
const NOW = at(TODAY, "08:00");
const SEMESTER = { start: "2027-03-01", end: "2027-07-10" };

const materia = (id: string, name: string, color: string): Activity => ({
  id,
  name,
  color,
  academic: true,
  kind: "materia",
  maxSessionMinutes: 120,
  minBlockMinutes: 60,
});
const study = (activityId: string, name: string): AppTask => ({
  id: `study-${activityId}`,
  activityId,
  title: `Estudio ${name}`,
  study: true,
  kind: "habit",
  estimateMinutes: 180,
  minMinutes: 180,
  sessionsPerWeek: 3,
  sessionMinutes: 60,
  priority: 2,
  status: "active",
  units: [],
});
const deliverable = (
  id: string,
  activityId: string,
  deadline: number,
  status: AppTask["status"] = "active",
): AppTask => ({
  id,
  activityId,
  title: `Entrega ${id}`,
  kind: "deliverable",
  deadline,
  estimateMinutes: 240,
  minMinutes: 120,
  priority: 2,
  status,
  units: [],
});
/** Weekly classes of a materia, from one date to another (inclusive). */
function classes(title: string, from: string, to: string): AppEvent[] {
  const out: AppEvent[] = [];
  for (let d = from; d <= to; d = addDays(d, 7)) {
    out.push({
      id: `google:${title}-${d}`,
      title,
      start: at(d, "18:00"),
      end: at(d, "20:00"),
      busy: true,
      source: "google",
      calendarId: "google:clases",
    });
  }
  return out;
}
const record = (taskId: string, date: string): CheckIn => ({
  id: `rec-${taskId}-${date}`,
  blockId: `${taskId}@${at(date)}`,
  taskId,
  status: "done",
  minutesDone: 60,
  unitIds: [],
  createdAt: at(date, "21:00"),
});

/**
 * Hernán's March: Álgebra and Física were last cuatrimestre (their weekly study never turned
 * off), Redes has classes now, Cálculo has a February exam still ahead of a «now» in February.
 */
function term(now = NOW, extra: Partial<AppData> = {}): AppData {
  const base = demoData(now);
  const gym = base.activities.find((a) => a.kind === "rutina");
  return {
    ...base,
    calendars: [
      {
        id: "google:clases",
        source: "google",
        externalId: "clases",
        name: "Clases",
        role: "clases",
      },
    ],
    activities: [
      materia("alg", "Álgebra Lineal", "#FF8A00"),
      materia("fis", "Física I", "#3B82F6"),
      materia("redes", "Redes", "#10B981"),
      ...(gym ? [gym] : []),
    ],
    tasks: [
      study("alg", "Álgebra Lineal"),
      study("fis", "Física I"),
      deliverable("tp-alg", "alg", at("2026-11-20"), "done"),
      ...base.tasks.filter((t) => t.activityId === gym?.id),
    ],
    events: [
      ...classes("Álgebra Lineal", "2026-08-04", "2026-11-24"),
      ...classes("Física I", "2026-08-05", "2026-11-25"),
      ...classes("Redes", "2027-03-02", "2027-06-29"),
    ],
    checkIns: [record("study-alg", "2026-11-10"), record("study-fis", "2026-11-11")],
    plan: [],
    proposals: [],
    preferences: { semester: SEMESTER },
    ...extra,
  };
}

function need<T>(x: T | null | undefined): T {
  if (x === null || x === undefined) throw new Error("missing");
  return x;
}

const plannedIds = (data: AppData, now = NOW) => toEngineTasks(data, now).map((t) => t.id);

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("critical.mode", "demo");
});
afterEach(cleanup);

describe("which materias are of this cuatrimestre", () => {
  it("one whose classes ended last cuatrimestre goes to «Anteriores», one with classes ahead stays", () => {
    const d = term();
    expect([...pastSubjectIds(d, NOW)].sort()).toEqual(["alg", "fis"]);
    expect(currentReason(d, "redes", NOW)).toBe("classes");
    // A rutina is never an «Anterior»: the rule does not apply to it.
    const gym = d.activities.find((a) => a.kind === "rutina");
    expect(gym && currentReason(d, gym.id, NOW)).toBeUndefined();
  });

  it("the weekly study of an «Anterior» is no longer planned (it was, before the rule)", () => {
    const planned = plannedIds(term());
    expect(planned).not.toContain("study-alg");
    expect(planned).not.toContain("study-fis");
  });

  it("nor next week's (its evaluations all behind, it does not read as new with the habits alone)", () => {
    const blocks = refreshPlan(term(), NOW).result.blocks;
    expect(blocks.some((b) => b.taskId === "study-alg" || b.taskId === "study-fis")).toBe(false);
    expect(blocks.length).toBeGreaterThan(0);
    // The demo de pruebas' Álgebra: no class calendar, no record, only a parcial done long ago.
    const now = at("2026-11-22", "10:00");
    const demo = pruebasData(now);
    expect(isPastSubject(demo, "alg", now)).toBe(true);
    expect(refreshPlan(demo, now).result.blocks.some((b) => b.taskId === "estudio-alg")).toBe(
      false,
    );
  });

  it("an exam in February keeps the materia until the week it is due is over", () => {
    const feb = at("2027-02-15", "08:00");
    const d = term(feb, {
      tasks: [...term().tasks, deliverable("examen-fis", "fis", at("2027-02-18", "09:00"))],
    });
    expect(currentReason(d, "fis", feb)).toBe("tasks");
    // Its weekly study is planned too while it is current.
    expect(isPastSubject(d, "alg", feb)).toBe(true);
    // The Monday after that week, nothing is ahead: it goes.
    expect(isPastSubject(d, "fis", at("2027-02-22", "08:00"))).toBe(true);
  });

  it("a materia taken again comes back by itself when its new classes appear", () => {
    const d = term();
    const again = {
      ...d,
      events: [...d.events, ...classes("Física I", "2027-03-03", "2027-06-30")],
    };
    expect(isPastSubject(d, "fis", NOW)).toBe(true);
    expect(currentReason(again, "fis", NOW)).toBe("classes");
    expect(plannedIds(again)).toContain("study-fis");
  });

  it("a materia just made (nothing of it yet) stays, with its weekly study planned", () => {
    const d = term();
    const made = {
      ...d,
      activities: [...d.activities, materia("tesis", "Proyecto de grado", "#A855F7")],
      tasks: [...d.tasks, study("tesis", "Proyecto de grado")],
    };
    expect(currentReason(made, "tesis", NOW)).toBe("new");
    expect(plannedIds(made)).toContain("study-tesis");
  });

  it("a materia without classes that is studied this cuatrimestre stays until it ends", () => {
    const d = term();
    const thesis = {
      ...d,
      activities: [...d.activities, materia("tesis", "Proyecto de grado", "#A855F7")],
      tasks: [...d.tasks, study("tesis", "Proyecto de grado")],
      checkIns: [...d.checkIns, record("study-tesis", "2027-03-04")],
    };
    expect(currentReason(thesis, "tesis", NOW)).toBe("study");
    const after = at("2027-07-12", "08:00");
    expect(isPastSubject(thesis, "tesis", after)).toBe(true);
  });

  it("without a cuatrimestre saved, a weekly study counts if it was used in the last 4 weeks", () => {
    const d = term(NOW, { preferences: {} });
    expect(isPastSubject(d, "alg", NOW)).toBe(true);
    const used = { ...d, checkIns: [...d.checkIns, record("study-alg", "2027-02-20")] };
    expect(currentReason(used, "alg", NOW)).toBe("study");
  });

  it("dates saved for a cuatrimestre that has not begun leave the one before out too", () => {
    const early = at("2027-02-24", "08:00");
    const d = term(early, { checkIns: [record("study-alg", "2027-02-10")] });
    expect(isPastSubject(d, "alg", early)).toBe(true);
  });

  it("counts and lists leave the «Anteriores» out", () => {
    const d = term();
    expect(weekTypeCounts(d, NOW).materias).toBe(1);
    expect(weekTypeCounts(d).materias).toBe(3);
    expect(withoutPast(d, d.activities, NOW).map((a) => a.id)).not.toContain("alg");
  });
});

describe("by hand: «Ya no la curso» and «Volver a mostrar»", () => {
  it("«Ya no la curso» sends a current materia to «Anteriores» and its entregas ahead leave the plan", () => {
    const d = term(NOW, {
      tasks: [...term().tasks, deliverable("tp-redes", "redes", at("2027-03-20"))],
    });
    expect(plannedIds(d)).toContain("tp-redes");
    const hidden = reducer(d, {
      type: "subjectShown",
      activityId: "redes",
      shown: false,
      now: NOW,
    });
    expect(isPastSubject(hidden, "redes", NOW)).toBe(true);
    expect(plannedIds(hidden)).not.toContain("tp-redes");
    expect(hidden.subjectChoices).toEqual([{ id: "redes", shown: false, until: SEMESTER.end }]);
    expect(hidden.planHistory?.at(-1)?.label).toBe("pasar a anteriores Redes");
    // Undone with the arrow, it is back as it was.
    const undone = reducer(hidden, { type: "undoPlan", now: NOW });
    expect(isPastSubject(undone, "redes", NOW)).toBe(false);
  });

  it("«Volver a mostrar» keeps an «Anterior» in the list (and plans its study) until the cuatrimestre ends", () => {
    const shown = reducer(term(), {
      type: "subjectShown",
      activityId: "alg",
      shown: true,
      now: NOW,
    });
    expect(currentReason(shown, "alg", NOW)).toBe("kept");
    expect(plannedIds(shown)).toContain("study-alg");
    // After the cuatrimestre the choice no longer holds: the rule decides again.
    expect(isPastSubject(shown, "alg", at("2027-07-12", "08:00"))).toBe(true);
  });

  it("without a cuatrimestre saved, a choice holds half a year", () => {
    expect(choiceUntil(term(NOW, { preferences: {} }), NOW)).toBe(addDays(TODAY, 183));
  });

  it("a backup keeps the choices (with new ids) and drops a broken one", () => {
    const d = reducer(term(), { type: "subjectShown", activityId: "alg", shown: true, now: NOW });
    const read = dropBadExtras({
      ...d,
      subjectChoices: [...(d.subjectChoices ?? []), { id: "x", shown: "sí", until: "mañana" }],
    } as unknown as Record<string, unknown>);
    expect(read.data.subjectChoices).toEqual(d.subjectChoices);
    expect(read.dropped.join(" ")).toContain("materias mostradas u ocultadas a mano");
    const moved = withNewIds(d);
    const alg = moved.activities.find((a) => a.name === "Álgebra Lineal");
    expect(moved.subjectChoices?.[0]?.id).toBe(alg?.id);
  });
});

describe("Ajustes › Materias", () => {
  const screenOf = (data: AppData) =>
    render(
      <StoreProvider initial={() => data} persist={false} fixedNow={NOW}>
        <ToastProvider>
          <ActivitySettings />
        </ToastProvider>
      </StoreProvider>,
    );

  it("lists this cuatrimestre's materias and keeps the others behind «Ver anteriores (2)»", () => {
    screenOf(term());
    const heads = () =>
      [...document.querySelectorAll<HTMLElement>("[data-activity-head]")].map(
        (e) => e.textContent ?? "",
      );
    expect(heads().some((t) => t.includes("Redes"))).toBe(true);
    expect(heads().some((t) => t.includes("Álgebra"))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Ver anteriores (2)" }));
    const past = screen.getByRole("region", { name: "Materias anteriores" });
    expect(within(past).getByText("Álgebra Lineal")).toBeTruthy();
    expect(within(past).getByText("Física I")).toBeTruthy();
  });

  it("«Volver a mostrar» brings one back, with «Deshacer»", () => {
    screenOf(term());
    fireEvent.click(screen.getByRole("button", { name: "Ver anteriores (2)" }));
    const past = screen.getByRole("region", { name: "Materias anteriores" });
    const pastRow = need(
      within(past).getByText("Álgebra Lineal").closest<HTMLElement>(".past-subject"),
    );
    fireEvent.click(within(pastRow).getByRole("button", { name: "Volver a mostrar" }));
    expect(screen.getByText("Álgebra Lineal volvió a Materias")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ocultar anteriores" })).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "Materias anteriores" })).queryByText(
        "Álgebra Lineal",
      ),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
    expect(
      within(screen.getByRole("region", { name: "Materias anteriores" })).getByText(
        "Álgebra Lineal",
      ),
    ).toBeTruthy();
  });

  it("«Ya no la curso» sends a current one to «Anteriores»", () => {
    screenOf(term());
    fireEvent.click(screen.getByRole("button", { name: /Redes/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ya no la curso" }));
    expect(screen.getByText("Redes pasó a Anteriores")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ver anteriores (3)" })).toBeTruthy();
  });

  it("with only «Anteriores» left, the empty note says where they are", () => {
    const d = term();
    // Neither Redes nor the Gym: nothing is in the list.
    const old = (x: { id: string }) => x.id === "alg" || x.id === "fis";
    screenOf({
      ...d,
      activities: d.activities.filter(old),
      tasks: d.tasks.filter((t) => old({ id: t.activityId })),
    });
    expect(screen.getByText(/No tenés materias de este cuatrimestre/)).toBeTruthy();
  });
});

let latest: AppData | undefined;
function Spy() {
  latest = useStore().data;
  return null;
}

describe("Inicio de cuatrimestre: a materia taken again", () => {
  it("typing the name of an «Anterior» brings it back with «Agregar materia», with its new hours", () => {
    render(
      <ToastProvider>
        <StoreProvider initial={() => term()} persist={false} fixedNow={NOW}>
          <Spy />
          <Semester />
        </StoreProvider>
      </ToastProvider>,
    );
    fireEvent.change(screen.getByLabelText("Materia"), { target: { value: "física i" } });
    expect(screen.getByText(/Física I está en Anteriores/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Estudio semanal/), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "Agregar materia" }));
    expect(screen.getByText("Física I volvió de Anteriores")).toBeTruthy();
    const d = need(latest);
    // The same materia (no copy), shown again, with its weekly study at the new hours.
    expect(d.activities.filter((a) => a.name === "Física I")).toHaveLength(1);
    expect(currentReason(d, "fis", NOW)).toBe("kept");
    expect(d.tasks.find((t) => t.id === "study-fis")?.estimateMinutes).toBe(240);
    // One tap, one entry in the undo history.
    expect(d.planHistory?.at(-1)?.label).toBe("volver a mostrar Física I");
  });
});
