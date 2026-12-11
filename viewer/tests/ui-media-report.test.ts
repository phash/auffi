import { describe, it, expect, vi, afterEach } from "vitest";
import { MockPC, flush, startUiSession } from "./helpers/ui-session.js";

const firstFrame = (): void => {
  (document.getElementById("remote-video") as HTMLVideoElement).dispatchEvent(new Event("playing"));
};

function directPairStats(): Map<string, unknown> {
  return new Map<string, unknown>([
    ["pair", { type: "candidate-pair", state: "succeeded", nominated: true, localCandidateId: "l", remoteCandidateId: "r" }],
    ["l", { type: "local-candidate", candidateType: "host" }],
    ["r", { type: "remote-candidate", candidateType: "srflx" }],
  ]);
}

describe("viewer media-report", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("reports a media timeout before closing signaling", async () => {
    vi.useFakeTimers();
    const session = await startUiSession();
    await session.confirm(undefined, { mediaReport: true });
    const { CONNECT_MEDIA_TIMEOUT_MS } = await import("../src/ui.js");
    vi.advanceTimersByTime(CONNECT_MEDIA_TIMEOUT_MS + 1);
    expect(session.ws.sentAtClose).not.toBeNull();
    expect(session.ws.sentBeforeCloseOfType("media-report")).toEqual([
      { type: "media-report", result: "failed", reason: "timeout" },
    ]);
  });

  it("reports Abbrechen as cancelled", async () => {
    const session = await startUiSession();
    await session.confirm(undefined, { mediaReport: true });
    (document.getElementById("cancel-connect") as HTMLButtonElement).click();
    expect(session.ws.sentBeforeCloseOfType("media-report")).toEqual([
      { type: "media-report", result: "failed", reason: "cancelled" },
    ]);
  });

  it("reports ICE failing before the first frame", async () => {
    const session = await startUiSession();
    const pc = await session.confirm(undefined, { mediaReport: true });
    session.track(pc);
    pc.fireIceState("failed");
    expect(session.ws.sentBeforeCloseOfType("media-report")).toEqual([
      { type: "media-report", result: "failed", reason: "ice-failed" },
    ]);
  });

  it("reports the ICE grace running out before the first frame", async () => {
    vi.useFakeTimers();
    const session = await startUiSession();
    const pc = await session.confirm(undefined, { mediaReport: true });
    session.track(pc);
    pc.fireIceState("disconnected");
    vi.advanceTimersByTime(10_001);
    expect(session.ws.sentBeforeCloseOfType("media-report")).toEqual([
      { type: "media-report", result: "failed", reason: "ice-disconnected" },
    ]);
  });

  it("reports the first frame with the connection type", async () => {
    const session = await startUiSession();
    MockPC.stats = directPairStats();
    const pc = await session.confirm(undefined, { mediaReport: true });
    pc.fireIceState("connected");
    await flush();
    session.track(pc);
    firstFrame();
    expect(session.ws.sentOfType("media-report")).toEqual([
      { type: "media-report", result: "connected", connectionType: "p2p" },
    ]);
  });

  it("sends nothing when the backend did not offer it", async () => {
    vi.useFakeTimers();
    const session = await startUiSession();
    await session.confirm();
    const { CONNECT_MEDIA_TIMEOUT_MS } = await import("../src/ui.js");
    vi.advanceTimersByTime(CONNECT_MEDIA_TIMEOUT_MS + 1);
    expect(session.ws.sentOfType("media-report")).toEqual([]);
  });

  it("sends nothing on the unattended path", async () => {
    const session = await startUiSession();
    session.ws.fakeMessage({ type: "needs-password" });
    const pc = await session.confirm("tok");
    session.track(pc);
    pc.fireIceState("failed");
    expect(session.ws.sentOfType("media-report")).toEqual([]);
  });

  it("flushes a connected report as unknown when the session ends inside the type wait", async () => {
    vi.useFakeTimers();
    const session = await startUiSession();
    const pc = await session.confirm(undefined, { mediaReport: true });
    session.track(pc);
    firstFrame();
    vi.advanceTimersByTime(1_000);
    (document.getElementById("disconnect") as HTMLButtonElement).click();
    expect(session.ws.sentBeforeCloseOfType("media-report")).toEqual([
      { type: "media-report", result: "connected", connectionType: "unknown" },
    ]);
  });
});
