// Saved places and event addresses, what the calendars turn into, and materias with their
// rutinas.
import * as fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { exportJson, parseBackup } from "../backup.js";
import { importFromCalendars, normalize } from "../calendars.js";
import { demoData, emptyData, TIMEZONE } from "../demo.js";
import { addDays, zonedInstant } from "../engine.js";
import { NAME_MAX, stripBidi } from "../limits.js";
import type { AppData, AppEvent, AppTask, Place } from "../model.js";
import {
  aliasTaken,
  drivingMinutes,
  missingPairs,
  nameTaken,
  newSpots,
  placeFor,
  sameName,
  spotKey,
  travelOptions,
  unlocated,
} from "../places.js";
import { sameAddress } from "../sameAddress.js";
import { type Action, reducer } from "../store.js";
import { isNoSubject, splitRoutines, subjectsOf } from "../subjects.js";
import { pastSubjectIds } from "../subjectTerm.js";
import { BIDI, INVISIBLES, instantArb, NOW } from "./kitE.js";

const SLOW = 60_000;
const DAY = 86_400_000;

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

const backupTakes = (data: AppData) => {
  expect(parseBackup(exportJson(data, NOW))).not.toHaveProperty("error");
};

// ---- Names, aliases and addresses ----------------------------------------------------------

const NAMES = ["Casa", "Facu", "Club Náutico", "Gym Centro", "Trabajo de Ana", "Ñandú 2"];
const nameArb = fc.constantFrom(...NAMES);

const unaccented = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "");

/** The same name written another way: capitals, accents, spaces and invisible characters. */
const variantArb = fc.record({
  upper: fc.boolean(),
  accents: fc.boolean(),
  pad: fc.constantFrom("", " ", "   "),
  hidden: fc.constantFrom("", ...INVISIBLES.filter((c) => c.codePointAt(0) !== 0)),
});
function vary(name: string, v: { upper: boolean; accents: boolean; pad: string; hidden: string }) {
  const cased = v.upper ? name.toUpperCase() : name.toLowerCase();
  const text = v.accents ? cased : unaccented(cased);
  return `${v.pad}${v.hidden}${text.replace(/ /g, ` ${v.pad}`)}${v.hidden}${v.pad}`;
}

const place = (id: string, name: string, extra: Partial<Place> = {}): Place => ({
  id,
  name,
  aliases: [],
  ...extra,
});

describe("lugares: nombres y alias", () => {
  // PRs: #103, #246
  it("un nombre o alias de otro lugar se reconoce aunque se escriba distinto", async () => {
    await fc.assert(
      fc.property(nameArb, nameArb, variantArb, fc.boolean(), (name, alias, v, asAlias) => {
        const places = [place("a", name, { aliases: [`${alias} bis`] })];
        const typed = vary(asAlias ? `${alias} bis` : name, v);
        expect(aliasTaken(places, `otro, ${typed}`)).toBe(typed.trim());
        expect(aliasTaken(places, typed, "a")).toBeUndefined();
        expect(nameTaken(places, vary(name, v))).toBe(true);
        expect(nameTaken(places, name, "a")).toBe(false);
      }),
      { numRuns: 500 },
    );
  });

  // PRs: #254
  it("tras cualquier serie de renombres ningún lugar se llama a sí mismo ni como otro", async () => {
    const edit = fc.record({ who: fc.nat(2), name: nameArb, v: variantArb });
    await fc.assert(
      fc.property(fc.array(edit, { maxLength: 8 }), (edits) => {
        let data = emptyData();
        for (const e of edits) {
          const places = data.places ?? [];
          const old = places.find((p) => p.id === `p${e.who}`);
          const name = vary(e.name, { ...e.v, hidden: "", pad: "" });
          // What the form checks before saving.
          if (nameTaken(places, name, `p${e.who}`)) continue;
          if (aliasTaken(places, name, `p${e.who}`)) continue;
          const aliases = (old?.aliases ?? []).filter((a) => !sameName(a, name));
          const next = { ...(old ?? place(`p${e.who}`, name)), name, aliases };
          data = reducer(data, { type: "savePlace", place: next, now: NOW });
        }
        for (const p of data.places ?? []) {
          expect(p.aliases.filter((a) => sameName(a, p.name))).toEqual([]);
          const others = (data.places ?? []).filter((o) => o !== p);
          expect(aliasTaken(others, [p.name, ...p.aliases].join(","))).toBeUndefined();
        }
      }),
      { numRuns: 200 },
    );
  });
});

