// Addresses that come from an external calendar: a new one waits in the Bandeja, forgetting
// one does not bring it back, and the same address written another way is the saved place.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Inbox } from "./components/Inbox.js";
import { Places } from "./components/Places.js";
import { ToastProvider } from "./components/Toast.js";
import { emptyData } from "./demo.js";
import { zonedInstant } from "./engine.js";
import { inboxRows } from "./inbox.js";
import type { AppData, AppEvent, Place } from "./model.js";
import { newSpots, placeOfEvent, unlocated, withPlaces } from "./places.js";
import { reducer, StoreProvider } from "./store.js";

afterEach(cleanup);

/** What a test needs to be there: fails with a name instead of casting. */
function need<T>(x: T | null | undefined, what: string): T {
  if (x === null || x === undefined) throw new Error(`expected ${what}`);
  return x;
}

const tz = "America/Montevideo";
const NOW = zonedInstant(tz, "2026-11-04", 8 * 60);
const casa: Place = { id: "casa", name: "Casa", aliases: [], isHome: true };
const abuela: Place = {
  id: "abu",
  name: "Abuela",
  aliases: [],
  address: "Bvar. Artigas 1234",
  lat: -34.8941,
  lon: -56.1652,
};
const FULL = "Bulevar General Artigas 1234, 11300 Montevideo, Uruguay";
const NEW = "Sala Camacuá, Camacuá 575, Montevideo";

const event = (id: string, title: string, hour: number, location?: string): AppEvent => ({
  id,
  title,
  start: zonedInstant(tz, "2026-11-04", hour * 60),
  end: zonedInstant(tz, "2026-11-04", hour * 60 + 90),
  busy: true,
  location,
  source: "icloud",
});

function data(extra: Partial<AppData> = {}): AppData {
  return {
    ...emptyData(),
    settings: { ...emptyData().settings, timezone: tz },
    places: [casa, abuela],
    travelTimes: [
      { from: "casa", to: "abu", minutes: 18, manual: false },
      { from: "abu", to: "casa", minutes: 18, manual: false },
    ],
    ...extra,
  };
}

describe("the same address written another way", () => {
  it("is the saved place, so nothing is asked", () => {
    const d = data({ events: [event("e1", "Almuerzo", 12, FULL)] });
    expect(placeOfEvent(d, need(d.events.at(0), "the event"))?.id).toBe("abu");
    expect(unlocated(d, d.events, NOW)).toEqual([]);
  });

  it("is the saved place when the calendar's pin is at its door", () => {
    const e = {
      ...event("e1", "Almuerzo", 12, "Casa abuela"),
      pin: { lat: -34.8943, lon: -56.1652 },
    };
    const d = data({ events: [e] });
    expect(placeOfEvent(d, e)?.id).toBe("abu");
    expect(need(withPlaces(d, d.events).at(0), "the event").location).toBe("Abuela");
    expect(unlocated(d, d.events, NOW)).toEqual([]);
  });

  it("drops the duplicate address it had kept", () => {
    const d = data({
      events: [event("e1", "Almuerzo", 12, "Bulevar Artigas 1234, Montevideo")],
      places: [casa, { ...abuela, address: "Rivera 1" }],
      spots: [
        {
          key: "bulevar artigas 1234 montevideo",
          text: "Bulevar Artigas 1234, Montevideo",
          minutes: 20,
        },
      ],
    });
    // Correcting the place's address claims it: the spot goes by itself.
    const next = reducer(d, {
      type: "savePlace",
      place: { ...abuela, address: "Bvar. Artigas 1234" },
      now: NOW,
    });
    expect(next.spots).toEqual([]);
  });
});

