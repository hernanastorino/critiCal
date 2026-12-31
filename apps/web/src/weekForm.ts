// What «Mi semana» checks and shows for the times and minutes typed in it.
import { awakeProblem } from "./dayLength.js";
import type { DaySettings, Meal, MealKind } from "./engine.js";
import { clampMinutes, isFigure, isWhole } from "./figures.js";
import { hhmmToMinutes, minutesToHhmm, parseClock } from "./format.js";
import { mealsOf } from "./planning.js";

export interface WeekFormValues {
  wake: string;
  morning: string;
  breakfast: string;
  breakfastMin: string;
  lunch: string;
  lunchMin: string;
  snack: string;
  snackMin: string;
  dinner: string;
  dinnerMin: string;
  freeFrom: string;
  bed: string;
}

/** An error and the fields it is about (it shows under the first one, all are marked). */
export interface WeekProblem {
  message: string;
  fields: string[];
}

/** Each meal with the time and the minutes typed for it. */
const mealRows = (f: WeekFormValues): { field: string; at: string; minutes: string }[] => [
  { field: "Desayuno", at: f.breakfast, minutes: f.breakfastMin },
  { field: "Almuerzo", at: f.lunch, minutes: f.lunchMin },
  { field: "Merienda", at: f.snack, minutes: f.snackMin },
  { field: "Cena", at: f.dinner, minutes: f.dinnerMin },
];

/** Every minutes field that is not a whole number from 0 to 240, each said for its field. */
function minutesProblems(form: WeekFormValues): WeekProblem[] {
  // A figure out of range would be corrected without a word (−20 → 0, 999 → 240).
  // What the person reads: the field says «Dura» beside its meal (the unit is inside it), never its technical name.
  return (
    [
      ["Arreglarse, traslado (min)", form.morning, "«Arreglarse, traslado»"],
      ["Dura (min), desayuno", form.breakfastMin, "«Dura» del desayuno"],
      ["Dura (min), almuerzo", form.lunchMin, "«Dura» del almuerzo"],
      ["Dura (min), merienda", form.snackMin, "«Dura» de la merienda"],
      ["Dura (min), cena", form.dinnerMin, "«Dura» de la cena"],
    ] as const
  )
    .filter(([, v]) => v.trim() !== "" && !(isWhole(v) && Number(v) <= 240))
    .map(([field, typed, shown]) => ({
      fields: [field],
      // «1,5» is not rounded behind the back: whole minutes only (as in Rutinas and Materias).
      message:
        isFigure(typed) && !isWhole(typed)
          ? `${shown}: solo números enteros, entre 0 y 240 min.`
          : `${shown} tiene que ser un número de minutos entre 0 y 240.`,
    }));
}

/** Whether a duration leaves the meal standing: only blank or a whole 0 takes its time away. */
const hasTime = (minutes: string) =>
  minutes.trim() !== "" && !(isWhole(minutes) && Number(minutes) === 0);

/** A time that is not one (a blank or impossible hour) would be read as midnight. */
function timeProblems(form: WeekFormValues): WeekProblem[] {
  const times: [string, string, string][] = [
    ["Me levanto", form.wake, "1"],
    ["Me acuesto", form.bed, "1"],
    ["Nada de estudio desde", form.freeFrom, "1"],
    ...mealRows(form).map((m): [string, string, string] => [m.field, m.at, m.minutes]),
  ];
  return times
    .filter(([, v, minutes]) => hasTime(minutes) && parseClock(v) === null)
    .map(([field]) => ({ message: "Hora inválida.", fields: [field] }));
}

interface PlacedMeal {
  field: string;
  start: number;
  length: number;
}

/** The meals that exist: a duration above 0 and a real time. */
function placedMeals(form: WeekFormValues): PlacedMeal[] {
  return mealRows(form).flatMap((m) => {
    const start = parseClock(m.at);
    // A figure out of range has its own error; its time is still checked (as a minute long).
    const length =
      isWhole(m.minutes) && Number(m.minutes) <= 240
        ? Number(m.minutes)
        : isFigure(m.minutes)
          ? 1
          : 0;
    return length > 0 && start !== null ? [{ field: m.field, start, length }] : [];
  });
}

/** A meal while asleep (the whole meal, not just its start) would vanish silently. */
function asleepProblems(meals: PlacedMeal[], form: WeekFormValues): WeekProblem[] {
  const wake = hhmmToMinutes(form.wake);
  const bed = hhmmToMinutes(form.bed);
  const bedEnd = wake < bed ? bed : bed + 1440;
  return meals
    .filter((m) => {
      const start = m.start < wake ? m.start + 1440 : m.start;
      return !(start >= wake && start + m.length <= bedEnd);
    })
    .map((m) => ({
      message: `${m.field} a las ${minutesToHhmm(m.start)} cae, o termina, cuando estás dormido (de ${form.bed} a ${form.wake}). Cambiá la hora, acortala o poné duración 0.`,
      fields: [m.field],
    }));
}

