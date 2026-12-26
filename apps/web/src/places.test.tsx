import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Inbox } from "./components/Inbox.js";
import { Places } from "./components/Places.js";
import { ToastProvider } from "./components/Toast.js";
import { applyWrites, diffData } from "./data.js";
import { emptyData } from "./demo.js";
import { MINUTE, zonedInstant } from "./engine.js";
import type { AppData, AppEvent, Place } from "./model.js";
import {
  home,
  minutesBetween,
  missingPairs,
  placeFor,
  placeOfEvent,
  searchPlaces,
  spotKey,
  travelOptions,
  unlocated,
  withPlaces,
} from "./places.js";
import { scheduleInput } from "./planning.js";
import { reducer, StoreProvider, useStore } from "./store.js";

afterEach(cleanup);

const tz = "America/Montevideo";
const NOW = zonedInstant(tz, "2026-11-04", 8 * 60);
const casa: Place = { id: "casa", name: "Casa", aliases: [], isHome: true };
const facu: Place = { id: "facu", name: "Facultad de Ingeniería", aliases: ["FING"] };
const gym: Place = { id: "gym", name: "Gym", aliases: ["Gimnasio Sport"] };

const event = (id: string, title: string, hour: number, location?: string): AppEvent => ({
  id,
  title,
  start: zonedInstant(tz, "2026-11-04", hour * 60),
  end: zonedInstant(tz, "2026-11-04", hour * 60 + 90),
  busy: true,
  location,
  source: "google",
});

function data(extra: Partial<AppData> = {}): AppData {
  return {
    ...emptyData(),
    places: [casa, facu, gym],
    travelTimes: [
      { from: "casa", to: "facu", minutes: 25, manual: false },
      { from: "casa", to: "facu", minutes: 30, manual: true },
      { from: "facu", to: "casa", minutes: 20, manual: false },
    ],
    ...extra,
  };
}

