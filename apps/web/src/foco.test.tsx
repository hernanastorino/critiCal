import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { demoData, TIMEZONE } from "./demo.js";
import type { DemoKind } from "./demoPruebas.js";
import { clearDrafts } from "./drafts.js";
import { zonedInstant } from "./engine.js";
import type { AppData } from "./model.js";
import {
  closePage,
  controls,
  decided,
  freshPage,
  go,
  installInert,
  key,
  nameOf,
  openApp,
  press,
  settleHistory,
  show,
  stored,
  tap,
  topDialog,
  type,
  wait,
} from "./propiedades/kitG.js";
import { reducer } from "./store.js";

// Each test walks the whole app, about 3 s here: over vitest's 5 s on a busy CI machine.
vi.setConfig({ testTimeout: 60_000 });

installInert();
afterEach(() => {
  closePage();
});

// Wednesday 2026-11-04, 12:00: something is over and something is still ahead.
const NOON = zonedInstant(TIMEZONE, "2026-11-04", 12 * 60);

const nameOn = (el: Element | null | undefined) => (el instanceof HTMLElement ? nameOf(el) : "");
const focusName = () => nameOn(document.activeElement);
/** What has the focus, never the page, a field to type in or something behind a sheet. */
function expectFocus(after: string): void {
  const at = document.activeElement;
  expect(at, `tras «${after}»`).not.toBe(document.body);
  expect(at?.closest("[inert]"), `tras «${after}»`).toBeNull();
  if (topDialog()) expect(topDialog()?.contains(at), `tras «${after}»`).toBe(true);
}
const undoOf = () => document.querySelector<HTMLElement>(".snack .snack-btn");

describe("el foco no cae en la página", () => {
  it("al entrar a la demo va al título de la pantalla, no a «Saltar a las pestañas»", async () => {
    freshPage(NOON);
    localStorage.clear();
    await show(<App />);
    const enter = controls().find((el) => nameOf(el) === "Probar con datos de ejemplo");
    if (!enter) throw new Error("no demo button on the sign-in screen");
    tap(enter);
    await wait(50);
    expect(document.activeElement?.tagName).toBe("H1");
  });

  const cases: [DemoKind, string[], string, RegExp][] = [
    ["ejemplo", ["Parcial Cálculo II, jue 17:00"], "Fijar acá", /^Parcial Cálculo II.*fijado/],
    ["ejemplo", ["Almuerzo, mié"], "Hoy no almuerzo", /./],
    ["ejemplo", ["Bandeja", "Hice una parte"], "Parcial", /./],
    ["ejemplo", ["Bandeja", "Hice una parte", "Parcial"], "Volver", /./],
    [
      "ejemplo",
      ["Parcial Cálculo II, jue 17:00", "Fijar acá", "Parcial Cálculo II, jue 17:00"],
      "Soltar",
      /./,
    ],
    ["ejemplo", ["Gym, mar", "GymGym", "Hecho", "Gym, mar", "GymGym"], "Corregir", /./],
    ["ejemplo", ["Silos", "Informe Lab Física", "Editar"], "Quitar Procesar datos", /./],
    ["pruebas", ["Clase en la Facultad", "Clase en la Facultad", "Auto"], "Volver a", /./],
    ["pruebas", [], "Saltar por ahora", /./],
    ["pruebas", [], "Conectar Google", /./],
    ["ejemplo", ["Ajustes", "Rutinas"], "Crear rutina nueva", /./],
    ["ejemplo", ["Ajustes", "Materias", "Cálculo II"], "Guardar Cálculo II", /./],
    ["ejemplo", ["Ajustes", "Materias", "Cálculo II"], "Eliminar Cálculo II", /^Física I/],
    ["ejemplo", ["Ajustes", "Materias", "Cálculo II"], "Ya no la curso", /./],
    ["ejemplo", ["Ajustes", "Rutinas", "Gym · rutina"], "Guardar Gym", /./],
    ["ejemplo", ["Ajustes", "Rutinas", "Gym · rutina"], "Eliminar Gym", /./],
    ["ejemplo", ["Ajustes", "Lugares y traslados", "Agregar lugar"], "Cancelar", /Agregar lugar/],
    ["pruebas", ["Bandeja", "Ajustar"], "Archivar", /./],
    ["pruebas", ["Bandeja", "Ajustar"], "Guardar", /./],
  ];
  it.each(cases)("%s, %j: «%s»", async (demo, path, last, where) => {
    await openApp({ demo, at: NOON });
    expect(await go(path), document.body.textContent).toBe(true);
    expect(await go([last]), controls().map(nameOf).join(" | ")).toBe(true);
    expectFocus(last);
    expect(focusName()).toMatch(where);
  });

  it("«Ver mi semana», con la Bandeja vacía", async () => {
    await openWith({ ...demoData(NOON), tasks: [], events: [] }, ["Bandeja", "Ver mi semana"]);
    expectFocus("Ver mi semana");
  });

  it("«Descartar» lo escrito en una pantalla de Ajustes", async () => {
    await openApp({ demo: "ejemplo", at: NOON });
    await go(["Ajustes", "Rutinas", "Crear rutina nueva"]);
    const name = controls(topDialog()).find((el) => nameOf(el) === "Rutina");
    if (name) type(name, "Natación");
    expect(await go(["‹ Rutinas", "Descartar"])).toBe(true);
    expectFocus("Descartar");
    expect(focusName()).toBe("Crear rutina nueva");
  });

  it("«Descartar», con la hoja de abajo que se va también", async () => {
    await openApp({ demo: "ejemplo", at: NOON });
    await go(["Silos", "Informe Lab Física", "Editar"]);
    const name = controls(topDialog()).find((el) => nameOf(el) === "Nombre");
    if (name) type(name, "Otro");
    expect(await go(["Cerrar", "Descartar"])).toBe(true);
    expect(topDialog()).toBeUndefined();
    expectFocus("Descartar");
    expect(focusName()).toMatch(/^Informe Lab Física/);
  });
});

