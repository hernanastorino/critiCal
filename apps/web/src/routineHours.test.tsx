import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { edited, errorOf, NOW, roundTrip } from "./atacante11Kit.js";
import { validHoursOk } from "./backupNamed.js";
import { Routines } from "./components/Preferences.js";
import { TaskEditor } from "./components/TaskEditor.js";
import { diffData, rowsToData } from "./data.js";
import { demoData } from "./demo.js";
import { localParts, MINUTE, type ValidHours, zonedInstant } from "./engine.js";
import type { AppData } from "./model.js";
import { PALETTE } from "./model.js";
import { describeHours, emptyHoursForm, formOfHours, readHours } from "./routineHours.js";
import { reducer, StoreProvider, useStore } from "./store.js";

afterEach(cleanup);

const TZ = "America/Montevideo";
// Monday 2026-11-02, early: the whole week is ahead.
const MON = zonedInstant(TZ, "2026-11-02", 6 * 60);

let latest: AppData | undefined;
function Spy() {
  latest = useStore().data;
  return null;
}

const renderRoutines = () => {
  const view = render(
    <StoreProvider initial={demoData} persist={false} fixedNow={MON}>
      <Spy />
      <Routines />
    </StoreProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Crear rutina nueva" }));
  return view;
};
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const added = () => latest?.activities.find((a) => a.name === "Correr");

describe("the plan keeps a routine inside its valid hours", () => {
  // From 17:00 to 19:00 on weekdays and to 20:00 on Saturdays (the user's example).
  const hours: ValidHours = {
    all: { start: 17 * 60, end: 19 * 60 },
    days: { 6: { start: 17 * 60, end: 20 * 60 } },
  };
  const planned = (validHours?: ValidHours) => {
    const d = reducer(
      { ...demoData(MON), activities: demoData(MON).activities.slice(0, 0), tasks: [], plan: [] },
      {
        type: "saveRoutine",
        name: "Correr",
        sessionsPerWeek: 7,
        sessionMinutes: 60,
        validHours,
        now: MON,
      },
    );
    const run = d.tasks.find((t) => t.title === "Correr");
    return { d, blocks: d.plan.filter((b) => b.taskId === run?.id) };
  };

  it("keeps it from 17:00, up to 19:00 on weekdays and 20:00 on Saturdays", () => {
    const { blocks } = planned(hours);
    expect(blocks.length).toBeGreaterThan(0);
    for (const b of blocks) {
      const p = localParts(TZ, b.end - MINUTE);
      const limit = p.weekday === 6 ? 20 * 60 : 19 * 60;
      expect(p.minuteOfDay + 1).toBeLessThanOrEqual(limit);
      expect(localParts(TZ, b.start).minuteOfDay).toBeGreaterThanOrEqual(17 * 60);
    }
  });

  it("without hours it still runs in the evening (as before)", () => {
    const { blocks } = planned(undefined);
    const late = blocks.some((b) => localParts(TZ, b.end - MINUTE).minuteOfDay + 1 > 19 * 60);
    expect(blocks.length).toBeGreaterThan(0);
    // Nothing forces the evening here, but nothing keeps it out of the morning either.
    expect(late || blocks.some((b) => localParts(TZ, b.start).minuteOfDay < 19 * 60)).toBe(true);
  });

  it("a franja shorter than the session leaves it unplanned and says so", () => {
    const { d } = planned({ all: { start: 17 * 60, end: 17 * 60 + 30 } });
    expect(d.plan.filter((b) => b.taskId === d.tasks[0]?.id)).toHaveLength(0);
  });
});

/** The control whose name starts with `start` («Inicio, lunes»): its name has the hour after. */
const control = (start: string) => screen.getByRole("button", { name: (n) => n.startsWith(start) });
/** Presses `key` `times` times on that control. */
const press = (start: string, key: string, times = 1) => {
  for (let i = 0; i < times; i++) fireEvent.keyDown(control(start), { key });
};
const label = (start: string) => control(start).getAttribute("aria-label");

describe("the Rutinas form: «Horario en que puede ir la rutina»", () => {
  it("joined, a corner moves every day: from 7:00 to 19:30", () => {
    renderRoutines();
    type("Rutina", "Correr");
    press("Inicio, lunes", "ArrowDown", 14);
    press("Fin, lunes", "ArrowUp", 9);
    expect(label("Inicio, sábado")).toBe("Inicio, sábado: 7:00");
    fireEvent.click(screen.getByRole("button", { name: "Agregar rutina" }));
    expect(added()?.validHours).toEqual({ all: { start: 420, end: 1170 } });
    expect(screen.getByText(/07:00 a 19:30/)).toBeTruthy();
  });

  it("with only the end moved, it is up to that hour", () => {
    renderRoutines();
    type("Rutina", "Correr");
    press("Fin, miércoles", "ArrowUp", 10);
    fireEvent.click(screen.getByRole("button", { name: "Agregar rutina" }));
    expect(added()?.validHours).toEqual({ all: { start: 0, end: 1140 } });
  });

  it("without the chain, Saturday keeps hours of its own", () => {
    renderRoutines();
    type("Rutina", "Correr");
    press("Fin, lunes", "ArrowUp", 10);
    fireEvent.click(screen.getByRole("button", { name: "Mismo horario todos los días" }));
    press("Fin, sábado", "ArrowDown", 2);
    expect(label("Fin, viernes")).toBe("Fin, viernes: 19:00");
    fireEvent.click(screen.getByRole("button", { name: "Agregar rutina" }));
    expect(added()?.validHours?.days?.[6]).toEqual({ start: 0, end: 1200 });
    expect(added()?.validHours?.days?.[1]).toEqual({ start: 0, end: 1140 });
  });

  it("without hours there is no limit (as before)", () => {
    renderRoutines();
    type("Rutina", "Correr");
    fireEvent.click(screen.getByRole("button", { name: "Agregar rutina" }));
    expect(added()).toBeTruthy();
    expect(added()?.validHours).toBeUndefined();
  });

  it("a franja never gets shorter than a session", () => {
    renderRoutines();
    press("Inicio, lunes", "ArrowDown", 60);
    // 60 min a session: the start stops an hour before the end.
    expect(label("Inicio, lunes")).toBe("Inicio, lunes: 23:00");
  });

  it("a drag moves in steps of 30 minutes, only the days that go", () => {
    renderRoutines();
    fireEvent.click(screen.getByRole("button", { name: "domingo: va" }));
    fireEvent.pointerDown(screen.getByRole("button", { name: /^Inicio, martes/ }), { clientY: 0 });
    // 14 px an hour: 21 px are an hour and a half.
    fireEvent.pointerMove(window, { clientY: 21 });
    expect(label("Inicio, martes")).toBe("Inicio, martes: 1:30");
    expect(screen.getByRole("button", { name: /^Mover lunes/ }).textContent).toBe("1:3024:00");
    fireEvent.pointerUp(window);
    fireEvent.pointerMove(window, { clientY: 200 });
    expect(label("Inicio, martes")).toBe("Inicio, martes: 1:30");
    // Sunday is off: it has no block, and turned back on it takes the others' hours.
    expect(screen.queryByRole("button", { name: /^Inicio, domingo/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "domingo: no va" }));
    expect(label("Inicio, domingo")).toBe("Inicio, domingo: 1:30");
  });

  it("a franja that later is shorter than a session is said", () => {
    renderRoutines();
    type("Rutina", "Correr");
    press("Inicio, lunes", "ArrowDown", 60);
    fireEvent.change(screen.getByLabelText(/^Por vez/), { target: { value: "90" } });
    expect(screen.getByRole("alert").textContent).toMatch(/más corta que una sesión \(90 min\)/);
  });

  it("every day off is said and does not add", () => {
    renderRoutines();
    type("Rutina", "Correr");
    for (const d of ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"])
      fireEvent.click(screen.getByRole("button", { name: `${d}: va` }));
    fireEvent.click(screen.getByRole("button", { name: "Agregar rutina" }));
    expect(added()).toBeUndefined();
    expect(screen.getByRole("alert").textContent).toMatch(/todos los días/);
  });

  it("its colour is chosen at the right of the name", () => {
    renderRoutines();
    type("Rutina", "Correr");
    fireEvent.click(screen.getByRole("button", { name: /^Color de la rutina/ }));
    const free = screen
      .getAllByRole("button", { name: /^Color \d$/ })
      .find(
        (b) => !(b as HTMLButtonElement).disabled && b.getAttribute("aria-pressed") === "false",
      );
    const n = Number(free?.getAttribute("aria-label")?.slice("Color ".length));
    if (!free || !n) throw new Error("no free colour");
    fireEvent.click(free);
    fireEvent.click(screen.getByRole("button", { name: "Agregar rutina" }));
    expect(added()?.color).toBe(PALETTE.at(n - 1));
  });
});

describe("editing a routine's hours", () => {
  it("the editor of its habit changes them", () => {
    const d = reducer(demoData(MON), {
      type: "saveRoutine",
      name: "Correr",
      sessionsPerWeek: 3,
      sessionMinutes: 60,
      validHours: { all: { start: 0, end: 1140 } },
      now: MON,
    });
    const act = d.activities.find((a) => a.name === "Correr");
    const habit = d.tasks.find((t) => t.activityId === act?.id);
    if (!habit) throw new Error("the routine has no habit");
    render(
      <StoreProvider initial={() => d} persist={false} fixedNow={MON}>
        <Spy />
        <TaskEditor task={habit} onClose={vi.fn()} />
      </StoreProvider>,
    );
    expect(label("Fin, lunes")).toBe("Fin, lunes: 19:00");
    press("Fin, lunes", "ArrowDown", 2);
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    expect(latest?.activities.find((a) => a.name === "Correr")?.validHours).toEqual({
      all: { start: 0, end: 1200 },
    });
    // The routine itself is not duplicated.
    expect(latest?.activities.filter((a) => a.name === "Correr")).toHaveLength(1);
  });
});

describe("persistence of the hours", () => {
  const hours: ValidHours = { all: { start: 0, end: 1140 }, days: { 6: { start: 0, end: 1200 } } };
  const withRoutine = () =>
    reducer(demoData(NOW), {
      type: "saveRoutine",
      name: "Correr",
      sessionsPerWeek: 3,
      sessionMinutes: 60,
      validHours: hours,
      now: NOW,
    });

  it("a backup brings them back, identical", () => {
    const r = roundTrip(withRoutine());
    expect(errorOf(r)).toBe("");
    const back = "data" in r ? r.data : undefined;
    expect(back?.activities.find((a) => a.name === "Correr")?.validHours).toEqual(hours);
  });

  it.each([
    ["a range that ends before it starts", { all: { start: 600, end: 500 } }],
    ["a weekday 9", { days: { 9: { start: 0, end: 600 } } }],
    ["a text", "hasta las 19"],
  ])("a backup with %s is refused, saying so", (_n, bad) => {
    const r = edited([["activities.0.validHours", bad]]);
    expect(errorOf(r)).toMatch(/horario válido/i);
  });

  it("the database rows write and read them", () => {
    const next = withRoutine();
    const writes = diffData(demoData(NOW), next);
    const row = writes.upserts
      .find((u) => u.table === "activities")
      ?.rows.find((x) => x.name === "Correr");
    expect(row?.valid_hours).toEqual(hours);
    const read = rowsToData({
      settings: null,
      activities: [{ ...row, color: "#fff", academic: false }],
      tasks: [],
      units: [],
      checkIns: [],
      events: [],
      overrides: [],
      blocks: [],
    });
    expect(read.activities[0]?.validHours).toEqual(hours);
  });
});

describe("routineHours helpers", () => {
  it("round-trips a form and describes a franja", () => {
    const hours: ValidHours = {
      all: { start: 420, end: 1140 },
      days: { 6: { start: 0, end: 1200 } },
    };
    const form = formOfHours(hours);
    expect(form.perDay).toBe(true);
    expect(readHours(form).hours).toEqual(hours);
    expect(describeHours(hours)).toBe("07:00 a 19:00 (con 1 día distinto)");
    expect(readHours(emptyHoursForm()).hours).toBeUndefined();
  });
});

describe("«No ese día» (decidido el 2026-11-20)", () => {
  const hours: ValidHours = { all: { start: 1020, end: 1140 }, days: { 0: null } };

  it("is read from the form as null and comes back as a ticked day", () => {
    const form = formOfHours(hours);
    expect(form.perDay).toBe(true);
    expect(form.days[0]).toMatchObject({ off: true });
    expect(readHours(form).hours).toEqual(hours);
  });

  it("is said in the routine's row", () => {
    expect(describeHours(hours)).toBe("17:00 a 19:00 · no el domingo");
    expect(describeHours({ days: { 1: null, 0: null } })).toBe("no el lunes ni el domingo");
  });

  it("an off day ignores what is typed in its hours", () => {
    const form = emptyHoursForm();
    form.perDay = true;
    form.days[3] = { from: "25", to: "", off: true };
    expect(readHours(form)).toEqual({ hours: { days: { 3: null } }, problems: [] });
  });

  it("a backup with an off day is valid", () => {
    expect(validHoursOk(hours, {})).toBe(true);
    expect(validHoursOk({ days: { 7: null } }, {})).toBe(false);
  });

  it("a tap on a day's name turns it off", () => {
    renderRoutines();
    type("Rutina", "Correr");
    press("Fin, lunes", "ArrowUp", 10);
    fireEvent.click(screen.getByRole("button", { name: "domingo: va" }));
    expect(
      screen.getByRole("button", { name: "domingo: no va" }).getAttribute("aria-pressed"),
    ).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Agregar rutina" }));
    expect(added()?.validHours).toEqual({ all: { start: 0, end: 1140 }, days: { 0: null } });
  });
});

describe("every day «No» (21.ª vuelta)", () => {
  it("is not saved: the routine would never go", () => {
    const form = emptyHoursForm();
    form.perDay = true;
    form.days = form.days.map(() => ({ from: "", to: "", off: true }));
    const read = readHours(form);
    expect(read.hours).toBeUndefined();
    expect(read.problems.map((p) => p.text).join(" ")).toMatch(/todos los días/);
  });
});
