import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Settings } from "./components/Settings.js";
import { demoData } from "./demo.js";
import { StoreProvider } from "./store.js";
import { applyUi, getUi, setUi, UI_KEY } from "./ui.js";

beforeEach(() => {
  localStorage.removeItem(UI_KEY);
  applyUi();
});
afterEach(() => {
  cleanup();
  localStorage.removeItem(UI_KEY);
  applyUi();
});

const renderSettings = () =>
  render(
    <StoreProvider initial={demoData} persist={false}>
      <Settings onClose={() => {}} onReset={() => {}} onSignOut={() => {}} />
    </StoreProvider>,
  );

// SPEC §19: Ajustes › Apariencia switches between the classic look and Liquid Glass, per device.
describe("Apariencia", () => {
  it("starts in the classic look, with nothing on the page", () => {
    expect(getUi()).toBe("legacy");
    expect(document.documentElement.dataset.ui).toBeUndefined();
  });

  it("switches to Liquid Glass and back at once, and remembers it on this device", () => {
    renderSettings();
    fireEvent.click(screen.getByRole("button", { name: "Apariencia, Clásica" }));
    const toggle = screen.getByRole("switch", { name: "Usar Liquid Glass" });
    expect((toggle as HTMLInputElement).checked).toBe(false);

    fireEvent.click(toggle);
    expect(document.documentElement.dataset.ui).toBe("glass");
    expect(localStorage.getItem(UI_KEY)).toBe("glass");
    expect((toggle as HTMLInputElement).checked).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /Ajustes/ }));
    expect(screen.getByRole("button", { name: "Apariencia, Liquid Glass" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Apariencia, Liquid Glass" }));
    fireEvent.click(screen.getByRole("switch", { name: "Usar Liquid Glass" }));
    expect(document.documentElement.dataset.ui).toBeUndefined();
    expect(localStorage.getItem(UI_KEY)).toBeNull();
  });

  it("comes back as it was left when the app opens again", () => {
    setUi("glass");
    document.documentElement.removeAttribute("data-ui");
    applyUi();
    expect(document.documentElement.dataset.ui).toBe("glass");
  });

  it("is found by searching", () => {
    renderSettings();
    fireEvent.change(screen.getByRole("searchbox", { name: "Buscar un ajuste" }), {
      target: { value: "liquid" },
    });
    expect(screen.getByRole("button", { name: "Apariencia, Clásica" })).toBeTruthy();
  });
});
