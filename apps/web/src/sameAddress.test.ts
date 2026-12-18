import { describe, expect, it } from "vitest";
import { metres, sameAddress } from "./sameAddress.js";

describe("sameAddress", () => {
  it("matches a typed address with the full form a map gives", () => {
    expect(
      sameAddress("Bvar. Artigas 1234", "Bulevar General Artigas 1234, 11300 Montevideo, Uruguay"),
    ).toBe(true);
    expect(sameAddress("Gral. Flores 2500", "Avenida General Flores 2500, Montevideo")).toBe(true);
    expect(
      sameAddress(
        "Dr. Luis A. de Herrera 1290",
        "Avenida Doctor Luis Alberto de Herrera 1290, 11300 Montevideo",
      ),
    ).toBe(true);
  });

  it("allows a venue line, a neighbourhood or an apartment more", () => {
    expect(
      sameAddress("Ellauri 350 apto 502", "Casa de la abuela\nJosé Ellauri 350, Pocitos, Uruguay"),
    ).toBe(true);
  });

  it("forgives one letter in a long street name", () => {
    expect(sameAddress("Elauri 350", "José Ellauri 350, Montevideo")).toBe(true);
  });

  it("tells apart another number or another street", () => {
    expect(sameAddress("Bvar Artigas 1234", "Bulevar Artigas 1240, Montevideo")).toBe(false);
    expect(sameAddress("Rivera 1234", "Bulevar Artigas 1234, Montevideo")).toBe(false);
    // Only the city in common, or a number alone, is not the same place.
    expect(sameAddress("Montevideo, Uruguay", "Rivera 1234, Montevideo, Uruguay")).toBe(false);
    expect(sameAddress("1234", "Rivera 1234")).toBe(false);
  });

  it("matches without a number only when both say the same", () => {
    expect(sameAddress("Shopping Tres Cruces", "Shopping Tres Cruces, Montevideo")).toBe(true);
    expect(sameAddress("Tres Cruces", "Shopping Tres Cruces")).toBe(false);
  });

  it("says nothing of blanks", () => {
    expect(sameAddress("", "Rivera 1234")).toBe(false);
    expect(sameAddress(undefined, "Rivera 1234")).toBe(false);
  });
});

describe("metres", () => {
  it("measures a short distance", () => {
    const m = metres({ lat: -34.9, lon: -56.16 }, { lat: -34.9004, lon: -56.16 });
    expect(m).toBeGreaterThan(40);
    expect(m).toBeLessThan(50);
  });
});
