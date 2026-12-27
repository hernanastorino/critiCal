// The pure rules behind the forms: what they accept, the backup and the planner take too,
// and what they refuse comes with a message for its field.
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { exportJson, parseBackup } from "../backup.js";
import { detectedRole } from "../calendars.js";
import { switchDays } from "../components/Preferences.js";
import { defaultDeadline } from "../components/TaskEditor.js";
import { awakeProblem, bedPassedProblem } from "../dayLength.js";
import { emptyData, TIMEZONE } from "../demo.js";
import { addDays, localParts, type ValidHours, weekdayOf, zonedInstant } from "../engine.js";
import { minutesToHhmm } from "../format.js";
import { optionLine, optionTitle } from "../friendly.js";
import { holidaysBetween } from "../holidays.js";
import { dateError, deadlineInRange, isBlank, stripInvisible, TITLE_MAX } from "../limits.js";
import type { AppData, AppTask } from "../model.js";
import { preferenceMisfits } from "../preferredHours.js";
import {
  addRow,
  applySheet,
  canAccept,
  fitOf,
  openSheet,
  type Sheet,
  slideMin,
  slideTotal,
  typeTotal,
} from "../repartir.js";
import { formOfHours, type HoursForm, hoursTooShort, readHours } from "../routineHours.js";
import { reducer } from "../store.js";
import { fitRoutine, validRoutine } from "../subjects.js";
import { clean, syllabusTasks } from "../syllabus.js";
import {
  awakeWeekMinutes,
  detectedToReset,
  habitProblems,
  parseUnit,
  sessionShown,
  slotNote,
} from "../taskForm.js";
import { weekToPlan } from "../week-review.js";
import { dayOf, formOf, type WeekFormValues, weekProblems } from "../weekForm.js";
import { weekTypeCounts } from "../weekType.js";
import { clockArb, instantArb, looksBlank, messyTextArb, NOW, two } from "./kitE.js";

const SLOW = 60_000;

