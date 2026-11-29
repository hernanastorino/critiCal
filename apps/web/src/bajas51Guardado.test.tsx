import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Connected } from "./Connected.js";
import { applyWrites, diffData } from "./data.js";
import { emptyData } from "./demo.js";
import type { AppData, AppTask } from "./model.js";
import { clearLocal } from "./offline.js";
import { useStore } from "./store.js";
import { dbClient, type Refuse, type Row } from "./testingDb.js";

// 51.ª vuelta (SPEC §18.27): si la base rechaza también la reversión, la app no cae en
// «Algo falló»; y «Lo demás sí se guardó» solo se dice si hubo otros cambios en el lote.

vi.mock("./monitoring.js", async (original) => ({
  ...(await original<typeof import("./monitoring.js")>()),
  reportError: vi.fn(),
}));

const ME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const UNIT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const NEW_UNIT = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const TASK = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const OTHER = "ffffffff-ffff-4fff-8fff-ffffffffffff";

beforeEach(async () => {
  localStorage.clear();
  await clearLocal();
});
afterEach(cleanup);

const unit = (id: string, title: string) => ({ id, title, estimateMinutes: 30 });
const task = (id: string, title: string, units: AppTask["units"]): AppTask => ({
  id,
  activityId: ACT,
  title,
  kind: "deliverable",
  deadline: Date.UTC(2031, 0, 10, 12),
  estimateMinutes: 30,
  minMinutes: 30,
  priority: 2,
  status: "active",
  units,
});
const base = (tasks: AppTask[]): AppData => ({
  ...emptyData(),
  owner: ME,
  activities: [
    {
      id: ACT,
      name: "Física",
      color: "#FF8A00",
      academic: true,
      maxSessionMinutes: 120,
      minBlockMinutes: 60,
    },
  ],
  tasks,
});

/** task_units rechaza todo: lo que se escribe y lo que se desescribe. */
const noUnits: Refuse = (table) => (table === "task_units" ? "23514" : undefined);

function Poke({ saves }: { saves: AppTask[][] }) {
  const { data, dispatch } = useStore();
  return (
    <>
      <output data-testid="titles">{data.tasks.map((t) => t.title).join("|")}</output>
      {saves.map((batch) => (
        <button
          key={batch.map((t) => t.id).join()}
          type="button"
          onClick={() => {
            for (const t of batch) dispatch({ type: "saveTask", task: t });
          }}
        >
          {batch.map((t) => t.title).join("+")}
        </button>
      ))}
    </>
  );
}

async function open(tables: Map<string, Row[]>, saves: AppTask[][]) {
  const db = dbClient(ME, tables, noUnits);
  render(
    <Connected client={db.client} session={{ user: { id: ME } } as never}>
      <Poke saves={saves} />
    </Connected>,
  );
  await screen.findByTestId("titles");
}

async function seeded(tasks: AppTask[]) {
  const tables = new Map<string, Row[]>();
  // Las partes ya estaban (la base las tomó antes de empezar a rechazar).
  await applyWrites(dbClient(ME, tables).client, diffData(emptyData(), base(tasks)));
  return tables;
}

describe("la reversión también rechazada no rompe la app", () => {
  it("avisa que no pudo guardar ni deshacer y deja la pantalla en lo que la base confirmó", async () => {
    const before = task(TASK, "Informe", [unit(UNIT, "Parte")]);
    const tables = await seeded([before]);
    const edited = task(TASK, "Informe final", [
      unit(UNIT, "Parte editada"),
      unit(NEW_UNIT, "Otra"),
    ]);
    await open(tables, [[edited]]);
    await waitFor(() => expect(screen.getByTestId("titles").textContent).toBe("Informe"));
    fireEvent.click(screen.getByText("Informe final"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(
      /No pude guardar ni deshacer este cambio; recargá cuando vuelva la conexión/,
    );
    expect(screen.queryByText("Algo falló")).toBeNull();
    // La pantalla muestra lo que tiene la base.
    const held = tables.get("tasks")?.at(0)?.title;
    await waitFor(() => expect(screen.getByTestId("titles").textContent).toBe(held));
    cleanup();
    // Recargar no repite el error: no queda nada pendiente que reintentar.
    await open(tables, []);
    await waitFor(() => expect(screen.getByTestId("titles").textContent).toBe(held));
    expect(screen.queryByText("Algo falló")).toBeNull();
  });
});

describe("«Lo demás sí se guardó» solo si hubo algo más", () => {
  it("un cambio rechazado solo no lo dice", async () => {
    const tables = await seeded([]);
    await open(tables, [[task(TASK, "Mala", [unit(UNIT, "Parte")])]]);
    fireEvent.click(screen.getByText("Mala"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/volvió a como estaba/);
    expect(alert.textContent).not.toMatch(/Lo demás/);
  });

  it("con otra tarea guardada en el mismo lote, sí", async () => {
    const tables = await seeded([]);
    await open(tables, [[task(TASK, "Mala", [unit(UNIT, "Parte")]), task(OTHER, "Buena", [])]]);
    fireEvent.click(screen.getByText("Mala+Buena"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Lo demás sí se guardó/);
    await waitFor(() => expect(tables.get("tasks")?.map((t) => t.title)).toEqual(["Buena"]));
  });
});
