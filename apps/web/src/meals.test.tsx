import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "./App.js";
import { demoData, TIMEZONE } from "./demo.js";
import { localParts, overlaps, zonedInstant } from "./engine.js";
import type { AppData, AppEvent } from "./model.js";
import { mealTimes, pinBlock } from "./planning.js";
import { reducer } from "./store.js";

const at = (date: string, hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return zonedInstant(TIMEZONE, date, h * 60 + m);
};
// Monday 2026-11-02, 8:00; holidays off so it is an ordinary week.
const NOW = at("2026-11-02", "08:00");
const stored = (): AppData => JSON.parse(localStorage.getItem("critical.demo.v2") ?? "{}");

const busy = (id: string, date: string, from: string, to: string): AppEvent => ({
  id,
  title: id,
  start: at(date, from),
  end: at(date, to),
  busy: true,
  source: "demo",
});

/** The demo with only `events` in the calendars. */
const withEvents =
  (events: AppEvent[], more: (d: AppData) => Partial<AppData> = () => ({})) =>
  (now: number) => {
    const d = { ...demoData(now), events, preferences: { holidaysOff: false } };
    return { ...d, ...more(d) };
  };

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("critical.mode", "demo");
});
afterEach(cleanup);

const mealPills = () => [...screen.getByTestId("week").querySelectorAll<HTMLElement>(".pill.meal")];
/** The label without the end time («13:00 a 14:00»), which these tests do not care about. */
const strip = (l: string | null | undefined) => l?.replace(/ a \d\d:\d\d(?=,|$)/, "") ?? null;
const labels = () => mealPills().map((p) => strip(p.getAttribute("aria-label")));
const byLabel = (l: string) =>
  screen.getByLabelText((c, el) => strip(el?.getAttribute("aria-label")) === l && c !== undefined);

describe("meals on the calendar", () => {
  it("shows breakfast, lunch and dinner every day, in the meal color", () => {
    render(<App fixedNow={NOW} initial={withEvents([])} />);
    expect(mealPills()).toHaveLength(21);
    expect(labels()).toContain("Desayuno, lun 07:30");
    expect(labels()).toContain("Almuerzo, lun 13:00");
    expect(labels()).toContain("Cena, lun 21:00");
    // One look for all three: the class, not the meal, decides the color.
    expect(new Set(mealPills().map((p) => p.className.replace(/ past| selected/g, "")))).toEqual(
      new Set(["pill meal"]),
    );
  });

  it("moves lunch off a fixed event and never plans study on top of it", () => {
    render(
      <App
        fixedNow={NOW}
        initial={withEvents([busy("Consulta", "2026-11-03", "12:00", "13:30")])}
      />,
    );
    expect(labels()).toContain("Almuerzo, mar 13:30, corrido de las 13:00");
    const lunch = { start: at("2026-11-03", "13:30"), end: at("2026-11-03", "14:30") };
    expect(stored().plan.some((b) => overlaps(b, lunch))).toBe(false);
  });

  it("recalculates lunch around a block pinned on it", () => {
    const pinned = (d: AppData) => {
      const task = d.tasks.find((t) => t.status === "active");
      if (!task) throw new Error("the demo has tasks");
      const block = {
        id: "b",
        taskId: task.id,
        activityId: task.activityId,
        start: at("2026-11-03", "10:00"),
        end: at("2026-11-03", "11:00"),
      };
      return { pins: [pinBlock(block, at("2026-11-03", "13:00"))] };
    };
    const initial = withEvents([], pinned);
    const data = initial(NOW);
    const lunch = mealTimes(data, NOW, at("2026-11-03", "00:00"), at("2026-11-04", "00:00")).find(
      (m) => m.kind === "almuerzo",
    );
    const pin = data.pins?.[0];
    expect(pin && lunch?.at && overlaps(pin, lunch.at)).toBe(false);
    expect(lunch?.at?.start).toBe(pin?.end);
    render(<App fixedNow={NOW} initial={initial} />);
    expect(
      labels().some((l) => l?.startsWith("Almuerzo") && l.includes("corrido de las 13:00")),
    ).toBe(true);
  });

  it("counts a lunch out as that day's lunch", () => {
    const out = { ...busy("Almuerzo con la abuela", "2026-11-07", "12:30", "15:30") };
    render(<App fixedNow={NOW} initial={withEvents([out])} />);
    expect(mealPills()).toHaveLength(20);
    fireEvent.click(screen.getByText("Bandeja"));
    expect(screen.queryByText("Comidas sin lugar")).toBeNull();
  });

  it("explains a moved meal and opens where to change it", () => {
    render(
      <App
        fixedNow={NOW}
        initial={withEvents([busy("Consulta", "2026-11-03", "12:00", "13:30")])}
      />,
    );
    fireEvent.click(byLabel("Almuerzo, mar 13:30, corrido de las 13:00"));
    const bubble = document.querySelector(".bubble") as HTMLElement;
    expect(within(bubble).getByText(/Se corrió de las 13:00/)).toBeTruthy();
    fireEvent.click(within(bubble).getByText(/Cambiar hora y duración/));
    // Straight to «Mi semana», where meal times are set.
    expect(screen.getByRole("dialog", { name: "Mi semana" })).toBeTruthy();
    expect(document.activeElement?.classList.contains("settings-back")).toBe(true);
    fireEvent.click(document.activeElement as HTMLElement);
    expect(document.activeElement?.textContent).toContain("Mi semana");
  });
});

