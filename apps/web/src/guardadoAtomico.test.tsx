import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Connected } from "./Connected.js";
import { Places } from "./components/Places.js";
import { ToastProvider } from "./components/Toast.js";
import { applyWrites, diffData } from "./data.js";
import { emptyData } from "./demo.js";
import type { AppData, AppTask, Place } from "./model.js";
import { clearLocal } from "./offline.js";
import { useStore } from "./store.js";
import { dbClient, type Refuse, type Row } from "./testingDb.js";

// Un guardado es todo o nada (SPEC §18.25): si la base rechaza una parte de la tarea, se
// revierte toda; editar lo que otra pestaña borró no lo resucita; perder la invitación avisa.

vi.mock("./monitoring.js", async (original) => ({
  ...(await original<typeof import("./monitoring.js")>()),
  reportError: vi.fn(),
}));

const ME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const UNIT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const NEW_UNIT = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const TASK = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const FRESH = "ffffffff-ffff-4fff-8fff-ffffffffffff";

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

const noUnits: Refuse = (table) => (table === "task_units" ? "23514" : undefined);

function Poke({ saves }: { saves: Record<string, AppTask> }) {
  const { data, dispatch } = useStore();
  return (
    <>
      <output data-testid="titles">{data.tasks.map((t) => t.title).join("|")}</output>
      <output data-testid="parts">{data.tasks.flatMap((t) => t.units).length}</output>
      {Object.entries(saves).map(([label, t]) => (
        <button
          key={label}
          type="button"
          onClick={() => {
            dispatch({ type: "saveTask", task: t });
          }}
        >
          {label}
        </button>
      ))}
    </>
  );
}

async function open(
  tables: Map<string, Row[]>,
  refuse: Refuse | undefined,
  saves: Record<string, AppTask>,
) {
  const db = dbClient(ME, tables, refuse);
  render(
    <Connected client={db.client} session={{ user: { id: ME } } as never}>
      <Poke saves={saves} />
    </Connected>,
  );
  await screen.findByTestId("titles");
  return db;
}