const addressArb = fc.oneof(
  fc.constantFrom("🏠🎉 de 👵", "💼 de 🏢", "Παραλία 5", "東京駅", "Av. Italia 2525", "Centro"),
  fc
    .tuple(fc.constantFrom("🏠", "🎉", "⚽", "🏢"), fc.constantFrom("de Ana", "5", ""))
    .map(([e, t]) => `${e} ${t}`.trim()),
);

describe("lugares: reconocer una ubicación", () => {
  // PRs: #103
  it("la dirección, el nombre o un alias exactos de un lugar lo encuentran, con emojis también", async () => {
    await fc.assert(
      fc.property(addressArb, addressArb, fc.nat(2), (address, other, which) => {
        fc.pre(address !== other);
        const mine = place("a", "Uno", { address, aliases: ["Alias de uno"] });
        const places = [place("b", "Dos", { address: other }), mine];
        const text = [address, "Uno", "alias de UNO"].at(which) ?? "";
        expect(placeFor(places, text)?.id).toBe("a");
        expect(placeFor(places, other)?.id).toBe("b");
      }),
      { numRuns: 300 },
    );
  });

  // PRs: #209
  it("una ubicación que solo menciona el nombre de un lugar es otro lugar", async () => {
    const more = fc.constantFrom("de la abuela", "de Marta", "del centro", "nueva", "II", "de Ana");
    await fc.assert(
      fc.property(fc.constantFrom("Casa", "Facu", "Club"), more, fc.boolean(), (name, x, front) => {
        const places = [place("a", name, { aliases: [`${name} linda`] })];
        const text = front ? `Lo ${x} ${name}` : `${name} ${x}`;
        expect(placeFor(places, text)).toBeUndefined();
        expect(placeFor(places, name)?.id).toBe("a");
      }),
      { numRuns: 100 },
    );
  });

  const street = fc.constantFrom("General Artigas", "Rivera", "Ellauri", "Luis Alberto de Herrera");
  const written = fc.record({
    kind: fc.constantFrom("", "Bvar. ", "Bulevar ", "Av. ", "Avenida ", "Calle "),
    unit: fc.constantFrom("", " apto 302", " piso 4", " oficina 7"),
    city: fc.constantFrom("", ", Montevideo", ", 11300 Montevideo, Uruguay", ", Uruguay"),
    shout: fc.boolean(),
  });
  const write = (s: string, n: number, w: Parameters<Parameters<typeof written.map>[0]>[0]) => {
    const text = `${w.kind}${s} ${n}${w.unit}${w.city}`;
    return w.shout ? text.toUpperCase() : text;
  };

  // PRs: #419
  it("la misma dirección escrita de otra forma es el mismo lugar; otro número de puerta, no", async () => {
    await fc.assert(
      fc.property(street, fc.integer({ min: 100, max: 9000 }), written, written, (s, n, a, b) => {
        const places = [place("a", "Uno", { address: write(s, n, a) })];
        expect(sameAddress(write(s, n, a), write(s, n, b))).toBe(true);
        expect(placeFor(places, write(s, n, b))?.id).toBe("a");
        expect(placeFor(places, write(s, n + 1, b))).toBeUndefined();
      }),
      { numRuns: 300 },
    );
  });

  // PRs: #419
  it("un pin a menos de 60 m de un lugar guardado es ese lugar", async () => {
    const home = place("h", "Casa", { isHome: true });
    const facu = place("f", "Facu", { lat: -34.9, lon: -56.15 });
    let near = 0;
    await fc.assert(
      fc.property(fc.integer({ min: -300, max: 300 }), (metres) => {
        const event: AppEvent = {
          id: "e",
          title: "Clase",
          location: "Salón 7 bis",
          pin: { lat: -34.9 + metres / 111_195, lon: -56.15 },
          start: NOW + DAY,
          end: NOW + DAY + 3_600_000,
          busy: true,
          source: "google",
        };
        const data = { ...emptyData(), places: [home, facu], events: [event] };
        const asked = unlocated(data, data.events, NOW).length;
        if (Math.abs(metres) < 59) {
          near += 1;
          expect(asked).toBe(0);
        } else if (Math.abs(metres) > 61) expect(asked).toBe(1);
      }),
      { numRuns: 200 },
    );
    expect(near).toBeGreaterThan(0);
  });
});

