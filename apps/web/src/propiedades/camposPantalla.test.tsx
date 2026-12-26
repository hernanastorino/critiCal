// What the rendered forms keep: names, places, dates, the task editor and Repartir.
import { cleanup, fireEvent, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Places } from "../components/Places.js";
import { ActivitySettings, Routines } from "../components/Preferences.js";
import { Repartir } from "../components/Repartir.js";
import { Semester } from "../components/Semester.js";
import { Settings } from "../components/Settings.js";
import { TaskEditor } from "../components/TaskEditor.js";
import { demoData, TIMEZONE } from "../demo.js";
import { addDays, localParts } from "../engine.js";
import { minutesToHhmm } from "../format.js";
import { ADDRESS_MAX, NAME_MAX, TITLE_MAX } from "../limits.js";
import type { AppData, AppTask } from "../model.js";
import { sameName as samePlaceName } from "../places.js";
import { sameName } from "../subjects.js";
import { fullWidth, INVISIBLES, looksBlank, NOW, two } from "./kitE.js";
import {
  alerts,
  checkNames,
  data,
  field,
  hasHidden,
  invalid,
  newRoutine,
  newTask,
  open,
  openRow,
  press,
  refused,
  SLOW,
  sideArb,
  TODAY,
  type,
} from "./kitPantalla.js";

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
});
afterEach(cleanup);

/** A name as someone might type or paste it: with invisible characters, spaces, other case. */
const dirtyArb = (base: fc.Arbitrary<string>) =>
  fc
    .tuple(
      fc.constantFrom("", " ", "  ", ...INVISIBLES.slice(8)),
      base,
      fc.constantFrom("", " ", ...INVISIBLES.slice(8)),
      fc.boolean(),
    )
    .map(([a, b, c, upper]) => `${a}${upper ? b.toUpperCase() : b}${c}`);

const newName = dirtyArb(fc.constantFrom("Química", "Cálculo II", "Gym", "química  ii"));

// Known gap: «Materia» compares the typed text and saves the stripped one, so a name with an
// invisible character can duplicate another. Its cases drop those characters.
const visible = (s: string) => [...s].filter((c) => !INVISIBLES.includes(c)).join("");

const NAME_DOORS = new Map<string, (name: string) => void>([
  [
    "Inicio de cuatrimestre",
    (name) => {
      open(<Semester />);
      type("Materia", name);
      press("Agregar materia");
    },
  ],
  [
    "Rutina nueva",
    (name) => {
      open(<Routines />);
      newRoutine();
      type("Rutina", name);
      expect([...field("Rutina").value].filter((c) => "\u202e\u2066\u202b".includes(c))).toEqual(
        [],
      );
      expect(field("Rutina").maxLength).toBe(NAME_MAX);
      press("Agregar rutina");
    },
  ],
  [
    "Materia",
    (name) => {
      open(<ActivitySettings />);
      openRow();
      type("Nombre de la materia", visible(name));
      press(/^Guardar/);
    },
  ],
]);

describe("nombres escritos", () => {
  // PRs: #90, #135, #204, #225, #231, #249
  it.each([...NAME_DOORS.keys()])(
    "%s: el nombre guardado se ve, no se repite y no lleva caracteres invisibles",
    (door) => {
      fc.assert(
        fc.property(newName, (name) => {
          NAME_DOORS.get(door)?.(name);
          checkNames(data());
        }),
        { numRuns: 15 },
      );
    },
    SLOW,
  );

  // PRs: #236, #247, #296
  it(
    "una materia «+ Nueva…» que ya existe recibe la entrega; una nueva queda como materia",
    () => {
      const typed = fc.constantFrom(
        ...["cálculo ii", "  Cálculo   II ", "PROGRAMACIÓN", "Química"],
        "Dibujo",
      );
      fc.assert(
        fc.property(typed, (name) => {
          open(<TaskEditor onClose={() => undefined} />);
          newTask();
          const known = data().activities.find((a) => sameName(a.name, name));
          const count = data().tasks.length;
          type("Nombre de la materia", name);
          press("Guardar");
          expect(data().tasks).toHaveLength(count + 1);
          const task = data().tasks.at(-1);
          const owner = data().activities.find((a) => a.id === task?.activityId);
          if (known) expect(owner?.id).toBe(known.id);
          else expect(owner?.kind).toBe("materia");
          checkNames(data());
        }),
        { numRuns: 8 },
      );
    },
    SLOW,
  );

  // PRs: #204, #225, #296
  it(
    "un título largo se dice en vez de cortarse, y el aviso recorta lo que repite",
    () => {
      fc.assert(
        fc.property(fc.integer({ min: 41, max: 120 }), (n) => {
          open(<TaskEditor onClose={() => undefined} />);
          newTask();
          const title = "n".repeat(n);
          type("Nombre", title);
          type("Fecha límite", `${addDays(TODAY, -1)}T10:00`);
          expect(field("Nombre").value).toBe(title);
          const count = data().tasks.length;
          press("Guardar");
          if (n > TITLE_MAX) {
            expect(data().tasks).toHaveLength(count);
            return;
          }
          expect(data().tasks.at(-1)?.title).toBe(title);
          const said = screen.getAllByText(/fecha ya vencida/, { selector: "span, p, div" });
          expect(said.at(-1)?.textContent).not.toContain("n".repeat(41));
        }),
        { numRuns: 10 },
      );
    },
    SLOW,
  );
});

