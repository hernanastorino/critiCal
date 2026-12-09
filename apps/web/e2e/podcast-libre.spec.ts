import { expect, test } from "@playwright/test";
import { IPHONE_375 } from "./helpers";

test.use(IPHONE_375);

// Baja de la 53.ª vuelta: el evento libre de 30 min («Escuchar podcast», mié 18:00) no se
// podía tocar: el vecino de abajo se quedaba con el toque.

test("un evento libre de 30 min se abre al tocar su centro", async ({ page }) => {
  // Miércoles 9/12/2026, 15:20 en Montevideo.
  await page.clock.install({ time: new Date("2026-12-09T18:20:00Z") });
  await page.goto("/?demo=pruebas");
  await expect(page.getByTestId("week")).toBeVisible({ timeout: 20_000 });
  const podcast = page.getByRole("button", { name: /^Escuchar podcast/ });
  await expect(podcast).toHaveCount(1);
  await podcast.scrollIntoViewIfNeeded();
  const box = await podcast.boundingBox();
  if (!box) throw new Error("sin caja");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator(".week .pill.selected")).toHaveAttribute(
    "aria-label",
    /^Escuchar podcast/,
  );
});