// ---- Trips ---------------------------------------------------------------------------------

const coord = fc.record({
  lat: fc.double({ min: -34.95, max: -34.8, noNaN: true }),
  lon: fc.double({ min: -56.3, max: -56, noNaN: true }),
});
const minutesArb = fc.option(fc.integer({ min: 1, max: 90 }), { nil: undefined });

describe("lugares: traslados", () => {
  // PRs: #313
  it("un par sin minutos usa la vuelta o una estimación de 5 minutos o más, nunca 0", async () => {
    await fc.assert(
      fc.property(coord, coord, minutesArb, minutesArb, (a, b, there, back) => {
        const places = [place("a", "A", { ...a, isHome: true }), place("b", "B", b)];
        const travelTimes = [
          ...(there ? [{ from: "a", to: "b", minutes: there, manual: true }] : []),
          ...(back ? [{ from: "b", to: "a", minutes: back, manual: true }] : []),
        ];
        const data = { ...emptyData(), places, travelTimes };
        const got = drivingMinutes(data, "a", "b") ?? 0;
        if (there ?? back) expect(got).toBe(there ?? back);
        else expect(got).toBeGreaterThanOrEqual(5);
        expect(travelOptions(data)?.travelMinutes?.("a", "b")).toBe(got);
      }),
      { numRuns: 200 },
    );
  });

  // PRs: #274
  it("un viaje en ómnibus con un extremo sin coordenadas se pide calcular, con minutos a mano", async () => {
    await fc.assert(
      fc.property(fc.boolean(), fc.boolean(), fc.boolean(), (bus, located, typed) => {
        const at = located ? { lat: -34.9, lon: -56.15 } : {};
        const places = [
          place("h", "Casa", { isHome: true, address: "Rivera 100", lat: -34.89, lon: -56.1 }),
          place("f", "Facu", { address: "Cuareim 1451", ...at, ...(bus && { travelMode: "bus" }) }),
        ];
        const events = [
          {
            id: "e",
            title: "Clase",
            location: "Facu",
            start: NOW + DAY,
            end: NOW + DAY + 3_600_000,
            busy: true,
            source: "google" as const,
          },
        ];
        const both = [
          { from: "h", to: "f", minutes: 20, manual: true },
          { from: "f", to: "h", minutes: 20, manual: true },
        ];
        const data = { ...emptyData(), places, events, travelTimes: typed ? both : [] };
        const needed = !typed || (bus && !located);
        expect(missingPairs(data, NOW).length > 0).toBe(needed);
      }),
      { numRuns: 40 },
    );
  });
});

const LOCATIONS = ["Rivera 2500", "Cancha del Prado", "Parque Rodó"];
const spotsData = (): AppData => ({
  ...emptyData(),
  places: [place("h", "Casa", { isHome: true })],
  events: LOCATIONS.map((location, i) => ({
    id: `e${i}`,
    title: `Evento ${i}`,
    location,
    start: NOW + (i + 1) * DAY,
    end: NOW + (i + 1) * DAY + 3_600_000,
    busy: true,
    source: "google" as const,
  })),
});

const spotStep = fc.record({
  kind: fc.constantFrom("timed", "forget", "keep", "refresh" as const),
  at: fc.nat(2),
  minutes: fc.integer({ min: 0, max: 60 }),
});
function spotAction(kind: string, at: number, minutes: number): Action {
  const text = LOCATIONS.at(at) ?? "";
  if (kind === "timed") return { type: "spots", results: [{ text, minutes }], now: NOW };
  if (kind === "forget") return { type: "forgetSpot", key: spotKey(text), now: NOW };
  if (kind === "keep") return { type: "keepSpot", key: spotKey(text), now: NOW };
  return { type: "refresh", now: NOW };
}
/** What the Bandeja should be asking about each address, followed by hand. */
function follow(state: string[], kind: string, at: number) {
  const next = [...state];
  const was = state.at(at) ?? "unknown";
  // A forgotten address stays forgotten, whatever the server answers later.
  if (kind === "forget") next.splice(at, 1, "forgotten");
  if (kind === "timed" && was === "unknown") next.splice(at, 1, "asked");
  if (kind === "keep" && was === "asked") next.splice(at, 1, "answered");
  return next;
}