describe("«Editar rutina» desde la Bandeja", () => {
  it("la rutina queda arriba de Ajustes, y Escape cierra una hoja por vez", async () => {
    await openApp({ demo: "pruebas", at: NOON });
    expect(await go(["Bandeja", "Editar rutina"])).toBe(true);
    expect(topDialog()?.closest("[inert]")).toBeNull();
    expect(nameOn(topDialog())).toBe("Gym");
    expectFocus("Editar rutina");
    key("Escape");
    await wait(500);
    await settleHistory();
    expect(nameOn(topDialog())).toBe("Rutinas");
    expectFocus("Escape");
    expect(controls(topDialog()).map(nameOf)).toContain("Crear rutina nueva");
  });
});

describe("cerrar una entrega con «Guardar avance»", () => {
  it.each([[""], ["30"]])(
    "con «%s» minutos, un solo aviso, y su «Deshacer» la reabre entera",
    async (minutes) => {
      await openApp({ demo: "pruebas", at: NOON });
      await go(["Silos", "Informe Lab Física"]);
      const before = decided();
      for (const [name, text] of [
        ["Le dediqué (min)", minutes],
        ["En total (temas)", "4"],
        ["Llevo hechos (temas)", "4"],
      ] as const) {
        const field = controls(topDialog()).find((el) => nameOf(el) === name);
        if (field) type(field, text);
      }
      await go(["Guardar avance"]);
      expect(decided()).not.toBe(before);
      expect(document.querySelectorAll(".snack")).toHaveLength(1);
      expect(document.querySelector(".snack")?.textContent).toMatch(/entrega cerrada/);
      press(undoOf() ?? document.body);
      await wait(500);
      expect(decided()).toBe(before);
    },
  );
});

/** The page over this data, with the fake clock at `NOON`. */
async function openWith(data: AppData, path: readonly string[]): Promise<void> {
  freshPage(NOON);
  localStorage.clear();
  clearDrafts();
  localStorage.setItem("critical.mode", "demo");
  await show(<App initial={() => data} />);
  for (const step of path) expect(await go([step]), step).toBe(true);
}

/** A pinned block with `flexible` or fixed event on top of it. */
function clash(title: string): AppData {
  const d = reducer(demoData(NOON), { type: "refresh", now: NOON });
  const block = d.plan.find((b) => b.start > NOON);
  if (!block) throw new Error("nada por delante");
  const pinned = reducer(d, { type: "pin", blockId: block.id, start: block.start, now: NOON });
  const event = {
    id: "x",
    title,
    start: block.start,
    end: block.end,
    busy: true,
    source: "demo",
  } as const;
  return { ...pinned, events: [...pinned.events, event] };
}

