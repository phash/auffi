/**
 * E2E: the shared "Problem melden" dialog inside the viewer app. Needs the
 * backend with an EMPTY REPORT_KEY (reporting off: preview works, send answers
 * 503 report-disabled) plus the viewer dev server. The dev server has no /api
 * proxy, so the dialog's same-origin calls are forwarded to the backend here.
 */
import { test, expect } from "@playwright/test";

const BACKEND_HTTP = process.env.BACKEND_HTTP_URL ?? "http://127.0.0.1:8080";

test("FAB -> preview with context block -> send shows the save-file path", async ({ page }) => {
  await page.route("**/api/report/**", async (route) => {
    const url = new URL(route.request().url());
    await route.fulfill({ response: await route.fetch({ url: `${BACKEND_HTTP}${url.pathname}` }) });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Problem melden" }).first().click();

  const dialog = page.locator(".auffi-report-dialog");
  await expect(dialog).toBeVisible();
  await dialog.locator("#auffi-report-title-input").fill("Bild bleibt schwarz");
  await dialog.locator("#auffi-report-text").fill("Nach dem Verbinden sehe ich nichts.");
  await dialog.getByRole("button", { name: "Vorschau ansehen" }).click();

  const preview = dialog.locator(".auffi-report-pre");
  await expect(preview).toContainText("---- Kontext (automatisch) ----");
  await expect(preview).toContainText("Komponente: viewer");

  await dialog.getByRole("button", { name: "Senden" }).click();
  await expect(dialog.getByRole("button", { name: /speichern/i })).toBeVisible();
  await expect(dialog).toContainText("Senden fehlgeschlagen");
});