beforeAll(() => {
  // The backup import reads the clock (the range of dates it takes).
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

/** The app's own backup of `data` reads back. */
const backupTakes = (data: AppData) => {
  expect(parseBackup(exportJson(data, NOW))).not.toHaveProperty("error");
};

// ---- Mi semana -------------------------------------------------------------------------

const MEALS = [
  { at: "breakfast", minutes: "breakfastMin", name: "Desayuno" },
  { at: "lunch", minutes: "lunchMin", name: "Almuerzo" },
  { at: "snack", minutes: "snackMin", name: "Merienda" },
  { at: "dinner", minutes: "dinnerMin", name: "Cena" },
] as const;
const FIELD_NAMES = [
  "Me levanto",
  "Me acuesto",
  "Arreglarse, traslado (min)",
  "Nada de estudio desde",
  ...MEALS.flatMap((m) => [m.name, `Dura (min), ${m.name.toLowerCase()}`]),
];

/** A day with meals in order while awake and the free time before going to bed. */
const weekArb = (awakeArb: fc.Arbitrary<number>, meal: fc.Arbitrary<number>) =>
  fc
    .record({
      wake: fc.integer({ min: 0, max: 1439 }),
      awake: awakeArb,
      morning: fc.integer({ min: 0, max: 240 }),
      cuts: fc.array(fc.integer({ min: 0, max: 1000 }), { minLength: 5, maxLength: 5 }),
      lengths: fc.array(meal, { minLength: 4, maxLength: 4 }),
    })
    .map(({ wake, awake, morning, cuts, lengths }) => {
      const sorted = [...cuts].sort((a, b) => a - b);
      const clock = (offset: number) => minutesToHhmm(wake + offset);
      const at = (i: number) => Math.floor(((sorted.at(i) ?? 0) / 1000) * Math.max(0, awake - 40));
      const length = (i: number) => String(lengths.at(i) ?? 0);
      return {
        wake: clock(0),
        morning: String(morning),
        breakfast: clock(at(0)),
        breakfastMin: length(0),
        lunch: clock(at(1)),
        lunchMin: length(1),
        snack: clock(at(2)),
        snackMin: length(2),
        dinner: clock(at(3)),
        dinnerMin: length(3),
        freeFrom: clock(at(4)),
        bed: clock(awake),
      } satisfies WeekFormValues;
    });

/** A day anyone could live. */
const goodWeekArb = weekArb(fc.integer({ min: 240, max: 1320 }), fc.integer({ min: 0, max: 40 }));
/** Too short or too long a day, with nothing else in the way. */
const lengthArb = fc.oneof(
  weekArb(fc.integer({ min: 1, max: 1439 }), fc.constant(0)),
  goodWeekArb.map((f) => ({ ...f, bed: f.wake })),
);

const oddArb = fc.oneof(
  clockArb().map((c) => c.text),
  fc.integer({ min: -20, max: 3000 }).map(String),
  fc.constantFrom("", "abc", "1,5", "2.5", "99:99", "25:00", "1e2", "-5abc", "241", "0"),
);
const KEYS = [
  ...["wake", "morning", "freeFrom", "bed"],
  ...MEALS.flatMap((m) => [m.at, m.minutes]),
] as (keyof WeekFormValues)[];

/** A good day with some fields typed over. */
const anyWeekArb = fc
  .tuple(
    fc.oneof({ weight: 4, arbitrary: goodWeekArb }, { weight: 1, arbitrary: lengthArb }),
    fc.array(fc.tuple(fc.constantFrom(...KEYS), oddArb), { maxLength: 3 }),
  )
  .map(([base, typed]) => ({ ...base, ...Object.fromEntries(typed) }) as WeekFormValues);

/** Minutes of a clock read by hand, NaN when it is not one. */
function clockOf(v: string): number {
  const m = /^\s*(\d{1,2})(?::(\d{1,2}))?\s*$/.exec(v);
  if (!m || Number(m[1]) > 23 || Number(m[2] ?? 0) > 59) return Number.NaN;
  return Number(m[1]) * 60 + Number(m[2] ?? 0);
}
const wholeUpTo240 = (v: string) => v.trim() === "" || (/^\s*\d+\s*$/.test(v) && Number(v) <= 240);

/** The meals of a form fit, in order, inside the waking hours (`from` minutes after waking). */
function mealsFit(form: WeekFormValues, from: (clock: string) => number, awake: number): boolean {
  let last = 0;
  return MEALS.every((m) => {
    const minutes = new Map(Object.entries(form)).get(m.minutes) ?? "";
    if (!wholeUpTo240(minutes)) return false;
    if (Number(minutes) === 0) return true;
    const start = from(new Map(Object.entries(form)).get(m.at) ?? "");
    const ok = start >= last && start + Number(minutes) <= awake;
    last = start;
    return ok;
  });
}

/** What the SPEC asks of a day, written apart from the form's code. */
function dayIsValid(form: WeekFormValues): boolean {
  const wake = clockOf(form.wake);
  const from = (v: string) => (clockOf(v) - wake + 1440) % 1440;
  const awake = from(form.bed);
  if (!(awake >= 240 && awake <= 1320)) return false;
  if (!wholeUpTo240(form.morning)) return false;
  if (!(from(form.freeFrom) <= awake)) return false;
  return mealsFit(form, from, awake);
}

/**
 * Known gap: with a bedtime after midnight, a meal placed after midnight followed in the list by
 * one in the morning is out of order and the form says nothing.
 */
function crossesMidnight(form: WeekFormValues): boolean {
  const wake = clockOf(form.wake);
  const values = new Map(Object.entries(form));
  const starts = MEALS.filter((m) => Number(values.get(m.minutes)) > 0).map((m) =>
    clockOf(values.get(m.at) ?? ""),
  );
  return starts.some((t, i) => i > 0 && (starts.at(i - 1) ?? 0) < wake && t >= wake);
}

const withWeek = (form: WeekFormValues): AppData => {
  const data = emptyData();
  const day = dayOf(form);
  return { ...data, settings: { ...data.settings, week: data.settings.week.map(() => day) } };
};

/** A form the app accepted: saved, shown again and backed up without changing. */
function checkAccepted(form: WeekFormValues) {
  const day = dayOf(form);
  const times = [day.wake, day.bed, day.freeFrom, ...day.meals.flatMap((m) => [m.start, m.end])];
  expect(times.filter((t) => !Number.isInteger(t))).toEqual([]);
  const shown = formOf(day);
  expect(weekProblems(shown)).toEqual([]);
  expect(dayOf(shown)).toEqual(day);
  backupTakes(withWeek(form));
}

describe("Mi semana", () => {
  // PRs: #69, #105, #135, #136, #253
  it(
    "acepta exactamente los días posibles, y lo aceptado se vuelve a mostrar y a importar igual",
    () => {
      let accepted = 0;
      let refused = 0;
      fc.assert(
        fc.property(anyWeekArb, (form) => {
          if (crossesMidnight(form)) return;
          const problems = weekProblems(form);
          expect(problems.length === 0, JSON.stringify(problems)).toBe(dayIsValid(form));
          for (const p of problems) {
            expect(p.message).toBeTruthy();
            expect(p.fields.length).toBeGreaterThan(0);
            expect(p.fields.filter((f) => !FIELD_NAMES.includes(f))).toEqual([]);
          }
          if (problems.length) refused += 1;
          else {
            accepted += 1;
            checkAccepted(form);
          }
        }),
        { numRuns: 600 },
      );
      expect(accepted).toBeGreaterThan(50);
      expect(refused).toBeGreaterThan(50);
    },
    SLOW,
  );

  // PRs: #254, #268
  it("marca de una vez todos los campos mal escritos", () => {
    const wrong = fc.uniqueArray(fc.constantFrom(...KEYS), { minLength: 1, maxLength: 6 });
    fc.assert(
      fc.property(goodWeekArb, wrong, (base, keys) => {
        const meal = (k: string) => MEALS.find((m) => m.at === k || m.minutes === k);
        const bad = keys.map((k) => {
          const isMinutes = k === "morning" || k.endsWith("Min");
          return [k, isMinutes ? "999" : "99:99"] as const;
        });
        // A meal with no duration has no hour to complain about.
        const form = { ...base, ...Object.fromEntries(bad) } as WeekFormValues;
        const marked = new Set(weekProblems(form).flatMap((p) => p.fields));
        const values = new Map(Object.entries(form));
        for (const k of keys) {
          const m = meal(k);
          if (m && k === m.at && values.get(m.minutes) === "0") continue;
          const name = m ? (k === m.at ? m.name : `Dura (min), ${m.name.toLowerCase()}`) : null;
          const own = new Map([
            ["wake", "Me levanto"],
            ["bed", "Me acuesto"],
            ["freeFrom", "Nada de estudio desde"],
            ["morning", "Arreglarse, traslado (min)"],
          ]);
          expect(marked).toContain(name ?? own.get(k));
        }
      }),
      { numRuns: 300 },
    );
  });

  // PRs: #300
  it("una comida puesta antes de levantarse se le marca a ella, no a otra", () => {
    let cases = 0;
    fc.assert(
      fc.property(goodWeekArb, fc.constantFrom(...MEALS), fc.nat(10_000), (base, meal, n) => {
        const wake = clockOf(base.wake);
        const awake = (clockOf(base.bed) - wake + 1440) % 1440;
        // Known gap: kept to days that end before midnight (see above, a late meal blames the next).
        if (wake + awake >= 1440) return;
        // Before waking up, on the same calendar day.
        const room = wake;
        if (room < 1) return;
        cases += 1;
        const form = {
          ...base,
          [meal.at]: minutesToHhmm(wake - 1 - (n % room)),
          [meal.minutes]: "20",
        } as WeekFormValues;
        const marked = weekProblems(form).flatMap((p) => p.fields);
        expect(marked).toContain(meal.name);
        const others = MEALS.filter((m) => m !== meal).map((m) => m.name as string);
        expect(marked.filter((f) => others.includes(f))).toEqual([]);
      }),
      { numRuns: 400 },
    );
    expect(cases).toBeGreaterThan(100);
  });

  // PRs: #137, #134
  it("el largo del día se acepta entre 4 y 22 h, sea cual sea la hora", () => {
    fc.assert(
      fc.property(clockArb(), fc.integer({ min: 1, max: 1440 }), (wake, awake) => {
        const bed = minutesToHhmm(wake.minutes + awake);
        expect(awakeProblem(wake.text, bed) === null).toBe(awake >= 240 && awake <= 1320);
      }),
      { numRuns: 500 },
    );
  });

  // PRs: #307
  it("una hora de acostarse de hoy se rechaza cuando ya pasó, y la de la madrugada no", () => {
    fc.assert(
      fc.property(clockArb(), clockArb(), fc.integer({ min: 0, max: 1439 }), (wake, bed, now) => {
        const passed = bed.minutes > wake.minutes && bed.minutes <= now;
        expect(bedPassedProblem(wake.text, bed.text, now) !== null).toBe(passed);
      }),
      { numRuns: 500 },
    );
  });

  // PRs: #296, #115
  it("sumar y sacar un día no cambia el borrador, y lo escrito sigue ahí al volver", () => {
    const week = emptyData().settings.week;
    const days = fc.subarray([0, 1, 2, 3, 4, 5, 6], { minLength: 1, maxLength: 6 });
    fc.assert(
      fc.property(days, days, fc.nat(6), fc.integer({ min: 1, max: 200 }), (a, b, n, m) => {
        const dayAt = (i: number) => {
          const day = week.at(i);
          if (!day) throw new Error("the week has seven days");
          return day;
        };
        const saved = formOf(dayAt(a[0] ?? 0));
        const start = { days: a, form: saved, held: {} };
        const rest = [0, 1, 2, 3, 4, 5, 6].filter((d) => !a.includes(d));
        const extra = rest.at(n % rest.length) ?? 0;
        const more = switchDays(start, [...a, extra], week);
        // With nothing typed, the day just added shows what it has saved.
        expect(more.form).toEqual(formOf(dayAt(extra)));
        const uniform = a.every(
          (d) => JSON.stringify(week.at(d)) === JSON.stringify(week.at(a[0] ?? 0)),
        );
        if (uniform) expect(JSON.stringify(switchDays(more, a, week))).toBe(JSON.stringify(start));
        const typed = { ...start, form: { ...saved, morning: String(m + 30) } };
        const back = switchDays(switchDays(typed, b, week), a, week);
        expect(back.form.morning).toBe(String(m + 30));
      }),
      { numRuns: 300 },
    );
  });
});

// ---- Franjas de una rutina -----------------------------------------------------------------

const sideArb = fc.oneof(
  { weight: 2, arbitrary: fc.constant("") },
  { weight: 5, arbitrary: clockArb().map((c) => c.text) },
  { weight: 1, arbitrary: fc.constantFrom("abc", "99:00") },
);
/** A franja about as long as a short session, off the grid as often as not. */
const tightArb = fc
  .record({ from: fc.integer({ min: 0, max: 1300 }), length: fc.integer({ min: 1, max: 130 }) })
  .map(({ from, length }) => ({ from: minutesToHhmm(from), to: minutesToHhmm(from + length) }));
const franjaArb = fc
  .tuple(fc.oneof(fc.record({ from: sideArb, to: sideArb }), tightArb), fc.boolean())
  .map(([sides, off]) => ({ ...sides, off }));
const hoursFormArb: fc.Arbitrary<HoursForm> = fc.record({
  all: franjaArb.map(({ from, to }) => ({ from, to })),
  perDay: fc.boolean(),
  days: fc.array(franjaArb, { minLength: 7, maxLength: 7 }),
});

const sessionArb = fc.oneof(fc.integer({ min: 1, max: 90 }), fc.integer({ min: 1, max: 360 }));

/** Whether whole 30-minute slots inside the range hold a session (counted by hand). */
function holds(r: { start: number; end: number }, session: number): boolean {
  const need = Math.max(1, Math.round(session / 30)) * 30;
  const first = Math.ceil(r.start / 30) * 30;
  return first + need <= r.end;
}

/** What a day gets from some valid hours: its own franja, the general one, or all day. */
const dayRangeOf = (hours: ValidHours | undefined, day: number) => {
  const own = hours?.days?.[day];
  return own === null ? null : (own ?? hours?.all ?? { start: 0, end: 1440 });
};

/** The routine that form would add, as the store saves it. */
function withRoutine(hours: ValidHours | undefined, sessions: number, minutes: number): AppData {
  return reducer(emptyData(), {
    type: "saveRoutine",
    name: "Gym",
    sessionsPerWeek: sessions,
    sessionMinutes: minutes,
    ...(hours && { validHours: hours }),
    now: NOW,
  });
}

describe("franjas de una rutina", () => {
  // PRs: #151, #174
  it(
    "una franja aceptada deja algún día y entra una sesión en la grilla; el respaldo la toma",
    () => {
      let accepted = 0;
      fc.assert(
        fc.property(hoursFormArb, sessionArb, (form, session) => {
          const read = readHours(form, session);
          if (read.problems.length) {
            expect(read.problems.every((p) => p.field && p.text)).toBe(true);
            return;
          }
          accepted += 1;
          const days = [0, 1, 2, 3, 4, 5, 6].map((d) => dayRangeOf(read.hours, d));
          expect(days.some((r) => r !== null)).toBe(true);
          expect(days.filter((r) => r && !holds(r, session))).toEqual([]);
          expect(hoursTooShort(read.hours, session)).toBe(false);
          // Shown again it means the same (an all-day franja may come back as no limit).
          const again = readHours(formOfHours(read.hours), session).hours;
          expect([0, 1, 2, 3, 4, 5, 6].map((d) => dayRangeOf(again, d))).toEqual(days);
          backupTakes(withRoutine(read.hours, 1, session));
        }),
        { numRuns: 800 },
      );
      expect(accepted).toBeGreaterThan(80);
    },
    SLOW,
  );

  // PRs: #300
  it("avisa que la franja preferida no se cruza solo si ningún día la cruza", () => {
    const range = fc
      .tuple(fc.integer({ min: 0, max: 46 }), fc.integer({ min: 1, max: 20 }))
      .map(([a, n]) => ({ start: a * 30, end: Math.min(1440, (a + n) * 30) }));
    const day = fc.option(range, { nil: undefined, freq: 3 });
    const own = fc.oneof(day, fc.constant(null));
    const hoursArb = fc.record({ all: day, days: fc.array(own, { minLength: 7, maxLength: 7 }) });
    let misfits = 0;
    fc.assert(
      fc.property(hoursArb, range, (hours, preferred) => {
        const days = Object.fromEntries(
          hours.days.flatMap((r, i) => (r === undefined ? [] : [[i, r]])),
        );
        const validHours = { ...(hours.all && { all: hours.all }), days } as ValidHours;
        const data = withRoutine(validHours, 1, 30);
        const activities = data.activities.map((a) => ({ ...a, preferred }));
        const shown = preferenceMisfits({ ...data, activities }).length;
        const open = hours.days
          .map((r) => (r === undefined ? (hours.all ?? { start: 0, end: 1440 }) : r))
          .filter((r) => r !== null);
        const meets = open.some((r) => r.start < preferred.end && preferred.start < r.end);
        expect(shown).toBe(open.length > 0 && !meets ? 1 : 0);
        misfits += shown;
      }),
      { numRuns: 400 },
    );
    expect(misfits).toBeGreaterThan(0);
  });
});

// ---- Hábitos, partes, programa y materias ------------------------------------------------

const numberArb = fc.oneof(
  fc.integer({ min: -5, max: 3000 }).map(String),
  fc.integer({ min: 1, max: 14 }).map(String),
  fc.constantFrom("", "1,5", "abc", "1e2", "0"),
);

const habitTask = (times: number, minutes: number): AppTask => ({
  id: "22222222-2222-4222-8222-222222222222",
  activityId: "11111111-1111-4111-8111-111111111111",
  title: "Hábito",
  kind: "habit",
  estimateMinutes: times * minutes,
  minMinutes: times * minutes,
  sessionsPerWeek: times,
  sessionMinutes: minutes,
  priority: 2,
  status: "active",
  units: [],
});

const withTasks = (tasks: AppTask[], kind: "materia" | "rutina" = "materia"): AppData => ({
  ...emptyData(),
  activities: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Álgebra",
      color: "#ff8a00",
      academic: true,
      kind,
      maxSessionMinutes: 120,
      minBlockMinutes: 60,
    },
  ],
  tasks,
});

