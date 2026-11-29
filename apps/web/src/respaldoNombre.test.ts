import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadJson } from "./components/Backup.js";
import { emptyData, TIMEZONE } from "./demo.js";
import { zonedInstant } from "./engine.js";

// El archivo del respaldo lleva la fecha de la zona de la persona, no la de UTC.
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("nombre del respaldo", () => {
  it("a las 23:30 de Montevideo lleva el día de Montevideo, no el de UTC", () => {
    const now = zonedInstant(TIMEZONE, "2026-11-28", 23 * 60 + 30);
    expect(new Date(now).toISOString().slice(0, 10)).toBe("2026-11-29");
    let name = "";
    vi.stubGlobal("URL", { createObjectURL: () => "blob:x", revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      name = this.download;
    });
    const data = emptyData();
    downloadJson({ ...data, settings: { ...data.settings, timezone: TIMEZONE } }, now);
    expect(name).toBe("critical-respaldo-2026-11-28.json");
  });
});
