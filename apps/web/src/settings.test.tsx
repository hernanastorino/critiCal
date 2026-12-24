import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Shell } from "./App.js";
import { Connected, useSync } from "./Connected.js";
import { Settings } from "./components/Settings.js";
import { demoData } from "./demo.js";
import { clearLocal, readLocal, writeLocal } from "./offline.js";
import { StoreProvider } from "./store.js";
import { queryFilters, session, stubApi } from "./testing.js";

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await clearLocal();
});

const withHome = (now: number) => {
  const d = demoData(now);
  return {
    ...d,
    places: [{ id: "casa", name: "Casa", aliases: [], address: "Av. Italia 1234", isHome: true }],
  };
};

function renderDemo(initial = demoData) {
  return render(
    <StoreProvider initial={initial} persist={false}>
      <Settings onClose={() => {}} onReset={() => {}} onSignOut={() => {}} />
    </StoreProvider>,
  );
}

describe("Ajustes as a grouped list", () => {
  it("opens each section as its own screen and comes back to its row", () => {
    renderDemo(withHome);
    expect(screen.getByRole("dialog", { name: "Ajustes" })).toBeTruthy();
    // Settings for a signed-in account are not listed in demo mode.
    for (const hidden of [
      "Calendarios",
      "Tu IA (Gemini)",
      "Widget de silos",
      "Claude",
      "Invitaciones",
    ]) {
      expect(screen.queryByRole("button", { name: hidden })).toBeNull();
    }
    const row = screen.getByRole("button", { name: /Lugares y traslados/ });
    fireEvent.click(row);
    const page = screen.getByRole("dialog", { name: "Lugares y traslados" });
    expect(within(page).getByRole("heading", { name: "Lugares y traslados" })).toBeTruthy();
    // Only the screen on view can be reached: the list behind it is inert.
    expect(screen.queryByRole("button", { name: "Reacomodar hoy" })).toBeNull();
    const back = document.activeElement as HTMLElement;
    expect(back.textContent).toContain("Ajustes");
    fireEvent.click(back);
    expect(screen.getByRole("button", { name: "Reacomodar hoy" })).toBeTruthy();
    expect(document.activeElement).toBe(row);
  });

  it("shows what each row is set to", () => {
    renderDemo(withHome);
    const routines = demoData(Date.now()).activities.filter((a) => a.kind === "rutina").length;
    expect(screen.getByRole("button", { name: `Rutinas, ${routines}` })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Lugares y traslados, 1" })).toBeTruthy();
  });

  it("asks for a home only when there is none", () => {
    renderDemo(withHome);
    expect(screen.queryByRole("region", { name: "Avisos" })).toBeNull();
    cleanup();
    renderDemo();
    const notices = screen.getByRole("region", { name: "Avisos" });
    expect(within(notices).getByText("Falta tu casa")).toBeTruthy();
    const add = within(notices).getByRole("button", { name: "Agregar casa" });
    fireEvent.click(add);
    expect(screen.getByRole("dialog", { name: "Lugares y traslados" })).toBeTruthy();
    // Back lands on what was tapped, not on a row further down out of view.
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(document.activeElement).toBe(add);
  });

  // 24.ª vuelta: a home without an address hid «Falta tu casa» though no trip can start there.
  it("asks for the address of a home that has none", () => {
    renderDemo((now) => ({
      ...demoData(now),
      places: [{ id: "casa", name: "Casa de la abuela Marta", aliases: [], isHome: true }],
    }));
    const notices = screen.getByRole("region", { name: "Avisos" });
    expect(within(notices).getByText("Tu casa no tiene dirección")).toBeTruthy();
    expect(within(notices).getByRole("button", { name: "Agregar dirección" })).toBeTruthy();
  });

  it("keeps the account's own actions in the Cuenta group", () => {
    const onReset = vi.fn();
    const onSignOut = vi.fn();
    render(
      <StoreProvider initial={withHome} persist={false}>
        <Settings onClose={() => {}} onReset={onReset} onSignOut={onSignOut} />
      </StoreProvider>,
    );
    const cuenta = screen.getByRole("region", { name: "Cuenta" });
    fireEvent.click(within(cuenta).getByRole("button", { name: "Reiniciar demo" }));
    fireEvent.click(within(cuenta).getByRole("button", { name: "Salir" }));
    expect(onReset).toHaveBeenCalledOnce();
    expect(onSignOut).toHaveBeenCalledOnce();
    expect(within(cuenta).getByRole("button", { name: "Acerca de" })).toBeTruthy();
    expect(screen.getByText("Política de privacidad").closest("a")?.target).toBe("_blank");
  });
});

describe("Ajustes as a modal", () => {
  it("takes the focus, keeps the screen behind out of reach, and Escape goes back then closes", async () => {
    const onClose = vi.fn();
    const { container } = render(
      <StoreProvider initial={withHome} persist={false}>
        <div className="app">
          <button type="button">Detrás</button>
          <Settings onClose={onClose} />
        </div>
      </StoreProvider>,
    );
    expect(screen.getByText("Detrás").inert).toBe(true);
    // What mounts behind while it is open (a notification switching tabs) is covered too.
    const late = document.createElement("div");
    container.querySelector(".app")?.appendChild(late);
    await waitFor(() => expect(late.inert).toBe(true));
    const dialog = screen.getByRole("dialog", { name: "Ajustes" });
    expect(document.activeElement).toBe(dialog);
    fireEvent.click(screen.getByRole("button", { name: /Reglas/ }));
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Ajustes" })).toBe(dialog);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
    // The backdrop is for taps only: no second «Cerrar» for VoiceOver or Tab.
    expect(container.querySelector(".scrim")?.getAttribute("tabindex")).toBe("-1");
    expect(screen.getAllByRole("button", { name: "Cerrar" })).toHaveLength(1);
    expect(
      screen.getAllByRole("button", { name: "Volver a Ajustes", hidden: true }).length,
    ).toBeGreaterThan(0);
  });
});

describe("sheets on top of each other", () => {
  it("only the top one is reachable, and closing the lower one keeps the top in charge", async () => {
    const { WeeklyPlan } = await import("./components/WeeklyPlan.js");
    const closeSettings = vi.fn();
    const closeWeekly = vi.fn();
    const view = (weekly: boolean, settings = true) => (
      <StoreProvider initial={withHome} persist={false}>
        <div className="app">
          <button type="button">Detrás</button>
          {settings && <Settings onClose={closeSettings} />}
          {weekly && <WeeklyPlan onClose={closeWeekly} onInbox={() => {}} />}
        </div>
      </StoreProvider>
    );
    const { rerender } = render(view(false));
    rerender(view(true));
    const settings = screen.getByRole("dialog", { name: "Ajustes", hidden: true });
    expect(settings.inert).toBe(true);
    expect(screen.getByText("Detrás", { selector: "button" }).inert).toBe(true);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(closeWeekly).toHaveBeenCalledOnce();
    expect(closeSettings).not.toHaveBeenCalled();
    // The plan closes over Settings: focus goes back into Settings.
    rerender(view(false));
    expect(settings.contains(document.activeElement)).toBe(true);
    rerender(view(true));
    // Settings closes under the plan: the screen behind stays covered.
    rerender(view(true, false));
    expect(screen.getByText("Detrás", { selector: "button" }).inert).toBe(true);
    rerender(view(false, false));
    // Back to what it was (jsdom has no inert of its own: undefined, not false).
    expect(screen.getByText("Detrás", { selector: "button" }).inert).toBeFalsy();
  });

  it("closes Ajustes with Escape from a time field, like from any other field", () => {
    const onClose = vi.fn();
    render(
      <StoreProvider initial={withHome} persist={false}>
        <Settings onClose={onClose} />
      </StoreProvider>,
    );
    fireEvent.keyDown(screen.getByLabelText("Me levanté a las"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });
});

let api: ReturnType<typeof useSync> = null;
function Probe() {
  api = useSync();
  return null;
}

describe("searching Ajustes", () => {
  const box = () => screen.getByRole("searchbox", { name: "Buscar un ajuste" });
  const type = (value: string) => fireEvent.change(box(), { target: { value } });
  const results = () =>
    within(screen.getByRole("region", { name: "Resultados" }))
      .queryAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? b.textContent);

  it("is a labelled search, and with nothing typed the list is the usual one", () => {
    renderDemo(withHome);
    expect(screen.getByRole("search")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reacomodar hoy" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Mi tiempo" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Resultados" })).toBeNull();
    type("   ");
    expect(screen.queryByRole("region", { name: "Resultados" })).toBeNull();
    expect(screen.getByRole("button", { name: "Reacomodar hoy" })).toBeTruthy();
  });

  it("finds a section by what it holds, ignoring accents and case, and by its name", () => {
    renderDemo(withHome);
    type("ALMUERZO");
    expect(results()).toEqual([expect.stringMatching(/^Mi semana/), "Limpiar búsqueda"]);
    // The groups and «Hoy» give way to the results.
    expect(screen.queryByRole("button", { name: "Reacomodar hoy" })).toBeNull();
    type("omnibus");
    expect(results()).toEqual([
      expect.stringMatching(/^Lugares y traslados/),
      "Acerca de",
      "Limpiar búsqueda",
    ]);
    type("traslados");
    expect(results()).toContain("Lugares y traslados, 1");
    // Every word must match.
    type("margen almuerzo");
    expect(screen.getByText("No hay ningún ajuste con «margen almuerzo».")).toBeTruthy();
  });

  it("matches the start of a word, so «dia» finds días but not «media»", () => {
    renderDemo(withHome);
    type("dia");
    expect(results().some((r) => /^Mi semana/.test(r ?? ""))).toBe(true);
    type("edia");
    expect(screen.getByText(/No hay ningún ajuste/)).toBeTruthy();
  });

  it("also finds the rows that are not screens", () => {
    renderDemo(withHome);
    type("sesion");
    expect(results()).toContain("Salir");
    type("privacidad");
    expect(results()).toContain("Acerca de");
    type("stm");
    expect(results()).toContain("Acerca de");
  });

  it("announces how many settings match", () => {
    renderDemo(withHome);
    const status = () => document.getElementById(box().getAttribute("aria-describedby") ?? "");
    expect(status()?.textContent).toBe("");
    // «Materias» and «Salir» (cerrar sesión).
    type("sesion");
    expect(status()?.textContent).toBe("2 ajustes coinciden");
    type("margen");
    expect(status()?.textContent).toBe("1 ajuste coincide");
    type("xyzzy");
    expect(status()?.textContent).toBe("Ningún ajuste coincide");
  });

  it("opens a result, comes back to its row, and clears with the focus on the box", () => {
    renderDemo(withHome);
    type("margen");
    const row = screen.getByRole("button", { name: "Reglas" });
    fireEvent.click(row);
    expect(screen.getByRole("dialog", { name: "Reglas" })).toBeTruthy();
    fireEvent.click(document.activeElement as HTMLElement);
    expect(document.activeElement).toBe(row);
    expect((box() as HTMLInputElement).value).toBe("margen");
    fireEvent.click(screen.getByRole("button", { name: "Limpiar búsqueda" }));
    expect((box() as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(box());
    expect(screen.getByRole("button", { name: "Reacomodar hoy" })).toBeTruthy();
  });

  it("says when nothing matches and offers every setting", () => {
    renderDemo(withHome);
    type("xyzzy");
    expect(screen.getByText("No hay ningún ajuste con «xyzzy».")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ver todos los ajustes" }));
    expect(screen.getByRole("button", { name: "Reacomodar hoy" })).toBeTruthy();
  });

  it("keeps what was typed in «Hoy» while searching", () => {
    renderDemo(withHome);
    fireEvent.change(screen.getByLabelText("Me levanté a las"), { target: { value: "06:15" } });
    type("margen");
    type("");
    expect((screen.getByLabelText("Me levanté a las") as HTMLInputElement).value).toBe("06:15");
  });
});

describe("Ajustes for a signed-in account", () => {
  function client(owner: boolean) {
    const ok = Promise.resolve({ data: [], error: null });
    return {
      from: () => ({
        select: () =>
          Object.assign(ok, {
            maybeSingle: () => Promise.resolve({ data: null, error: null }),
            order: () => ok,
            ...queryFilters,
          }),
        upsert: () => Promise.resolve({ error: null }),
        insert: () => Promise.resolve({ error: null }),
        delete: () => ({ in: () => Promise.resolve({ error: null }) }),
      }),
      rpc: vi.fn(async (name: string) => ({ data: name === "is_owner" ? owner : null })),
      auth: { ...session, signInWithOAuth: vi.fn(async () => ({ error: null })) },
    };
  }

  async function open(owner: boolean, google: Record<string, unknown>) {
    stubApi(async (name) => ({
      data: name === "google-sync" ? google : { connected: false, error: "not_connected" },
      error: null,
    }));
    const c = client(owner);
    render(
      <Connected client={c as never} session={{ user: { id: `s${Math.random()}` } } as never}>
        <Shell />
      </Connected>,
    );
    await waitFor(() => expect(screen.getByTestId("week")).toBeTruthy());
    fireEvent.click(screen.getByLabelText("Ajustes"));
    return c;
  }

  it("puts a revoked Google first, with the button that fixes it", async () => {
    const c = await open(true, {
      connected: false,
      error: "token_refresh_failed",
      reason: "invalid_grant",
    });
    const notices = await screen.findByRole("region", { name: "Avisos" });
    expect(within(notices).getByText("Google Calendar no se sincroniza")).toBeTruthy();
    expect(within(notices).getByText(/Google revocó el permiso/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(notices).getByRole("button", { name: "Reconectar Google" }));
    });
    expect(c.auth.signInWithOAuth).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: /Calendarios, Google: revisar/ })).toBeTruthy();
  });

  it("lists invitations only for the owner", async () => {
    await open(true, { connected: true, imported: 3 });
    await waitFor(() => expect(screen.getByRole("button", { name: "Invitaciones" })).toBeTruthy());
    expect(screen.getByRole("button", { name: /Calendarios, Google ✓/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Revocar todo y borrar la cuenta" })).toBeTruthy();
    cleanup();
    await open(false, { connected: true, imported: 3 });
    expect(screen.getByRole("button", { name: /Calendarios/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Invitaciones" })).toBeNull();
  });
  it("leaving after a failed save asks first and never lands on the error screen", async () => {
    stubApi(async () => ({ data: { connected: false, error: "not_connected" }, error: null }));
    const c = client(true);
    // Fails late, so «Salir» is tapped while the start-up save is still running.
    const fail = () =>
      new Promise((r) => setTimeout(r, 150, { error: { message: "boom", code: "XX000" } }));
    const base = demoData(Date.parse("2026-11-04T13:00:00Z"));
    await writeLocal("u-quiet", {
      data: { ...base, overrides: [{ date: "2026-12-01", wake: 480 }] },
      stored: base,
    });
    const ok = Promise.resolve({ data: [], error: null });
    c.from = () =>
      ({
        select: () =>
          Object.assign(ok, {
            maybeSingle: () => Promise.resolve({ data: null, error: null }),
            order: () => ok,
            ...queryFilters,
          }),
        upsert: fail,
        insert: fail,
        delete: () => ({ in: () => Promise.resolve({ error: null }) }),
      }) as never;
    const onSignOut = vi.fn();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(
      <Connected client={c as never} session={{ user: { id: "u-quiet" } } as never}>
        <Settings onClose={() => {}} onSignOut={onSignOut} />
      </Connected>,
    );
    const leave = await screen.findByRole("button", { name: "Salir" });
    // A double tap while the save is awaited asks once.
    await act(async () => {
      fireEvent.click(leave);
      fireEvent.click(leave);
    });
    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(onSignOut).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(/No pude cargar/);
    // Declining frees the button for another try.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Salir" }));
    });
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: "Salir" })).toBeTruthy();
    confirm.mockRestore();
    await clearLocal();
  });
  it("a save that ends after the account left does not write the device copy again", async () => {
    stubApi(async () => ({ data: { connected: false, error: "not_connected" }, error: null }));
    const c = client(true);
    const base = demoData(Date.parse("2026-11-04T13:00:00Z"));
    await writeLocal("u-seal", {
      data: { ...base, overrides: [{ date: "2026-12-01", wake: 480 }] },
      stored: base,
    });
    let release: (v: { error: null }) => void = () => {};
    const slow = new Promise<{ error: null }>((r) => {
      release = r;
    });
    const started = vi.fn(() => slow);
    const ok = Promise.resolve({ data: [], error: null });
    c.from = () =>
      ({
        select: () =>
          Object.assign(ok, {
            maybeSingle: () => Promise.resolve({ data: null, error: null }),
            order: () => ok,
            ...queryFilters,
          }),
        upsert: started,
        insert: started,
        delete: () => ({ in: () => Promise.resolve({ error: null }) }),
      }) as never;
    render(
      <Connected client={c as never} session={{ user: { id: "u-seal" } } as never}>
        <Probe />
      </Connected>,
    );
    await waitFor(() => expect(started).toHaveBeenCalled());
    // Signing out: the copy is wiped and sealed while the save is still in the air.
    await clearLocal();
    api?.seal();
    release({ error: null });
    await act(async () => {
      await api?.flush();
    });
    expect(await readLocal("u-seal")).toBeNull();
    await clearLocal();
  });
});
