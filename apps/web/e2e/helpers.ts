import { expect, type Locator, type Page } from "@playwright/test";

/** Domingo 22/11/2026, 12:00 en Montevideo (UTC-3, sin horario de verano). */
export const SUNDAY = new Date("2026-11-22T15:00:00Z");
/** Lunes 23/11/2026, 08:00 en Montevideo. */
export const MONDAY = new Date("2026-11-23T11:00:00Z");

/** El iPhone chico de las pruebas manuales (375×812), con la zona horaria de la app. */
export const IPHONE_375 = {
  viewport: { width: 375, height: 812 },
  timezoneId: "America/Montevideo",
  locale: "es-UY",
} as const;

/** Abre la demo con el reloj fijo (la hora sigue corriendo desde ahí). */
export async function openDemo(page: Page, at: Date = SUNDAY): Promise<void> {
  await page.clock.install({ time: at });
  await page.goto("/");
  await page.getByRole("button", { name: "Probar con datos de ejemplo" }).click();
  await expect(page.getByTestId("week")).toBeVisible();
}

/**
 * La app descarta un toque que llega justo después de abrir o cerrar una hoja (modal.ts,
 * OPEN_GRACE_MS y CLOSE_GRACE_MS: 400 ms; Inbox.tsx, ANSWER_GUARD_MS: 600 ms): lo toma por el
 * resto de un doble toque. En vez de esperar de verdad, se adelanta el reloj de la página
 * (hace falta `page.clock.install`).
 */
export async function pasaElDobleToque(page: Page): Promise<void> {
  await page.clock.fastForward(700);
}

/**
 * Espera a que terminen las animaciones de CSS en curso (la hoja que entra): lo que se mide
 * después ya no se mueve. Corren con el reloj del documento, no con el de `page.clock`.
 */
export async function esperaQueAsiente(page: Page): Promise<void> {
  await page.evaluate(async () => {
    for (let ronda = 0; ronda < 10; ronda++) {
      const corriendo = document.getAnimations().filter((a) => a.playState === "running");
      if (corriendo.length === 0) return;
      await Promise.allSettled(corriendo.map((a) => a.finished));
    }
  });
}

/** Recarga sin cambiar de reloj: la demo vuelve desde lo guardado en el aparato. */
export async function reload(page: Page): Promise<void> {
  await page.reload();
  await expect(page.getByTestId("week")).toBeVisible();
}

export const tabs = (page: Page): Locator => page.getByRole("navigation", { name: "Secciones" });

export async function goTab(page: Page, name: "Semana" | "Silos" | "Bandeja"): Promise<void> {
  const tab = tabs(page).getByRole("button", { name: new RegExp(`^${name}`) });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-current", "page");
}

/** La hoja de arriba de todo (Ajustes, un formulario, una pregunta). */
export const sheet = (page: Page): Locator => page.getByRole("dialog").last();

export async function openSettings(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Ajustes", exact: true }).click();
  await expect(sheet(page)).toHaveAccessibleName("Ajustes");
}

/** Ajustes → una de sus pantallas (por el comienzo del nombre de su fila). */
export async function openSettingsPage(page: Page, title: string): Promise<void> {
  await openSettings(page);
  await sheet(page)
    .getByRole("button", { name: new RegExp(`^${title}`) })
    .click();
  await expect(sheet(page)).toHaveAccessibleName(title);
}

/** Ajustes → Rutinas → «Crear rutina nueva»: abre el formulario (la lista y el formulario son dos vistas). */
export async function openNewRoutine(page: Page): Promise<void> {
  await openSettingsPage(page, "Rutinas");
  await sheet(page).getByRole("button", { name: "Crear rutina nueva" }).click();
  await expect(sheet(page).getByRole("heading", { name: "Rutina nueva" })).toBeVisible();
}

/** El aviso de abajo (el que ofrece «Deshacer»). */
export const toast = (page: Page): Locator => page.locator(".toasts .snack");

export async function undo(page: Page): Promise<void> {
  await toast(page).getByRole("button", { name: "Deshacer" }).click();
}

/** Lo que dicen los silos, tal como los lee un lector de pantalla. */
export async function siloLabels(page: Page): Promise<string[]> {
  await expect(page.locator(".silo[data-task]").first()).toBeVisible();
  return page
    .locator(".silo[data-task]")
    .evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
}

/**
 * «Hecho» de una entrega con partes: pasa el toque fantasma, elige la primera parte y anota
 * (sin partes pendientes, la tarjeta ya respondió y no hace nada).
 */
export async function anotarHecho(page: Page): Promise<void> {
  const anotar = page.getByRole("button", { name: "Anotar hecho" });
  if (!(await anotar.isVisible())) return;
  await pasaElDobleToque(page);
  await anotar
    .locator("xpath=ancestor::div[contains(@class,'card')][1]")
    .locator(".chip")
    .first()
    .click();
  await anotar.click();
  // Lo que sube a su lugar (el «Deshacer» del aviso) no toma el resto de un doble toque.
  await pasaElDobleToque(page);
}
