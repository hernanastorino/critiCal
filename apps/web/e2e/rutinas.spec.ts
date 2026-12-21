import { expect, type Page, test } from "@playwright/test";
import { goTab, IPHONE_375, MONDAY, openDemo, openNewRoutine, sheet } from "./helpers";

test.use(IPHONE_375);

/** Bloques de la rutina en la semana que se ve: [día, desde, hasta] en minutos. */
async function bloques(page: Page, nombre: string): Promise<[string, number, number][]> {
  const labels = await page
    .getByTestId("week")
    .locator(".pill.planned")
    .evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
  const out: [string, number, number][] = [];
  for (const l of labels) {
    const m = l.match(/^(.+?), (\p{L}+) (\d{2}):(\d{2}) a (\d{2}):(\d{2})/u);
    if (!m || m[1] !== nombre) continue;
    out.push([m[2] as string, Number(m[3]) * 60 + Number(m[4]), Number(m[5]) * 60 + Number(m[6])]);
  }
  return out;
}

/** Pulsa `tecla` `veces` veces en el control que empieza con `nombre` («Inicio, lunes»). */
async function pulsar(page: Page, nombre: string, tecla: string, veces: number) {
  // Las teclas se mandan juntas dentro de la página: el control cuenta cada una.
  await sheet(page)
    .locator(`button[aria-label^="${nombre}"]`)
    .evaluate(
      (el, [k, n]) => {
        for (let i = 0; i < Number(n); i++)
          el.dispatchEvent(new KeyboardEvent("keydown", { key: String(k), bubbles: true }));
      },
      [tecla, veces] as const,
    );
}

// «Horario en que puede ir la rutina»: sin la cadena, cada día con su horario; los días
// apagados, sin rutina.
test("rutina con horario distinto por día: la Semana respeta cada franja", async ({ page }) => {
  await openDemo(page, MONDAY);
  await openNewRoutine(page);
  const hoja = sheet(page);
  await hoja.getByLabel("Rutina", { exact: true }).fill("Natación");
  await hoja.getByRole("button", { name: "Mismo horario todos los días" }).click();

  const franja = async (dia: string, desde: number, hasta: number) => {
    await pulsar(page, `Inicio, ${dia}`, "ArrowDown", desde * 2);
    await pulsar(page, `Fin, ${dia}`, "ArrowUp", (24 - hasta) * 2);
  };
  await franja("lunes", 18, 20);
  await franja("miércoles", 20, 22);
  await franja("viernes", 15, 17);
  for (const dia of ["martes", "jueves", "sábado", "domingo"]) {
    await hoja.getByRole("button", { name: `${dia}: va` }).click();
  }
  await hoja.getByRole("button", { name: "Agregar rutina" }).click();
  await expect(
    hoja.getByRole("button", { name: /^Natación, 3 por semana de 60 min/ }),
  ).toBeVisible();

  await hoja.getByRole("button", { name: "Cerrar", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await goTab(page, "Semana");

  await expect.poll(async () => (await bloques(page, "Natación")).length).toBeGreaterThan(0);
  const franjas: Record<string, [number, number]> = {
    lun: [18 * 60, 20 * 60],
    mié: [20 * 60, 22 * 60],
    vie: [15 * 60, 17 * 60],
  };
  const todos = await bloques(page, "Natación");
  for (const [dia, desde, hasta] of todos) {
    const f = franjas[dia];
    expect(f, `Natación no debería ir el ${dia}`).toBeDefined();
    expect(desde, `${dia} empieza antes de su franja`).toBeGreaterThanOrEqual(f?.[0] ?? 0);
    expect(hasta, `${dia} termina después de su franja`).toBeLessThanOrEqual(f?.[1] ?? 0);
  }
});

test("arrastrar la esquina de inicio mueve todos los días prendidos, de a 30 minutos", async ({
  page,
}) => {
  await openDemo(page, MONDAY);
  await openNewRoutine(page);
  const hoja = sheet(page);
  await hoja.getByRole("button", { name: "domingo: va" }).click();
  const inicio = hoja.getByRole("button", { name: /^Inicio, lunes/ });
  await inicio.scrollIntoViewIfNeeded();
  const box = await inicio.boundingBox();
  if (!box) throw new Error("sin esquina de inicio");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  // 14 px por hora: 42 px son tres horas.
  await page.mouse.move(x, y + 21, { steps: 3 });
  await page.mouse.move(x, y + 42, { steps: 3 });
  await expect(hoja.getByRole("button", { name: /^Mover martes/ })).toContainText("3:00");
  await page.mouse.up();
  await expect(hoja.getByRole("button", { name: "Inicio, martes: 3:00" })).toBeVisible();
  await expect(hoja.getByRole("button", { name: /^Inicio, domingo/ })).toHaveCount(0);
});