/** «Nada de estudio desde» between waking up and going to bed (after midnight, the gap is sleep). */
function freeProblems(form: WeekFormValues): WeekProblem[] {
  if (parseClock(form.freeFrom) === null) return [];
  const wake = hhmmToMinutes(form.wake);
  const bed = hhmmToMinutes(form.bed);
  const free = hhmmToMinutes(form.freeFrom);
  const fields = ["Nada de estudio desde"];
  if (bed < wake ? free > bed && free < wake : free < wake)
    return [
      {
        message: `«Nada de estudio desde» (${form.freeFrom}) cae antes de que te levantes (${form.wake}).`,
        fields,
      },
    ];
  if (bed > wake && free > bed)
    return [
      {
        message: `«Nada de estudio desde» (${form.freeFrom}) cae después de que te acuestes (${form.bed}).`,
        fields,
      },
    ];
  return [];
}

/** Breakfast, lunch, snack and dinner in that order (the later one never before). */
function orderProblems(
  meals: PlacedMeal[],
  form: WeekFormValues,
  asleep: ReadonlySet<string>,
): WeekProblem[] {
  const wake = hhmmToMinutes(form.wake);
  const at = (m: PlacedMeal) => (m.start < wake ? m.start + 1440 : m.start);
  return meals.flatMap((m, i) => {
    const before = meals[i - 1];
    if (!before || at(m) >= at(before)) return [];
    // The earlier meal is the one wrong (before waking up: «cae cuando estás dormido»). One
    // after midnight and before going to bed is not: the later one is out of order.
    if (before.start < wake && asleep.has(before.field)) return [];
    return [
      {
        message: `${m.field} (${minutesToHhmm(m.start)}) no puede ir antes que ${before.field.toLowerCase()} (${minutesToHhmm(before.start)}): las comidas van en orden, de desayuno a cena.`,
        fields: [m.field],
      },
    ];
  });
}

/** What depends on wake and bed being real, different times. */
function clockProblems(form: WeekFormValues): WeekProblem[] {
  const wake = parseClock(form.wake);
  const bed = parseClock(form.bed);
  if (wake === null || bed === null) return [];
  if (wake === bed)
    return [
      {
        message: "Me levanto y me acuesto no pueden ser a la misma hora.",
        fields: ["Me levanto", "Me acuesto"],
      },
    ];
  const meals = placedMeals(form);
  const inSleep = asleepProblems(meals, form);
  const asleep = [...inSleep, ...freeProblems(form)];
  // Said after what is about the meals and the free time, which fall asleep first in a day that is not one.
  const tooLong = asleep.length === 0 ? awakeProblem(form.wake, form.bed) : null;
  return [
    ...asleep,
    ...orderProblems(meals, form, new Set(inSleep.flatMap((p) => p.fields))),
    ...(tooLong ? [{ message: tooLong, fields: ["Me levanto", "Me acuesto"] }] : []),
  ];
}

/** Every problem of the form at once, each for its field(s); empty when it can be saved. */
export function weekProblems(form: WeekFormValues): WeekProblem[] {
  return [...minutesProblems(form), ...timeProblems(form), ...clockProblems(form)];
}

/** A time as typed («7», «7:5»), written the way a time field shows it («07:00»). */
export const clockText = (v: string) => {
  const m = parseClock(v);
  return m === null ? v : minutesToHhmm(m);
};

/** The form that edits a day. */
export function formOf(d: DaySettings) {
  const meals = mealsOf(d);
  const [breakfast, lunch, snack, dinner] = (
    ["desayuno", "almuerzo", "merienda", "cena"] as const
  ).map((k) => meals.find((m) => m.kind === k));
  return {
    wake: minutesToHhmm(d.wake),
    morning: String(d.morningMinutes ?? 0),
    breakfast: minutesToHhmm(breakfast?.start ?? d.wake),
    breakfastMin: String(breakfast ? breakfast.end - breakfast.start : 0),
    lunch: minutesToHhmm(lunch?.start ?? 780),
    lunchMin: String(lunch ? lunch.end - lunch.start : 0),
    snack: minutesToHhmm(snack?.start ?? 1050),
    snackMin: String(snack ? snack.end - snack.start : 0),
    dinner: minutesToHhmm(dinner?.start ?? 1260),
    dinnerMin: String(dinner ? dinner.end - dinner.start : 0),
    freeFrom: minutesToHhmm(d.freeFrom),
    bed: minutesToHhmm(d.bed),
  };
}

/** The day a form without problems says (see `weekProblems`). */
export function dayOf(form: WeekFormValues): DaySettings {
  const wake = hhmmToMinutes(form.wake);
  const bed = hhmmToMinutes(form.bed);
  // Going to bed after midnight: what comes after midnight belongs to the same day
  // (dinner at 00:45 is 24:45, not this morning).
  const late = (m: number) => (bed < wake && m < wake ? m + 1440 : m);
  const meal = (kind: MealKind, at: string, minutes: string): Meal => ({
    kind,
    start: hhmmToMinutes(at),
    // At most 4 h: a 99999-minute breakfast would not even fit a backup.
    end: hhmmToMinutes(at) + (clampMinutes(minutes, 0, 240) ?? 0),
  });
  const meals = [
    meal("desayuno", form.breakfast, form.breakfastMin),
    meal("almuerzo", form.lunch, form.lunchMin),
    meal("merienda", form.snack, form.snackMin),
    meal("cena", form.dinner, form.dinnerMin),
  ].filter((m) => m.end > m.start);
  return {
    wake,
    morningMinutes: clampMinutes(form.morning, 0, 240) ?? 0,
    bed,
    meals: meals.map((m) => ({
      ...m,
      start: late(m.start),
      end: late(m.start) + (m.end - m.start),
    })),
    freeFrom: late(hhmmToMinutes(form.freeFrom)),
  };
}
