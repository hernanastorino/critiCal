import { describe, expect, it } from "vitest";
import { describePlace, km, placeName } from "./photon.js";

describe("finding a place by its name", () => {
  it("searches for the venue, not its whole address", () => {
    expect(placeName("Sala Camacuá\nCamacuá 575, 11000 Montevideo, Uruguay")).toBe("Sala Camacuá");
    expect(placeName("Sala Camacuá Camacuá 575, 11000 Montevideo")).toBe(
      "Sala Camacuá Camacuá 575",
    );
    expect(placeName("La Pasiva")).toBe("La Pasiva");
  });

  it("says what it found in a few words", () => {
    expect(
      describePlace({
        name: "Sala Camacuá",
        street: "Camacuá",
        housenumber: "575",
        city: "Montevideo",
      }),
    ).toBe("Sala Camacuá, Camacuá 575, Montevideo");
    expect(describePlace({ name: "Camacuá", street: "Camacuá", city: "Montevideo" })).toBe(
      "Camacuá, Montevideo",
    );
  });

  it("measures how far a place is from home", () => {
    const montevideo = { lat: -34.9, lon: -56.16 };
    expect(km(montevideo, { lat: -34.91, lon: -56.15 })).toBeLessThan(2);
    expect(km(montevideo, { lat: -34.6, lon: -58.4 })).toBeGreaterThan(150);
  });
});