describe("a new address timed by itself", () => {
  const timed = () =>
    reducer(data({ events: [event("e2", "Recital", 20, NEW)] }), {
      type: "spots",
      results: [{ text: NEW, minutes: 22 }],
      now: NOW,
    });

  it("waits in the Bandeja while the plan already counts it", () => {
    const d = timed();
    expect(need(d.spots?.at(0), "the spot")).toMatchObject({ minutes: 22, fresh: true });
    expect(newSpots(d, d.events, NOW).map((n) => n.text)).toEqual([NEW]);
    expect(inboxRows(d, NOW).some((r) => r.detail === "Dirección nueva")).toBe(true);
  });

  it("leaves the Bandeja once its minutes are kept, saved or said to be a place", () => {
    const kept = reducer(timed(), {
      type: "keepSpot",
      key: need(timed().spots?.at(0), "the spot").key,
      now: NOW,
    });
    const spot = need(kept.spots?.at(0), "the spot");
    expect(spot.minutes).toBe(22);
    expect(spot.fresh).toBeUndefined();
    expect(newSpots(kept, kept.events, NOW)).toEqual([]);
    const typed = reducer(timed(), { type: "spotMinutes", text: NEW, minutes: 30, now: NOW });
    expect(newSpots(typed, typed.events, NOW)).toEqual([]);
    const placed = reducer(timed(), { type: "locate", text: NEW, placeId: "abu", now: NOW });
    expect(newSpots(placed, placed.events, NOW)).toEqual([]);
  });

  it("is not asked again when timed again after being answered", () => {
    const kept = reducer(timed(), {
      type: "keepSpot",
      key: need(timed().spots?.at(0), "the spot").key,
      now: NOW,
    });
    const again = reducer(kept, { type: "spots", results: [{ text: NEW, minutes: 25 }], now: NOW });
    expect(need(again.spots?.at(0), "the spot").fresh).toBeUndefined();
  });

  it("shows its worked-out minutes on the card, ready to keep", () => {
    render(
      <StoreProvider initial={() => timed()} fixedNow={NOW} persist={false}>
        <ToastProvider>
          <Inbox />
        </ToastProvider>
      </StoreProvider>,
    );
    expect(screen.getByText("Direcciones nuevas")).toBeTruthy();
    expect(screen.getByText(/Calculé 22 min desde casa/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Usar" }));
    expect(screen.queryByText("Direcciones nuevas")).toBeNull();
  });

  it("offers the saved place when its name is taken", () => {
    render(
      <StoreProvider initial={() => timed()} fixedNow={NOW} persist={false}>
        <ToastProvider>
          <Inbox />
        </ToastProvider>
      </StoreProvider>,
    );
    fireEvent.click(screen.getByRole("checkbox", { name: /Guardar como lugar/ }));
    fireEvent.change(screen.getByLabelText("Nombre del lugar"), { target: { value: "abuela" } });
    fireEvent.click(screen.getByRole("button", { name: "Es «Abuela»" }));
    expect(screen.queryByText("Direcciones nuevas")).toBeNull();
  });
});

describe("forgetting an address from the calendar", () => {
  it("does not bring it back: its events go without a trip until counted again", () => {
    const d = reducer(data({ events: [event("e2", "Recital", 20, NEW)] }), {
      type: "spots",
      results: [{ text: NEW, minutes: 22 }],
      now: NOW,
    });
    const gone = reducer(d, {
      type: "forgetSpot",
      key: need(d.spots?.at(0), "the spot").key,
      now: NOW,
    });
    expect(gone.spots).toEqual([]);
    expect(unlocated(gone, gone.events, NOW)).toEqual([]);
    expect(need(withPlaces(gone, gone.events).at(0), "the event").location).toBeUndefined();
    const back = reducer(gone, {
      type: "countTravel",
      text: need(gone.noTravel?.at(0), "the skipped address"),
      now: NOW,
    });
    expect(back.noTravel).toBeUndefined();
    expect(unlocated(back, back.events, NOW)).toHaveLength(1);
  });

  it("can be left half-saved: «Guardar como lugar» has a «Cancelar»", () => {
    const d = data({
      events: [event("e2", "Recital", 20, NEW)],
      spots: [{ key: "sala camacua camacua 575 montevideo", text: NEW, minutes: 22 }],
    });
    render(
      <StoreProvider initial={() => d} fixedNow={NOW} persist={false}>
        <ToastProvider>
          <Places />
        </ToastProvider>
      </StoreProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: `Guardar como lugar ${NEW}` }));
    expect(screen.getByLabelText("Nombre del lugar")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByLabelText("Nombre del lugar")).toBeNull();
    expect(screen.getByRole("button", { name: /^Olvidar / })).toBeTruthy();
  });
});