describe("lugares: direcciones de eventos", () => {
  // PRs: #419
  it("una dirección nueva se pregunta hasta que se responde, y olvidada no vuelve", async () => {
    let asked = 0;
    await fc.assert(
      fc.property(fc.array(spotStep, { maxLength: 8 }), (steps) => {
        let data = spotsData();
        let state = ["unknown", "unknown", "unknown"];
        for (const s of steps) {
          data = reducer(data, spotAction(s.kind, s.at, s.minutes));
          state = follow(state, s.kind, s.at);
          const shown = newSpots(data, data.events, NOW).map((n) => n.text);
          const pending = unlocated(data, data.events, NOW).map((n) => n.text);
          expect(shown).toEqual(LOCATIONS.filter((_, i) => state.at(i) === "asked"));
          expect(pending.filter((t) => state.at(LOCATIONS.indexOf(t)) === "forgotten")).toEqual([]);
          asked += shown.length;
        }
      }),
      { numRuns: 200 },
    );
    expect(asked).toBeGreaterThan(0);
  });
});

// ---- Calendar import -----------------------------------------------------------------------

const titleArb = fc.oneof(
  fc.constantFrom(
    ...["Parcial 2 de Física I", "Entrega TP Programación", "Presentación de Álgebra"],
    ...["#parcial Química", "📝 Historia", "Parcial", "parcial parcial de la", "Examen Física I"],
  ),
  fc.integer({ min: 290, max: 700 }).map((n) => `Parcial de ${"x".repeat(n)}`),
);
const eventArb = fc.record({
  title: titleArb,
  calendar: fc.constantFrom("g:par", "g:ent", "g:otro"),
  days: fc.oneof(fc.integer({ min: -10, max: 60 }), fc.constantFrom(365 * 6, 365 * 60)),
  hour: fc.integer({ min: 0, max: 22 }),
});
const calendar = (id: string, name: string) => ({
  id,
  name,
  source: "google" as const,
  externalId: id,
});

function imported(events: { title: string; calendar: string; days: number; hour: number }[]) {
  return {
    ...emptyData(),
    calendars: [calendar("g:par", "Parciales"), calendar("g:ent", "Entregas")],
    events: events.map((e, i): AppEvent => {
      const start = zonedInstant(TIMEZONE, addDays("2026-11-18", e.days), e.hour * 60);
      return {
        id: `ev${i}`,
        title: e.title,
        calendarId: e.calendar,
        start,
        end: start + 3_600_000,
        busy: true,
        source: "google",
      };
    }),
  };
}
const uuid = (seed: string) => {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) % 0xffffffffffff;
  return `00000000-0000-4000-8000-${h.toString(16).padStart(12, "0")}`;
};
const run = (data: AppData) => importFromCalendars(data, NOW, uuid);
const eventsArb = fc.array(eventArb, { minLength: 1, maxLength: 5 });

/** The person's own changes to a task that came from a calendar. */
function edit(data: AppData, task: AppTask, n: number): AppData {
  const changed = {
    ...task,
    estimateMinutes: 100 + n,
    minMinutes: 60,
    priority: 1,
    deadline: (task.deadline ?? NOW) - 86_400_000,
  };
  return reducer(data, { type: "saveTask", task: changed, now: NOW });
}
const figures = (t: AppTask | undefined) =>
  t && [t.estimateMinutes, t.minMinutes, t.priority, t.deadline, t.status];

