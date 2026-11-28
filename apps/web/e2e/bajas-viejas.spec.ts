import { expect, test } from "@playwright/test";
import { goTab, IPHONE_375, MONDAY, sheet } from "./helpers";

test.use(IPHONE_375);

test("al abrir una hoja el foco cae en la hoja, que el lector nombra por su título", async ({
  page,
}) => {
  await page.clock.install({ time: MONDAY });
  await page.goto("/?demo=pruebas");
  await expect(page.getByTestId("week")).toBeVisible({ timeout: 20_000 });
  await goTab(page, "Silos");
  await page.getByRole("button", { name: /^Parcial Física I/ }).click();
  const hoja = sheet(page);
  await expect(hoja).toHaveAccessibleName("Parcial Física I");
  await expect(hoja).toBeFocused();
});

test("el service worker se registra al cargar la página", async ({ page }) => {
  await page.goto("/?demo=pruebas");
  await expect(page.getByTestId("week")).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const registro = await navigator.serviceWorker.getRegistration();
        return registro?.scope ?? null;
      }),
    )
    .toMatch(/\/$/);
});