function withoutSubject(): AppData {
  const d = demoData(NOON);
  const waiting = {
    ...d.activities[0],
    id: "nadie",
    name: "Sin materia",
    kind: undefined,
  } as AppData["activities"][number];
  return {
    ...d,
    activities: [
      ...d.activities.map((a) => (a.academic ? { ...a, kind: "materia" as const } : a)),
      waiting,
    ],
    tasks: d.tasks.map((t) => (t.id === "informe-fis" ? { ...t, activityId: "nadie" } : t)),
  };
}

function mealOnEvent(): AppData {
  const at = (minute: number) => zonedInstant(TIMEZONE, "2026-11-05", minute);
  const taller = {
    id: "taller",
    title: "Taller",
    start: at(20 * 60 + 30),
    end: at(22 * 60),
    busy: true,
    source: "demo",
  } as const;
  return {
    ...demoData(NOON),
    events: [taller],
    mealChoices: [{ date: "2026-11-05", kind: "cena", start: 21 * 60 }],
  };
}

describe("cada respuesta de la Bandeja avisa y se deshace desde el aviso", () => {
  const cases: [string, () => AppData, string[], RegExp][] = [
    ["Soltar", () => clash("Dentista"), ["Soltar"], /^Soltado/],
    ["Mover evento", () => clash("Yoga #flex"), ["Mover Yoga"], /^«Yoga #flex» pasa al /],
    ["Dejarla ahí", mealOnEvent, ["Dejarla ahí"], /^Cena queda a las 21:00/],
    ["Nueva materia", withoutSubject, ["Nueva materia"], /una materia nueva/],
  ];
  it.each(cases)("«%s»", async (_name, data, path, said) => {
    await openWith(data(), ["Bandeja"]);
    const titles = () =>
      [...document.querySelectorAll("main .card .title")].map((t) => t.textContent);
    const [before, cards] = [decided(), titles()];
    expect(await go(path), controls().map(nameOf).join(" | ")).toBe(true);
    expect(decided()).not.toBe(before);
    expect(document.querySelector(".snack-text")?.textContent).toMatch(said);
    expectFocus(path[0] ?? "");
    press(undoOf() ?? document.body);
    await wait(500);
    expect(decided()).toBe(before);
    expect(titles()).toEqual(cards);
    expectFocus("Deshacer");
  });

  it("«Volver a su horario»", async () => {
    await openWith(clash("Yoga #flex"), ["Bandeja", "Mover Yoga"]);
    await wait(5000);
    const before = decided();
    expect(await go(["Volver a su horario"])).toBe(true);
    expect(document.querySelector(".snack-text")?.textContent).toBe(
      "«Yoga #flex» vuelve a su horario",
    );
    press(undoOf() ?? document.body);
    await wait(500);
    expect(decided()).toBe(before);
    expect(focusName()).toBe("Volver a su horario");
  });

  it("elegir una materia", async () => {
    await openWith(withoutSubject(), ["Bandeja"]);
    const before = decided();
    const search = controls().find((el) => nameOf(el).startsWith("Materia de "));
    if (search) type(search, "progra");
    await wait(20);
    expect(await go(["Programación"])).toBe(true);
    expect(document.querySelector(".snack-text")?.textContent).toMatch(/es de Programación$/);
    press(undoOf() ?? document.body);
    await wait(500);
    expect(decided()).toBe(before);
  });
});

describe("un doble toque en «Elegir»", () => {
  it("elige una sola opción", async () => {
    await openApp({ demo: "pruebas", at: zonedInstant(TIMEZONE, "2026-11-03", 8 * 60) });
    await go(["Bandeja"]);
    await wait(700);
    const options = () => controls().filter((el) => nameOf(el).startsWith("Elegir: "));
    expect(options().length).toBeGreaterThan(1);
    // The first one goes and another takes its place, under the finger.
    const first = options()[0];
    if (first) tap(first);
    await wait(90);
    const second = options()[0];
    expect(second).toBeDefined();
    if (second) tap(second);
    await wait(500);
    expect(stored().applied ?? []).toHaveLength(1);
  });
});
