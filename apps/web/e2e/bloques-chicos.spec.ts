import { expect, type Page, test } from "@playwright/test";
import { IPHONE_375, MONDAY, pasaElDobleToque } from "./helpers";

test.use(IPHONE_375);

// Baja de la 52.ª vuelta: en la Semana a 375×812 los bloques de 30 min quedaban tapados por
// el área táctil del vecino y el toque caía en el otro.

async function demoDePruebas(page: Page) {
  await page.clock.install({ time: MONDAY });
  await page.goto("/?demo=pruebas");
  await expect(page.getByTestId("week")).toBeVisible({ timeout: 20_000 });
}

test("cada bloque de la Semana se abre al tocarlo, por chico que sea", async ({ page }) => {
  test.slow();
  await demoDePruebas(page);
  const pills = page.locator(".week .pill.planned");
  const total = await pills.count();
  expect(total).toBeGreaterThan(0);
  let chicos = 0;
  // El plan se reacomoda con el reloj: se toma el i-ésimo de ese momento y se mira cuál se abre.
  for (let i = 0; i < total; i++) {
    const pill = pills.nth(i);
    const nombre = await pill.getAttribute("aria-label", { timeout: 2_000 }).catch(() => null);
    if (nombre === null) break;
    const box = await pill.boundingBox();
    if (box && box.height < 20) chicos++;
    // El toque se hace en el medio: si lo tapa el vecino, Playwright falla.
    await pill.click({ timeout: 5_000 });
    await expect(page.locator(".week .pill.selected")).toHaveAttribute("aria-label", nombre);
    await page.locator(".scrim").dispatchEvent("click");
    await expect(page.locator(".scrim")).toHaveCount(0);
    // Un toque justo después de cerrar no llega: el cierre asienta en un instante.
    await pasaElDobleToque(page);
  }
  expect(chicos).toBeGreaterThan(0);
});