describe("importar calendarios", () => {
  // PRs: #194
  it("lo que crea la importación pasa el respaldo, y repetirla no cambia nada", async () => {
    let made = 0;
    await fc.assert(
      fc.property(eventsArb, (events) => {
        const once = run(imported(events));
        made += once.tasks.length;
        expect(run(once)).toBe(once);
        backupTakes(once);
      }),
      { numRuns: 100 },
    );
    expect(made).toBeGreaterThan(20);
  });

  // PRs: #124
  it("reimportar no recrea la materia que se eliminó", async () => {
    let removed = 0;
    await fc.assert(
      fc.property(eventsArb, fc.nat(4), fc.boolean(), (events, which, classes) => {
        // The calendar sync cuts titles at 300 characters.
        const base = imported(events.map((e) => ({ ...e, title: e.title.slice(0, 300) })));
        const withClasses = classes
          ? {
              ...base,
              calendars: [...base.calendars, calendar("g:cla", "Horarios")].map((c) =>
                c.id === "g:cla" ? { ...c, role: "clases" as const } : c,
              ),
            }
          : base;
        const first = run(withClasses);
        const mine = first.activities.filter((a) => !isNoSubject(a));
        const gone = mine.at(which % Math.max(1, mine.length));
        if (!gone) return;
        removed += 1;
        const after = reducer(first, { type: "deleteActivity", activityId: gone.id, now: NOW });
        const again = run(after);
        const names = again.activities.map((a) => normalize(a.name));
        expect(names).not.toContain(normalize(gone.name));
        const lost = first.tasks.filter((t) => t.activityId === gone.id).map((t) => t.title);
        const back = again.tasks.filter((t) => !after.tasks.some((o) => o.id === t.id));
        expect(back.filter((t) => lost.includes(t.title))).toEqual([]);
      }),
      { numRuns: 200 },
    );
    expect(removed).toBeGreaterThan(20);
  });

  it("reimportar respeta las horas, la prioridad y la fecha que puso la persona", async () => {
    let edited = 0;
    await fc.assert(
      fc.property(eventsArb, fc.nat(100), (events, n) => {
        const first = run(imported(events));
        const task = first.tasks.at(0);
        if (!task) return;
        edited += 1;
        const mine = edit(first, task, n);
        // What was typed, not what the store made of it (it imports again on every change).
        const typed = [100 + n, 60, 1, (task.deadline ?? NOW) - 86_400_000, "active"];
        expect(figures(run(mine).tasks.find((t) => t.id === task.id))).toEqual(typed);
      }),
      { numRuns: 100 },
    );
    expect(edited).toBeGreaterThan(20);
  });
});

// ---- Materias and rutinas ------------------------------------------------------------------

const habitArb = fc.record({
  owner: fc.nat(2),
  study: fc.boolean(),
  status: fc.constantFrom("active", "active", "done" as const),
});
const activityKinds = fc.array(fc.constantFrom("materia", "none" as const), {
  minLength: 3,
  maxLength: 3,
});

function school(
  kinds: string[],
  habits: { owner: number; study: boolean; status: string }[],
): AppData {
  return {
    ...emptyData(),
    activities: kinds.map((kind, i) => ({
      id: `a${i}`,
      name: `Materia ${i}`,
      color: "#ff8a00",
      academic: true,
      ...(kind === "materia" && { kind: "materia" as const }),
      maxSessionMinutes: 120,
      minBlockMinutes: 60,
    })),
    tasks: habits.map(
      (h, i): AppTask => ({
        id: `t${i}`,
        activityId: `a${h.owner}`,
        title: h.study ? `Estudio Materia ${h.owner}` : `Hábito ${i}`,
        kind: "habit",
        estimateMinutes: 60,
        minMinutes: 60,
        sessionsPerWeek: 1,
        sessionMinutes: 60,
        priority: 2,
        status: h.status as AppTask["status"],
        ...(h.study && { study: true }),
        units: [],
      }),
    ),
  };
}

/** The active habits that are not a materia's study, and whether each is a rutina of its own. */
function alone(data: AppData, ids: string[]) {
  return ids.map((id) => {
    const task = data.tasks.find((t) => t.id === id);
    const own = data.activities.find((a) => a.id === task?.activityId);
    return own?.kind === "rutina";
  });
}

