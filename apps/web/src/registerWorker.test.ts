import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reportError = vi.hoisted(() => vi.fn());
vi.mock("./monitoring.js", () => ({ reportError }));

import { REGISTER_RETRIES_MS, registerWorker } from "./registerWorker.js";

function fakeWindow(register: () => Promise<unknown>, readyState: DocumentReadyState) {
  const target = new EventTarget();
  const win = {
    navigator: { serviceWorker: { register } },
    document: { readyState },
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    addEventListener: target.addEventListener.bind(target),
  } as unknown as Window;
  return { win, load: () => target.dispatchEvent(new Event("load")) };
}

describe("registerWorker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    reportError.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it("registers /sw.js when the page has loaded", () => {
    const register = vi.fn(() => Promise.resolve(undefined));
    const w = fakeWindow(register, "loading");
    registerWorker(w.win);
    expect(register).not.toHaveBeenCalled();
    w.load();
    expect(register).toHaveBeenCalledWith("/sw.js", { scope: "/" });
  });

  it("retries after a failure and stays quiet when a retry works", async () => {
    const register = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new Error("Load failed"))
      .mockResolvedValue(undefined);
    registerWorker(fakeWindow(register, "complete").win);
    await vi.advanceTimersByTimeAsync(0);
    expect(register).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(REGISTER_RETRIES_MS.at(0) ?? 0);
    expect(register).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(100_000);
    expect(register).toHaveBeenCalledTimes(2);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports the reason after the last try", async () => {
    const register = vi.fn(() =>
      Promise.reject(new Error("A bad HTTP response code (404) was received")),
    );
    registerWorker(fakeWindow(register, "complete").win);
    await vi.advanceTimersByTimeAsync(100_000);
    expect(register).toHaveBeenCalledTimes(REGISTER_RETRIES_MS.length + 1);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls.at(0)?.at(1)).toEqual({
      where: "service-worker-register",
      tries: "4",
    });
  });

  it("does nothing without service workers", () => {
    const win = { navigator: {}, document: { readyState: "complete" } } as unknown as Window;
    expect(() => {
      registerWorker(win);
    }).not.toThrow();
  });
});
