import { expect, type Page, type Route, test } from "@playwright/test";
import { MONDAY, openSettingsPage, sheet } from "./helpers";

// Contra un Supabase simulado (el build «connected»): un rechazo de la base con Ajustes abierto
// deja el aviso por encima de la hoja, y su «Entendido» se puede tocar (SPEC §18.25).

test.use({ serviceWorkers: "block" });

const API = "http://localhost:54321";
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "*",
};
const FAR_FUTURE = 4_102_444_800;

async function signedIn(page: Page): Promise<void> {
  await page.addInitScript((expiresAt) => {
    localStorage.setItem(
      "sb-localhost-auth-token",
      JSON.stringify({
        access_token: "e2e-token",
        token_type: "bearer",
        expires_in: 3600,
        expires_at: expiresAt,
        refresh_token: "e2e-refresh",
        user: {
          id: "00000000-0000-4000-8000-000000000001",
          aud: "authenticated",
          email: "e2e@example.com",
          app_metadata: {},
          user_metadata: {},
          created_at: "2026-01-01T00:00:00Z",
        },
      }),
    );
  }, FAR_FUTURE);
}

test("el aviso de un rechazo queda por encima de Ajustes y se puede tocar", async ({ page }) => {
  await signedIn(page);
  const started = Date.now();
  await page.route(`${API}/**`, async (route: Route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const url = new URL(req.url());
    const table = url.pathname.replace("/rest/v1/", "");
    if (table === "rpc/server_now")
      return route.fulfill({
        status: 200,
        headers: CORS,
        json: new Date(MONDAY.getTime() + (Date.now() - started)).toISOString(),
      });
    if (table === "rpc/my_access")
      return route.fulfill({ status: 200, headers: CORS, json: { invited: true } });
    if (!url.pathname.startsWith("/rest/v1/")) return route.fulfill({ status: 404, headers: CORS });
    if (req.method() === "GET") {
      const asksOne = (await req.headerValue("accept"))?.includes("vnd.pgrst.object");
      if (asksOne)
        return route.fulfill({
          status: 406,
          headers: CORS,
          json: { code: "PGRST116", details: "0 rows", hint: null, message: "0 rows" },
        });
      return route.fulfill({ status: 200, headers: CORS, json: [] });
    }
    // The database refuses the places for good.
    if (table === "places" && req.method() === "POST")
      return route.fulfill({
        status: 400,
        headers: CORS,
        json: { code: "23514", details: null, hint: null, message: "check violation" },
      });
    return route.fulfill({ status: 201, headers: CORS, body: "" });
  });
  await page.route("**/api/**", (route) =>
    route.fulfill({ status: 200, json: { connected: false, error: "not_connected" } }),
  );
  await page.clock.install({ time: MONDAY });
  await page.goto("/");
  await expect(page.getByTestId("week")).toBeVisible();

  await openSettingsPage(page, "Lugares y traslados");
  await sheet(page).getByRole("button", { name: "Agregar lugar" }).click();
  await sheet(page).getByPlaceholder("Facu", { exact: true }).fill("Club");
  await sheet(page).getByRole("button", { name: "Guardar" }).click();

  const understood = page.getByRole("button", { name: "Entendido" });
  await expect(understood).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "volvió a como estaba" })).toBeVisible();
  // Nothing covers it: the point on its centre belongs to it, not to the sheet.
  const onTop = await understood.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  });
  expect(onTop).toBe(true);
  await understood.click();
  await expect(understood).toBeHidden();
});
