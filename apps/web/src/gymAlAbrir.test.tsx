import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BusPrefetch } from "./components/BusPrefetch.js";
import { TIMEZONE } from "./demo.js";
import { DEMO_KIND_KEY } from "./demoPruebas.js";
import { zonedInstant } from "./engine.js";
import { loadDemo, StoreProvider, useStore } from "./store.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

/** What the Bandeja says about the Gym: how many of its sessions the week holds. */
function GymPlaced() {
  const { routineWeek } = useStore();
  return <p data-testid="gym">{routineWeek("gym")?.placed ?? "sin rutina"}</p>;
}

const placed = () => Number(screen.getByTestId("gym").textContent);

/**
 * The app does not stop at `loadDemo`: once open, BusPrefetch asks for the bus minutes of the
 * coming trips and the plan reserves them, which leaves less room (a Thursday evening that
 * `loadDemo` alone showed free was not). It waits for the answers to settle, as the app would.
 */
async function openedLikeTheApp(now: number): Promise<number> {
  localStorage.setItem(DEMO_KIND_KEY, "pruebas");
  render(
    <StoreProvider initial={loadDemo} persist={false} fixedNow={now}>
      <BusPrefetch />
      <GymPlaced />
    </StoreProvider>,
  );
  let last = -1;
  let steady = 0;
  for (let round = 0; round < 40 && steady < 3; round++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const now = placed();
    steady = now === last ? steady + 1 : 0;
    last = now;
  }
  return last;
}

describe("Demo de pruebas abierta como la abre la app, con los traslados ya calculados", () => {
  it.each([
    ["martes 21:22", "2026-12-08", 21 * 60 + 22],
    ["martes 16:00", "2026-12-08", 16 * 60],
    ["miércoles 12:00", "2026-12-09", 12 * 60],
    ["jueves 12:00", "2026-12-10", 12 * 60],
    ["viernes 21:00", "2026-12-11", 21 * 60],
    ["lunes 08:00", "2026-12-07", 8 * 60],
  ])(
    "%s: el Gym entra al menos una vez en la semana",
    async (_label, date, minute) => {
      expect(await openedLikeTheApp(zonedInstant(TIMEZONE, date, minute))).toBeGreaterThanOrEqual(
        1,
      );
    },
    60_000,
  );
});