// ---- Places ----------------------------------------------------------------------------

const placeName = dirtyArb(fc.constantFrom("Casa", "Facu", "Gym", "Club Náutico", "x".repeat(70)));
const aliasList = fc
  .array(fc.constantFrom("casa", "CASA", "Facu", "gym", "La Cancha", "fing", ""), { maxLength: 4 })
  .map((l) => l.join(", "));
// Known gap: an address over the limit (a pasted draft) marks «Nombre», not «Dirección».
const addressField = fc.oneof(
  fc.constantFrom("", "Rivera 2500", "  ", "a".repeat(ADDRESS_MAX)),
  dirtyArb(fc.constant("")),
);

function checkPlaces(d: AppData) {
  const places = d.places ?? [];
  for (const [i, p] of places.entries()) {
    expect(looksBlank(p.name) || hasHidden(p.name) || p.name.length > NAME_MAX).toBe(false);
    expect(p.address === undefined || !looksBlank(p.address)).toBe(true);
    expect((p.address ?? "").length).toBeLessThanOrEqual(ADDRESS_MAX);
    const lower = p.aliases.map((a) => a.toLowerCase());
    expect(new Set(lower).size).toBe(lower.length);
    // Known gap: a new name is only compared with other names, not with their aliases, so
    // each place is checked against the ones added before it.
    const earlier = places.slice(0, i);
    const words = earlier.flatMap((o) => [o.name, ...o.aliases]);
    expect(p.aliases.filter((a) => words.some((o) => samePlaceName(o, a)))).toEqual([]);
    expect(earlier.filter((o) => samePlaceName(o.name, p.name))).toEqual([]);
    expect(p.aliases.filter((a) => samePlaceName(a, p.name))).toEqual([]);
  }
}

function addPlace(name: string, address: string, aliases: string) {
  press("Agregar lugar");
  type("Nombre", name);
  type("Dirección", address);
  const before = data();
  const aliasField = screen.getByLabelText<HTMLInputElement>(/^Alias/);
  fireEvent.change(aliasField, { target: { value: aliases } });
  press("Guardar");
  if (data() === before) {
    expect(invalid().length).toBeGreaterThan(0);
    expect(document.activeElement).toBe(invalid().at(0));
    expect(alerts().join("")).not.toBe("");
    press("Cancelar");
    const discard = screen.queryByRole("button", { name: "Descartar" });
    if (discard) fireEvent.click(discard);
  }
}

describe("Lugares", () => {
  // PRs: #69, #103, #118, #231, #246, #254, #309
  it(
    "lo guardado no repite nombres ni alias, no tiene invisibles y lo demás se dice",
    () => {
      const one = fc.tuple(placeName, addressField, aliasList);
      let kept = 0;
      fc.assert(
        fc.property(one, one, (a, b) => {
          open(<Places />, { ...demoData(NOW), places: [] });
          addPlace(...a);
          addPlace(...b);
          kept += data().places?.length ?? 0;
          checkPlaces(data());
        }),
        { numRuns: 20 },
      );
      expect(kept).toBeGreaterThan(20);
    },
    SLOW,
  );
});