describe("event addresses and search", () => {
  const clara = { id: "c1", name: "Casa de Clara", aliases: [], address: "Rivera 1234" };
  const trabajo = { id: "c2", name: "Trabajo de Clara", aliases: ["Oficina"] };
  const cancha = { id: "c3", name: "Canchas del Parque", aliases: [] };

  it("suggests every place that matches, by name, alias, address or event", () => {
    const d = data({
      places: [casa, facu, clara, trabajo, cancha],
      events: [
        event("f1", "Fútbol 5", 18, "Canchas del Parque"),
        event("f2", "Fútbol 5", 19, "Canchas del Parque"),
      ],
    });
    expect(searchPlaces(d, "clara").map((p) => p.id)).toEqual(["c1", "c2"]);
    expect(searchPlaces(d, "ofi").map((p) => p.id)).toEqual(["c2"]);
    expect(searchPlaces(d, "rivera").map((p) => p.id)).toEqual(["c1"]);
    // Not in its name: found through the events held there.
    expect(searchPlaces(d, "futbol").map((p) => p.id)).toEqual(["c3"]);
    expect(searchPlaces(d, "casa clara").map((p) => p.id)).toEqual(["c1"]);
    expect(searchPlaces(d, "  ")).toEqual([]);
    // An event with a blank address is held at the place its title names.
    const yoga = { ...d, events: [{ ...event("y", "Yoga Gym", 9), location: " " }], places: [gym] };
    expect(searchPlaces(yoga, "yoga").map((p) => p.id)).toEqual(["gym"]);
  });

  it("plans the trip to a timed address without it being a place", () => {
    const d = data({
      events: [event("x", "Inglés", 10, "Instituto Anglo"), event("y", "Fútbol", 18)],
      spots: [
        { key: "instituto anglo", text: "Instituto Anglo", minutes: 15 },
        { key: "futbol", text: "Fútbol", minutes: 20, manual: true },
      ],
    });
    const opts = travelOptions(d);
    const anglo = opts?.resolvePlace("Instituto Anglo") as string;
    expect(anglo).toBe("spot:instituto anglo");
    expect(opts?.travelMinutes("casa", anglo)).toBe(15);
    expect(opts?.travelMinutes(anglo, "facu")).toBe(15);
    // An event without an address takes the minutes typed under its title.
    expect(withPlaces(d, d.events).find((e) => e.id === "y")?.location).toBe("Fútbol");
    expect(unlocated(d, d.events, NOW)).toEqual([]);
    // Not timed yet: asked about, or looked up first when there is an address.
    const fresh = unlocated({ ...d, spots: [] }, d.events, NOW);
    expect(fresh.map((u) => [u.text, u.lookup])).toEqual([
      ["Instituto Anglo", true],
      ["Fútbol", false],
    ]);
    const failed = {
      ...d,
      spots: [{ key: "instituto anglo", text: "Instituto Anglo", failed: true, guessed: true }],
    };
    expect(unlocated(failed, d.events, NOW).find((u) => u.key === "instituto anglo")?.lookup).toBe(
      false,
    );
    // Failed before the server made guesses: one more try, for a suggestion.
    const before = {
      ...d,
      spots: [{ key: "instituto anglo", text: "Instituto Anglo", failed: true }],
    };
    expect(unlocated(before, d.events, NOW).find((u) => u.key === "instituto anglo")?.lookup).toBe(
      true,
    );
  });

  it("keeps typed minutes, saves a spot as a place and forgets stale times", () => {
    let d = data({ events: [event("x", "Inglés", 10, "Instituto Anglo")] });
    d = reducer(d, { type: "spotMinutes", text: "Instituto Anglo", minutes: 12, now: NOW });
    d = reducer(d, {
      type: "spots",
      results: [
        { text: "Instituto Anglo", minutes: 40 },
        { text: "Lejos 1", minutes: null },
      ],
      now: NOW,
    });
    expect(d.spots).toEqual([
      { key: "instituto anglo", text: "Instituto Anglo", minutes: 12, manual: true },
      { key: "lejos 1", text: "Lejos 1", failed: true, guessed: true },
    ]);
    // Answering with a saved place drops the failed lookup.
    d = reducer(d, { type: "locate", text: "Lejos 1", placeId: "gym", now: NOW });
    expect(d.spots?.map((s) => s.key)).toEqual(["instituto anglo"]);

    const saved = reducer(d, {
      type: "saveSpot",
      key: "instituto anglo",
      name: " Anglo ",
      now: NOW,
    });
    const anglo = saved.places?.find((p) => p.name === "Anglo");
    expect(anglo).toMatchObject({ aliases: ["Instituto Anglo"], address: "Instituto Anglo" });
    expect(minutesBetween(saved, "casa", anglo?.id as string)).toBe(12);
    expect(minutesBetween(saved, anglo?.id as string, "casa")).toBe(12);
    expect(saved.spots).toEqual([]);
    expect(reducer(d, { type: "saveSpot", key: "instituto anglo", name: " ", now: NOW })).toBe(d);

    // A new home address makes computed spots stale; typed ones stay.
    const both = reducer(d, {
      type: "spots",
      results: [{ text: "Otro", minutes: 9 }],
      now: NOW,
    });
    const moved = reducer(both, {
      type: "savePlace",
      place: { ...casa, address: "Nueva 1" },
      now: NOW,
    });
    expect(moved.spots?.map((s) => s.key)).toEqual(["instituto anglo"]);
    expect(reducer(moved, { type: "forgetSpot", key: "instituto anglo", now: NOW }).spots).toEqual(
      [],
    );
    // So does unchecking «Mi casa».
    expect(
      reducer(both, {
        type: "savePlace",
        place: { ...casa, isHome: undefined },
        now: NOW,
      }).spots?.map((s) => s.key),
    ).toEqual(["instituto anglo"]);
    expect(reducer(both, { type: "savePlace", place: { ...gym }, now: NOW }).spots).toHaveLength(2);
    // Deleting the home has the same effect.
    expect(
      reducer(both, { type: "deletePlace", placeId: "casa", now: NOW }).spots?.map((s) => s.key),
    ).toEqual(["instituto anglo"]);
    expect(reducer(both, { type: "deletePlace", placeId: "gym", now: NOW }).spots).toHaveLength(2);
  });

  it("treats an address of blanks as none, in the inbox and in the plan", () => {
    const blank = { ...event("b", "Fútbol", 18), location: "   " };
    let d = data({ events: [blank] });
    expect(unlocated(d, d.events, NOW).map((u) => [u.text, u.lookup])).toEqual([["Fútbol", false]]);
    d = reducer(d, { type: "spotMinutes", text: "Fútbol", minutes: 20, now: NOW });
    expect(unlocated(d, d.events, NOW)).toEqual([]);
    expect(withPlaces(d, d.events)[0]?.location).toBe("Fútbol");
    // A saved place named in the title answers it too.
    const gymTitle = data({ events: [{ ...event("g", "Gym", 18), location: " " }] });
    expect(unlocated(gymTitle, gymTitle.events, NOW)).toEqual([]);
    expect(withPlaces(gymTitle, gymTitle.events)[0]?.location).toBe("Gym");
  });

  it("tells apart addresses without Latin letters and keeps minutes in range", () => {
    let d = data();
    d = reducer(d, { type: "spotMinutes", text: "東京駅", minutes: 30.4, now: NOW });
    d = reducer(d, { type: "spotMinutes", text: "Москва", minutes: 5000, now: NOW });
    expect(d.spots).toEqual([
      { key: "東京駅", text: "東京駅", minutes: 30, manual: true },
      { key: "москва", text: "Москва", minutes: 1440, manual: true },
    ]);
    expect(reducer(d, { type: "spotMinutes", text: "x", minutes: -1, now: NOW })).toBe(d);
    expect(reducer(d, { type: "spotMinutes", text: "x", minutes: Number.NaN, now: NOW })).toBe(d);
  });

  it("stores spots with the settings", () => {
    const before = data();
    const after = { ...before, spots: [{ key: "a", text: "A", minutes: 5 }] };
    const writes = diffData(before, after);
    const settings = writes.upserts.find((u) => u.table === "settings");
    expect(settings?.rows[0]).toMatchObject({ state: { spots: after.spots } });
  });
});

