import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Celebrations } from "./components/Celebrations.js";
import { ToastProvider } from "./components/Toast.js";
import { demoData } from "./demo.js";
import { progress } from "./planning.js";
import { reducer, StoreProvider, useStore } from "./store.js";

const NOW = Date.UTC(2026, 10, 2, 20);
const start = () => reducer(demoData(NOW), { type: "refresh", now: NOW });

const seen: { store?: ReturnType<typeof useStore> } = {};
const Probe = () => {
  seen.store = useStore();
  return null;
};

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("critical.mode", "demo");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("entrega cerrada: solo se festeja cuando la persona la termina", () => {
  it("bajar el estimado por debajo de lo hecho no festeja", () => {
    render(
      <StoreProvider initial={start} persist={false} fixedNow={NOW}>
        <ToastProvider>
          <Probe />
          <Celebrations />
        </ToastProvider>
      </StoreProvider>,
    );
    const store = seen.store;
    if (!store) throw new Error("no store");
    const task = store.data.tasks.find((t) => t.kind === "deliverable" && t.units.length === 0);
    if (!task) throw new Error("no deliverable without parts in the demo");
    act(() => {
      store.dispatch({ type: "logProgress", taskId: task.id, minutes: 60 });
    });
    const open = progress(seen.store?.data ?? store.data, NOW).find((p) => p.task.id === task.id);
    if (!open || open.remainingMinutes <= 0) throw new Error("the delivery should still be open");
    const done = open.totalMinutes - open.remainingMinutes;
    act(() => {
      (seen.store ?? store).dispatch({
        type: "saveTask",
        task: { ...open.task, units: [], estimateMinutes: Math.max(1, done - 5), minMinutes: 1 },
      });
    });
    const after = progress(seen.store?.data ?? store.data, NOW).find(
      (p) => p.task.id === open.task.id,
    );
    expect(after?.remainingMinutes).toBe(0);
    expect(screen.queryByText(/entrega cerrada/)).toBeNull();
  });
});
