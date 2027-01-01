// Hours, minutes and clocks as the app prints and reads them.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fromHours, toHours } from "../components/fields.js";
import { awakeMinutes, awakeProblem, awakeText } from "../dayLength.js";
import { hours, parseClock, parseHoursText, span } from "../format.js";
import { UNIT_MINUTES_MAX } from "../limits.js";
import {
  detectedProblem,
  durationLabel,
  estimateProblem,
  hoursField,
  hoursProblem,
  minimumProblem,
  parseUnit,
  partsSummary,
} from "../taskForm.js";
import { clockArb, clockSpellings, fullWidth, two } from "./kitE.js";

/** The minutes a printed duration says, read by hand: «3h15», «45m», «1 h 30 min», «7 min». */
function spoken(text: string): number {
  const figure = /^(?:(\d+) ?h)? ?(?:(\d+) ?(?:m|min)?)?$/.exec(text);
  return figure ? Number(figure[1] ?? 0) * 60 + Number(figure[2] ?? 0) : Number.NaN;
}

/** The ways of writing `h` hours and `m` minutes that carry an «h» or a colon. */
function marked(h: number, m: number): string[] {
  const mm = two(m);
  const all = [`${h}h${mm}`, `${h}h ${m}`, `${h}:${mm}`, `${h}h${mm}m`, `${h} h ${m} min`];
  all.push(`${h}hs ${m} mins`, `${h} horas ${m} minutos`, `${h}H${mm}`);
  return m === 0 ? [...all, `${h}h`, `${h} hs`, `${h} hora`] : all;
}

/** The plain figures (no unit): only for minutes a decimal writes exactly. */
function figures(h: number, m: number): string[] {
  if (m % 15 !== 0) return [];
  const exact = String(h + m / 60);
  return [exact, exact.replace(".", ","), ` ${exact} `];
}

const durationArb = fc.record({
  h: fc.integer({ min: 0, max: 999 }),
  m: fc.oneof(fc.integer({ min: 0, max: 59 }), fc.constantFrom(0, 15, 30, 45)),
  pick: fc.nat(100),
  wide: fc.boolean(),
});
const spell = (list: string[], pick: number, wide: boolean) => {
  const s = list.at(pick % list.length) ?? "";
  return wide ? fullWidth(s) : s;
};

/** What every hours field makes of one spelling of `total` minutes. */
function readers(text: string, total: number) {
  return {
    parse: Math.round(parseHoursText(text) * 60),
    form: fromHours(text),
    field: hoursProblem(text),
    estimate: total > 0 ? estimateProblem(text, 0) : null,
    minimum: minimumProblem(text, 1000),
    total,
  };
}
const accepted = (total: number) => ({
  parse: total,
  form: total,
  field: null,
  estimate: null,
  minimum: null,
  total,
});

const badHoursArb = fc.oneof(
  fc.tuple(fc.nat(99), fc.integer({ min: 60, max: 99 })).map(([h, m]) => `${h}h${m}`),
  fc.tuple(fc.nat(99), fc.integer({ min: 60, max: 99 })).map(([h, m]) => `${h}:${m}`),
  fc.tuple(fc.nat(99), fc.nat(308)).map(([n, e]) => `${n}e${e}`),
  fc.integer({ min: 1, max: 999 }).map((n) => `-${n}`),
  fc.integer({ min: 1, max: 999 }).map((n) => `${n}abc`),
  fc.integer({ min: 1, max: 999 }).map((n) => `.${n}`),
  fc.integer({ min: 1001, max: 1e9 }).map((n) => String(n)),
  fc.constantFrom("abc", "h", "1,2,3", "0x10", "NaN", "Infinity", "1:2:3", "3h15h"),
);

