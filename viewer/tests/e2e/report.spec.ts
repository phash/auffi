/**
 * E2E: the shared "Problem melden" dialog inside the viewer app. Needs the
 * backend with an EMPTY REPORT_KEY (reporting off: preview works, send answers
 * 503 report-disabled) plus the viewer dev server. The dev server has no /api
 * proxy, so the dialog's same-origin calls are forwarded to the backend here.
 */
import { test, expect, type Page } from "@playwright/test";

const BACKEND_HTTP = process.env.BACKEND_HTTP_URL ?? "http://127.0.0.1:8080";

async function forwardReportApi(page: Page): Promise<void> {
  await page.route("**/api/report/**", async (route) => {
    const url = new URL(route.request().url());
    await route.fulfill({ response: await route.fetch({ url: `${BACKEND_HTTP}${url.pathname}` }) });
  });
}

test.beforeEach(async ({ page }) => {
  await forwardReportApi(page);
});

test("FAB -> preview with context -> send answers 503 and offers the save-file path", async ({ page }) => {
  await page.goto("/");
  await page.locator(".auffi-report-fab").click();

  const dialog = page.locator(".auffi-report-dialog");
  await expect(dialog).toBeVisible();
  await dialog.locator("#auffi-report-title-input").fill("Bild bleibt schwarz");
  await dialog.locator("#auffi-report-text").fill("Nach dem Verbinden sehe ich nichts.");

  const previewResponse = page.waitForResponse((r) => r.url().endsWith("/api/report/preview"));
  await dialog.getByRole("button", { name: "Vorschau ansehen" }).click();
  expect((await previewResponse).status()).toBe(200);

  const preview = dialog.locator(".auffi-report-pre");
  await expect(preview).toContainText("---- Kontext (automatisch) ----");
  await expect(preview).toContainText("Komponente: viewer");
  await expect(preview).toContainText("Seite: /");

  const sendResponse = page.waitForResponse((r) => r.url().endsWith("/api/report/send"));
  await dialog.getByRole("button", { name: "Senden" }).click();
  const send = await sendResponse;
  expect(send.status()).toBe(503);
  expect(await send.json()).toMatchObject({ error: "report-disabled" });

  await expect(dialog).toContainText("Senden fehlgeschlagen");
  await expect(dialog.getByRole("button", { name: /speichern/i })).toBeVisible();
});

test("the FAB steps aside while a remote screen is shown", async ({ page }) => {
  await page.goto("/");
  const fab = page.locator(".auffi-report-fab");
  await expect(fab).toBeVisible();
  // ui.ts sets body.streaming while the remote video is up.
  await page.evaluate(() => document.body.classList.add("streaming"));
  await expect(fab).toBeHidden();
  await page.evaluate(() => document.body.classList.remove("streaming"));
  await expect(fab).toBeVisible();
});

test("the footer trigger opens the dialog", async ({ page }) => {
  await page.goto("/");
  await page.locator("#site-footer [data-auffi-report]").click();
  await expect(page.locator(".auffi-report-dialog")).toBeVisible();
});

test("a failed connect offers the error link; the report carries error and log", async ({ page }) => {
  await page.goto("/");
  await page.locator("#code").fill("000-000-002");
  await page.locator("#connect").click();
  await expect(page.locator("#status")).toHaveClass("err");

  await page.locator("#report-error").click();
  const dialog = page.locator(".auffi-report-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('input[type="radio"]:checked')).toHaveValue("crash");
  await dialog.locator("#auffi-report-title-input").fill("Code wird nicht angenommen");
  await dialog.getByRole("button", { name: "Vorschau ansehen" }).click();

  const preview = dialog.locator(".auffi-report-pre");
  await expect(preview).toContainText("Fehler: Dieser Code ist nicht (mehr) gültig");
  await expect(preview).toContainText("Protokoll (bereinigt");
  await expect(preview).not.toContainText("000-000-002");
});

for (const width of [760, 820, 900, 960]) {
  test(`footer stays inside its band at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    const m = await page.evaluate(() => {
      const footer = document.getElementById("site-footer")!;
      return {
        overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        height: footer.getBoundingClientRect().height,
        band: parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--footer-height")),
        scroll: footer.scrollWidth - footer.clientWidth,
      };
    });
    expect(m.overflowX).toBeLessThanOrEqual(0);
    expect(m.scroll).toBeLessThanOrEqual(0);
    expect(m.height).toBeLessThanOrEqual(m.band + 1);
  });
}