describe("hábitos y materias", () => {
  // PRs: #121, #194
  it("un hábito aceptado entra en la semana despierta y el respaldo lo toma", () => {
    const week = emptyData().settings.week;
    let accepted = 0;
    fc.assert(
      fc.property(numberArb, numberArb, fc.boolean(), (times, minutes, routine) => {
        const room = awakeWeekMinutes(week);
        const found = habitProblems(times, minutes, room, routine);
        if (found.times || found.minutes) return;
        accepted += 1;
        const [t, m] = [Number(times), Number(minutes)];
        expect(t * m).toBeLessThanOrEqual(room);
        expect(Number.isInteger(t) && Number.isInteger(m) && t >= 1 && m >= 1).toBe(true);
        backupTakes(withTasks([habitTask(t, m)], routine ? "rutina" : "materia"));
      }),
      { numRuns: 500 },
    );
    expect(accepted).toBeGreaterThan(20);
  });

  // PRs: #194
  it(
    "una materia con cualquier estudio semanal, pasada a rutina, se exporta e importa",
    () => {
      fc.assert(
        fc.property(fc.integer({ min: 1, max: 168 * 60 }), (minutes) => {
          const id = "11111111-1111-4111-8111-111111111111";
          const studied = reducer(withTasks([]), {
            type: "weeklyStudy",
            activityId: id,
            minutes,
            now: NOW,
          });
          backupTakes(studied);
          const sorted = reducer(studied, {
            type: "sortActivity",
            activityId: id,
            as: "rutina",
            now: NOW,
          });
          backupTakes(sorted);
          for (const t of sorted.tasks.map(fitRoutine))
            expect(validRoutine(t.sessionsPerWeek ?? 0, t.sessionMinutes ?? 0)).toBe(true);
        }),
        { numRuns: 25 },
      );
    },
    SLOW,
  );

  // PRs: #322
  it("una sesión que no cae en la grilla se muestra como lo que de verdad ocupa", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 360 }), (minutes) => {
        const reserved = Math.ceil(minutes / 30) * 30;
        const shown = sessionShown(minutes, 30);
        expect(slotNote(minutes, 30) === null).toBe(minutes % 30 === 0);
        const first = /^(\d+)(h| min)/.exec(shown);
        expect(Number(first?.[1]) * (first?.[2] === "h" ? 60 : 1)).toBe(reserved);
        expect(shown.includes("pediste")).toBe(reserved !== minutes);
      }),
      { numRuns: 200 },
    );
  });

  // PRs: #322
  it("lo detectado se cuenta igual aunque su evento ya no esté", () => {
    const role = fc.constantFrom("parcial", "entrega", "presentacion" as const);
    fc.assert(
      fc.property(fc.array(role, { minLength: 1, maxLength: 5 }), (roles) => {
        const tasks = roles.map(
          (r, i): AppTask => ({
            ...habitTask(1, 60),
            id: `t${i}`,
            kind: "deliverable",
            sourceEventId: `e${i}`,
            sourceRole: r as AppTask["sourceRole"],
            estimateMinutes: 17,
          }),
        );
        const data = withTasks(tasks);
        for (const t of tasks) expect(detectedRole(data, t)).toBe(t.sourceRole);
        expect(detectedToReset(data)).toBe(tasks.length);
      }),
      { numRuns: 100 },
    );
  });
});

