import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Connected, useSync } from "./Connected.js";
import { applyWrites, diffData } from "./data.js";
import { emptyData } from "./demo.js";
import type { AppData, AppTask } from "./model.js";
import { clearLocal, readLocal } from "./offline.js";
import type { loadSpan } from "./remote.js";
import { useStore } from "./store.js";
import { dbClient, overriding, type Refuse, type Row } from "./testingDb.js";

// Carreras del guardado y la recarga (docs/ESTADOS.md, «Copia del dispositivo»).

vi.mock("./monitoring.js", async (original) => ({
  ...(await original<object>()),
  reportError: vi.fn(),
}));

/** Lo que espera cada semana del historial antes de pedirse. */
const span = vi.hoisted(() => ({
  before: vi.fn(),
}));
vi.mock("./remote.js", async (original) => {
  const real = await original<{ loadSpan: typeof loadSpan }>();
  return {
    ...real,
    loadSpan: async (...args: Parameters<typeof loadSpan>) => {
      await span.before(args[1].from);
      return real.loadSpan(...args);
    },
  };
});

const ME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TASK = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const FRESH = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const UNIT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const DAY = 86_400_000;

beforeEach(async () => {
  localStorage.clear();
  await clearLocal();
});
afterEach(cleanup);

const task = (id: string, title: string, over: Partial<AppTask> = {}): AppTask => ({
  id,
  activityId: ACT,
  title,
  kind: "deliverable",
  deadline: Date.UTC(2031, 0, 10, 12),
  estimateMinutes: 30,
  minMinutes: 30,
  priority: 2,
  status: "active",
  units: [],
  ...over,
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

const wait = (ms: number) =>
  act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, ms);
    });
  });

/** Un pedido retenido hasta que la prueba lo suelte. */
const gate = () => {
  let open: () => void = vi.fn();
  const held = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    held,
    open: () => {
      open();
    },
  };
};

