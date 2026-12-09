import { expect, test } from "@playwright/test";
import { goTab, IPHONE_375 } from "./helpers";

test.use(IPHONE_375);
test.describe.configure({ timeout: 120_000 });

// La Demo de pruebas recién cargada, con el reloj en un día de la semana en que los estudios y los
// traslados (que la app calcula después de abrir) dejan poco lugar: el Gym entra al menos una vez.
for (const [dia, hora] of [
  ["2026-12-08", "21:22"],
  ["2026-12-08", "16:00"],
  ["2026-12-09", "12:00"],
  ["2026-12-11", "21:00"],
]) {
  test(`Gym: ${dia} ${hora} entra al menos una vez en la Semana`, async ({ page }) => {
    await page.clock.install({ time: new Date(`${dia}T${hora}:00-03:00`) });
    await page.goto("/");
    await page.getByRole("button", { name: "Demo de pruebas" }).click();
    await expect(page.getByTestId("week")).toBeVisible({ timeout: 20_000 });
    await expect(
      page
        .getByTestId("week")
        .getByRole("button", { name: /^Gym, / })
        .first(),
    ).toBeVisible({
      timeout: 20_000,
    });
    await goTab(page, "Bandeja");
    // Con 3 de 3 no hay tarjeta; si la hay, no dice 0.
    await expect(page.getByText("Gym: esta semana entra 0 de 3")).toHaveCount(0);
  });
}