describe("horas escritas", () => {
  // PRs: #351, #353, #356, #236, #135
  it("toda forma aceptada de una duración da los mismos minutos en todos los campos de horas", async () => {
    await fc.assert(
      fc.property(durationArb, ({ h, m, pick, wide }) => {
        const total = h * 60 + m;
        const text = spell([...marked(h, m), ...figures(h, m)], pick, wide);
        expect(readers(text, total)).toEqual(accepted(total));
        expect(detectedProblem(text, "0") === null).toBe(total > 0 && total <= 200 * 60);
      }),
      { numRuns: 1000 },
    );
  });

  // PRs: #351, #353, #236
  it("una parte toma los minutos de cualquier forma de escribir su duración entre paréntesis", async () => {
    await fc.assert(
      fc.property(durationArb, ({ h, m, pick, wide }) => {
        const total = h * 60 + m;
        fc.pre(total >= 1 && total <= UNIT_MINUTES_MAX);
        const bare = [`${total}`, `${total} min`, `${total}'`, `${total}m`, ` ${total} minutos `];
        const text = spell([...marked(h, m), ...bare], pick, wide);
        expect(parseUnit(`Práctico (${text})`)).toEqual({ title: "Práctico", minutes: total });
      }),
      { numRuns: 1000 },
    );
  });

  // PRs: #69, #114, #121, #156
  it("lo que no son horas se rechaza con un mensaje, nunca se lee como otra cosa", async () => {
    await fc.assert(
      fc.property(badHoursArb, fc.boolean(), (text, wide) => {
        const typed = wide ? fullWidth(text) : text;
        expect(hoursProblem(typed)).toBeTruthy();
        expect(estimateProblem(typed, 0)).toBeTruthy();
        expect(minimumProblem(typed, 1000)).toBeTruthy();
        expect(detectedProblem(typed, "0")?.fields).toContain("estimate");
        expect(detectedProblem("10", typed)?.fields).toContain("min");
      }),
      { numRuns: 300 },
    );
  });

  // PRs: #137, #138
  it("una cantidad que redondea a 0 minutos no vale como horas de una entrega", async () => {
    const tiny = fc.oneof(
      fc.constantFrom("0", "0h", "0:00", "0,0", "０"),
      fc.integer({ min: 1, max: 8 }).map((n) => `0,00${n}`),
      fc.integer({ min: 1, max: 8 }).map((n) => `0.00${n}`),
    );
    await fc.assert(
      fc.property(tiny, (text) => {
        expect(estimateProblem(text, 0)).toBeTruthy();
        expect(detectedProblem(text, "0")?.fields).toContain("estimate");
      }),
      { numRuns: 60 },
    );
  });

  // PRs: #131, #366
  it("horas menores que lo que ya suman las partes, o que el mínimo, se dicen", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 12_000 }),
        fc.integer({ min: 1, max: 200 * 60 }),
        (typed, other) => {
          const text = `${Math.floor(typed / 60)}h${two(typed % 60)}`;
          expect(estimateProblem(text, other) !== null).toBe(typed < other);
          const min = `${Math.floor(other / 60)}h${two(other % 60)}`;
          const found = detectedProblem(text, min);
          expect(found !== null).toBe(other > typed || typed > 200 * 60);
          if (other > typed && typed <= 200 * 60)
            expect(found?.fields).toEqual(["estimate", "min"]);
        },
      ),
      { numRuns: 300 },
    );
  });

  // PRs: #135, #136, #156, #356
  it("un paréntesis que no empieza con cifra es parte del nombre; uno con cifras mal puestas avisa", async () => {
    const words = fc.constantFrom("opcional", "B", "ver 2", "sin apuntes", "h2o", "x3");
    const wrong = fc.oneof(
      fc.tuple(fc.nat(99), fc.integer({ min: 60, max: 99 })).map(([h, m]) => `${h}h${m}`),
      fc.tuple(fc.integer({ min: 1, max: 9 }), fc.nat(9)).map(([n, e]) => `${n}e${e}`),
      fc.integer({ min: 1, max: 99 }).map((n) => `.${n}`),
      fc.integer({ min: 1, max: 99 }).map((n) => `-${n}`),
      fc.integer({ min: UNIT_MINUTES_MAX + 1, max: 1e8 }).map(String),
      fc.constantFrom("0", "1,5", "1:", "2h 99", "3:75"),
    );
    await fc.assert(
      fc.property(words, wrong, (name, bad) => {
        expect(parseUnit(`Tema (${name})`)).toEqual({ title: `Tema (${name})`, minutes: 60 });
        expect(parseUnit(`Tema (${bad})`)).toHaveProperty("error");
      }),
      { numRuns: 300 },
    );
  });
});

describe("horas impresas", () => {
  // PRs: #27, #298
  it("los minutos mostrados como horas en un campo se vuelven a leer igual, con pocos decimales", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 60_000 }), (minutes) => {
        for (const text of [hoursField(minutes), toHours(minutes)]) {
          expect(Math.round(parseHoursText(text) * 60)).toBe(minutes);
          expect(fromHours(text)).toBe(minutes);
          expect(text).toMatch(/^\d+([.,]\d{1,3})?$/);
        }
      }),
      { numRuns: 1000 },
    );
  });

  // PRs: #137, #253
  it("una duración se muestra igual en todas partes y dice exactamente sus minutos", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 60_000 }), (minutes) => {
        const shown = hours(minutes);
        expect(shown).toMatch(/^(\d+h(\d\d)?|\d+m)$/);
        expect(spoken(shown)).toBe(minutes);
        expect([durationLabel(minutes), awakeText(minutes)]).toEqual([shown, shown]);
        expect(partsSummary(minutes)).toContain(`Total ${shown},`);
        expect(spoken(span(minutes))).toBe(minutes);
      }),
      { numRuns: 500 },
    );
  });
});

/** «Hora inválida.» or the exact length of a day that is too short or long, else nothing. */
function checkAwake(wake: string, bed: string, w: number, b: number) {
  const awake = (((b - w) % 1440) + 1440) % 1440 || 1440;
  const said = awakeProblem(wake, bed);
  expect(awakeMinutes(wake, bed)).toBe(awake);
  expect(said === null).toBe(awake >= 240 && awake <= 1320);
  if (said === null) return;
  const figure = /estás despierto (\S+?):/.exec(said)?.[1] ?? "";
  expect(spoken(figure)).toBe(awake);
}

describe("relojes", () => {
  // PRs: #135, #131, #137
  it("cada forma de escribir una hora se lee igual, y la duración despierto se dice exacta", async () => {
    await fc.assert(
      fc.property(clockArb(), clockArb(), (wake, bed) => {
        for (const s of clockSpellings(wake.minutes)) expect(parseClock(s)).toBe(wake.minutes);
        checkAwake(wake.text, bed.text, wake.minutes, bed.minutes);
      }),
      { numRuns: 500 },
    );
  });

  // PRs: #134, #135
  it("una hora que no existe da «Hora inválida.», sin NaN", async () => {
    const bad = fc.oneof(
      fc.tuple(fc.integer({ min: 24, max: 99 }), fc.nat(59)).map(([h, m]) => `${h}:${two(m)}`),
      fc.tuple(fc.nat(23), fc.integer({ min: 60, max: 99 })).map(([h, m]) => `${h}:${m}`),
      fc.constantFrom("", " ", "abc", "7:", ":30", "7.30", "-1:00", "07:00:00", "1e1"),
    );
    await fc.assert(
      fc.property(bad, clockArb(), fc.boolean(), (wrong, good, first) => {
        expect(parseClock(wrong)).toBeNull();
        const said = first ? awakeProblem(wrong, good.text) : awakeProblem(good.text, wrong);
        expect(said).toBe("Hora inválida.");
      }),
      { numRuns: 200 },
    );
  });
});