describe("partes", () => {
  // PRs: #138
  it(
    "toda parte que el campo acepta tiene nombre visible y el respaldo la toma",
    () => {
      // Known gap: a name of only zero-width characters is taken (`parseUnit` uses `trim`).
      const nameArb = fc.constantFrom("Práctico 5", "B", "x".repeat(80), "x".repeat(81), "", "  ");
      let accepted = 0;
      fc.assert(
        fc.property(nameArb, fc.integer({ min: -10, max: 200_000 }), (name, n) => {
          const part = parseUnit(`${name} (${n})`);
          if (!part || "error" in part) return;
          accepted += 1;
          expect(part.title.trim()).not.toBe("");
          expect(part.title.length).toBeLessThanOrEqual(TITLE_MAX);
          const task: AppTask = {
            ...habitTask(1, 60),
            kind: "deliverable",
            deadline: NOW + 86_400_000,
            sessionsPerWeek: undefined,
            sessionMinutes: undefined,
            estimateMinutes: part.minutes,
            minMinutes: 0,
            units: [{ id: "u", title: part.title, estimateMinutes: part.minutes }],
          };
          backupTakes(withTasks([task]));
        }),
        { numRuns: 300 },
      );
      expect(accepted).toBeGreaterThan(20);
    },
    SLOW,
  );

  // PRs: #138
  it("un programa importado no crea partes de 0 y el respaldo toma lo que crea", () => {
    const hrs = fc.oneof(
      fc.constantFrom(0, 0.1, 0.2, 200, 1e9, -3),
      fc.double({ min: 0, max: 50 }),
    );
    const units = fc.array(hrs, { minLength: 1, maxLength: 6 });
    fc.assert(
      fc.property(units, (list) => {
        const read = clean({
          subject: "Álgebra",
          units: list.map((h, i) => ({ title: `U${i}`, hours: h })),
          assessments: [],
        });
        const planned = (read?.units ?? []).map((u) => ({
          title: u.title,
          minutes: Math.round(u.hours * 60),
        }));
        let n = 0;
        const made = syllabusTasks({
          subject: "Álgebra",
          activities: [],
          assessments: [
            { title: "Parcial", kind: "parcial", date: "2026-12-10", units: planned, minutes: 60 },
          ],
          timeZone: TIMEZONE,
          newId: () => `id-${n++}`,
          color: "#ff8a00",
        });
        const parts = made.tasks.flatMap((t) => t.units);
        const asked = planned.filter((u) => u.minutes > 0).map((u) => u.title);
        expect(parts.map((u) => u.title)).toEqual(asked);
        expect(parts.filter((u) => !(u.estimateMinutes >= 1))).toEqual([]);
        backupTakes({ ...emptyData(), activities: [made.activity], tasks: made.tasks });
      }),
      { numRuns: 100 },
    );
  });
});

