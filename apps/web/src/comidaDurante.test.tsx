import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "./App.js";
import { dropBadExtras } from "./backupNamed.js";
import { demoData, TIMEZONE } from "./demo.js";
import { addDays, type MealKind, zonedInstant } from "./engine.js";
import type { AppData, AppEvent } from "./model.js";
import { mealsDuring, mealTimes } from "./planning.js";
import { reducer } from "./store.js";

// A meal eaten during a fixed event: it is not drawn while an event is where it was, and
// comes back there (at the time it had been moved to, or by the usual rules) once that
// time is free. Hernán's example: dinner at 20:00–21:00, events 19–21 and 21–22.

const at = (date: string, hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return zonedInstant(TIMEZONE, date, h * 60 + m);
};
const NOW = at("2026-11-02", "08:00");
const DAY = "2026-11-03";

const busy = (id: string, from: string, to: string, date = DAY): AppEvent => ({
  id,
  title: id,
  start: at(date, from),
  end: at(date, to),
  busy: true,
  source: "demo",
});

/** The demo with only `events`, dinner at 20:00–21:00 every day and no holidays. */
function base(events: AppEvent[]): AppData {
  const d = demoData(NOW);
  const week = d.settings.week.map((day) => ({
    ...day,
    meals: day.meals.map((m) => (m.kind === "cena" ? { ...m, start: 1200, end: 1260 } : m)),
  }));
  const data = {
    ...d,
    events,
    settings: { ...d.settings, week },
    preferences: { holidaysOff: false },
  };
  return reducer(data, { type: "refresh", now: NOW });
}

function mealOf(d: AppData, kind: MealKind, date = DAY) {
  const from = zonedInstant(TIMEZONE, date, 0);
  const to = zonedInstant(TIMEZONE, addDays(date, 1), 0);
  return mealTimes(d, NOW, from, to).find((m) => m.date === date && m.kind === kind);
}

const startOf = (d: AppData, kind: MealKind) => {
  const m = mealOf(d, kind);
  return m?.at ? Math.round((m.at.start - zonedInstant(TIMEZONE, DAY, 0)) / 60_000) : null;
};

const withEvents = (d: AppData, events: AppEvent[]) =>
  reducer({ ...d, events }, { type: "refresh", now: NOW });

/** «Durante el evento», as the meal's bubble does it: where it is now, keeping a moved time. */
function during(d: AppData, kind: MealKind): AppData {
  const m = mealOf(d, kind);
  if (!m?.at) throw new Error(`no ${kind} to eat during an event`);
  const midnight = zonedInstant(TIMEZONE, DAY, 0);
  const minute = (t: number) => Math.round((t - midnight) / 60_000);
  const moved = d.mealChoices?.find((c) => c.date === DAY && c.kind === kind)?.start;
  return reducer(d, {
    type: "mealChoice",
    date: DAY,
    kind,
    during: { start: minute(m.at.start), end: minute(m.at.end) },
    ...(moved !== undefined ? { start: moved } : {}),
    now: NOW,
  });
}

const A = busy("Ensayo", "19:00", "21:00");
const B = busy("Taller", "21:00", "22:00");

