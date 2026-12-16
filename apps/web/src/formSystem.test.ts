// One form system for the whole app (SPEC §14, «Formularios: un solo sistema»): every field is
// components/ui/field.tsx, units live inside the box, and spacing comes from the stylesheet.
// These checks read the source, so a screen that drifts back to hand-made fields fails here.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const raw = (files: Record<string, string>) => Object.entries(files);
const sources = raw({
  ...import.meta.glob<string>("./components/*.tsx", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
  ...import.meta.glob<string>("./App.tsx", { query: "?raw", import: "default", eager: true }),
}).filter(([path]) => !path.includes(".test."));
// Fixed paths inside the repo, not user input. Vitest empties a `?raw` stylesheet, so read it.
// eslint-disable-next-line security/detect-non-literal-fs-filename
const css = readFileSync(join(import.meta.dirname, "styles.css"), "utf8");
// eslint-disable-next-line security/detect-non-literal-fs-filename
const glass = readFileSync(join(import.meta.dirname, "glass.css"), "utf8");
const field = raw(
  import.meta.glob<string>("./components/ui/field.tsx", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
)
  .map(([, text]) => text)
  .join("");

/** Every match of `re` in the sources, as «file: text». */
const found = (re: RegExp) =>
  sources.flatMap(([path, text]) => [...text.matchAll(re)].map((m) => `${path}: ${m.at(0)}`));

describe("one form system", () => {
  it("the fields are built on Vercel's UI SDK", () => {
    expect(sources.length).toBeGreaterThan(20);
    expect(sources.every(([, text]) => text.includes("export"))).toBe(true);
    expect(field).toContain('from "@ui-sdk/react/field"');
    expect(field).toContain('from "@ui-sdk/react/input"');
  });

  it("no label carries its unit: the unit goes inside the field", () => {
    // «Estudio semanal (h)», «Le dediqué (minutos)»: a column header, not a field.
    const unitInLabel = /label=\{?["`][^"`]*\((?:h|min|minutos|horas|%)\)["`]/g;
    const unitInSpan = /<span>[^<]*\((?:h|min|minutos|horas)\)<\/span>/g;
    expect([...found(unitInLabel), ...found(unitInSpan)]).toEqual([]);
  });

  it("no field is hand-made: a label with a box is a TextField or a SelectField", () => {
    expect(found(/<label className="field[^"]*"/g)).toEqual([]);
  });

  it("no inline spacing: margins, paddings, gaps and full widths come from the stylesheet", () => {
    const spacing =
      /style=\{\{[^}]*\b(?:margin\w*|padding\w*|gap|rowGap|columnGap)\s*:|style=\{\{[^}]*width:\s*"100%"/g;
    expect(found(spacing)).toEqual([]);
  });

  it("the closing buttons of a form go in Actions, with the same air everywhere", () => {
    expect(css).toMatch(
      /\.actions \{[^}]*gap: var\(--space-3\);[^}]*margin-top: var\(--space-4\);/,
    );
  });

  it("the unit sits inside the box, in both looks", () => {
    expect(css).toMatch(/\[data-slot="input-group"\] \{[^}]*border: 1px solid var\(--line\);/);
    expect(css).toMatch(/\.field-unit \{[^}]*color: var\(--ink-soft\);/);
    expect(glass).toMatch(
      /:root\[data-ui="glass"\] \[data-slot="input-group"\] \{[^}]*background-color: var\(--lg-field\);/,
    );
  });

  it("the form rules use only the spacing scale", () => {
    const start = css.indexOf("/* ---------- Forms: one system");
    const block = css.slice(start, css.indexOf("/* ----------", start + 10));
    const lengths = [...block.matchAll(/(?:margin|padding|gap)[\w-]*:\s*([^;]+);/g)].map(
      (m) => m[1],
    );
    expect(lengths.length).toBeGreaterThan(5);
    for (const value of lengths) expect(value).toMatch(/^(?:0|auto|var\(--space-\d\)|\s)+$/);
  });
});