// ---- Repartir tiempo -----------------------------------------------------------------------

const delivery = (units: AppTask["units"] = []): AppTask => ({
  ...habitTask(1, 60),
  kind: "deliverable",
  deadline: NOW + 5 * 86_400_000,
  sessionsPerWeek: undefined,
  sessionMinutes: undefined,
  estimateMinutes: 600,
  minMinutes: 300,
  units,
});

describe("Repartir tiempo", () => {
  // PRs: #331
  it("el mínimo que se ve es siempre el elegido, recortado al total del momento", () => {
    const step = fc.tuple(
      fc.constantFrom("slide", "type", "min"),
      fc.integer({ min: 0, max: 100 }).map((n) => n * 15),
    );
    fc.assert(
      fc.property(fc.array(step, { maxLength: 12 }), (steps) => {
        let sheet = openSheet(delivery());
        let pick = 300;
        for (const [kind, value] of steps) {
          if (kind === "min") {
            sheet = slideMin(sheet, value);
            pick = Math.min(value, sheet.total);
          } else sheet = kind === "slide" ? slideTotal(sheet, value) : typeTotal(sheet, value);
          expect(sheet.min).toBe(Math.min(pick, sheet.total));
        }
      }),
      { numRuns: 300 },
    );
  });

  // PRs: #331
  it("un reparto aceptado no deja temas nuevos sin nombre, repetidos ni larguísimos", () => {
    const name = fc.constantFrom(
      ...["Límites", "limites", " LÍMITES ", "Series", "", "   ", "a".repeat(80), "a".repeat(81)],
    );
    const fold = (t: string) =>
      t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
    let accepted = 0;
    fc.assert(
      fc.property(fc.array(name, { minLength: 1, maxLength: 4 }), (names) => {
        const sheet: Sheet = names.reduce(
          (s, n, i) => addRow(s, n, `n${i}`),
          openSheet({ estimateMinutes: 600, minMinutes: 0, units: [] }),
        );
        const full = { ...sheet, total: 0 };
        const given = {
          ...full,
          total: names.length * 15,
          rows: full.rows.map((r) => ({ ...r, minutes: 15 })),
        };
        if (!canAccept(given)) return;
        accepted += 1;
        const titles = applySheet(delivery(), given).units.map((u) => u.title);
        expect(titles.filter((t) => !t.trim() || t.length > TITLE_MAX)).toEqual([]);
        expect(new Set(titles.map(fold)).size).toBe(titles.length);
      }),
      { numRuns: 500 },
    );
    expect(accepted).toBeGreaterThan(20);
  });

  // PRs: #348
  it("dice si entra aunque la tarea todavía no tenga materia o la materia no exista", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("", "new", "huérfana"),
        fc.integer({ min: 1, max: 400 }),
        (activityId, quarters) => {
          const trial = { ...delivery(), activityId, estimateMinutes: quarters * 15 };
          expect(["plan", "deadline", null]).toContain(fitOf(emptyData(), NOW, trial));
        },
      ),
      { numRuns: 30 },
    );
  });
});

