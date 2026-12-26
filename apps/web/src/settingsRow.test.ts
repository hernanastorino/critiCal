import { describe, expect, it, vi } from "vitest";
import { mergeSettings, writeSettings } from "./settingsRow.js";
import { dbClient } from "./testingDb.js";

const row = (state: object, data: object = {}) => ({ data, state });
const pin = (id: string, start: number) => ({ id, taskId: "t", start, end: start + 60 });

describe("mergeSettings (docs/ESTADOS.md, S1 y L1)", () => {
  it("escribe solo lo que esta copia cambió, clave por clave", () => {
    const base = row({ preferences: { a: 1, b: 1 }, freeTimeUntil: 5 }, { slotMinutes: 30 });
    const mine = row({ preferences: { a: 2, b: 1 }, freeTimeUntil: 5 }, { slotMinutes: 30 });
    const now = row({ preferences: { a: 1, b: 3 }, freeTimeUntil: 9 }, { slotMinutes: 15 });
    expect(mergeSettings(base, mine, now)).toEqual(
      row({ preferences: { a: 2, b: 3 }, freeTimeUntil: 9 }, { slotMinutes: 15 }),
    );
  });

  it("lo que esta copia sacó se va, y lo que sacó otro no vuelve", () => {
    const base = row({ spots: [{ key: "a" }, { key: "b" }], freeTimeUntil: 5 });
    const mine = row({ spots: [{ key: "b" }, { key: "c" }] });
    const now = row({ spots: [{ key: "a" }], freeTimeUntil: 5 });
    expect(mergeSettings(base, mine, now)).toEqual(row({ spots: [{ key: "c" }] }));
  });

  it("un cálculo no reemplaza los minutos escritos a mano en otro dispositivo", () => {
    const typed = { key: "a", minutes: 20, manual: true };
    const merged = mergeSettings(
      row({ spots: [] }),
      row({ spots: [{ key: "a", minutes: 35 }] }),
      row({ spots: [typed] }),
    );
    expect(merged.state).toEqual({ spots: [typed] });
  });

  it("dos bloques fijados a la misma hora en dos dispositivos: queda el de este", () => {
    const merged = mergeSettings(
      row({}),
      row({ pins: [pin("mio", 100)] }),
      row({ pins: [pin("suyo", 130), pin("otro", 500)] }),
    );
    expect(merged.state).toEqual({ pins: [pin("otro", 500), pin("mio", 100)] });
  });

  it("sin fila todavía, dos dispositivos que la crean a la vez no se pisan", async () => {
    const db = dbClient("u");
    const base = row({}, { slotMinutes: 30 });
    const one = row({ freeTimeUntil: 5 }, { slotMinutes: 30 });
    const other = row({ preferences: { holidaysOff: true } }, { slotMinutes: 15 });
    const errors = await Promise.all(
      [one, other].map((mine) => writeSettings(db.client, mine, base)),
    );
    expect(errors).toEqual([null, null]);
    expect(db.rows("settings")).toMatchObject([
      row({ freeTimeUntil: 5, preferences: { holidaysOff: true } }, { slotMinutes: 15 }),
    ]);
  });

  it("una lectura que no contesta cuenta como sin conexión, y no traba los guardados", async () => {
    vi.useFakeTimers();
    const client = {
      from: () => ({ select: () => ({ maybeSingle: () => new Promise(vi.fn()) }) }),
    };
    const saved = expect(writeSettings(client as never, row({}), row({}))).rejects.toThrow(
      /failed to fetch/i,
    );
    await vi.advanceTimersByTimeAsync(20_000);
    await saved;
    vi.useRealTimers();
  });
});