describe("places", () => {
  it("matches a location only by its whole name or alias, or its address", () => {
    const places = [casa, facu, gym, { id: "f2", name: "Facultad", aliases: [] }];
    expect(placeFor(places, "FING")?.id).toBe("facu");
    expect(placeFor(places, "facultad de ingenieria")?.id).toBe("facu");
    expect(placeFor(places, "Facultad")?.id).toBe("f2");
    // More words than the name: another place, not this one.
    expect(placeFor(places, "Aula 301, FING")).toBeUndefined();
    expect(placeFor(places, "Facultad de Química")).toBeUndefined();
    expect(placeFor(places, "Gimnasio Sport Centro")).toBeUndefined();
    expect(placeFor(places, "Shopping")).toBeUndefined();
    expect(placeFor(places, undefined)).toBeUndefined();
  });

  it("«Casa de la abuela Marta» no es el lugar «Casa»", () => {
    const home: Place = { id: "casa", name: "Casa", aliases: [], isHome: true };
    const abuela: Place = { id: "abuela", name: "Casa de la abuela Marta", aliases: [] };
    expect(placeFor([home], "Casa de la abuela Marta")).toBeUndefined();
    expect(placeFor([home], "casa")?.id).toBe("casa");
    expect(placeFor([home, abuela], "Casa de la abuela Marta")?.id).toBe("abuela");
    // A title that says «Casa de …» does not take the home either.
    expect(placeFor([home], "Cena en Casa de Clara", true)).toBeUndefined();
    expect(placeFor([home], "Cena en Casa", true)?.id).toBe("casa");
  });

  it("la casa sale solo del interruptor, no del nombre", () => {
    const d = { ...emptyData(), places: [{ id: "c", name: "Casa", aliases: [] }] } as AppData;
    expect(home(d)).toBeUndefined();
    const e = { ...d, places: [{ id: "c", name: "Casa", aliases: [], isHome: true }] } as AppData;
    expect(home(e)?.id).toBe("c");
  });

  it("prefers manual driving times", () => {
    expect(minutesBetween(data(), "casa", "facu")).toBe(30);
    expect(minutesBetween(data(), "facu", "casa")).toBe(20);
    expect(minutesBetween(data(), "casa", "gym")).toBeUndefined();
    expect(home(data())?.id).toBe("casa");
  });

  it("locates events by title and skips the ones marked as no trip", () => {
    const d = data({ noTravel: ["clase online"] });
    const [byTitle, located, online, unknown] = withPlaces(d, [
      event("a", "Gym", 18),
      event("b", "Parcial", 9, "FING"),
      event("c", "Teórico", 11, "Clase online"),
      event("d", "Cumple", 20),
    ]);
    expect(byTitle?.location).toBe("Gym");
    expect(located?.location).toBe("FING");
    expect(online?.location).toBeUndefined();
    expect(unknown?.location).toBeUndefined();
    expect(
      withPlaces({ ...d, places: [facu] }, [event("a", "Gym", 18)])[0]?.location,
    ).toBeUndefined();
  });

  it("reserves the drive to and from an event in the plan", () => {
    const d = data({ events: [event("b", "Clase", 10, "FING")] });
    const input = scheduleInput(d, NOW, []);
    const opts = travelOptions(d);
    expect(opts?.home).toBe("casa");
    expect(opts?.marginMinutes).toBe(d.settings.travelMarginMinutes);
    expect(input.travel?.resolvePlace("FING")).toBe("facu");
    expect(input.travel?.travelMinutes("casa", "facu")).toBe(30);
    expect(travelOptions({ ...d, places: [facu] })).toBeUndefined();
  });

  it("deletes an address but keeps its minutes on the event, and undoes it", () => {
    let d = data({
      events: [
        event("x", "Inglés", 10, "Instituto Anglo"),
        event("y", "Inglés", 12, "Instituto Anglo"),
      ],
    });
    d = reducer(d, { type: "spotMinutes", text: "Instituto Anglo", minutes: 20, now: NOW });
    const spot = d.spots?.[0] as NonNullable<AppData["spots"]>[number];
    // «y» already kept minutes of its own: they stay.
    d = { ...d, eventTravel: { y: { minutes: 35, key: "instituto anglo" } } };
    const before = { x: undefined, y: d.eventTravel?.y };
    const dropped = reducer(d, { type: "dropSpotAddress", key: "instituto anglo", now: NOW });
    expect(dropped.spots).toEqual([]);
    expect(dropped.eventTravel).toEqual({
      x: { minutes: 20, key: "instituto anglo" },
      y: { minutes: 35, key: "instituto anglo" },
    });
    // The undo history keeps what the save replaced; the data itself no longer has it.
    expect(JSON.stringify({ ...dropped, planHistory: undefined })).not.toContain(
      '"text":"Instituto Anglo"',
    );
    // The plan still drives there and back, and nobody asks where it is.
    const located = withPlaces(dropped, dropped.events)[0]?.location as string;
    const opts = travelOptions(dropped);
    const place = opts?.resolvePlace(located) as string;
    expect(opts?.travelMinutes("casa", place)).toBe(20);
    expect(unlocated(dropped, dropped.events, NOW)).toEqual([]);
    // Without known minutes there is nothing to keep.
    const untimed = { ...d, spots: [{ key: "instituto anglo", text: "Instituto Anglo" }] };
    expect(reducer(untimed, { type: "dropSpotAddress", key: "instituto anglo", now: NOW })).toBe(
      untimed,
    );
    const back = reducer(dropped, { type: "restoreSpot", spot, before, now: NOW });
    expect(back.spots).toEqual(d.spots);
    expect(back.eventTravel).toEqual({ y: { minutes: 35, key: "instituto anglo" } });
    // A newer address for the same text is not replaced by the undo.
    const newer = { ...dropped, spots: [{ ...spot, minutes: 50 }] };
    expect(reducer(newer, { type: "restoreSpot", spot, before, now: NOW }).spots).toEqual(
      newer.spots,
    );
  });

  it("replaces minutes kept for an older address when the new one is deleted, and undoes it", () => {
    const stale = { minutes: 20, key: "viejo lugar" };
    const spot = { key: "nuevo lugar", text: "Nuevo lugar", minutes: 30, manual: true };
    const d = data({
      events: [event("x", "Inglés", 10, "Nuevo lugar")],
      spots: [spot],
      eventTravel: { x: stale },
    });
    const dropped = reducer(d, { type: "dropSpotAddress", key: "nuevo lugar", now: NOW });
    expect(dropped.eventTravel).toEqual({ x: { minutes: 30, key: "nuevo lugar" } });
    const back = reducer(dropped, { type: "restoreSpot", spot, before: { x: stale }, now: NOW });
    expect(back.eventTravel).toEqual({ x: stale });
    expect(back.spots).toEqual([spot]);
  });

  it("drops kept minutes once the event moves, and keeps real «event:» addresses", () => {
    const kept = { x: { minutes: 20, key: "instituto anglo" } };
    const moved = data({ events: [event("x", "Inglés", 10, "Otro lado")], eventTravel: kept });
    expect(withPlaces(moved, moved.events)[0]?.location).toBe("Otro lado");
    expect(unlocated(moved, moved.events, NOW).map((u) => u.text)).toEqual(["Otro lado"]);
    // A saved place that now names it wins over the kept minutes.
    const claimed = data({
      events: [event("x", "Inglés", 10, "Instituto Anglo")],
      eventTravel: kept,
      places: [casa, { ...gym, aliases: ["Instituto Anglo"] }],
    });
    expect(withPlaces(claimed, claimed.events)[0]?.location).toBe("Instituto Anglo");
    // An address that happens to start with «event:» is still just an address.
    const odd = data({
      events: [event("h", "Turno", 10, "event:Hospital")],
      spots: [{ key: "event hospital", text: "event:Hospital", minutes: 15 }],
    });
    const opts = travelOptions(odd);
    const place = opts?.resolvePlace("event:Hospital") as string;
    expect(opts?.travelMinutes("casa", place)).toBe(15);
  });

  it("writes kept minutes with the rest of the state", () => {
    const before = data();
    const after = { ...before, eventTravel: { x: { minutes: 20, key: "a" } } };
    expect(JSON.stringify(diffData(before, after))).toContain("eventTravel");
  });

  it("offers «Eliminar lugar» for a timed address, with undo", () => {
    render(
      <ToastProvider>
        <StoreProvider
          initial={() =>
            data({
              events: [event("x", "Inglés", 10, "Instituto Anglo")],
              spots: [
                { key: "instituto anglo", text: "Instituto Anglo", minutes: 20, manual: true },
              ],
            })
          }
          persist={false}
          fixedNow={NOW}
        >
          <Places />
          <Spots />
        </StoreProvider>
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText("Eliminar lugar"));
    expect(
      screen.getByText(/Dirección borrada · los 20 min de traslado quedan en el evento/),
    ).toBeTruthy();
    expect(screen.queryByText("Instituto Anglo")).toBeNull();
    // The kept minutes stay visible, to change or forget later.
    expect(screen.getByText("Traslados de eventos sin dirección")).toBeTruthy();
    expect(screen.getByLabelText("Minutos desde casa para Inglés, mié 4/11")).toBeTruthy();
    fireEvent.click(screen.getByText("Deshacer"));
    expect(screen.getByText("Instituto Anglo")).toBeTruthy();
    // «Olvidar» can be undone too.
    fireEvent.click(screen.getByLabelText("Olvidar Instituto Anglo y sus minutos"));
    // Forgotten, it does not come back to be timed: it waits under «Sin traslado».
    expect(screen.queryByLabelText("Olvidar Instituto Anglo y sus minutos")).toBeNull();
    expect(screen.getByLabelText("Volver a contar el traslado de Instituto Anglo")).toBeTruthy();
    fireEvent.click(screen.getByText("Deshacer"));
    expect(screen.getByLabelText("Olvidar Instituto Anglo y sus minutos")).toBeTruthy();
    expect(screen.queryByLabelText("Volver a contar el traslado de Instituto Anglo")).toBeNull();
  });

  it("forgets the minutes kept from an address with it, and undoes both", () => {
    const spot = { key: "instituto anglo", text: "Instituto Anglo", minutes: 20, manual: true };
    const kept = { x: { minutes: 35, key: "instituto anglo" }, z: { minutes: 9, key: "otro" } };
    const d = data({
      events: [event("x", "Inglés", 10, "Instituto Anglo")],
      spots: [spot],
      eventTravel: kept,
    });
    const gone = reducer(d, { type: "forgetSpot", key: "instituto anglo", now: NOW });
    expect(gone.spots).toEqual([]);
    expect(gone.eventTravel).toEqual({ z: kept.z });
    const back = reducer(gone, { type: "restoreSpot", spot, before: { x: kept.x }, now: NOW });
    expect(back.spots).toEqual([spot]);
    expect(back.eventTravel).toEqual(kept);
  });

  it("keeps no minutes for an event a saved place already names", () => {
    const d = data({
      events: [event("x", "Inglés", 10, "Instituto Anglo")],
      places: [casa, { ...gym, aliases: ["Instituto Anglo"] }],
      spots: [{ key: "instituto anglo", text: "Instituto Anglo", minutes: 20 }],
    });
    const dropped = reducer(d, { type: "dropSpotAddress", key: "instituto anglo", now: NOW });
    expect(dropped.eventTravel ?? {}).toEqual({});
  });

  it("changes or forgets the minutes kept for an event", () => {
    const d = data({
      events: [event("x", "Inglés", 10, "Instituto Anglo")],
      eventTravel: { x: { minutes: 20, key: "instituto anglo" } },
    });
    const changed = reducer(d, {
      type: "eventTravelMinutes",
      eventId: "x",
      minutes: 33.4,
      now: NOW,
    });
    expect(changed.eventTravel).toEqual({ x: { minutes: 33, key: "instituto anglo" } });
    expect(reducer(d, { type: "eventTravelMinutes", eventId: "x", minutes: -1, now: NOW })).toBe(d);
    const gone = reducer(d, { type: "eventTravelMinutes", eventId: "x", minutes: null, now: NOW });
    expect(gone.eventTravel).toEqual({});
    expect(unlocated(gone, gone.events, NOW).map((u) => u.text)).toEqual(["Instituto Anglo"]);
  });

  it("asks once per unknown place, only for upcoming busy events", () => {
    const d = data();
    const asked = unlocated(
      d,
      [
        event("1", "Inglés", 9, "Instituto Anglo"),
        {
          ...event("2", "Inglés", 9, "Instituto Anglo"),
          id: "2",
          start: NOW + 86_400_000,
          end: NOW + 86_400_000 + 3_600_000,
        },
        event("3", "Juntada", 21),
        event("4", "Clase", 10, "FING"),
        { ...event("5", "Feriado", 0), allDay: true },
        { ...event("6", "Libre", 15), busy: false },
        { ...event("7", "Pasado", 6), end: NOW - MINUTE },
      ],
      NOW,
    );
    expect(asked.map((a) => a.text)).toEqual(["Instituto Anglo", "Juntada"]);
    expect(unlocated({ ...d, places: [] }, [event("1", "X", 9, "Y")], NOW)).toEqual([]);
  });

  it("learns an event's place, or that it needs no trip", () => {
    let d = reducer(data(), { type: "locate", text: "Instituto Anglo", placeId: "facu", now: NOW });
    expect(d.places?.find((p) => p.id === "facu")?.aliases).toEqual(["FING", "Instituto Anglo"]);
    d = reducer(d, { type: "locate", text: "Juntada en lo de Juan", placeId: null, now: NOW });
    expect(d.noTravel).toEqual(["juntada en lo de juan"]);
  });

  it("drops computed times of a place whose address changed, and writes the deletion", async () => {
    const before = data();
    const moved = reducer(before, {
      type: "savePlace",
      place: { ...facu, address: "Otra dirección 123" },
      now: NOW,
    });
    expect(moved.travelTimes).toEqual([{ from: "casa", to: "facu", minutes: 30, manual: true }]);
    const w = diffData(before, moved);
    expect(w.deletes).toContainEqual({ table: "travel_times", ids: ["facu>casa>computed"] });
    const deleted: unknown[][] = [];
    const client = {
      from: () => ({
        select: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }),
        upsert: async () => ({ error: null }),
        insert: () => Promise.resolve({ error: null }),
        delete: () => {
          const filters: unknown[] = [];
          const query = Object.assign(Promise.resolve({ error: null }), {
            eq: (_c: string, v: unknown) => {
              filters.push(v);
              if (filters.length === 1) deleted.push(filters);
              return query;
            },
            in: async () => ({ error: null }),
          });
          return query;
        },
      }),
    };
    await applyWrites(client as never, w);
    // Only while still computed: a manual time written elsewhere survives.
    expect(deleted).toEqual([["facu", "casa", false]]);
    // Same address: nothing is dropped.
    expect(
      reducer(before, { type: "savePlace", place: { ...facu }, now: NOW }).travelTimes,
    ).toEqual(before.travelTimes);
  });

  it("keeps one home, and forgets a deleted place's times", () => {
    let d = reducer(data(), { type: "savePlace", place: { ...gym, isHome: true }, now: NOW });
    expect(d.places?.filter((p) => p.isHome).map((p) => p.id)).toEqual(["gym"]);
    d = reducer(d, { type: "travelTime", from: "gym", to: "facu", minutes: 12, now: NOW });
    expect(minutesBetween(d, "gym", "facu")).toBe(12);
    d = reducer(d, { type: "deletePlace", placeId: "facu", now: NOW });
    expect(d.travelTimes?.some((t) => t.from === "facu" || t.to === "facu")).toBe(false);
  });
});

