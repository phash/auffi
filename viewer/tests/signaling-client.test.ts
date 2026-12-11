import { describe, it, expect, vi } from "vitest";
import { SignalingClient } from "../src/signaling-client.js";
import type { MediaReport, PwAttempt, ViewerJoin } from "../src/protocol.js";

class MockWS {
  static OPEN = 1;
  readyState = 0;
  onopen: any = null;
  onmessage: any = null;
  onclose: any = null;
  sent: string[] = [];
  send(data: string) { this.sent.push(data); }
  close() { this.readyState = 3; this.onclose?.({}); }
  fakeOpen() { this.readyState = MockWS.OPEN; this.onopen?.({}); }
  fakeMessage(data: any) { this.onmessage?.({ data: JSON.stringify(data) }); }
}

describe("SignalingClient", () => {
  it("sends join after connect", async () => {
    const mock = new MockWS();
    const client = new SignalingClient("ws://x", { factory: () => mock as unknown as WebSocket });
    const p = client.join("284-915-073");
    mock.fakeOpen();
    mock.fakeMessage({ type: "peer-confirmed" });
    await p;
    // `satisfies` pins the expected literal to the documented wire type —
    // a drift in either the frame or protocol.ts fails to compile.
    expect(JSON.parse(mock.sent[0])).toEqual({
      type: "join",
      role: "viewer",
      code: "284-915-073",
    } satisfies ViewerJoin);
  });

  it("resolves connect promise on peer-confirmed", async () => {
    const mock = new MockWS();
    const client = new SignalingClient("ws://x", { factory: () => mock as unknown as WebSocket });
    const p = client.join("284-915-073");
    mock.fakeOpen();
    mock.fakeMessage({ type: "peer-confirmed" });
    await expect(p).resolves.toEqual({ turnToken: undefined, mediaReport: false });
  });

  // gh #152: the unattended path's peer-confirmed carries the token the
  // viewer needs for its post-confirm /turn-credentials fetch.
  it("resolves with the turn token peer-confirmed carries", async () => {
    const mock = new MockWS();
    const client = new SignalingClient("ws://x", { factory: () => mock as unknown as WebSocket });
    const p = client.join("284-915-073");
    mock.fakeOpen();
    mock.fakeMessage({ type: "peer-confirmed", turnToken: "tok-152" });
    await expect(p).resolves.toEqual({ turnToken: "tok-152", mediaReport: false });
  });

  it("rejects on invalid-code error", async () => {
    const mock = new MockWS();
    const client = new SignalingClient("ws://x", { factory: () => mock as unknown as WebSocket });
    const p = client.join("000-000-000");
    mock.fakeOpen();
    mock.fakeMessage({ type: "error", code: "invalid-code", message: "no such session" });
    await expect(p).rejects.toThrow(/invalid-code/);
  });

  it("emits relay events to listeners", async () => {
    const mock = new MockWS();
    const client = new SignalingClient("ws://x", { factory: () => mock as unknown as WebSocket });
    const fn = vi.fn();
    client.onRelay(fn);
    const p = client.join("284-915-073");
    mock.fakeOpen();
    mock.fakeMessage({ type: "peer-confirmed" });
    await p;
    mock.fakeMessage({ type: "relay", payload: { hi: 1 } });
    expect(fn).toHaveBeenCalledWith({ hi: 1 });
  });

  it("no double-disconnect after peer-confirmed then close", async () => {
    const mock = new MockWS();
    const client = new SignalingClient("ws://x", { factory: () => mock as unknown as WebSocket });
    const disconnectFn = vi.fn();
    client.onDisconnect(disconnectFn);
    const p = client.join("284-915-073");
    mock.fakeOpen();
    mock.fakeMessage({ type: "peer-confirmed" });
    await p;
    // Simulate server closing connection after promise already resolved
    mock.onclose?.({});
    expect(disconnectFn).not.toHaveBeenCalled();
  });

  // The backend emits `peer-rejected: sharer-gone` (and closes the viewer WS)
  // when the sharer's socket drops — also for confirmed sessions, whose
  // join promise is long settled. That frame is the only signal the viewer
  // gets that the session is already deleted server-side; swallowing it
  // leaves the helper in "Verbunden — empfange Stream…" until the media
  // backstop misdiagnoses a firewall problem.
  it("peer-rejected after peer-confirmed reaches onDisconnect exactly once", async () => {
    const mock = new MockWS();
    const client = new SignalingClient("ws://x", { factory: () => mock as unknown as WebSocket });
    const disconnectFn = vi.fn();
    client.onDisconnect(disconnectFn);
    const p = client.join("284-915-073");
    mock.fakeOpen();
    mock.fakeMessage({ type: "peer-confirmed" });
    await p;
    mock.fakeMessage({ type: "peer-rejected", reason: "sharer-gone" });
    // The backend closes the socket right after the frame — the close must
    // not produce a second disconnect (the bare-close case stays silent).
    mock.onclose?.({});
    expect(disconnectFn).toHaveBeenCalledTimes(1);
    expect(disconnectFn).toHaveBeenCalledWith("peer-rejected: sharer-gone");
  });

  it("error frame after peer-confirmed reaches onDisconnect with code and message", async () => {
    const mock = new MockWS();
    const client = new SignalingClient("ws://x", { factory: () => mock as unknown as WebSocket });
    const disconnectFn = vi.fn();
    client.onDisconnect(disconnectFn);
    const p = client.join("284-915-073");
    mock.fakeOpen();
    mock.fakeMessage({ type: "peer-confirmed" });
    await p;
    mock.fakeMessage({ type: "error", code: "bad-message", message: "unexpected frame" });
    expect(disconnectFn).toHaveBeenCalledTimes(1);
    expect(disconnectFn).toHaveBeenCalledWith("bad-message: unexpected frame");
  });

  it("user-initiated close does not fire rejection listeners", async () => {
    const mock = new MockWS();
    const client = new SignalingClient("ws://x", { factory: () => mock as unknown as WebSocket });
    const disconnectFn = vi.fn();
    client.onDisconnect(disconnectFn);
    const p = client.join("284-915-073");
    mock.fakeOpen();
    mock.fakeMessage({ type: "peer-confirmed" });
    await p;
    // User-initiated close
    client.close();
    expect(disconnectFn).not.toHaveBeenCalled();
  });

  // ── malformed frames ────────────────────────────────────────────────
  // The parse guard promises that a bad frame never throws out of
  // onmessage. That has to cover well-formed JSON that is not a frame too:
  // `null`, a number, an object without a string `type`, or a typed frame
  // missing the field the UI interpolates ("Noch undefined Versuche").

  it("ignores JSON that is not an object frame without throwing", async () => {
    const mock = new MockWS();
    const client = new SignalingClient("ws://x", { factory: () => mock as unknown as WebSocket });
    const relay = vi.fn();
    client.onRelay(relay);
    const p = client.join("284-915-073");
    mock.fakeOpen();
    expect(() => mock.fakeMessage(null)).not.toThrow();
    expect(() => mock.onmessage?.({ data: "42" })).not.toThrow();
    expect(() => mock.onmessage?.({ data: '"peer-confirmed"' })).not.toThrow();
    expect(() => mock.fakeMessage({ typ: "peer-confirmed" })).not.toThrow();
    expect(() => mock.fakeMessage({ type: 7 })).not.toThrow();
    expect(() => mock.onmessage?.({ data: 12 })).not.toThrow();
    expect(relay).not.toHaveBeenCalled();
    mock.fakeMessage({ type: "peer-confirmed" });
    await p;
  });

  it("drops a relay frame without an object payload and a wrong-password frame without a count", async () => {
    const mock = new MockWS();
    const client = new SignalingClient("ws://x", { factory: () => mock as unknown as WebSocket });
    const relay = vi.fn();
    const wrongPw = vi.fn();
    client.onRelay(relay);
    client.onWrongPassword(wrongPw);
    const p = client.join("284-915-073");
    mock.fakeOpen();
    mock.fakeMessage({ type: "needs-password" });
    expect(() => mock.fakeMessage({ type: "relay" })).not.toThrow();
    expect(() => mock.fakeMessage({ type: "relay", payload: "sdp" })).not.toThrow();
    expect(() => mock.fakeMessage({ type: "wrong-password" })).not.toThrow();
    expect(() => mock.fakeMessage({ type: "wrong-password", attemptsLeft: "3" })).not.toThrow();
    expect(relay).not.toHaveBeenCalled();
    expect(wrongPw).not.toHaveBeenCalled();
    mock.fakeMessage({ type: "wrong-password", attemptsLeft: 3 });
    expect(wrongPw).toHaveBeenCalledWith(3);
    mock.fakeMessage({ type: "peer-confirmed" });
    await p;
  });

  // ── gh #36: unattended-mode flow ────────────────────────────────────

  it("needs-password fires onNeedsPassword and keeps the promise unsettled", async () => {
    const mock = new MockWS();
    const client = new SignalingClient("ws://x", { factory: () => mock as unknown as WebSocket });
    const needsPw = vi.fn();
    client.onNeedsPassword(needsPw);
    const p = client.join("123-456-789");
    let settled: "yes" | "no" = "no";
    void p.then(() => (settled = "yes")).catch(() => (settled = "yes"));
    mock.fakeOpen();
    mock.fakeMessage({ type: "needs-password" });
    await new Promise((r) => setTimeout(r, 5));
    expect(needsPw).toHaveBeenCalledTimes(1);
    expect(settled).toBe("no");
    // Now confirm to settle the promise.
    mock.fakeMessage({ type: "peer-confirmed" });
    await p;
  });

  it("sendPwAttempt forwards a pw-attempt frame", async () => {
    const mock = new MockWS();
    const client = new SignalingClient("ws://x", { factory: () => mock as unknown as WebSocket });
    const p = client.join("123-456-789");
    mock.fakeOpen();
    mock.fakeMessage({ type: "needs-password" });
    client.sendPwAttempt("hunter2");
    expect(JSON.parse(mock.sent[1])).toEqual(
      { type: "pw-attempt", password: "hunter2" } satisfies PwAttempt,
    );
    // Resolve to keep the test clean.
    mock.fakeMessage({ type: "peer-confirmed" });
    await p;
  });

  // The backend answers a second pw-attempt during pw-in-flight with a fatal
  // `bad-message` error, which tears the whole (just authenticated) session
  // down. Enter key-repeat / a double-tap must therefore never produce two
  // frames per prompt; wrong-password is the only reply that re-opens it.
  it("sends only one pw-attempt while a check is in flight, re-allows after wrong-password", async () => {
    const mock = new MockWS();
    const client = new SignalingClient("ws://x", { factory: () => mock as unknown as WebSocket });
    const p = client.join("123-456-789");
    mock.fakeOpen();
    mock.fakeMessage({ type: "needs-password" });
    const pwAttempts = (): PwAttempt[] =>
      mock.sent.map((s) => JSON.parse(s) as { type: string }).filter((m) => m.type === "pw-attempt") as PwAttempt[];
    client.sendPwAttempt("a");
    client.sendPwAttempt("a");
    expect(pwAttempts()).toHaveLength(1);
    mock.fakeMessage({ type: "wrong-password", attemptsLeft: 4 });
    client.sendPwAttempt("b");
    expect(pwAttempts()).toHaveLength(2);
    expect(pwAttempts()[1].password).toBe("b");
    mock.fakeMessage({ type: "peer-confirmed" });
    await p;
  });

  it("wrong-password fires onWrongPassword with attemptsLeft, no settle", async () => {
    const mock = new MockWS();
    const client = new SignalingClient("ws://x", { factory: () => mock as unknown as WebSocket });
    const wrongPw = vi.fn();
    client.onWrongPassword(wrongPw);
    const p = client.join("123-456-789");
    let settled: "yes" | "no" = "no";
    void p.then(() => (settled = "yes")).catch(() => (settled = "yes"));
    mock.fakeOpen();
    mock.fakeMessage({ type: "needs-password" });
    mock.fakeMessage({ type: "wrong-password", attemptsLeft: 3 });
    await new Promise((r) => setTimeout(r, 5));
    expect(wrongPw).toHaveBeenCalledWith(3);
    expect(settled).toBe("no");
    mock.fakeMessage({ type: "peer-confirmed" });
    await p;
  });

  it("locked rejects the promise with code locked:N", async () => {
    const mock = new MockWS();
    const client = new SignalingClient("ws://x", { factory: () => mock as unknown as WebSocket });
    const p = client.join("123-456-789");
    mock.fakeOpen();
    mock.fakeMessage({ type: "locked", retryAfterSec: 850 });
    await expect(p).rejects.toThrow(/locked:850/);
  });

  it("rejected-by-user rejects the promise", async () => {
    const mock = new MockWS();
    const client = new SignalingClient("ws://x", { factory: () => mock as unknown as WebSocket });
    const p = client.join("123-456-789");
    mock.fakeOpen();
    mock.fakeMessage({ type: "rejected-by-user" });
    await expect(p).rejects.toThrow(/rejected-by-user/);
  });

  it("resolves mediaReport when the ad-hoc backend offers it", async () => {
    const mock = new MockWS();
    const client = new SignalingClient("ws://x", { factory: () => mock as unknown as WebSocket });
    const p = client.join("284-915-073");
    mock.fakeOpen();
    mock.fakeMessage({ type: "peer-confirmed", mediaReport: true });
    await expect(p).resolves.toEqual({ turnToken: undefined, mediaReport: true });
  });

  it("sends a media-report frame", async () => {
    const mock = new MockWS();
    const client = new SignalingClient("ws://x", { factory: () => mock as unknown as WebSocket });
    const p = client.join("284-915-073");
    mock.fakeOpen();
    mock.fakeMessage({ type: "peer-confirmed", mediaReport: true });
    await p;
    client.sendMediaReport({ type: "media-report", result: "connected", connectionType: "relay" });
    expect(JSON.parse(mock.sent[1])).toEqual({
      type: "media-report",
      result: "connected",
      connectionType: "relay",
    } satisfies MediaReport);
  });
});
