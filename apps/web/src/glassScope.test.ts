import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Fixed paths inside the repo, not user input.
// eslint-disable-next-line security/detect-non-literal-fs-filename
const glass = readFileSync(join(import.meta.dirname, "glass.css"), "utf8");
// eslint-disable-next-line security/detect-non-literal-fs-filename
const main = readFileSync(join(import.meta.dirname, "main.tsx"), "utf8");

const SCOPE = ':root[data-ui="glass"]';

/** Every selector of the sheet, at any depth (inside @media too), comments left out. */
function selectors(css: string): string[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: string[] = [];
  const re = /([^{};]+)\{/g;
  for (let m = re.exec(clean); m; m = re.exec(clean)) {
    const [, found = ""] = m;
    const head = found.trim();
    // At-rules, and the steps of a keyframe (`from`, `to`, `50%`), are not selectors.
    if (head.startsWith("@") || /^(from|to|[\d.]+%)$/.test(head)) continue;
    out.push(...head.split(",").map((s) => s.trim()));
  }
  return out;
}

// SPEC §19: Liquid Glass is a switch, so the classic look must stay exactly as it was. Every
// rule of glass.css hangs from html[data-ui="glass"]; none can leak into the classic look.
describe("Liquid Glass look", () => {
  it("only styles the page when the switch is on", () => {
    const all = selectors(glass);
    expect(all.length).toBeGreaterThan(80);
    expect(all.filter((s) => !s.startsWith(SCOPE))).toEqual([]);
  });

  it("names its keyframes so they can't clash with the classic sheet's", () => {
    const names = [...glass.matchAll(/@keyframes\s+([\w-]+)/g)].map(([, n = ""]) => n);
    expect(names.filter((n) => !n.startsWith("glass-"))).toEqual([]);
  });

  it("uses radius tokens, like styles.css (SPEC §14)", () => {
    const literal = glass
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.startsWith("border-") && l.includes("radius:"))
      .map((l) => l.slice(l.indexOf(":") + 1).replace(";", ""))
      .filter((v) =>
        v
          .split(" ")
          .filter(Boolean)
          .some((p) => p !== "0" && !p.startsWith("var(--radius-")),
      );
    expect(literal).toEqual([]);
  });

  it("has a dark glass and a solid one for less transparency or more contrast", () => {
    expect(glass).toContain("@media (prefers-color-scheme: dark)");
    expect(glass).toContain("prefers-reduced-transparency: reduce");
    expect(glass).toContain("prefers-contrast: more");
  });

  it("is loaded after the classic sheet, and the look is set before the first render", () => {
    expect(main.indexOf('"./glass.css"')).toBeGreaterThan(main.indexOf('"./styles.css"'));
    expect(main.indexOf("applyUi()")).toBeGreaterThan(-1);
    expect(main.indexOf("applyUi()")).toBeLessThan(main.indexOf("createRoot("));
  });
});