function Spots() {
  const { data } = useStore();
  return <output data-testid="spots">{JSON.stringify(data.spots ?? [])}</output>;
}

function Probe() {
  const { data } = useStore();
  return <output data-testid="places">{JSON.stringify(data.places)}</output>;
}

describe("places screens", () => {
  it("adds a place and edits a driving time", async () => {
    render(
      <StoreProvider initial={() => data()} persist={false} fixedNow={NOW}>
        <Places />
        <Probe />
      </StoreProvider>,
    );
    fireEvent.click(screen.getByText("Agregar lugar"));
    fireEvent.change(screen.getByPlaceholderText("Facu"), { target: { value: "Trabajo" } });
    fireEvent.change(screen.getByPlaceholderText("FING, Facultad"), {
      target: { value: "Oficina, WeWork" },
    });
    await act(async () => {
      fireEvent.click(screen.getByText("Guardar"));
    });
    const saved = JSON.parse(screen.getByTestId("places").textContent ?? "[]") as Place[];
    expect(saved.at(-1)).toMatchObject({ name: "Trabajo", aliases: ["Oficina", "WeWork"] });

    // Only the trips in use are listed: another one is typed by hand.
    expect(screen.queryByLabelText("Minutos de Casa a Gym")).toBeNull();
    fireEvent.change(screen.getByLabelText("Desde"), { target: { value: "casa" } });
    fireEvent.change(screen.getByLabelText("Hasta"), { target: { value: "gym" } });
    const input = screen.getByLabelText("Minutos nuevos de Casa a Gym") as HTMLInputElement;
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "15" } });
    await act(async () => {
      fireEvent.blur(input);
    });
    expect((screen.getByLabelText("Minutos de Casa a Gym") as HTMLInputElement).value).toBe("15");
    // Focusing and leaving without typing keeps a computed time computed.
    const computed = screen.getByLabelText("Minutos de Facultad de Ingeniería a Casa");
    fireEvent.focus(computed);
    await act(async () => {
      fireEvent.blur(computed);
    });
    expect(screen.getByText(/Facultad de Ingeniería → Casa/).textContent).toContain("calculado");
  });

  it("waits for the server to time an address before asking", () => {
    render(
      <StoreProvider
        initial={() => data({ events: [event("x", "Inglés", 10, "Instituto Anglo")] })}
        persist={false}
        fixedNow={NOW}
      >
        <Inbox />
      </StoreProvider>,
    );
    expect(screen.getByText("Calculando el traslado a «Instituto Anglo»…")).toBeTruthy();
    expect(screen.queryByLabelText("Lugar de Inglés")).toBeNull();
  });

  it("asks where an event is, finding saved places as you type", async () => {
    localStorage.clear();
    render(
      <StoreProvider
        initial={() => data({ events: [event("x", "Inglés", 10, "Instituto Anglo")] })}
        persist
        fixedNow={NOW}
      >
        <Inbox />
        <Probe />
      </StoreProvider>,
    );
    expect(screen.getByText("¿Dónde es?")).toBeTruthy();
    const search = screen.getByLabelText("Lugar de Inglés");
    fireEvent.change(search, { target: { value: "ingen" } });
    expect(screen.getByRole("button", { name: /Facultad de Ingeniería/ })).toBeTruthy();
    fireEvent.change(search, { target: { value: "nada que ver" } });
    expect(screen.getByText("Ningún lugar guardado coincide.")).toBeTruthy();
    fireEvent.change(search, { target: { value: "fing" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Facultad de Ingeniería/ }));
    });
    expect(screen.queryByText("¿Dónde es?")).toBeNull();
    expect(screen.getByTestId("places").textContent).toContain("Instituto Anglo");
  });

  it("explains the minutes format, and why «Usar» is off for 1441", () => {
    render(
      <StoreProvider
        initial={() => data({ events: [event("x", "Inglés", 10, "Instituto Anglo")] })}
        fixedNow={NOW}
      >
        <Inbox />
      </StoreProvider>,
    );
    const field = screen.getByLabelText("O desde casa (min)");
    // Described by its help text, even for a place name with spaces.
    expect(field.getAttribute("aria-describedby")).not.toMatch(/\s/);
    expect(
      document.getElementById(field.getAttribute("aria-describedby") ?? "")?.textContent,
    ).toMatch(/Minutos de 0 a 1440/);
    fireEvent.change(field, { target: { value: "1441" } });
    expect(screen.getByRole("alert").textContent).toMatch(/de 0 a 1440/);
    expect((screen.getByRole("button", { name: "Usar" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(field, { target: { value: "12,5" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the server's suggestion for an address it did not find as written", () => {
    let d = data({ events: [event("x", "Muestra", 20, "Sala Camacuá 575")] });
    d = reducer(d, {
      type: "spots",
      results: [
        { text: "Sala Camacuá 575", minutes: null, suggested: 9.6, basis: " Camacuá 575 " },
        { text: "Sin base", minutes: null, suggested: 9 },
      ],
      now: NOW,
    });
    expect(d.spots).toEqual([
      {
        key: spotKey("Sala Camacuá 575"),
        text: "Sala Camacuá 575",
        failed: true,
        guessed: true,
        suggested: 10,
        basis: "Camacuá 575",
      },
      { key: spotKey("Sin base"), text: "Sin base", failed: true, guessed: true },
    ]);
    // Only offered: the plan still has no minutes for it.
    expect(unlocated(d, d.events, NOW).map((u) => [u.text, u.lookup])).toEqual([
      ["Sala Camacuá 575", false],
    ]);
  });

  it("puts the suggestion in the minutes field, ready for «Usar»", async () => {
    const text = "Sala Camacuá Camacuá 575, Montevideo";
    render(
      <StoreProvider
        initial={() =>
          data({
            events: [event("x", "Muestra", 20, text)],
            spots: [
              {
                key: spotKey(text),
                text,
                failed: true,
                guessed: true,
                suggested: 11,
                basis: "Camacuá 575, Montevideo",
              },
            ],
          })
        }
        fixedNow={NOW}
      >
        <Inbox />
        <Spots />
      </StoreProvider>,
    );
    const field = screen.getByLabelText("O desde casa (min) para Muestra");
    expect(field).toHaveProperty("value", "11");
    expect(screen.getByText(/no la encontré exacta/)).toBeTruthy();
    expect(document.getElementById(field.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
      "Sugerido: lo que tardás hasta «Camacuá 575, Montevideo». Revisalo y tocá «Usar».",
    );
    // Typing replaces it, and the help goes back to the format.
    fireEvent.change(field, { target: { value: "" } });
    expect(field).toHaveProperty("value", "");
    expect(
      document.getElementById(field.getAttribute("aria-describedby") ?? "")?.textContent,
    ).toMatch(/Minutos de 0 a 1440/);
    fireEvent.change(field, { target: { value: "14" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Usar" }));
    });
    expect(screen.getByTestId("spots").textContent).toContain('"minutes":14');
    expect(screen.getByTestId("spots").textContent).toContain('"manual":true');
  });

  it("uses the suggestion as it is with one tap", async () => {
    const text = "Sala Camacuá 575";
    render(
      <StoreProvider
        initial={() =>
          data({
            events: [event("x", "Muestra", 20, text)],
            spots: [
              {
                key: spotKey(text),
                text,
                failed: true,
                guessed: true,
                suggested: 11,
                basis: "Camacuá 575",
              },
            ],
          })
        }
        fixedNow={NOW}
      >
        <Inbox />
        <Spots />
      </StoreProvider>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Usar" }));
    });
    expect(screen.queryByText("¿Dónde es?")).toBeNull();
    expect(screen.getByTestId("spots").textContent).toContain('"minutes":11');
  });

  it("takes minutes for an event and saves the place only if asked", async () => {
    localStorage.clear();
    render(
      <StoreProvider
        initial={() =>
          data({
            events: [event("x", "Inglés", 10, "Instituto Anglo"), event("y", "Fútbol", 18)],
          })
        }
        persist
        fixedNow={NOW}
      >
        <Inbox />
        <Probe />
        <Spots />
      </StoreProvider>,
    );
    const [first, second] = screen.getAllByLabelText("O desde casa (min)");
    fireEvent.change(first as HTMLElement, { target: { value: "15" } });
    await act(async () => {
      fireEvent.click(screen.getAllByRole("button", { name: "Usar" })[0] as HTMLElement);
    });
    // Used for the trip, not saved as a place.
    expect(screen.getByTestId("spots").textContent).toContain('"minutes":15');
    expect(screen.getByTestId("places").textContent).not.toContain("Instituto Anglo");

    fireEvent.change(second as HTMLElement, { target: { value: "20" } });
    fireEvent.click(screen.getByLabelText("Guardar como lugar"));
    const usar = screen.getByRole("button", { name: "Usar" }) as HTMLButtonElement;
    // A place needs a name.
    expect(usar.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Nombre del lugar"), { target: { value: "Cancha" } });
    await act(async () => {
      fireEvent.click(usar);
    });
    expect(screen.queryByText("¿Dónde es?")).toBeNull();
    expect(screen.getByTestId("places").textContent).toContain('"name":"Cancha"');
    expect(screen.getByTestId("spots").textContent).not.toContain("Fútbol");
  });

  it("marks an event as needing no trip", async () => {
    localStorage.clear();
    render(
      <StoreProvider
        initial={() => data({ events: [event("x", "Zoom", 10)] })}
        persist
        fixedNow={NOW}
      >
        <Inbox />
      </StoreProvider>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "No hace falta traslado" }));
    });
    expect(screen.queryByText("¿Dónde es?")).toBeNull();
  });
});

describe("spotKey y nombres", () => {
  it("los emojis distinguen direcciones que sin ellos coinciden", async () => {
    const { spotKey, nameTaken } = await import("./places.js");
    expect(spotKey("🏠🎉 de 👵")).not.toBe(spotKey("💼 de 🏢"));
    expect(spotKey("Casa  de Clara")).toBe("casa de clara");
    expect(nameTaken([{ id: "a", name: "Casa", aliases: [] }], " casa ")).toBe(true);
    expect(nameTaken([{ id: "a", name: "Casa", aliases: [] }], "Casa", "a")).toBe(false);
  });
  it("la dirección exacta de un lugar lo encuentra", async () => {
    const { placeFor } = await import("./places.js");
    const p = { id: "a", name: "Casa", aliases: [], address: "Julio Herrera 565" };
    expect(placeFor([p], "julio herrera 565")?.id).toBe("a");
  });
});

describe("claves viejas y direcciones", () => {
  it("re-clava los spots guardados antes de los emojis, dejando el manual", async () => {
    const { rekeySpots, spotKey, placeFor } = await import("./places.js");
    const d = {
      ...emptyData(),
      spots: [
        { key: "casa", text: "🏠 Casa", minutes: 5 },
        { key: "casa", text: "Casa", minutes: 9, manual: true },
      ],
    } as AppData;
    const r = rekeySpots(d);
    expect(r.spots?.map((s) => s.key).sort()).toEqual([spotKey("🏠 Casa"), "casa"].sort());
    expect(rekeySpots(r)).toBe(r);
    // Same key already twice: the manual one wins in either order.
    const dup = (list: AppData["spots"]) => rekeySpots({ ...d, spots: list });
    const auto = { key: "casa", text: "Casa", minutes: 5 };
    const hand = { key: "casa", text: "Casa", minutes: 9, manual: true };
    expect(dup([auto, hand]).spots).toEqual([hand]);
    expect(dup([hand, auto]).spots).toEqual([hand]);
    const gym = { id: "g", name: "Gym", aliases: [] };
    const centro = { id: "c", name: "Otro", aliases: [], address: "Centro" };
    expect(placeFor([gym, centro], "Gym Centro")).toBeUndefined();
    expect(placeFor([gym, centro], "Centro")?.id).toBe("c");
  });
});

describe("replace con claves viejas", () => {
  it("migra los spots antes de planificar", async () => {
    const { reducer } = await import("./store.js");
    const old = {
      ...emptyData(),
      spots: [{ key: "casa", text: "🏠 Casa", minutes: 7, manual: true }],
    } as AppData;
    const r = reducer(emptyData(), { type: "replace", data: old, now: 0 } as never);
    expect(r.spots?.[0]?.key).not.toBe("casa");
  });
});

describe("places: largo de nombre y dirección al guardar", () => {
  it("un nombre o una dirección pegados de más no se guardan", async () => {
    render(
      <StoreProvider initial={() => data()} persist={false} fixedNow={NOW}>
        <Places />
        <Probe />
      </StoreProvider>,
    );
    fireEvent.click(screen.getByText("Agregar lugar"));
    // fireEvent skips the input's maxLength, as a paste or a restored draft does.
    fireEvent.change(screen.getByPlaceholderText("Facu"), { target: { value: "N".repeat(61) } });
    await act(async () => {
      fireEvent.click(screen.getByText("Guardar"));
    });
    expect(screen.getByText(/El nombre tiene como máximo 60 caracteres/)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("Facu"), { target: { value: "Largo" } });
    const address = screen.getByLabelText(/Dirección/) as HTMLInputElement;
    fireEvent.change(address, { target: { value: "D".repeat(201) } });
    await act(async () => {
      fireEvent.click(screen.getByText("Guardar"));
    });
    expect(screen.getByText(/La dirección tiene como máximo 200 caracteres/)).toBeTruthy();
    const saved = JSON.parse(screen.getByTestId("places").textContent ?? "[]") as Place[];
    expect(saved.some((p) => p.name === "Largo" || p.name.length > 60)).toBe(false);
    fireEvent.change(address, { target: { value: "D".repeat(200) } });
    await act(async () => {
      fireEvent.click(screen.getByText("Guardar"));
    });
    const after = JSON.parse(screen.getByTestId("places").textContent ?? "[]") as Place[];
    expect(after.at(-1)).toMatchObject({ name: "Largo" });
  });
});

describe("renaming a saved place (35.ª vuelta)", () => {
  const fran: Place = {
    id: "fran",
    name: "Casa Fran",
    aliases: ["juntada"],
    address: "Bulevar Artigas 1500, Montevideo",
    lat: -34.9,
    lon: -56.17,
  };
  const studyAt = event("fr", "Estudiar en lo de Fran", 15, "Casa Fran");
  const world = () => data({ places: [casa, fran], events: [studyAt] });
  const rename = (d: AppData, name: string, aliases = fran.aliases) =>
    reducer(d, { type: "savePlace", place: { ...fran, name, aliases }, now: NOW });

  it("keeps its events linked: the old name becomes an alias", () => {
    const renamed = rename(world(), "Lo de Fran");
    const place = renamed.places?.find((p) => p.id === "fran");
    expect(place?.aliases).toEqual(["juntada", "Casa Fran"]);
    const kept = renamed.events.find((e) => e.id === "fr");
    expect(kept && placeOfEvent(renamed, kept)?.id).toBe("fran");
    expect(unlocated(renamed, renamed.events, NOW)).toEqual([]);
  });

  it("adds nothing for a change of case, a repeated alias or a name another place has", () => {
    expect(rename(world(), "CASA FRAN").places?.find((p) => p.id === "fran")?.aliases).toEqual([
      "juntada",
    ]);
    const had = rename(world(), "Lo de Fran", ["Casa Fran"]);
    expect(had.places?.find((p) => p.id === "fran")?.aliases).toEqual(["Casa Fran"]);
    const other: Place = { id: "otro", name: "Otro", aliases: ["casa fran"] };
    const taken = rename(data({ places: [casa, fran, other], events: [studyAt] }), "Lo de Fran");
    expect(taken.places?.find((p) => p.id === "fran")?.aliases).toEqual(["juntada"]);
  });
});

describe("coordinates for the bus (35.ª vuelta)", () => {
  it("looks up a place with an address and no coordinates even when its minutes are known", () => {
    const fran: Place = {
      id: "fran",
      name: "Casa Fran",
      aliases: [],
      address: "Bulevar Artigas 1500",
      travelMode: "bus",
    };
    const located: Place = { ...casa, lat: -34.9, lon: -56.2 };
    const d = data({
      places: [located, fran],
      events: [event("fr", "Estudiar", 15, "Casa Fran")],
      travelTimes: [
        { from: "casa", to: "fran", minutes: 20, manual: true },
        { from: "fran", to: "casa", minutes: 20, manual: true },
      ],
    });
    expect(missingPairs(d, NOW)).toEqual([
      { from: "casa", to: "fran" },
      { from: "fran", to: "casa" },
    ]);
    // By car it needs none.
    const car = { ...d, places: [located, { ...fran, travelMode: undefined }] };
    expect(missingPairs(car, NOW)).toEqual([]);
    const done = { ...d, places: [located, { ...fran, lat: -34.9, lon: -56.17 }] };
    expect(missingPairs(done, NOW)).toEqual([]);
  });
});
