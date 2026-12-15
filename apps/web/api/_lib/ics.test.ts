import { describe, expect, it } from "vitest";
import { parseDuration, parseIcs } from "./ics.js";

const ics = [
  "BEGIN:VCALENDAR",
  "BEGIN:VTIMEZONE",
  "TZID:America/Montevideo",
  "BEGIN:STANDARD",
  "DTSTART:19700101T000000",
  "END:STANDARD",
  "END:VTIMEZONE",
  "BEGIN:VEVENT",
  "UID:abc",
  "DTSTART;TZID=America/Montevideo:20261105T080000",
  "DTEND;TZID=America/Montevideo:20261105T110000",
  "SUMMARY:Parcial Física I\\, teórico",
  "LOCATION:Facultad de Ingenier",
  " ía",
  "BEGIN:VALARM",
  "TRIGGER:-PT15M",
  "DESCRIPTION:Alarm should not leak",
  "END:VALARM",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:all",
  "DTSTART;VALUE=DATE:20261106",
  "SUMMARY:Entrega TP",
  "TRANSP:TRANSPARENT",
  "STATUS:TENTATIVE",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:rec",
  "RECURRENCE-ID:20261110T120000Z",
  "DTSTART:20261110T120000Z",
  "DURATION:PT1H30M",
  "STATUS:CANCELLED",
  "SUMMARY:Clase",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:nostart",
  "SUMMARY:sin fecha",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

describe("parseIcs", () => {
  it("reads timed, all-day, recurring and cancelled events", () => {
    const [exam, allDay, rec] = parseIcs(ics, "America/Montevideo");
    expect(exam).toMatchObject({
      uid: "abc",
      summary: "Parcial Física I, teórico",
      location: "Facultad de Ingeniería",
      start: Date.UTC(2026, 10, 5, 11),
      end: Date.UTC(2026, 10, 5, 14),
      allDay: false,
      busy: true,
      cancelled: false,
      tentative: false,
    });
    expect(allDay).toMatchObject({
      allDay: true,
      busy: false,
      tentative: true,
      start: Date.UTC(2026, 10, 6, 3),
      end: Date.UTC(2026, 10, 7, 3),
    });
    expect(rec).toMatchObject({
      cancelled: true,
      end: Date.UTC(2026, 10, 10, 13, 30),
      recurrenceId: String(Date.UTC(2026, 10, 10, 12)),
    });
    expect(parseIcs(ics, "UTC")).toHaveLength(3);
  });

  it("parses durations and rejects bad dates", () => {
    expect(parseDuration("P1DT2H")).toBe(26 * 3_600_000);
    expect(parseDuration("-PT15M")).toBe(-900_000);
    expect(parseDuration("nope")).toBe(0);
    expect(() => parseIcs("BEGIN:VEVENT\nDTSTART:garbage\nEND:VEVENT", "UTC")).toThrow(/bad date/);
  });
});

describe("Apple Maps pins", () => {
  const event = (lines: string[]) =>
    parseIcs(
      [
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT",
        "UID:sala",
        "DTSTART:20261215T230000Z",
        "DTEND:20261216T010000Z",
        "SUMMARY:muestra ro",
        ...lines,
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
      "America/Montevideo",
    ).at(0);

  it("reads the pin Apple Calendar keeps for a place picked from Maps", () => {
    const e = event([
      "LOCATION:Sala Camacuá\\nCamacuá 575\\, 11000 Montevideo Montevideo\\, Uruguay",
      'X-APPLE-STRUCTURED-LOCATION;VALUE=URI;X-ADDRESS="Camacuá 575, 11000 Mon',
      ' tevideo, Uruguay";X-APPLE-RADIUS=70.5;X-TITLE="Sala: Camacuá":geo:-34.90',
      " 7,-56.2011",
    ]);
    expect(e?.location).toBe("Sala Camacuá\nCamacuá 575, 11000 Montevideo Montevideo, Uruguay");
    expect(e?.pin).toEqual({ lat: -34.907, lon: -56.2011 });
  });

  it("has no pin without a usable one", () => {
    expect(event(["LOCATION:Casa de Ana"])?.pin).toBeUndefined();
    expect(event(["X-APPLE-STRUCTURED-LOCATION;VALUE=URI:geo:0,0"])?.pin).toBeUndefined();
    expect(event(["X-APPLE-STRUCTURED-LOCATION;VALUE=URI:geo:95,10"])?.pin).toBeUndefined();
    expect(
      event(["X-APPLE-STRUCTURED-LOCATION;VALUE=URI:https://maps.apple"])?.pin,
    ).toBeUndefined();
  });
});
