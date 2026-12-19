import { expect, type Locator, type Page, test } from "@playwright/test";
import { goTab, IPHONE_375, openDemo, openSettingsPage, sheet } from "./helpers";
import { FORMULARIOS, PANTALLAS } from "./pantallas";

// Liquid Glass (SPEC §19): un interruptor en Ajustes › Apariencia cambia toda la app entre la
// apariencia clásica y la de vidrio, al instante y sin mezclar. Estas pruebas recorren cada
// pantalla con el vidrio prendido, en claro y en oscuro, en el iPhone chico (WebKit).
test.use(IPHONE_375);

const conVidrio = (page: Page) =>
  page.addInitScript(() => {
    localStorage.setItem("critical.ui", "glass");
  });

/** Cómo está la barra de pestañas: flotante (vidrio) o pegada abajo (clásica). */
const barra = (page: Page) =>
  page.evaluate(() => {
    const el = document.querySelector(".tabs");
    if (!el) throw new Error("no hay barra de pestañas");
    const css = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return {
      despegada: Math.round(window.innerHeight - r.bottom),
      izquierda: Math.round(r.left),
      radio: Number.parseFloat(css.borderTopLeftRadius),
      fondo: css.backgroundColor,
    };
  });

/** Lo que delataría una pantalla a medio pasar: piezas con la forma clásica bajo el vidrio. */
const mezcla = async (page: Page): Promise<string[]> => [
  ...(await page.evaluate(() =>
    document.documentElement.dataset.ui === "glass" ? [] : ["sin data-ui=glass"],
  )),
  ...(await hojasClasicas(page)),
  ...(await tarjetasClasicas(page)),
  ...(await botonesClasicos(page)),
];

/** Hojas: flotan a 8 px de los bordes y tienen las cuatro esquinas redondas. */
const hojasClasicas = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const malos: string[] = [];
    for (const el of document.querySelectorAll(".sheet")) {
      const r = el.getBoundingClientRect();
      const css = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || css.visibility === "hidden") continue;
      const arriba = Number.parseFloat(css.borderTopLeftRadius);
      const abajo = Number.parseFloat(css.borderBottomLeftRadius);
      if (arriba < 32) malos.push(`hoja con radio ${arriba}`);
      if (Math.round(window.innerWidth - r.right) < 8) malos.push("hoja pegada al borde");
      if (abajo < 32) malos.push(`hoja con esquinas de abajo rectas (${abajo})`);
    }
    return malos;
  });

/** Tarjetas, grupos de Ajustes y silos: radio de vidrio (los calendarios tienen el suyo). */
const tarjetasClasicas = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll(".card:not(.prefs), .settings-group, .silo")]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        const oculta = getComputedStyle(el).visibility === "hidden";
        // Los «¿Cómo te fue?» son filas de una sola tarjeta: solo la primera tiene el radio arriba.
        const fila = el.matches(".swipeable + .swipeable");
        return r.width > 0 && r.height > 0 && !oculta && !el.closest(".calendars") && !fila;
      })
      .map((el) => ({ el, radio: Number.parseFloat(getComputedStyle(el).borderTopLeftRadius) }))
      .filter(({ radio }) => radio < 20)
      .map(({ el, radio }) => `${el.className} con radio ${radio}`),
  );

/** Botones: cápsulas, no rectángulos de esquinas chicas. */
const botonesClasicos = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll(".btn")]
      .map((el) => ({
        el,
        r: el.getBoundingClientRect(),
        radio: Number.parseFloat(getComputedStyle(el).borderTopLeftRadius),
      }))
      .filter(({ r }) => r.width > 0 && r.height > 0)
      .filter(({ el }) => getComputedStyle(el).visibility !== "hidden")
      .filter(({ r, radio }) => radio < Math.min(r.height / 2, 20) - 1)
      .map(({ el, radio }) => `botón «${el.textContent.trim()}» con radio ${radio}`),
  );

/** Where an element is on screen; it has to be there. */
async function caja(l: Locator) {
  const b = await l.boundingBox();
  if (!b) throw new Error("no está en pantalla");
  return b;
}

const desborde = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const d = document.documentElement;
    return d.scrollWidth > d.clientWidth ? `${d.scrollWidth} > ${d.clientWidth}` : "";
  });

/** Botones de la pantalla más chicos que 44 de alto para tocar (SPEC §14). */
const chicos = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll(".tabs button, .fab, .header .icon-btn")]
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && r.height > 0 && r.height < 44 && r.width < 44)
      .map(({ el, r }) => `${el.getAttribute("aria-label") ?? el.textContent} ${r.height}`),
  );

