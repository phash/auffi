import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createMediaReporter, CONNECTION_TYPE_WAIT_MS } from "../src/media-report.js";
import type { MediaReport } from "../src/protocol.js";

describe("createMediaReporter", () => {
  let sent: MediaReport[];
  const send = (r: MediaReport): void => {
    sent.push(r);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits 3 s for the connection type", () => {
    expect(CONNECTION_TYPE_WAIT_MS).toBe(3_000);
  });

  it("sends nothing until enabled", () => {
    const r = createMediaReporter(send);
    r.connectionType("p2p");
    r.firstFrame();
    r.failed("timeout");
    r.flush();
    vi.advanceTimersByTime(10_000);
    expect(sent).toEqual([]);
  });

  it("reports connected at once when the type is already known", () => {
    const r = createMediaReporter(send);
    r.enable();
    r.connectionType("p2p");
    r.firstFrame();
    expect(sent).toEqual([{ type: "media-report", result: "connected", connectionType: "p2p" }]);
  });

  it("reports connected when the type arrives after the first frame", () => {
    const r = createMediaReporter(send);
    r.enable();
    r.firstFrame();
    vi.advanceTimersByTime(1_000);
    expect(sent).toEqual([]);
    r.connectionType("relay");
    expect(sent).toEqual([{ type: "media-report", result: "connected", connectionType: "relay" }]);
    vi.advanceTimersByTime(5_000);
    expect(sent).toHaveLength(1);
  });

  it("falls back to unknown after the wait", () => {
    const r = createMediaReporter(send);
    r.enable();
    r.firstFrame();
    vi.advanceTimersByTime(CONNECTION_TYPE_WAIT_MS);
    expect(sent).toEqual([{ type: "media-report", result: "connected", connectionType: "unknown" }]);
  });

  it("flushes a pending connected report as unknown", () => {
    const r = createMediaReporter(send);
    r.enable();
    r.firstFrame();
    vi.advanceTimersByTime(1_000);
    r.flush();
    expect(sent).toEqual([{ type: "media-report", result: "connected", connectionType: "unknown" }]);
    vi.advanceTimersByTime(5_000);
    expect(sent).toHaveLength(1);
  });

  it("flush sends nothing when nothing is pending", () => {
    const r = createMediaReporter(send);
    r.enable();
    r.flush();
    expect(sent).toEqual([]);
  });

  it("reports one failure only", () => {
    const r = createMediaReporter(send);
    r.enable();
    r.failed("timeout");
    r.failed("error");
    expect(sent).toEqual([{ type: "media-report", result: "failed", reason: "timeout" }]);
  });

  it("ignores a failure after the first frame", () => {
    const r = createMediaReporter(send);
    r.enable();
    r.connectionType("p2p");
    r.firstFrame();
    r.failed("ice-failed");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ result: "connected" });
  });

  it("ignores a failure while the connected report waits for its type", () => {
    const r = createMediaReporter(send);
    r.enable();
    r.firstFrame();
    r.failed("ice-disconnected");
    r.flush();
    expect(sent).toEqual([{ type: "media-report", result: "connected", connectionType: "unknown" }]);
  });

  it("swallows a throwing send", () => {
    const r = createMediaReporter(() => {
      throw new Error("socket closed");
    });
    r.enable();
    expect(() => r.failed("cancelled")).not.toThrow();
  });
});