describe("a meal eaten during a fixed event", () => {
  it("is not shown while the event is there, and comes back at its usual time when it goes", () => {
    const d = base([A, B]);
    // No free time near 20:00: dinner sits on top of the first event.
    expect(mealOf(d, "cena")?.overlapping).toBe(true);
    expect(startOf(d, "cena")).toBe(1200);
    const eaten = during(d, "cena");
    expect(mealOf(eaten, "cena")).toBeUndefined();
    // Not tied to the event: another event going away changes nothing.
    expect(mealOf(withEvents(eaten, [A]), "cena")).toBeUndefined();
    // The one at its time is gone: back by the usual rules, at 20:00.
    const back = withEvents(eaten, [B]);
    expect(startOf(back, "cena")).toBe(1200);
    expect(mealOf(back, "cena")?.chosen).toBeUndefined();
  });

  it("remembers where it had been moved: back at 21:00, not at its usual 20:00", () => {
    // Moved by hand to 21:00–22:00 (on the second event), then eaten during it.
    const moved = reducer(base([A, B]), {
      type: "mealChoice",
      date: DAY,
      kind: "cena",
      start: 1260,
      now: NOW,
    });
    expect(startOf(moved, "cena")).toBe(1260);
    const eaten = during(moved, "cena");
    expect(mealOf(eaten, "cena")).toBeUndefined();
    // Deleting the first event does not bring it back: the second one is still there.
    expect(mealOf(withEvents(eaten, [B]), "cena")).toBeUndefined();
    // Deleting the second one frees 21:00–22:00: dinner comes back there, as moved.
    const back = withEvents(eaten, [A]);
    expect(startOf(back, "cena")).toBe(1260);
    expect(mealOf(back, "cena")?.chosen).toBe(true);
  });

  it("stays hidden while any event still overlaps where it was", () => {
    const moved = reducer(base([A, B]), {
      type: "mealChoice",
      date: DAY,
      kind: "cena",
      start: 1260,
      now: NOW,
    });
    const eaten = during(moved, "cena");
    // The first event now runs until 21:30, then the second one is deleted.
    const longer = { ...A, end: at(DAY, "21:30") };
    expect(mealOf(withEvents(eaten, [longer, B]), "cena")).toBeUndefined();
    expect(mealOf(withEvents(eaten, [longer]), "cena")).toBeUndefined();
    // Two events at that time (or more): both have to go.
    const two = withEvents(eaten, [B, busy("Llamada", "21:15", "21:45")]);
    expect(mealOf(two, "cena")).toBeUndefined();
    expect(mealOf(withEvents(two, [busy("Llamada", "21:15", "21:45")]), "cena")).toBeUndefined();
    // Once nothing is there any more, it is back where it was.
    expect(startOf(withEvents(eaten, [A]), "cena")).toBe(1260);
  });

  it("works the same for breakfast, lunch and the afternoon snack", () => {
    // Breakfast and lunch with no free time near them: on top of the event.
    const d = base([busy("Jornada", "07:00", "18:00")]);
    let eaten = d;
    for (const kind of ["desayuno", "almuerzo"] as const) {
      expect(mealOf(d, kind)?.overlapping).toBe(true);
      eaten = during(eaten, kind);
      expect(mealOf(eaten, kind)).toBeUndefined();
    }
    const back = withEvents(eaten, []);
    expect(startOf(back, "desayuno")).toBe(450);
    expect(startOf(back, "almuerzo")).toBe(780);
    // A merienda the routine has, eaten during an event too.
    const snack = (x: AppData): AppData => {
      const week = x.settings.week.map((day) => ({
        ...day,
        meals: [...day.meals, { kind: "merienda" as const, start: 1050, end: 1080 }],
      }));
      return reducer({ ...x, settings: { ...x.settings, week } }, { type: "refresh", now: NOW });
    };
    const withSnack = snack(base([busy("Clase", "15:30", "19:30")]));
    expect(startOf(withSnack, "merienda")).toBe(1050);
    const hidden = during(withSnack, "merienda");
    expect(mealOf(hidden, "merienda")).toBeUndefined();
    expect(startOf(withEvents(hidden, []), "merienda")).toBe(1050);
  });

  it("the event's bubble lists it, and a backup keeps it", () => {
    const eaten = during(base([A, B]), "cena");
    expect(mealsDuring(eaten, A).map((m) => m.kind)).toEqual(["cena"]);
    expect(mealsDuring(eaten, B)).toEqual([]);
    // Once shown again (the event gone), no event lists it.
    expect(mealsDuring(withEvents(eaten, [B]), B)).toEqual([]);
    expect(eaten.mealChoices).toEqual([
      { date: DAY, kind: "cena", during: { start: 1200, end: 1260 } },
    ]);
    expect(dropBadExtras({ mealChoices: eaten.mealChoices }).dropped).toEqual([]);
    const bad = [{ date: DAY, kind: "cena", during: { start: 1260, end: 1200 } }];
    expect(dropBadExtras({ mealChoices: bad }).dropped).toEqual(["comidas cambiadas (1)"]);
  });
});

describe("on the calendar", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("critical.mode", "demo");
  });
  afterEach(cleanup);

  const dinner = () => screen.queryByLabelText(/^Cena, mar 20:00/);

  it("offers «Durante» on the meal, hides it, and the event brings it back", () => {
    render(<App fixedNow={NOW} initial={() => base([A, B])} />);
    const pill = dinner();
    if (!pill) throw new Error("dinner is on the calendar");
    fireEvent.click(pill);
    fireEvent.click(screen.getByText("Durante «Ensayo»"));
    expect(dinner()).toBeNull();
    const said = /Cena durante «Ensayo» · vuelve si ese rato queda libre/;
    expect(screen.getByText(said)).toBeTruthy();
    const ensayo = screen.getAllByLabelText(/^Ensayo, mar 19:00 a 21:00/).at(0);
    if (!ensayo) throw new Error("the event is on the calendar");
    fireEvent.click(ensayo);
    expect(screen.getByText("Cena durante este evento")).toBeTruthy();
    fireEvent.click(screen.getByText("Mostrarla"));
    expect(dinner()).toBeTruthy();
  });
});