// ---- Fechas, semanas y textos de opciones --------------------------------------------------

const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

describe("fechas", () => {
  // PRs: #65, #134
  it("una fecha que no existe o fuera de 2000–2031 se rechaza con un mensaje", () => {
    const year = fc.oneof(
      fc.integer({ min: 1990, max: 2040 }),
      fc.constantFrom(1, 1999, 9999, 200_000),
    );
    const parts = fc.tuple(year, fc.integer({ min: 1, max: 13 }), fc.integer({ min: 1, max: 32 }));
    fc.assert(
      fc.property(parts, ([y, m, d]) => {
        const text = `${String(y).padStart(4, "0")}-${two(m)}-${two(d)}`;
        const real = y <= 9999 && m <= 12 && d <= daysIn(y, m);
        const ok = real && y >= 2000 && y <= 2031;
        expect(dateError(text, NOW) === null).toBe(ok);
        if (real) expect(deadlineInRange(Date.UTC(y, m - 1, d, 12), NOW)).toBe(ok);
      }),
      { numRuns: 800 },
    );
  });

  // PRs: #134
  it("los feriados de un rango aceptado son de ese rango", () => {
    const date = fc.integer({ min: 0, max: 11_600 }).map((n) => addDays("2000-01-01", n));
    fc.assert(
      fc.property(date, date, (a, b) => {
        const [from, to] = a <= b ? [a, b] : [b, a];
        expect(dateError(from, NOW)).toBeNull();
        expect(holidaysBetween(from, to).filter((h) => h.date < from || h.date > to)).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });

  // PRs: #349
  it("la fecha límite de una entrega nueva es a las 23:59 del tercer día", () => {
    fc.assert(
      fc.property(instantArb, (now) => {
        const due = localParts(TIMEZONE, defaultDeadline(TIMEZONE, now));
        expect(due).toMatchObject({
          date: addDays(localParts(TIMEZONE, now).date, 3),
          minuteOfDay: 1439,
        });
      }),
      { numRuns: 300 },
    );
  });

  // PRs: #208
  it("la planificación semanal resume de lunes a domingo la semana que sigue", () => {
    fc.assert(
      fc.property(instantArb, (now) => {
        const days = weekToPlan(emptyData(), now);
        const today = localParts(TIMEZONE, now).date;
        expect(days.map(weekdayOf)).toEqual([1, 2, 3, 4, 5, 6, 0]);
        expect((days[0] ?? "") > today).toBe(true);
        expect((days[0] ?? "") <= addDays(today, 7)).toBe(true);
        expect(zonedInstant(TIMEZONE, days[0] ?? "", 0)).toBeGreaterThan(now);
      }),
      { numRuns: 300 },
    );
  });

  // PRs: #236
  it("«Tu semana tipo» cuenta solo las rutinas que siguen activas", () => {
    const routine = fc.record({
      status: fc.constantFrom("active", "done", "dropped" as const),
      paused: fc.boolean(),
    });
    fc.assert(
      fc.property(fc.array(routine, { maxLength: 6 }), (list) => {
        const activities = list.map((_, i) => ({
          ...(withTasks([], "rutina").activities[0] as AppData["activities"][number]),
          id: `r${i}`,
        }));
        const tasks = list.map((r, i) => ({
          ...habitTask(1, 60),
          id: `h${i}`,
          activityId: `r${i}`,
          status: r.status as AppTask["status"],
          paused: r.paused,
        }));
        const running = list.filter((r) => r.status === "active" && !r.paused).length;
        expect(weekTypeCounts({ ...emptyData(), activities, tasks }).rutinas).toBe(running);
      }),
      { numRuns: 100 },
    );
  });
});

const optionArb = fc.record({
  kind: fc.constantFrom("proportional", "use-free-time", "minimum-only", "postpone"),
  share: fc.integer({ min: 1, max: 99 }),
  result: fc.record({
    feasible: fc.boolean(),
    status: fc.array(fc.record({ targetDeficit: fc.constantFrom(0, 30) }), { maxLength: 3 }),
  }),
});

describe("lo que promete una opción", () => {
  // PRs: #291, #343, #346, #360
  it("no promete llegar a todo si algo queda afuera, ni dice «todo menos» de nada", () => {
    const left = fc.option(fc.array(fc.constantFrom("Parcial", "Gym"), { maxLength: 2 }), {
      nil: null,
    });
    fc.assert(
      fc.property(optionArb, fc.boolean(), left, (o, met, noFit) => {
        const option = { ...o, label: `Usar tiempo libre ${o.share} % para llegar` };
        const line = optionLine(option, met, noFit);
        const whole = /llegás a todos los mínimos|llegás al objetivo/.test(line);
        if (noFit?.length || o.kind === "proportional") expect(whole).toBe(false);
        if (!met && !o.result.feasible) expect(whole).toBe(false);
        if (!noFit?.length) expect(line).not.toContain("todo menos");
        if (o.kind === "use-free-time")
          expect(optionTitle(option).endsWith("para llegar")).toBe(o.result.feasible);
      }),
      { numRuns: 500 },
    );
  });

  // PRs: #69, #135
  it("isBlank dice que no se ve nada solo cuando stripInvisible no deja nada", () => {
    fc.assert(
      fc.property(messyTextArb, (text) => {
        expect(isBlank(text)).toBe(looksBlank(text));
        expect(stripInvisible(text) === "").toBe(looksBlank(text));
      }),
      { numRuns: 500 },
    );
  });
});
