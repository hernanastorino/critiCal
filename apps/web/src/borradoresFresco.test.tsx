import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Connected } from "./Connected.js";
import { Places } from "./components/Places.js";
import { ToastProvider } from "./components/Toast.js";
import { applyWrites, diffData } from "./data.js";
import { emptyData } from "./demo.js";
import { DRAFTS_FORMAT, setDraftScope } from "./drafts.js";
import type { AppData, Place } from "./model.js";
import { clearLocal } from "./offline.js";
import { dbClient, type Row } from "./testingDb.js";

// Guardar desde un borrador recargado lee la base de nuevo: lo que otro dispositivo cambió
// mientras tanto se dice en el campo (SPEC §18.21).

const ME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const casa: Place = { id: "11111111-1111-4111-8111-111111111111", name: "Casa", aliases: [] };
const otro: Place = { id: "22222222-2222-4222-8222-222222222222", name: "Facultad", aliases: [] };

afterEach(cleanup);
beforeEach(async () => {
  localStorage.clear();
  await clearLocal();
});

const withPlaces = (places: Place[]): AppData => ({ ...emptyData(), owner: ME, places });

/** A new place typed as «Facultad» and never saved, waiting as a draft on this device. */
function draftOfNewPlace() {
  const nuevo: Place = { id: "33333333-3333-4333-8333-333333333333", name: "", aliases: [] };
  const base = { name: "", address: "", aliases: "", isHome: false, travelMode: "car" };
  localStorage.setItem(
    `critical.drafts:${ME}`,
    JSON.stringify({
      format: DRAFTS_FORMAT,
      drafts: {
        "places:editing": { value: nuevo, base: null },
        [`place:${nuevo.id}`]: { value: { ...base, name: "Facultad" }, base },
      },
    }),
  );
}

async function openPlaces(tables: Map<string, Row[]>) {
  setDraftScope(ME);
  const db = dbClient(ME, tables);
  render(
    <Connected client={db.client} session={{ user: { id: ME } } as never}>
      <ToastProvider>
        <Places />
      </ToastProvider>
    </Connected>,
  );
  await waitFor(() => expect(screen.getByPlaceholderText("Facu")).toBeTruthy());
  return db;
}

describe("guardar desde un borrador lee la base primero", () => {
  it("otro dispositivo tomó el nombre: sale «ya tenés» en el campo y no se guarda", async () => {
    const tables = new Map<string, Row[]>();
    const seed = dbClient(ME, tables);
    await applyWrites(seed.client, diffData(emptyData(), withPlaces([casa])));
    draftOfNewPlace();
    await openPlaces(tables);
    const field = screen.getByPlaceholderText("Facu") as HTMLInputElement;
    expect(field.value).toBe("Facultad");
    expect(screen.queryByText(/Ya tenés un lugar con ese nombre/)).toBeNull();
    // Meanwhile another device saves «Facultad».
    await applyWrites(seed.client, diffData(withPlaces([casa]), withPlaces([casa, otro])));
    await act(async () => {
      fireEvent.click(screen.getByText("Guardar"));
    });
    await waitFor(() =>
      expect(screen.getAllByText(/Ya tenés un lugar con ese nombre/).length).toBeGreaterThan(0),
    );
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect((tables.get("places") ?? []).filter((p) => p.name === "Facultad")).toHaveLength(1);
  });

  it("sin cambios en la base, guarda el lugar", async () => {
    const tables = new Map<string, Row[]>();
    const seed = dbClient(ME, tables);
    await applyWrites(seed.client, diffData(emptyData(), withPlaces([casa])));
    draftOfNewPlace();
    await openPlaces(tables);
    await act(async () => {
      fireEvent.click(screen.getByText("Guardar"));
    });
    await waitFor(() => expect(screen.queryByPlaceholderText("Facu")).toBeNull());
    expect(screen.getAllByText("Facultad").length).toBeGreaterThan(0);
  });
});