describe("un guardado de la persona es todo o nada", () => {
  it("una entrega nueva cuya parte la base rechaza no queda a medias", async () => {
    const tables = new Map<string, Row[]>();
    const seed = dbClient(ME, tables);
    await applyWrites(seed.client, diffData(emptyData(), base([])));
    await open(tables, noUnits, { nueva: task(FRESH, "Informe", [unit(UNIT, "Parte")]) });
    fireEvent.click(screen.getByText("nueva"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/volvió a como estaba/);
    // Ni en la base ni en la pantalla.
    expect(tables.get("tasks") ?? []).toHaveLength(0);
    expect(tables.get("task_units") ?? []).toHaveLength(0);
    await waitFor(() => expect(screen.getByTestId("titles").textContent).toBe(""));
  });

  it("una edición con una parte rechazada vuelve a la tarea de antes, en la base y en pantalla", async () => {
    const tables = new Map<string, Row[]>();
    const seed = dbClient(ME, tables);
    const before = task(TASK, "Informe", [unit(UNIT, "Parte")]);
    await applyWrites(seed.client, diffData(emptyData(), base([before])));
    const refuse: Refuse = (table, row) =>
      table === "task_units" && row.id === NEW_UNIT ? "23514" : undefined;
    const edited = task(TASK, "Informe final", [unit(UNIT, "Parte"), unit(NEW_UNIT, "Otra")]);
    await open(tables, refuse, { editar: edited });
    await waitFor(() => expect(screen.getByTestId("titles").textContent).toBe("Informe"));
    fireEvent.click(screen.getByText("editar"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/volvió a como estaba/);
    expect(tables.get("tasks")?.map((t) => t.title)).toEqual(["Informe"]);
    expect(tables.get("task_units")?.map((u) => u.id)).toEqual([UNIT]);
    await waitFor(() => expect(screen.getByTestId("titles").textContent).toBe("Informe"));
    expect(screen.getByTestId("parts").textContent).toBe("1");
  });

  it("lo que no depende de esa tarea sí se guarda", async () => {
    const tables = new Map<string, Row[]>();
    const seed = dbClient(ME, tables);
    await applyWrites(seed.client, diffData(emptyData(), base([])));
    await open(tables, noUnits, { sola: task(FRESH, "Sin partes", []) });
    fireEvent.click(screen.getByText("sola"));
    await waitFor(() => expect(tables.get("tasks")?.map((t) => t.title)).toEqual(["Sin partes"]));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("perder la invitación a mitad de sesión", () => {
  it("un 403 de RLS no dice «datos que la base no acepta»: dice que no hay acceso", async () => {
    const tables = new Map<string, Row[]>();
    const seed = dbClient(ME, tables);
    await applyWrites(seed.client, diffData(emptyData(), base([])));
    const asked = vi.fn();
    window.addEventListener("critical:access-lost", asked);
    await open(tables, () => "42501", { nueva: task(FRESH, "Informe", []) });
    fireEvent.click(screen.getByText("nueva"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Tu cuenta ya no tiene acceso a critiCal.");
    expect(alert.textContent).not.toMatch(/la base no acepta/);
    expect(asked).toHaveBeenCalled();
    window.removeEventListener("critical:access-lost", asked);
  });
});

describe("editar lo que otra pestaña borró no lo resucita", () => {
  const casa: Place = { id: "11111111-1111-4111-8111-111111111111", name: "Casa", aliases: [] };
  const club: Place = { id: "22222222-2222-4222-8222-222222222222", name: "Club", aliases: [] };
  const withPlaces = (places: Place[]): AppData => ({ ...emptyData(), owner: ME, places });

  it("un lugar borrado en otra pestaña: avisa, cierra el formulario y no vuelve a la base", async () => {
    const tables = new Map<string, Row[]>();
    const seed = dbClient(ME, tables);
    await applyWrites(seed.client, diffData(emptyData(), withPlaces([casa, club])));
    const db = dbClient(ME, tables);
    render(
      <Connected client={db.client} session={{ user: { id: ME } } as never}>
        <ToastProvider>
          <Places />
        </ToastProvider>
      </Connected>,
    );
    await waitFor(() => expect(screen.getAllByText("Club").length).toBeGreaterThan(0));
    fireEvent.click(screen.getByLabelText("Editar Club"));
    const name = await screen.findByPlaceholderText("Facu");
    fireEvent.change(name, { target: { value: "Club Nuevo" } });
    // Otra pestaña lo borra, sin que ésta recargue.
    await applyWrites(seed.client, diffData(withPlaces([casa, club]), withPlaces([casa])));
    tables.set("deleted_rows", [
      {
        table_name: "places",
        row_key: club.id,
        deleted_at: new Date(Date.now() + 1000).toISOString(),
      },
    ]);
    act(() => {
      fireEvent.click(screen.getByText("Guardar"));
    });
    await waitFor(() => expect(screen.getByText("Este lugar ya no existe.")).toBeTruthy());
    expect(screen.queryByPlaceholderText("Facu")).toBeNull();
    expect((tables.get("places") ?? []).map((p) => p.name)).toEqual(["Casa"]);
  });
});

describe("la lectura antes de guardar tiene tope", () => {
  it("con la base demorada más que el tope, guarda igual con lo local", async () => {
    const tables = new Map<string, Row[]>();
    const seed = dbClient(ME, tables);
    const casa: Place = { id: "11111111-1111-4111-8111-111111111111", name: "Casa", aliases: [] };
    const base: AppData = { ...emptyData(), owner: ME, places: [casa] };
    await applyWrites(seed.client, diffData(emptyData(), base));
    const db = dbClient(ME, tables);
    let slow = false;
    const real = db.client.from.bind(db.client);
    // A read that never answers: every method of the query builder gives it back.
    const hung: unknown = new Proxy(new Promise(() => undefined), {
      get: (target, key) => (key === "then" ? target.then.bind(target) : () => hung),
    });
    const client = {
      ...db.client,
      from: (table: string) => {
        const t = real(table);
        return {
          ...t,
          select: (...args: Parameters<typeof t.select>) => (slow ? hung : t.select(...args)),
        };
      },
    } as unknown as typeof db.client;
    render(
      <Connected client={client} session={{ user: { id: ME } } as never}>
        <ToastProvider>
          <Places />
        </ToastProvider>
      </Connected>,
    );
    await waitFor(() => expect(screen.getAllByText("Casa").length).toBeGreaterThan(0));
    fireEvent.click(screen.getByLabelText("Editar Casa"));
    fireEvent.change(await screen.findByPlaceholderText("Facu"), { target: { value: "Casa 2" } });
    slow = true;
    fireEvent.click(screen.getByText("Guardar"));
    // Mientras espera, lo dice y un segundo toque no hace nada.
    await screen.findByText("Guardando…");
    fireEvent.click(screen.getByText("Guardando…"));
    await waitFor(() => expect(screen.queryByPlaceholderText("Facu")).toBeNull(), {
      timeout: 4500,
    });
    await waitFor(() =>
      expect((tables.get("places") ?? []).map((p) => p.name)).toEqual(["Casa 2"]),
    );
  }, 10_000);
});