describe("meals with no room", () => {
  it("warns in the inbox and opens that day's week", () => {
    const events = [busy("Jornada", "2026-11-10", "10:00", "17:00")];
    // From Thursday, next Tuesday is within the week ahead.
    render(<App fixedNow={at("2026-11-05", "08:00")} initial={withEvents(events)} />);
    fireEvent.click(screen.getByText("Bandeja"));
    expect(screen.getByText("Comidas sin lugar")).toBeTruthy();
    expect(screen.getByText("Sin lugar para almorzar · mar 10/11")).toBeTruthy();
    expect(screen.getByText(/Todo ocupado cerca\. Quedó a las 13:00/)).toBeTruthy();
    fireEvent.click(screen.getByText("Ver el día"));
    // Next week: lunch every day, Tuesday's on top of the event, at its usual time.
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("9 – 15 novIr a hoy");
    expect(labels().filter((l) => l?.startsWith("Almuerzo"))).toHaveLength(7);
  });

  it("moves a meal that day only, skips it, and undoes it", () => {
    render(<App fixedNow={at("2026-11-02", "08:00")} initial={withEvents([])} />);
    const lunches = () => labels().filter((l) => l?.startsWith("Almuerzo"));
    const monday = () =>
      mealPills().find(
        (p) => strip(p.getAttribute("aria-label")) === "Almuerzo, lun 13:00",
      ) as HTMLElement;
    fireEvent.click(monday());
    fireEvent.change(screen.getByLabelText("Mover a"), { target: { value: "15:30" } });
    fireEvent.click(screen.getByText("Mover"));
    expect(labels()).toContain("Almuerzo, lun 15:30, movido por vos");
    expect(screen.getByText(/Almuerzo a las 15:30, solo ese día/)).toBeTruthy();
    fireEvent.click(screen.getByText("Deshacer"));
    expect(labels()).not.toContain("Almuerzo, lun 15:30, movido por vos");
    fireEvent.click(monday());
    fireEvent.click(screen.getByText("Hoy no almuerzo"));
    // Gone that day but still there, faint, to bring it back.
    expect(lunches().filter((l) => !l?.includes("sacado"))).toHaveLength(6);
    expect(screen.getByText(/Hoy no almuerzo · reacomodá hoy para usar ese rato/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/^Almuerzo sacado ese día, lun 13:00/));
    fireEvent.click(screen.getByText("Volver a ponerlo"));
    expect(lunches().filter((l) => !l?.includes("sacado"))).toHaveLength(7);
    // A meal that already happened cannot be moved or skipped.
    cleanup();
    render(<App fixedNow={at("2026-11-04", "20:00")} initial={withEvents([])} />);
    fireEvent.click(
      mealPills().find(
        (p) => strip(p.getAttribute("aria-label")) === "Almuerzo, lun 13:00",
      ) as HTMLElement,
    );
    expect(screen.getByText("Ya pasó: no se puede mover ni sacar.")).toBeTruthy();
    expect(screen.queryByText("Mover")).toBeNull();
  });
});

describe("a meal moved onto today's study", () => {
  it("asks to replan the day instead of leaving study on top of the meal", () => {
    const now = at("2026-11-03", "08:00");
    const d = reducer(withEvents([])(now), { type: "refresh", now });
    const tz = d.settings.timezone;
    const block = d.plan.find(
      (b) => b.start > now && localParts(tz, b.start).date === "2026-11-03",
    ) as AppData["plan"][number];
    const minute = (block.start - zonedInstant(tz, "2026-11-03", 0)) / 60_000;
    const moved = reducer(d, {
      type: "mealChoice",
      date: "2026-11-03",
      kind: "almuerzo",
      start: minute,
      now,
    });
    expect(moved.proposals.at(-1)?.message).toMatch(/^Una comida quedó encima de /);
    // Answering yes plans the day around the meal.
    const lunch = mealTimes(moved, now, now, at("2026-11-04", "00:00")).find(
      (m) => m.kind === "almuerzo" && m.date === "2026-11-03",
    );
    // The lunch really is where it was put.
    expect(lunch?.at?.start).toBe(zonedInstant(tz, "2026-11-03", minute));
    const after = moved.proposals.at(-1)?.plan ?? [];
    const eating = lunch?.at as { start: number; end: number };
    expect(after.some((b) => b.start > now && overlaps(b, eating))).toBe(false);
  });
});

describe("moving a meal stays within the waking day", () => {
  it("refuses a time before waking or one that runs past bedtime, and Escape closes", () => {
    render(<App fixedNow={at("2026-11-02", "08:00")} initial={withEvents([])} />);
    const dinner = () =>
      mealPills().find(
        (p) => strip(p.getAttribute("aria-label")) === "Cena, mar 21:00",
      ) as HTMLElement;
    fireEvent.click(dinner());
    fireEvent.change(screen.getByLabelText("Mover cena a"), { target: { value: "00:30" } });
    fireEvent.click(screen.getByText("Mover"));
    expect(screen.getByRole("alert").textContent).toMatch(/^Elegí una hora entre las /);
    expect(labels()).toContain("Cena, mar 21:00");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByText("Mover")).toBeNull();
  });
});
