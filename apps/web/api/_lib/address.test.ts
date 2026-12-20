import { describe, expect, it } from "vitest";
import { fallbackQueries, MAX_FALLBACKS } from "./address.js";

describe("other searches for an address not found as written", () => {
  it("drops a venue named like its street, the postcode and a repeated city", () => {
    expect(
      fallbackQueries("Sala Camacuá Camacuá 575, 11000 Montevideo Montevideo, Uruguay"),
    ).toEqual([
      "Camacuá 575, Montevideo, Uruguay",
      "Sala Camacuá Camacuá 575, Montevideo, Uruguay",
      "Montevideo, Uruguay",
    ]);
  });

  it("reads a venue on a line of its own", () => {
    expect(fallbackQueries("Sala Camacuá\nCamacuá 575, 11000 Montevideo, Uruguay")).toEqual([
      "Camacuá 575, 11000 Montevideo, Uruguay",
      "Camacuá 575, Montevideo, Uruguay",
      "Montevideo, Uruguay",
    ]);
  });

  it("drops a venue word by word, longest street first", () => {
    expect(fallbackQueries("Teatro El Galpón Av. 18 de Julio 1618, Montevideo")).toEqual([
      "El Galpón Av. 18 de Julio 1618, Montevideo",
      "Galpón Av. 18 de Julio 1618, Montevideo",
      "Montevideo",
    ]);
  });

  it("falls back to the area of a venue with no street", () => {
    expect(fallbackQueries("Instituto Anglo, Pocitos, Montevideo")).toEqual([
      "Pocitos, Montevideo",
    ]);
  });

  it("has nothing to try for a bare name or a street alone", () => {
    expect(fallbackQueries("Ningún lado")).toEqual([]);
    expect(fallbackQueries("Instituto Anglo")).toEqual([]);
    expect(fallbackQueries("Camacuá 575")).toEqual([]);
  });

  it("never tries more than a few", () => {
    const many = fallbackQueries("Uno Dos Tres Cuatro Cinco Seis 12, Montevideo");
    expect(many.length).toBeLessThanOrEqual(MAX_FALLBACKS);
    expect(many.at(-1)).toBe("Montevideo");
  });
});