test.describe("Liquid Glass", () => {
  test.beforeEach(({ browserName }, testInfo) => {
    test.skip(
      browserName !== "webkit" || testInfo.project.name !== "iphone",
      "solo en el proyecto iphone",
    );
  });

  test("el interruptor de Ajustes va y vuelve al instante, y se recuerda", async ({ page }) => {
    await openDemo(page);
    expect((await barra(page)).despegada).toBe(0);
    await openSettingsPage(page, "Apariencia");
    const interruptor = sheet(page).getByRole("switch", { name: "Usar Liquid Glass" });
    await expect(interruptor).not.toBeChecked();
    await interruptor.click();
    await expect(interruptor).toBeChecked();
    await expect(page.locator("html")).toHaveAttribute("data-ui", "glass");
    const flotante = await barra(page);
    expect(flotante.despegada).toBeGreaterThanOrEqual(12);
    expect(flotante.izquierda).toBe(16);
    expect(flotante.radio).toBeGreaterThanOrEqual(30);
    expect(await mezcla(page)).toEqual([]);

    // Al volver a abrir, sigue con vidrio.
    await page.reload();
    await expect(page.getByTestId("week")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-ui", "glass");

    // Y de vuelta a la clásica: nada del vidrio queda.
    await openSettingsPage(page, "Apariencia");
    await sheet(page).getByRole("switch", { name: "Usar Liquid Glass" }).click();
    await expect(page.locator("html")).not.toHaveAttribute("data-ui", "glass");
    const clasica = await barra(page);
    expect(clasica.despegada).toBe(0);
    expect(clasica.radio).toBe(0);
  });

  for (const tema of ["light", "dark"] as const) {
    test.describe(`tema ${tema === "light" ? "claro" : "oscuro"}`, () => {
      test.beforeEach(async ({ page }) => {
        await page.emulateMedia({ colorScheme: tema });
        await conVidrio(page);
        await openDemo(page);
      });

      for (const pantalla of [...PANTALLAS, ...FORMULARIOS]) {
        test(`${pantalla.nombre}: todo de vidrio, sin desborde`, async ({ page }) => {
          await pantalla.abrir(page);
          expect(await desborde(page), "desborde horizontal").toBe("");
          expect(await mezcla(page), "piezas de la apariencia clásica").toEqual([]);
          expect(await chicos(page), "botones de menos de 44").toEqual([]);
        });
      }
    });
  }

  test("la barra de arriba entra entera y Bandeja tiene su engranaje", async ({ page }) => {
    await conVidrio(page);
    await openDemo(page);
    const caja = await page.locator(".week-tools").boundingBox();
    expect(caja).not.toBeNull();
    expect(Math.round((caja?.x ?? 0) + (caja?.width ?? 0))).toBeLessThanOrEqual(
      page.viewportSize()?.width ?? 0,
    );
    await goTab(page, "Bandeja");
    await page.locator(".screen .header").getByRole("button", { name: "Ajustes" }).click();
    await expect(sheet(page)).toBeVisible();
  });

  test("en la Bandeja ningún botón de una fila parte sus palabras en dos líneas", async ({
    page,
  }) => {
    await conVidrio(page);
    // The Demo de pruebas on a Monday, as in medias-37: its Bandeja has «Planificar así».
    await page.clock.install({ time: new Date("2026-11-23T11:00:00Z") });
    await page.goto("/?demo=pruebas");
    await expect(page.getByTestId("week")).toBeVisible({ timeout: 20_000 });
    await goTab(page, "Bandeja");
    await expect(page.getByRole("button", { name: "Planificar así" }).first()).toBeVisible();
    const partidos = await page.evaluate(() =>
      [...document.querySelectorAll(".inbox .card .row > .btn")]
        .filter((el) => {
          const r = document.createRange();
          r.selectNodeContents(el);
          const altos = new Set([...r.getClientRects()].map((c) => Math.round(c.top)));
          return altos.size > 1;
        })
        .map((el) => el.textContent?.trim()),
    );
    expect(partidos).toEqual([]);
  });

  test("la barra mide lo mismo en cada pestaña y el engranaje está en las tres", async ({
    page,
  }) => {
    await conVidrio(page);
    await openDemo(page);
    const enSemana = (await caja(page.locator(".tabs"))).width;
    for (const nombre of ["Silos", "Bandeja"] as const) {
      await goTab(page, nombre);
      expect((await caja(page.locator(".tabs"))).width, nombre).toBe(enSemana);
      const engranaje = page.locator(".screen .header").getByRole("button", { name: "Ajustes" });
      await expect(engranaje).toBeVisible();
    }
    // The round button floats above the bar, never over it.
    await goTab(page, "Semana");
    const bola = await caja(page.locator(".fab"));
    expect(bola.y + bola.height).toBeLessThanOrEqual((await caja(page.locator(".tabs"))).y);
  });

  test("una hoja cualquiera tiene el título en la fila de la ✕, igual que Ajustes", async ({
    page,
  }) => {
    await conVidrio(page);
    await openDemo(page);
    await goTab(page, "Silos");
    await page.getByRole("button", { name: "Nueva actividad" }).click();
    const hoja = sheet(page);
    const titulo = hoja.getByRole("heading", { level: 2 }).first();
    const t = await caja(titulo);
    const c = await caja(hoja.getByRole("button", { name: "Cerrar" }));
    // The ✕ is on the title's first line, and the words stop before it.
    expect(Math.abs(t.y + 22 - (c.y + c.height / 2))).toBeLessThanOrEqual(6);
    const finTexto = await titulo.evaluate((el) => {
      const pad = Number.parseFloat(getComputedStyle(el).paddingRight);
      return el.getBoundingClientRect().right - pad;
    });
    expect(finTexto).toBeLessThanOrEqual(c.x + 1);
  });

  test("en modo edición el lápiz es un círculo, la barra entra y el aviso es corto", async ({
    page,
  }) => {
    await conVidrio(page);
    await openDemo(page);
    const lapiz = page.getByRole("button", { name: "Modo edición" });
    await lapiz.click();
    await expect(lapiz).toHaveAttribute("aria-pressed", "true");
    // Its blue is a 34 px disc drawn in the middle of the 44 px button, so it is round.
    expect(await lapiz.evaluate((el) => getComputedStyle(el).backgroundSize)).toBe("34px 34px");
    const caja = await page.locator(".week-tools").boundingBox();
    expect(Math.round((caja?.x ?? 0) + (caja?.width ?? 0))).toBeLessThanOrEqual(
      page.viewportSize()?.width ?? 0,
    );
    await expect(page.locator(".edit-hint-short")).toBeVisible();
    const largo = await page.locator(".edit-hint-long").boundingBox();
    expect(largo?.width ?? 0).toBeLessThanOrEqual(1);
  });

  test("Ajustes se cierra con la ✕ apenas se abre, todas las veces", async ({ page }) => {
    await conVidrio(page);
    await openDemo(page);
    const engranaje = page.getByRole("button", { name: "Ajustes" }).first();
    for (let vez = 0; vez < 3; vez++) {
      await engranaje.click();
      const cerrar = sheet(page).getByRole("button", { name: "Cerrar" });
      const caja = await cerrar.boundingBox();
      expect(caja).not.toBeNull();
      const x = (caja?.x ?? 0) + (caja?.width ?? 0) / 2;
      const y = (caja?.y ?? 0) + (caja?.height ?? 0) / 2;
      // Its middle, and 4 px past the left of its box, are the ✕'s and not the title's.
      for (const [px, py] of [
        [x, y],
        [(caja?.x ?? 0) - 4, y],
      ] as const) {
        const tocado = await page.evaluate(
          ([a, b]) => document.elementFromPoint(a, b)?.closest(".sheet-close") != null,
          [px, py] as const,
        );
        expect(tocado, `toque en ${Math.round(px)},${Math.round(py)}`).toBe(true);
      }
      // Right away, with no wait after opening.
      await page.mouse.click(x, y);
      await expect(sheet(page)).toBeHidden();
    }
  });

  test("en Ajustes el título queda en la fila de la ✕ y el buscador flota al bajar", async ({
    page,
  }) => {
    await conVidrio(page);
    await openDemo(page);
    await page.getByRole("button", { name: "Ajustes" }).first().click();
    const hoja = sheet(page);
    const titulo = hoja.getByRole("heading", { name: "Ajustes", level: 2 });
    const cerrar = hoja.getByRole("button", { name: "Cerrar" });
    const buscador = hoja.getByRole("search");
    const centro = async (l: typeof titulo) => {
      const b = await l.boundingBox();
      return (b?.y ?? 0) + (b?.height ?? 0) / 2;
    };
    expect(Math.abs((await centro(titulo)) - (await centro(cerrar)))).toBeLessThanOrEqual(4);
    await hoja.evaluate((el) => {
      el.scrollTo(0, 400);
    });
    await expect(titulo).toBeInViewport();
    expect(Math.abs((await centro(titulo)) - (await centro(cerrar)))).toBeLessThanOrEqual(4);
    const t = await titulo.boundingBox();
    const b = await buscador.boundingBox();
    expect(b?.y ?? 0).toBeGreaterThanOrEqual((t?.y ?? 0) + (t?.height ?? 0) - 1);
    await expect(buscador).toBeInViewport();
  });

  test("con más contraste, el vidrio se vuelve opaco", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light", contrast: "more" });
    await conVidrio(page);
    await openDemo(page);
    const b = await barra(page);
    expect(b.fondo).toMatch(/^rgb\(/);
    expect(b.despegada).toBeGreaterThanOrEqual(12);
  });
});
