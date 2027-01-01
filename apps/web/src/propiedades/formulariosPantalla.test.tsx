// The rules of the forms as the person meets them: what is refused is said beside its field,
// all at once, with the focus on the first one, and nothing is saved or silently corrected.

import { cleanup, fireEvent, screen } from "@testing-library/react";
import * as fc from "fast-check";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { exportJson, parseBackup } from "../backup.js";
import {
  ActivitySettings,
  DetectedDefaults,
  Routines,
  RuleSettings,
  WeekSettings,
} from "../components/Preferences.js";
import { Semester } from "../components/Semester.js";
import { Settings } from "../components/Settings.js";
import { TaskEditor } from "../components/TaskEditor.js";
import { minutesToHhmm } from "../format.js";
import { NAME_MAX, TITLE_MAX } from "../limits.js";
import { NOW, two } from "./kitE.js";
import {
  alerts,
  badHours,
  beyond,
  data,
  enter,
  field,
  invalid,
  newRoutine,
  newTask,
  notWhole,
  open,
  openRow,
  press,
  refused,
  SLOW,
  sideArb,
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

interface Case {
  label: string;
  value: string;
}
const cases = (label: string, values: fc.Arbitrary<string>): fc.Arbitrary<Case> =>
  values.map((value) => ({ label, value }));
/** One or more bad values, each for a different field. */
const several = (...list: fc.Arbitrary<Case>[]) =>
  // Often one alone: with several, any of the others would be enough to stop the save.
  fc.oneof(
    fc.oneof(...list).map((c) => [c]),
    fc.uniqueArray(fc.oneof(...list), { minLength: 2, maxLength: 4, selector: (c) => c.label }),
  );

interface Form {
  ui: React.ReactNode;
  reach?: () => void;
  save: string | RegExp;
  bad: fc.Arbitrary<Case[]>;
  /** Only the first problem is said (the form's own rule). */
  oneAtATime?: boolean;
}

const FORMS = new Map<string, Form>([
  [
    "Reglas",
    {
      ui: <RuleSettings />,
      save: "Guardar reglas",
      oneAtATime: true,
      bad: fc
        .oneof(
          cases("Máximo de materias por día", fc.oneof(notWhole, beyond(10), fc.constant("0"))),
          cases("Margen antes de cada evento (min)", fc.oneof(notWhole, beyond(240))),
          cases("Avisar cuando el margen baja de (h)", fc.oneof(badHours, beyond(168))),
        )
        .map((c) => [c]),
    },
  ],
  [
    "Mi semana",
    {
      ui: <WeekSettings />,
      save: /^Guardar para/,
      // With no bedtime there is no day to check the cut against.
      bad: several(
        cases("Arreglarse, traslado (min)", fc.oneof(beyond(240), fc.constantFrom("1,5", "-20"))),
        cases("Dura (min), desayuno", fc.oneof(beyond(240), fc.constantFrom("abc", "-1"))),
        cases("Dura (min), cena", fc.oneof(beyond(240), fc.constantFrom("2.5", "1e2"))),
        cases("Me acuesto", fc.constant("")),
        cases("Almuerzo", fc.constant("")),
        cases("Nada de estudio desde", fc.constantFrom("", "05:00")),
      ).map((list) =>
        list.some((c) => c.label === "Me acuesto") ? list.filter((c) => c.value !== "05:00") : list,
      ),
    },
  ],
  [
    "Materia",
    {
      ui: <ActivitySettings />,
      reach: openRow,
      save: /^Guardar/,
      bad: several(
        cases("Nombre de la materia", fc.constantFrom("", "  ", "\u200b\u2060", " física  i ")),
        cases(
          "Sesión máxima (min)",
          fc.oneof(beyond(480), fc.integer({ min: 0, max: 29 }).map(String), notWhole),
        ),
        cases("Bloque mínimo (min)", fc.oneof(beyond(480), fc.constantFrom("60,5", "abc"))),
        cases("Estudio semanal (h)", fc.oneof(badHours, beyond(168), fc.constant("0,001"))),
      ).map((list) => list.map((c) => (c.value === "XX" ? c : c))),
    },
  ],
  [
    "Rutina nueva",
    {
      ui: <Routines />,
      reach: newRoutine,
      save: "Agregar rutina",
      bad: several(
        cases("Rutina", fc.constantFrom("", "   ", "\u200b\u3164")),
        cases("Veces por semana", fc.oneof(notWhole, beyond(14), fc.constant("0"))),
        cases("Por vez (min)", fc.oneof(notWhole, beyond(360), fc.constant("0"))),
      ),
    },
  ],
  [
    "Nueva entrega",
    {
      ui: <TaskEditor onClose={() => undefined} />,
      reach: newTask,
      save: "Guardar",
      bad: several(
        cases("Nombre", fc.constantFrom("", " ", "\u200b", "x".repeat(TITLE_MAX + 1))),
        cases(
          "Nombre de la materia",
          fc.constantFrom("", "\u2800", "x".repeat(NAME_MAX + 1), "Gym"),
        ),
        cases("Estimación (h)", fc.oneof(badHours, fc.constantFrom("0", "0,001", ""))),
        cases("Mínimo (h)", badHours),
        cases("Fecha límite", fc.constantFrom("", "1999-12-31T10:00", "2032-01-01T10:00")),
        cases(
          "Nueva parte: nombre y minutos entre paréntesis",
          fc.constantFrom("A (0)", "A (1h75)", "A (1e2)", "A (.5)", "(30)"),
        ),
      ),
    },
  ],
  [
    "Horas de lo detectado",
    {
      ui: <DetectedDefaults />,
      save: "Guardar horas",
      bad: several(
        cases("Horas de Parcial / examen", fc.oneof(badHours, fc.constantFrom("0", "", "201"))),
        cases("Mínimo de Entrega", fc.oneof(badHours, fc.constantFrom("900"))),
      ),
    },
  ],
]);

/** Fills the bad values into a form, saves, and checks how it was refused. */
function checkRefusal(form: Form, typed: Case[]) {
  open(form.ui);
  form.reach?.();
  const before = data();
  for (const c of typed) type(c.label, c.value);
  press(form.save);
  refused(
    typed.map((c) => c.label),
    before,
  );
  // Nothing was rewritten behind the person's back.
  for (const c of typed) {
    if (field(c.label).type === "text") expect(field(c.label).value).toBe(c.value);
  }
}

describe("guardar algo inválido", () => {
  // PRs: #69, #105, #114, #115, #121, #134, #135, #136, #138, #139, #188, #194, #254, #268,
  // #336, #351
  it.each([...FORMS.keys()])(
    "%s: marca y explica cada campo, enfoca el primero y no guarda ni corrige nada",
    async (name) => {
      const form = FORMS.get(name);
      if (!form) throw new Error(name);
      await fc.assert(
        fc.property(form.bad, (typed) => checkRefusal(form, typed)),
        { numRuns: name === "Nueva entrega" ? 36 : 12 },
      );
    },
    SLOW,
  );

  // PRs: #121, #138, #139
  it(
    "Nueva entrega: con varios errores hay un solo anuncio",
    async () => {
      const form = FORMS.get("Nueva entrega");
      await fc.assert(
        fc.property(form?.bad ?? fc.constant([]), (typed) => {
          open(<TaskEditor onClose={() => undefined} />);
          newTask();
          for (const c of typed) type(c.label, c.value);
          press("Guardar");
          expect(alerts()).toHaveLength(1);
        }),
        { numRuns: 12 },
      );
    },
    SLOW,
  );

  // PRs: #114
  it(
    "Mi semana: al corregir lo marcado, el error se va",
    async () => {
      const bad = fc.oneof(beyond(240), fc.constantFrom("abc", "1,5"));
      await fc.assert(
        fc.property(bad, (value) => {
          open(<WeekSettings />);
          type("Dura (min), cena", value);
          press(/^Guardar para/);
          type("Dura (min), cena", "30");
          expect(alerts()).toEqual([]);
          expect(invalid()).toEqual([]);
        }),
        { numRuns: 6 },
      );
    },
    SLOW,
  );
});

/** Which side of «Prefiero desde / hasta» is at fault (none: the pair can be saved). */
function windowFault(from: string, to: string): string[] {
  if (!from && !to) return [];
  if (!from) return ["Prefiero desde"];
  if (!to) return ["hasta"];
  // «00:00» after a start is midnight at the end of the day.
  const end = to === "00:00" && from !== "00:00" ? "24:00" : to;
  return from < end ? [] : ["Prefiero desde", "hasta"];
}

const sizes = fc.integer({ min: 30, max: 480 });
// Mostly any pair of hours; often one in order, so plenty of cases get saved.
const windowArb = fc.oneof(
  fc.tuple(sideArb, sideArb),
  // The same hour at both ends.
  sideArb.map((t) => [t, t]),
  fc
    .uniqueArray(fc.integer({ min: 0, max: 1439 }), { minLength: 2, maxLength: 2 })
    .map((l) => l.sort((a, b) => a - b).map(minutesToHhmm)),
);

describe("Materias", () => {
  // PRs: #69, #114, #136, #137
  it(
    "lo que se guarda es coherente: bloque ≤ sesión y franja completa y en orden, o no se guarda",
    async () => {
      let saved = 0;
      await fc.assert(
        fc.property(sizes, sizes, windowArb, (max, min, [from = "", to = ""]) => {
          open(<ActivitySettings />);
          openRow();
          const before = data();
          type("Sesión máxima (min)", String(max));
          type("Bloque mínimo (min)", String(min));
          type("Prefiero desde", from);
          type("hasta", to);
          press(/^Guardar/);
          const bad = windowFault(from, to);
          if (min > max) bad.push("Sesión máxima (min)", "Bloque mínimo (min)");
          if (bad.length) {
            refused(bad, before);
            const fine = ["Prefiero desde", "hasta"].filter((l) => !bad.includes(l));
            for (const l of fine) expect(field(l).getAttribute("aria-invalid")).toBeNull();
            return;
          }
          saved += 1;
          const mine = data().activities.find((a) => a.name === "Cálculo II");
          expect([mine?.maxSessionMinutes, mine?.minBlockMinutes]).toEqual([max, min]);
          expect(!!mine?.preferred).toBe(from !== "");
          if (mine?.preferred) expect(mine.preferred.start).toBeLessThan(mine.preferred.end);
          expect(parseBackup(exportJson(data(), NOW))).not.toHaveProperty("error");
        }),
        { numRuns: 30 },
      );
      expect(saved).toBeGreaterThan(3);
    },
    SLOW,
  );

  // PRs: #27
  it(
    "un color ofrecido se guarda tal cual",
    async () => {
      await fc.assert(
        fc.property(fc.nat(30), (n) => {
          open(<ActivitySettings />);
          openRow();
          const offered = screen
            .getAllByRole<HTMLButtonElement>("button", { name: /^Color #/ })
            .filter((b) => !b.disabled);
          const chosen = offered.at(n % offered.length);
          if (!chosen) throw new Error("no colour on offer");
          const colour = chosen.getAttribute("aria-label")?.replace("Color ", "");
          fireEvent.click(chosen);
          press(/^Guardar/);
          const mine = data().activities.find((a) => a.name === "Cálculo II");
          expect(mine?.color).toBe(colour);
        }),
        { numRuns: 6 },
      );
    },
    SLOW,
  );
});

// ---- Enter, defaults, dates and hours --------------------------------------------------

interface Enterable {
  ui: React.ReactNode;
  reach?: () => void;
  field: string;
  value: fc.Arbitrary<string>;
  save: string | RegExp;
}
const figure = fc.integer({ min: 1, max: 14 }).map(String);
const ENTER = new Map<string, Enterable>([
  [
    "Mi semana",
    {
      ui: <WeekSettings />,
      field: "Arreglarse, traslado (min)",
      value: fc.integer({ min: 0, max: 400 }).map(String),
      save: /^Guardar para/,
    },
  ],
  [
    "Rutina nueva",
    {
      ui: <Routines />,
      reach: newRoutine,
      field: "Veces por semana",
      value: fc.oneof(figure, notWhole),
      save: "Agregar rutina",
    },
  ],
  [
    "Nueva entrega",
    {
      ui: <TaskEditor onClose={() => undefined} />,
      reach: newTask,
      field: "Nombre",
      value: fc.constantFrom("Entrega 2", "", "Parcial"),
      save: "Guardar",
    },
  ],
]);

/** What a save leaves, leaving aside the ids and instants each run makes anew. */
const outcome = () => ({
  week: data().settings.week,
  tasks: data().tasks.map((t) => [t.title, t.estimateMinutes, t.sessionsPerWeek]),
  marked: invalid().length,
});

function filled(form: Enterable, value: string) {
  open(form.ui);
  form.reach?.();
  type(form.field, value);
}

describe("Enter", () => {
  // PRs: #104, #131, #259
  it.each([...ENTER.keys()])(
    "%s: Enter en un campo hace lo mismo que el botón",
    async (name) => {
      const form = ENTER.get(name);
      if (!form) throw new Error(name);
      await fc.assert(
        fc.property(form.value, (value) => {
          filled(form, value);
          press(form.save);
          const clicked = outcome();
          filled(form, value);
          enter(form.field);
          expect(outcome()).toEqual(clicked);
        }),
        { numRuns: 6 },
      );
    },
    SLOW,
  );
});

describe("tras guardar", () => {
  // PRs: #121
  it(
    "la rutina nueva vuelve a sus valores por defecto",
    async () => {
      await fc.assert(
        fc.property(figure, fc.integer({ min: 1, max: 120 }), (times, minutes) => {
          fc.pre(Number(times) <= 7);
          open(<Routines />);
          newRoutine();
          type("Veces por semana", times);
          type("Por vez (min)", String(minutes));
          press("Agregar rutina");
          press("Crear rutina nueva");
          expect(
            ["Rutina", "Veces por semana", "Por vez (min)"].map((l) => field(l).value),
          ).toEqual(["", "3", "60"]);
        }),
        { numRuns: 6 },
      );
    },
    SLOW,
  );

  // PRs: #69
  it(
    "Reglas muestra lo que quedó guardado",
    async () => {
      const hours = fc.tuple(fc.integer({ min: 0, max: 167 }), fc.integer({ min: 0, max: 59 }));
      await fc.assert(
        fc.property(fc.integer({ min: 1, max: 10 }), hours, (max, [h, m]) => {
          open(<RuleSettings />);
          type("Máximo de materias por día", ` ${max}`);
          type("Avisar cuando el margen baja de (h)", `${h}:${two(m)}`);
          press("Guardar reglas");
          const { settings } = data();
          expect(settings.warnSlackMinutes).toBe(h * 60 + m);
          expect(field("Máximo de materias por día").value).toBe(
            String(settings.maxActivitiesPerDay),
          );
          const shown = field("Avisar cuando el margen baja de (h)").value;
          expect(Math.round(Number(shown) * 60)).toBe(settings.warnSlackMinutes);
        }),
        { numRuns: 10 },
      );
    },
    SLOW,
  );
});

// ---- Every field has a name ------------------------------------------------------------

const SCREENS: React.ReactNode[] = [
  <RuleSettings key="rules" />,
  <WeekSettings key="week" />,
  <ActivitySettings key="subjects" />,
  <DetectedDefaults key="detected" />,
  <Semester key="semester" />,
  <Settings key="today" onClose={() => undefined} />,
  <TaskEditor key="editor" onClose={() => undefined} />,
];
const nameOfControl = (el: Element) => {
  const by = (el.getAttribute("aria-labelledby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join("");
  const labels = [...((el as HTMLInputElement).labels ?? [])].map((l) => l.textContent).join("");
  return (el.getAttribute("aria-label") ?? "") || by || labels;
};

describe("accesibilidad de los formularios", () => {
  // PRs: #84, #114, #231
  it(
    "todo campo tiene nombre, los botones de alternancia dicen su estado y nada lee ▼ ▲",
    async () => {
      await fc.assert(
        fc.property(fc.nat(SCREENS.length - 1), (n) => {
          open(SCREENS.at(n));
          if (n === 2) openRow();
          const controls = [...document.querySelectorAll("input, select, textarea")];
          expect(controls.filter((el) => !nameOfControl(el).trim())).toEqual([]);
          const toggles = [...document.querySelectorAll("button.chip, .kind-toggle button")];
          expect(toggles.filter((b) => !b.hasAttribute("aria-pressed"))).toEqual([]);
          const glyphs = [...document.querySelectorAll("button")].flatMap((b) => {
            const copy = b.cloneNode(true) as Element;
            for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
            return /[▼▲]/.test(copy.textContent ?? "") ? [copy.textContent] : [];
          });
          expect(glyphs).toEqual([]);
        }),
        { numRuns: 10 },
      );
    },
    SLOW,
  );
});