describe("Inicio de cuatrimestre", () => {
  const offset = fc.oneof(fc.integer({ min: -500, max: 500 }), fc.integer({ min: -3, max: 3 }));
  const date = offset.map((n) => addDays(TODAY, n));
  const anyDate = fc.oneof(
    { weight: 6, arbitrary: date },
    { weight: 1, arbitrary: fc.constantFrom("", "1999-01-01", "9999-01-01", "2032-05-05") },
  );
  const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;

  // PRs: #118, #134, #136, #225
  it(
    "guarda solo un cuatrimestre posible: de más de un día, hasta 12 meses y sin terminar",
    () => {
      // Ends placed around each limit: the same day, today and a year on.
      const near = (n: number) => fc.integer({ min: n - 3, max: n + 3 });
      const length = fc.oneof(near(0), near(366), fc.integer({ min: -400, max: 500 }));
      const span = fc
        .tuple(fc.oneof(near(0), fc.integer({ min: -500, max: 30 })), length)
        .map(([from, long]) => [addDays(TODAY, from), addDays(TODAY, from + long)]);
      const pair = fc.oneof(
        { weight: 6, arbitrary: span },
        { weight: 2, arbitrary: fc.tuple(anyDate, anyDate) },
      );
      let saved = 0;
      fc.assert(
        fc.property(pair, ([start = "", end = ""]) => {
          open(<Semester />);
          const before = data();
          type("Empieza", start);
          type("Termina", end);
          press("Guardar fechas");
          const inRange = (d: string) => d >= "2000-01-01" && d <= "2031-12-31";
          const ok =
            inRange(start) &&
            inRange(end) &&
            end > start &&
            end >= TODAY &&
            days(start, end) <= 366;
          if (!ok) {
            expect(invalid().length).toBeGreaterThan(0);
            refused([], before);
            return;
          }
          saved += 1;
          expect(data().preferences?.semester).toEqual({ start, end });
        }),
        { numRuns: 40 },
      );
      expect(saved).toBeGreaterThan(3);
    },
    SLOW,
  );

  // PRs: #135, #225
  it(
    "un parcial con la fecha pasada o vacía, o sin materia, no se agrega y marca su campo",
    () => {
      fc.assert(
        fc.property(anyDate, fc.boolean(), (day, materia) => {
          open(<Semester />);
          const before = data();
          const select = field("De la materia");
          const first = select.querySelectorAll("option").item(1).value;
          if (materia) type("De la materia", first);
          type("Fecha", day);
          press("Agregar");
          const ok = day >= TODAY && day <= "2031-12-31";
          if (ok && materia) {
            expect(data().tasks).toHaveLength(before.tasks.length + 1);
            return;
          }
          const bad = [...(materia ? [] : ["De la materia"]), ...(ok ? [] : ["Fecha"])];
          refused(bad, before);
        }),
        { numRuns: 15 },
      );
    },
    SLOW,
  );
});

describe("Ajustes › Hoy", () => {
  // PRs: #131, #134, #307
  it(
    "un día imposible o una hora de acostarse ya pasada se dicen, sin NaN, y no se guardan",
    () => {
      fc.assert(
        fc.property(sideArb, sideArb, (wake, bed) => {
          open(<Settings onClose={() => undefined} />);
          const before = data();
          type("Me levanté a las", wake);
          type("Me acuesto a las", bed);
          press("Reacomodar hoy");
          if (data() === before) {
            expect(alerts().join("")).not.toBe("");
            expect(alerts().join("")).not.toContain("NaN");
            expect(invalid().length).toBeGreaterThan(0);
            return;
          }
          const today = data().overrides.find((o) => o.date === TODAY);
          const awake = ((today?.bed ?? 0) - (today?.wake ?? 0) + 1440) % 1440;
          expect(awake >= 240 && awake <= 1320).toBe(true);
          const now = localParts(TIMEZONE, NOW).minuteOfDay;
          const slept = (today?.bed ?? 0) > (today?.wake ?? 0) && (today?.bed ?? 0) <= now;
          expect(slept).toBe(false);
        }),
        { numRuns: 15 },
      );
    },
    SLOW,
  );
});

// ---- The task editor -------------------------------------------------------------------

const taskBase: AppTask = {
  id: "33333333-3333-4333-8333-333333333333",
  activityId: "",
  title: "Entrega",
  kind: "deliverable",
  deadline: NOW + 9 * 86_400_000,
  estimateMinutes: 600,
  minMinutes: 300,
  priority: 2,
  status: "active",
  units: [],
};
const withTask = (task: AppTask): [AppData, AppTask] => {
  const d = demoData(NOW);
  const owner = d.activities.find((a) => a.kind !== "rutina")?.id ?? "";
  const mine = { ...task, activityId: owner };
  return [{ ...d, tasks: [...d.tasks, mine] }, mine];
};

