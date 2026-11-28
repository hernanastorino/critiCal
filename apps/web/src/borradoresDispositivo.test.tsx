import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Places } from "./components/Places.js";
import { ToastProvider } from "./components/Toast.js";
import { emptyData } from "./demo.js";
import {
  clearDrafts,
  DRAFTS_FORMAT,
  dropStaleDrafts,
  readSheetDraft,
  setDraftScope,
  writeSheetDraft,
} from "./drafts.js";
import { zonedInstant } from "./engine.js";
import type { AppData, Place } from "./model.js";
import { StoreProvider } from "./store.js";

afterEach(cleanup);

const NOW = zonedInstant("America/Montevideo", "2026-11-04", 8 * 60);
const casa: Place = { id: "casa", name: "Casa", aliases: [], isHome: true };
const facu: Place = { id: "facu", name: "Facultad", aliases: [] };
const data = (places: Place[]): AppData => ({ ...emptyData(), places });
const mount = (places: Place[]) =>
  render(
    <StoreProvider initial={() => data(places)} persist={false} fixedNow={NOW}>
      <ToastProvider>
        <Places />
      </ToastProvider>
    </StoreProvider>,
  );
const nameField = () => screen.getByPlaceholderText("Facu") as HTMLInputElement;
const keyOf = (scope: string) => `critical.drafts:${scope}`;

describe("borradores por dispositivo (SPEC §18.21)", () => {
  it("viven en el dispositivo, con clave por cuenta, y cada una ve los suyos", () => {
    setDraftScope("ana");
    writeSheetDraft("editor", { origin: "silos", taskId: null, form: { title: "De Ana" } });
    expect(localStorage.getItem(keyOf("ana"))).toContain("De Ana");
    expect(sessionStorage.getItem("critical.drafts")).toBeNull();
    setDraftScope("beto");
    expect(readSheetDraft("editor")).toBeNull();
    writeSheetDraft("editor", { origin: "silos", taskId: null, form: { title: "De Beto" } });
    setDraftScope("ana");
    expect(JSON.stringify(readSheetDraft("editor"))).toContain("De Ana");
    expect(localStorage.getItem(keyOf("beto"))).toContain("De Beto");
    // The demo has its own, and signing out of one account leaves the other's.
    setDraftScope("demo");
    expect(readSheetDraft("editor")).toBeNull();
    setDraftScope("ana");
    clearDrafts();
    expect(localStorage.getItem(keyOf("ana"))).toBeNull();
    expect(localStorage.getItem(keyOf("beto"))).toContain("De Beto");
  });

  it("un borrador de formato viejo o roto se descarta sin avisar", () => {
    // The old shape: a plain object of entries.
    localStorage.setItem(
      keyOf("vieja"),
      JSON.stringify({ "sheet:editor": { value: 1, base: null } }),
    );
    setDraftScope("vieja");
    expect(readSheetDraft("editor")).toBeNull();
    for (const raw of ["{no es json", "null", "[]", JSON.stringify({ format: 1, drafts: {} })]) {
      localStorage.setItem(keyOf("rota"), raw);
      setDraftScope("demo");
      setDraftScope("rota");
      expect(readSheetDraft("editor")).toBeNull();
    }
    // An entry without its shape is dropped; a whole one stays.
    localStorage.setItem(
      keyOf("mixta"),
      JSON.stringify({
        format: DRAFTS_FORMAT,
        drafts: { "sheet:editor": { value: "ok", base: null }, "sheet:x": "mal" },
      }),
    );
    setDraftScope("mixta");
    expect(readSheetDraft("editor")).toBe("ok");
    expect(readSheetDraft("x")).toBeNull();
  });

  it("los borradores de lo que ya no existe se descartan", () => {
    setDraftScope("ana");
    const kept = JSON.stringify({
      format: DRAFTS_FORMAT,
      drafts: {
        "activity:a1": { value: { name: "Física" }, base: {} },
        "activity:a1:weekly": { value: "3", base: "" },
        "activity:a2": { value: { name: "Cálculo" }, base: {} },
      },
    });
    localStorage.setItem(keyOf("ana"), kept);
    setDraftScope("demo");
    setDraftScope("ana");
    dropStaleDrafts("activity:", (id) => id === "a2");
    const left = localStorage.getItem(keyOf("ana")) ?? "";
    expect(left).toContain("Cálculo");
    expect(left).not.toContain("Física");
    expect(left).not.toContain("weekly");
  });
});

describe("un lugar a medio editar y la base (SPEC §18.21)", () => {
  const typed = (place: Place, name: string, existing: boolean) => {
    const base = { name: place.name, address: "", aliases: "", isHome: false, travelMode: "car" };
    return JSON.stringify({
      format: DRAFTS_FORMAT,
      drafts: {
        "places:editing": { value: place, base: null },
        ...(existing ? { "places:from": { value: place.id, base: null } } : {}),
        [`place:${place.id}`]: { value: { ...base, name }, base },
      },
    });
  };

  it("recargado, el formulario vuelve con lo escrito", () => {
    setDraftScope("demo");
    localStorage.setItem(keyOf("demo"), typed(facu, "Facultad de Ingeniería", true));
    setDraftScope("otra");
    setDraftScope("demo");
    mount([casa, facu]);
    expect(nameField().value).toBe("Facultad de Ingeniería");
  });

  it("si el lugar se borró desde otro dispositivo, avisa y descarta el borrador", () => {
    localStorage.setItem(keyOf("demo"), typed(facu, "Facultad de Ingeniería", true));
    setDraftScope("otra");
    setDraftScope("demo");
    mount([casa]);
    expect(screen.getByText("Este lugar ya no existe.")).toBeTruthy();
    expect(screen.queryByPlaceholderText("Facu")).toBeNull();
    expect(localStorage.getItem(keyOf("demo"))).toBeNull();
  });

  it("un lugar nuevo a medio escribir no se confunde con uno borrado", () => {
    const nuevo: Place = { id: "nuevo", name: "", aliases: [] };
    localStorage.setItem(keyOf("demo"), typed(nuevo, "Gimnasio", false));
    setDraftScope("otra");
    setDraftScope("demo");
    mount([casa]);
    expect(nameField().value).toBe("Gimnasio");
    expect(screen.queryByText("Este lugar ya no existe.")).toBeNull();
  });

  it("el nombre ya tomado sale como error en su campo y no se guarda", async () => {
    const nuevo: Place = { id: "nuevo", name: "", aliases: [] };
    // Another device added «Casa» meanwhile.
    localStorage.setItem(keyOf("demo"), typed(nuevo, "casa", false));
    setDraftScope("otra");
    setDraftScope("demo");
    mount([casa]);
    expect(screen.getAllByText(/Ya tenés un lugar con ese nombre/).length).toBeGreaterThan(0);
    await act(async () => {
      fireEvent.click(screen.getByText("Guardar"));
    });
    expect(screen.getAllByText(/Ya tenés un lugar con ese nombre/).length).toBeGreaterThan(0);
    expect(nameField().getAttribute("aria-invalid")).toBe("true");
  });
});