function Poke({ saves }: Readonly<{ saves: Record<string, AppTask> }>) {
  const { data, dispatch } = useStore();
  const sync = useSync();
  return (
    <>
      <output data-testid="titles">{data.tasks.map((t) => t.title).join("|")}</output>
      <output data-testid="blocks">
        {data.plan.filter((b) => b.start < Date.now() - 30 * DAY).length}
      </output>
      <output data-testid="events">{data.events.length}</output>
      <button
        type="button"
        onClick={() => {
          void sync?.refresh();
          void sync?.refresh();
        }}
      >
        recargar dos veces
      </button>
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

const seeded = async (d: AppData) => {
  const tables = new Map<string, Row[]>();
  const seed = dbClient(ME, tables);
  await applyWrites(seed.client, diffData(emptyData(), d));
  return { tables, seed };
};
const mount = (client: ReturnType<typeof dbClient>["client"], saves: Record<string, AppTask>) =>
  render(
    <Connected client={client} session={{ user: { id: ME } } as never}>
      <Poke saves={saves} />
    </Connected>,
  );

describe("C1: tras una recarga, la copia y su base son la misma", () => {
  it("dos recargas seguidas no deshacen lo que cambió otro dispositivo", async () => {
    const before = base([task(TASK, "Informe")]);
    const { tables, seed } = await seeded(before);
    const db = dbClient(ME, tables);
    mount(db.client, {});
    await waitFor(() => expect(screen.getByTestId("titles").textContent).toBe("Informe"));
    await waitFor(async () => expect(await readLocal(ME)).toBeTruthy());
    // Otro dispositivo cambia una tarea y agrega otra.
    const other = base([task(TASK, "Informe corregido"), task(FRESH, "Nueva")]);
    await applyWrites(seed.client, diffData(before, other));
    fireEvent.click(screen.getByText("recargar dos veces"));
    await waitFor(() =>
      expect(screen.getByTestId("titles").textContent).toBe("Informe corregido|Nueva"),
    );
    await wait(100);
    expect(tables.get("tasks")?.map((t) => t.title)).toEqual(["Informe corregido", "Nueva"]);
  });
});

describe("C3: «guardado» quiere decir guardado", () => {
  it("un cambio hecho mientras se revierte otro rechazado también llega a la base", async () => {
    const { tables } = await seeded(base([]));
    const refuse: Refuse = (table) => (table === "task_units" ? "23514" : undefined);
    const db = dbClient(ME, tables, refuse);
    const real = db.client.from.bind(db.client);
    const { held, open } = gate();
    let holding = false;
    let asked = false;
    const client = overriding(db.client, {
      from: (table: string) => {
        const t = real(table);
        if (table !== "check_ins") return t;
        // La lectura que sigue al rechazo queda en camino.
        return overriding(t, {
          select: (...args: Parameters<typeof t.select>) => {
            const query = t.select(...args) as unknown as PromiseLike<unknown>;
            if (!holding) return query;
            asked = true;
            const slow: unknown = new Proxy(query, {
              get: (target, key) => {
                if (key === "then")
                  return (ok: () => unknown, no: () => unknown) =>
                    held.then(() => target).then(ok, no);
                return () => slow;
              },
            });
            return slow;
          },
        });
      },
    });
    mount(client, {
      mala: task(TASK, "Mala", { units: [{ id: UNIT, title: "Parte", estimateMinutes: 30 }] }),
      buena: task(FRESH, "Buena"),
    });
    await screen.findByTestId("titles");
    holding = true;
    fireEvent.click(screen.getByText("mala"));
    await waitFor(() => expect(asked).toBe(true));
    fireEvent.click(screen.getByText("buena"));
    holding = false;
    open();
    await waitFor(() => expect(tables.get("tasks")?.map((t) => t.title)).toEqual(["Buena"]));
    // Y la rechazada se fue de la pantalla.
    await waitFor(() => expect(screen.getByTestId("titles").textContent).toBe("Buena"));
  });
});

describe("C2: el historial que llega nunca se escribe de vuelta ni se pierde", () => {
  /** Una cuenta con bloques de hace meses, y un cliente que retiene lo que la prueba diga. */
  const withHistory = async () => {
    const old = Array.from({ length: 6 }, (_, i) => {
      const start = Math.floor(Date.now() / DAY) * DAY - (40 + i * 7) * DAY + 15 * 3_600_000;
      return {
        id: `${TASK}@${start}`,
        taskId: TASK,
        activityId: ACT,
        start,
        end: start + 3_600_000,
        level: "ok" as const,
        soft: false,
      };
    });
    const { tables } = await seeded({ ...base([task(TASK, "Informe")]), plan: old });
    // Escritos hace mucho: una sincronización, que pide lo que cambió, no los trae.
    const longAgo = "2020-01-01T00:00:00.000Z";
    tables.set(
      "plan_blocks",
      (tables.get("plan_blocks") ?? []).map((b) => ({ ...b, updated_at: longAgo })),
    );
    tables.set(
      "calendar_events",
      old.map((b, i) => ({
        source: "google",
        external_id: `viejo${i}`,
        calendar_id: "c",
        title: `Clase ${i}`,
        start_at: new Date(b.start + 4 * 3_600_000).toISOString(),
        end_at: new Date(b.end + 4 * 3_600_000).toISOString(),
        busy: true,
        all_day: false,
        updated_at: longAgo,
      })),
    );
    const db = dbClient(ME, tables);
    const real = db.client.from.bind(db.client);
    const slow = gate();
    const state = { hold: "", waiting: false };
    const rewritten: string[] = [];
    const client = overriding(db.client, {
      rpc: async (name: string) => {
        if (state.hold === "sync") {
          state.waiting = true;
          await slow.held;
        }
        return db.client.rpc(name);
      },
      from: (table: string) => {
        const t = real(table);
        return overriding(t, {
          upsert: async (rows: Row[], options?: { ignoreDuplicates?: boolean }) => {
            if (table === "plan_blocks") rewritten.push(...rows.map((r) => String(r.id)));
            if (table === "tasks" && state.hold === "write") {
              state.waiting = true;
              await slow.held;
            }
            return t.upsert(rows, options);
          },
        });
      },
    });
    // Las semanas viejas quedan en camino hasta que la prueba las suelte.
    const weeks = gate();
    span.before.mockReturnValue(weeks.held);
    return { client, old, rewritten, state, slow, weeks, tables };
  };
  afterEach(() => {
    span.before.mockReset();
  });
  const settle = () => wait(300);

  it("una semana que llega durante un guardado no se vuelve a escribir", async () => {
    const h = await withHistory();
    mount(h.client, { editar: task(TASK, "Informe 2"), otra: task(TASK, "Informe 3") });
    await waitFor(() => expect(screen.getByTestId("titles").textContent).toBe("Informe"));
    expect(screen.getByTestId("blocks").textContent).toBe("0");
    h.state.hold = "write";
    fireEvent.click(screen.getByText("editar"));
    await waitFor(() => expect(h.state.waiting).toBe(true));
    h.weeks.open();
    await waitFor(() => expect(screen.getByTestId("blocks").textContent).toBe("6"));
    h.state.hold = "";
    h.slow.open();
    await waitFor(() => expect(h.tables.get("tasks")?.at(0)?.title).toBe("Informe 2"));
    fireEvent.click(screen.getByText("otra"));
    await waitFor(() => expect(h.tables.get("tasks")?.at(0)?.title).toBe("Informe 3"));
    await settle();
    const ids = new Set(h.old.map((b) => b.id));
    expect(h.rewritten.filter((id) => ids.has(id))).toEqual([]);
  });

  it("una semana que llega durante una sincronización no desaparece", async () => {
    const h = await withHistory();
    // Llegan todas menos la más vieja: la carga sigue abierta cuando termina la sincronización.
    const last = gate();
    const oldest = Math.min(...h.old.map((b) => b.start)) - 2 * DAY;
    span.before.mockImplementation(async (from: number) => {
      await h.weeks.held;
      if (from <= oldest + 2 * DAY) await last.held;
    });
    mount(h.client, {});
    await waitFor(() => expect(screen.getByTestId("titles").textContent).toBe("Informe"));
    h.state.hold = "sync";
    fireEvent.click(screen.getByText("recargar dos veces"));
    await waitFor(() => expect(h.state.waiting).toBe(true));
    h.weeks.open();
    await waitFor(() => expect(screen.getByTestId("events").textContent).toBe("5"));
    h.state.hold = "";
    h.slow.open();
    await settle();
    expect(screen.getByTestId("events").textContent).toBe("5");
    last.open();
    await waitFor(() => expect(screen.getByTestId("events").textContent).toBe("6"));
    const ids = new Set(h.old.map((b) => b.id));
    expect(h.rewritten.filter((id) => ids.has(id))).toEqual([]);
  });
});
