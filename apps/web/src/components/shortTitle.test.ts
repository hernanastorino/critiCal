import { describe, expect, it } from "vitest";
import { shortTitle } from "./Week.js";

describe("shortTitle: the name drawn inside a tall block (Liquid Glass)", () => {
  it("keeps the first word", () => {
    expect(shortTitle("Parcial Cálculo II")).toBe("Parcial");
    expect(shortTitle("Cálculo II (clase)")).toBe("Cálculo");
  });

  it("cuts a long word to four letters", () => {
    expect(shortTitle("Laboratorio de Física")).toBe("Labo");
    expect(shortTitle("Programación 2")).toBe("Prog");
  });

  it("gives nothing for an empty title", () => {
    expect(shortTitle("   ")).toBe("");
  });
});
