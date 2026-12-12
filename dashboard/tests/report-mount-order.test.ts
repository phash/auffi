import { afterEach, describe, expect, it, vi } from "vitest";

// In the built dashboard Vite hoists the module bundle into <head>, ahead of the
// deferred report-dialog.js, so main.ts runs before window.AuffiReport exists.
describe("mountReport before report-dialog.js has run", () => {
  afterEach(() => {
    delete (window as { AuffiReport?: unknown }).AuffiReport;
    delete (document as { readyState?: unknown }).readyState;
  });

  it("mounts the FAB on DOMContentLoaded and keeps a contact set in between", async () => {
    vi.resetModules();
    Object.defineProperty(document, "readyState", { value: "interactive", configurable: true });
    const { mountReport, setReportContact } = await import("../src/report.js");

    mountReport();
    setReportContact("helfer@example.com");

    const configure = vi.fn();
    const mountFab = vi.fn();
    window.AuffiReport = { configure, mountFab, open: () => undefined };
    document.dispatchEvent(new Event("DOMContentLoaded"));

    expect(mountFab).toHaveBeenCalledTimes(1);
    expect(configure).toHaveBeenLastCalledWith({ component: "dashboard", contactEmail: "helfer@example.com" });
  });
});