describe("materias y rutinas", () => {
  // PRs: #424, #426
  it("un hábito que no es estudio semanal queda como rutina propia, aun al borrar su materia", async () => {
    await fc.assert(
      fc.property(
        activityKinds,
        fc.array(habitArb, { maxLength: 5 }),
        fc.nat(2),
        (kinds, habits, gone) => {
          const data = school(kinds, habits);
          const mine = data.tasks.filter((t) => !t.study && t.status === "active").map((t) => t.id);
          const split = splitRoutines(data);
          // One of no kind with habits only is a rutina already (read as one on loading).
          const materias = mine.filter((id) => {
            const owner = data.tasks.find((t) => t.id === id)?.activityId;
            return data.activities.find((a) => a.id === owner)?.kind === "materia";
          });
          expect(alone(split, materias)).toEqual(materias.map(() => true));
          const after = reducer(data, { type: "deleteActivity", activityId: `a${gone}`, now: NOW });
          const lost = mine.filter((id) => !after.tasks.some((t) => t.id === id));
          expect(lost).toEqual([]);
        },
      ),
      { numRuns: 150 },
    );
  });

  // PRs: #118, #433
  it("una rutina nunca se ofrece como materia, se cargue la demo cuando se cargue", async () => {
    await fc.assert(
      fc.property(instantArb, (now) => {
        const data = demoData(now);
        const habitOnly = data.activities.filter((a) => {
          const own = data.tasks.filter((t) => t.activityId === a.id);
          return own.length > 0 && own.every((t) => t.kind === "habit" && !t.study);
        });
        expect(habitOnly.length).toBeGreaterThan(0);
        const offered = subjectsOf(data).map((a) => a.id);
        expect(habitOnly.filter((a) => offered.includes(a.id))).toEqual([]);
      }),
      { numRuns: 50 },
    );
  });

  // PRs: #421
  it(
    "el estudio semanal de una materia sin nada hace más de 4 semanas no se planifica",
    async () => {
      const study = { owner: 0, study: true, status: "active" };
      await fc.assert(
        fc.property(fc.integer({ min: 1, max: 400 }), (ago) => {
          fc.pre(ago !== 28);
          const base = school(["materia", "materia", "materia"], [study]);
          const record = {
            id: "c",
            blockId: "b",
            taskId: "t0",
            status: "done" as const,
            minutesDone: 60,
            createdAt: NOW - ago * DAY,
            unitIds: [],
          };
          const data = reducer({ ...base, checkIns: [record] }, { type: "refresh", now: NOW });
          expect(pastSubjectIds(data, NOW).has("a0")).toBe(ago > 28);
          expect(data.plan.some((b) => b.taskId === "t0")).toBe(ago < 28);
        }),
        { numRuns: 40 },
      );
    },
    SLOW,
  );
});

// ---- Names typed anywhere reach the store clean ----------------------------------------------

const bidiName = fc
  .tuple(fc.constantFrom(...BIDI), fc.constantFrom("Gym", "Análisis"), fc.constantFrom(...BIDI, ""))
  .map(([a, n, b]) => `${a}${n}${b}`);
const noBidi = (s: string) => BIDI.every((c) => !s.includes(c));

describe("nombres", () => {
  // PRs: #225, #231
  it("ningún nombre guardado conserva caracteres que den vuelta el texto", async () => {
    await fc.assert(
      fc.property(bidiName, (name) => {
        const actions: Action[] = [
          { type: "saveRoutine", name, sessionsPerWeek: 1, sessionMinutes: 60, now: NOW },
          { type: "newSubject", name: `${name} 2`, now: NOW },
          { type: "savePlace", place: place("p", name, { aliases: [name] }), now: NOW },
        ];
        const data = actions.reduce(reducer, emptyData());
        const names = [
          ...data.activities.map((a) => a.name),
          ...data.tasks.map((t) => t.title),
          ...(data.places ?? []).flatMap((p) => [p.name, ...p.aliases]),
        ];
        expect(names.length).toBeGreaterThan(3);
        expect(names.filter((n) => !noBidi(n) || n.length > NAME_MAX)).toEqual([]);
        expect(noBidi(stripBidi(name))).toBe(true);
      }),
      { numRuns: 60 },
    );
  });
});
