// What the database answers in pages, and the errors it gives when a turn or a notice is noted.
import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { notifyUser } from "./_lib/push.js";
import { finishSync } from "./_lib/report.js";
import { storedEvents } from "./_lib/server.js";

const sendNotification = vi.hoisted(() => vi.fn());
vi.mock("web-push", () => ({ sendNotification }));

afterEach(() => {
  vi.unstubAllGlobals();
});

const NOW = Date.parse("2026-11-11T15:00:00Z");
const ENV = {
  vapidPublic: "pub",
  vapidPrivate: "priv",
  sentryDsn: "https://key@o1.ingest.sentry.io/1",
};
const down = { message: "db down", code: "57014" };

/** Counts the reports sent to Sentry. */
function reports() {
  const sent = vi.fn(() => Promise.resolve(new Response("{}")));
  vi.stubGlobal("fetch", sent);
  return sent;
}

type Result = { data: unknown; error: unknown };
/** A query builder that answers `result()` whatever is asked of it. */
function query(result: (range?: [number, number]) => Result) {
  let asked: [number, number] | undefined;
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "eq", "gt", "gte", "lte", "order", "delete", "maybeSingle"])
    chain[m] = () => chain;
  chain.range = (from: number, to: number) => {
    asked = [from, to];
    return chain;
  };
  // biome-ignore lint/suspicious/noThenProperty: a thenable query builder, like supabase-js.
  chain.then = (ok: (r: Result) => unknown) => Promise.resolve(result(asked)).then(ok);
  return chain;
}

describe("los eventos guardados", () => {
  it("se leen todos, aunque la base conteste de a 1000", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(fc.integer({ min: 0, max: 3500 }), fc.constantFrom(999, 1000, 1001, 2000)),
        async (n) => {
          const rows = Array.from({ length: n }, (_, i) => ({ external_id: `e${i}` }));
          const from = () =>
            query(([a, b] = [0, n]) => ({
              data: rows.slice(a, Math.min(b + 1, a + 1000)),
              error: null,
            }));
          const read = await storedEvents({ from } as never, "google", new Date(0), new Date(NOW));
          expect(read).toEqual(rows);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("si una página no se puede leer, no se da por leída la lista", async () => {
    const page = Array.from({ length: 1000 }, (_, i) => ({ external_id: `e${i}` }));
    const from = () =>
      query((range) =>
        (range?.[0] ?? 0) > 0 ? { data: null, error: down } : { data: page, error: null },
      );
    await expect(
      storedEvents({ from } as never, "google", new Date(0), new Date(NOW)),
    ).rejects.toEqual(down);
  });
});

describe("los errores de la base al anotar", () => {
  it("cerrar una sincronización que falla se avisa, y una que no, no", async () => {
    for (const error of [null, down]) {
      const sent = reports();
      const rpc = () => Promise.resolve({ data: null, error });
      await finishSync(ENV as never, { rpc } as never, "u1", "cron");
      expect(sent).toHaveBeenCalledTimes(error ? 1 : 0);
    }
  });

  it("un aviso que no se pudo anotar no sale y se avisa; una baja que falla también", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.boolean(), async (claimFails, deleteFails) => {
        const sent = reports();
        sendNotification.mockReset();
        sendNotification.mockRejectedValue(Object.assign(new Error("gone"), { statusCode: 410 }));
        const start = new Date(NOW + 5 * 60_000).toISOString();
        const tables = new Map<string, unknown>([
          ["push_subscriptions", [{ id: "s1", endpoint: "https://push/1", keys: {} }]],
          ["settings", { data: { timezone: "America/Montevideo" }, state: {} }],
          ["plan_blocks", [{ id: "b1", start_at: start, tasks: { title: "Mate" } }]],
        ]);
        const from = (table: string) => ({
          ...query(() => ({ data: tables.get(table), error: null })),
          delete: () => query(() => ({ data: null, error: deleteFails ? down : null })),
        });
        const rpc = () =>
          Promise.resolve(claimFails ? { data: null, error: down } : { data: true, error: null });
        const keys = await notifyUser(ENV as never, { from, rpc } as never, "u1", NOW);
        expect(keys).toEqual(claimFails ? [] : ["critical:b1"]);
        expect(sendNotification).toHaveBeenCalledTimes(claimFails ? 0 : 1);
        expect(sent).toHaveBeenCalledTimes(claimFails || deleteFails ? 1 : 0);
      }),
      { numRuns: 12 },
    );
  });
});
