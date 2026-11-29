import { describe, it, expect, vi, afterEach } from "vitest";
import { startUiSession, flush } from "./helpers/ui-session.js";
import { reportLog, lastError, setLastError } from "../src/report-log.js";

describe("Problem melden next to connect errors", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setLastError(undefined);
  });

  it("shows the link after a join error and opens the dialog as crash with the friendly text", async () => {
    const open = vi.fn();
    window.AuffiReport = { configure: vi.fn(), mountFab: vi.fn(), open };
    const session = await startUiSession();
    const btn = document.getElementById("report-error") as HTMLButtonElement;
    expect(btn.hidden).toBe(true);

    session.ws.fakeMessage({ type: "error", code: "invalid-code", message: "no such session" });
    await flush();

    expect(btn.hidden).toBe(false);
    btn.click();
    expect(open).toHaveBeenCalledWith({
      kind: "crash",
      lastError: "Dieser Code ist nicht (mehr) gültig. Bitte beim Helfer nach einem aktuellen Code fragen.",
    });
    expect(lastError()).toContain("nicht (mehr) gültig");
  });

  it("logs connect states without the session code", async () => {
    const session = await startUiSession("987-654-321");
    await session.confirm();
    const text = reportLog.lines().join("\n");
    expect(text).toContain("connect started");
    expect(text).toContain("sharer confirmed");
    expect(text).not.toContain("987-654-321");
    expect(text).not.toContain("987654321");
  });
});