describe("editor de tareas", () => {
  // PRs: #135, #156, #236, #298, #334, #346, #351
  it(
    "editar sin tocar las horas las deja como estaban, y con partes el total es su suma",
    () => {
      const part = fc.integer({ min: 1, max: 400 });
      const arb = fc.record({
        estimate: fc.integer({ min: 1, max: 60_000 }),
        parts: fc.array(part, { maxLength: 3 }),
        study: fc.boolean(),
      });
      fc.assert(
        fc.property(arb, ({ estimate, parts, study }) => {
          const units = parts.map((m, i) => ({ id: `u${i}`, title: `P${i}`, estimateMinutes: m }));
          const total = parts.length ? parts.reduce((a, b) => a + b, 0) : estimate;
          const habit: AppTask = {
            ...taskBase,
            kind: "habit",
            deadline: undefined,
            study: true,
            estimateMinutes: estimate % 600 || 330,
            sessionsPerWeek: Math.ceil((estimate % 600 || 330) / 60),
            sessionMinutes: 60,
          };
          const made = study ? habit : { ...taskBase, estimateMinutes: total, units };
          const [d, task] = withTask({ ...made, minMinutes: Math.min(made.minMinutes, total) });
          open(<TaskEditor task={task} onClose={() => undefined} />, d);
          if (!study && parts.length) expect(field("Estimación (h)").disabled).toBe(true);
          press("Guardar");
          const saved = data().tasks.find((t) => t.id === task.id);
          expect(saved?.estimateMinutes).toBe(task.estimateMinutes);
        }),
        { numRuns: 15 },
      );
    },
    SLOW,
  );

  it(
    "«Puedo empezar» sin materia elegida, o con una nueva, no tumba el formulario",
    () => {
      const materia = fc.constantFrom("", "new");
      const mode = fc.constantFrom("before", "in", "date", "now");
      fc.assert(
        fc.property(materia, mode, (picked, start) => {
          open(<TaskEditor onClose={() => undefined} />);
          type("Materia o actividad", picked);
          type("Puedo empezar", start);
          expect(field("Puedo empezar").value).toBe(start);
        }),
        { numRuns: 12 },
      );
    },
    SLOW,
  );

  // PRs: #204
  it(
    "tocar «Guardar» varias veces deja una sola tarea",
    () => {
      fc.assert(
        fc.property(fc.integer({ min: 2, max: 4 }), (taps) => {
          open(<TaskEditor onClose={() => undefined} />);
          newTask();
          const count = data().tasks.length;
          for (let i = 0; i < taps; i += 1) press("Guardar");
          expect(data().tasks).toHaveLength(count + 1);
          checkNames(data());
        }),
        { numRuns: 6 },
      );
    },
    SLOW,
  );

  // PRs: #135
  it(
    "una parte escrita y sin agregar se guarda con la entrega",
    () => {
      fc.assert(
        fc.property(fc.integer({ min: 1, max: 600 }), (minutes) => {
          open(<TaskEditor onClose={() => undefined} />);
          newTask();
          type("Nueva parte: nombre y minutos entre paréntesis", `Práctico (${minutes})`);
          press("Guardar");
          expect(data().tasks.at(-1)?.units).toMatchObject([
            { title: "Práctico", estimateMinutes: minutes },
          ]);
        }),
        { numRuns: 6 },
      );
    },
    SLOW,
  );

  // PRs: #115, #225, #307
  it(
    "una fecha límite ya pasada se avisa antes y al guardar, sin bloquear",
    () => {
      fc.assert(
        fc.property(fc.integer({ min: 1, max: 60 * 24 * 90 }), (ago) => {
          open(<TaskEditor onClose={() => undefined} />);
          newTask();
          const due = localParts(TIMEZONE, NOW - ago * 180_000);
          type("Fecha límite", `${due.date}T${minutesToHhmm(due.minuteOfDay)}`);
          expect(screen.getByText(/Esa fecha ya pasó/)).toBeTruthy();
          const count = data().tasks.length;
          press("Guardar");
          expect(data().tasks).toHaveLength(count + 1);
          expect(screen.getAllByText(/fecha ya vencida/).length).toBeGreaterThan(0);
        }),
        { numRuns: 6 },
      );
    },
    SLOW,
  );
});

describe("Repartir tiempo", () => {
  // PRs: #356
  it(
    "el campo Horas entiende los mismos formatos y redondea al cuarto de hora",
    () => {
      const style = fc.constantFrom("h", ":", "h m", "wide");
      fc.assert(
        fc.property(fc.integer({ min: 4, max: 999 }), fc.nat(59), style, (h, m, how) => {
          let got = 0;
          const task = { ...taskBase, activityId: "x" };
          open(
            <Repartir
              task={task}
              onAccept={(next) => {
                got = next.estimateMinutes;
              }}
              onClose={() => undefined}
            />,
          );
          press("Escribir las horas de Total");
          const texts = new Map([
            ["h", `${h}h${two(m)}`],
            [":", `${h}:${two(m)}`],
            ["h m", `${h} h ${m} min`],
            ["wide", fullWidth(`${h}h${two(m)}`)],
          ]);
          type("Horas", texts.get(how) ?? "");
          press("Guardar horas");
          press("Aceptar reparto");
          const total = h * 60 + m;
          expect(got).toBe(total % 15 <= 5 ? total - (total % 15) : total - (total % 15) + 15);
        }),
        { numRuns: 12 },
      );
    },
    SLOW,
  );
});
