import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A fixed path inside the repo, not user input.
const dir = join(import.meta.dirname, "..", "e2e");
// Fixed waits: Playwright's `waitForTimeout`, a `setTimeout(..., number)` or a `sleep(...)`.
const FIJA = /waitForTimeout\s*\(|setTimeout\s*\([^)]*,\s*\d|\bsleep\s*\(/;

// Un e2e espera el estado que necesita el paso siguiente (un `expect`, `expect.poll`,
// `waitForFunction` o `page.clock`), nunca un rato fijo: el rato sobra o falta según la máquina.
describe("e2e sin esperas fijas", () => {
  it("no usa waitForTimeout, setTimeout con número ni sleep", () => {
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    const archivos = readdirSync(dir).filter((f) => f.endsWith(".ts"));
    expect(archivos.length).toBeGreaterThan(10);
    const fijas = archivos.flatMap((f) =>
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      readFileSync(join(dir, f), "utf8")
        .split("\n")
        .map((linea, i) => ({ linea, n: i + 1 }))
        .filter(({ linea }) => FIJA.test(linea))
        .map(({ linea, n }) => `${f}:${n} ${linea.trim()}`),
    );
    expect(fijas).toEqual([]);
  });
});
