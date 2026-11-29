import { describe, it, expect, afterEach, vi } from "vitest";
import { createReportLog, reportLog, setLastError, lastError } from "../src/report-log";

describe("report-log", () => {
  afterEach(() => vi.useRealTimers());

  it("keeps the last 200 lines with ISO timestamps", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T10:00:00.000Z"));
    const log = createReportLog();
    for (let i = 0; i < 250; i++) log.push(`line ${i}`);
    const lines = log.lines();
    expect(lines).toHaveLength(200);
    expect(lines[0]).toBe("2026-11-29T10:00:00.000Z line 50");
    expect(lines[199]).toBe("2026-11-29T10:00:00.000Z line 249");
  });

  it("honours a custom cap and returns a copy", () => {
    const log = createReportLog(2);
    log.push("a");
    log.push("b");
    log.push("c");
    const lines = log.lines();
    expect(lines).toHaveLength(2);
    lines.length = 0;
    expect(log.lines()).toHaveLength(2);
  });

  it("exposes a module singleton and the last shown error", () => {
    reportLog.push("x");
    expect(reportLog.lines().length).toBeGreaterThan(0);
    expect(lastError()).toBeUndefined();
    setLastError("Dieser Code ist nicht gültig.");
    expect(lastError()).toBe("Dieser Code ist nicht gültig.");
    setLastError(undefined);
    expect(lastError()).toBeUndefined();
  });
});
