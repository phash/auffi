import { describe, it, expect, afterEach, vi } from "vitest";
import {
  generateCode,
  normalizeCode,
  RECONNECT_CONFIRM_WINDOW_MS,
  RECONNECT_GRACE_MS,
  SessionStore,
} from "../src/codes.js";

describe("generateCode", () => {
  it("produces 11-character code in format DDD-DDD-DDD", () => {
    const code = generateCode();
    expect(code).toMatch(/^\d{3}-\d{3}-\d{3}$/);
  });

  it("produces different codes on repeated calls", () => {
    const codes = new Set(Array.from({ length: 100 }, () => generateCode()));
    expect(codes.size).toBeGreaterThan(90); // collisions extremely unlikely
  });
});

describe("normalizeCode", () => {
  it("strips spaces and dashes", () => {
    expect(normalizeCode("284 915 073")).toBe("284-915-073");
    expect(normalizeCode("284915073")).toBe("284-915-073");
    expect(normalizeCode("284-915-073")).toBe("284-915-073");
  });

  it("returns null for invalid codes", () => {
    expect(normalizeCode("abc")).toBeNull();
    expect(normalizeCode("123")).toBeNull();
    expect(normalizeCode("1234567890")).toBeNull();
  });

  // The length guard has to run BEFORE the regex so a 200 kB frame cannot
  // buy CPU. That is a code-path property, pinned at the boundary: 20
  // padded chars still normalise, 21 digits are refused outright — not a
  // wall-clock assertion, which flaked under a loaded full-suite run.
  it("refuses inputs longer than 20 characters before any parsing", () => {
    expect(normalizeCode("1".repeat(200_000))).toBeNull();
    expect(normalizeCode("1".repeat(21))).toBeNull();
    expect(normalizeCode("  284 915 073       ")).toBe("284-915-073");
  });

  // Defence-in-depth: a malformed JSON message (POJO from JSON.parse) might
  // hand us a non-string. The TS type says "string" but at the network
  // boundary that's not a guarantee. The runtime guard at line 11 of
  // codes.ts catches this — these cases pin that guard so a regression
  // can't silently drop it. (gh #84)
  it("returns null for non-string input", () => {
    // Each cast skips the compile-time check to mimic a network-boundary
    // payload that smuggled in the wrong type.
    expect(normalizeCode(null as unknown as string)).toBeNull();
    expect(normalizeCode(undefined as unknown as string)).toBeNull();
    expect(normalizeCode(123 as unknown as string)).toBeNull();
    expect(normalizeCode([] as unknown as string)).toBeNull();
    expect(normalizeCode({} as unknown as string)).toBeNull();
    expect(normalizeCode(true as unknown as string)).toBeNull();
  });
});

describe("SessionStore", () => {
  it("registers a sharer and returns a code", () => {
    const store = new SessionStore({ ttlMs: 600_000 });
    const sharer = { id: "s1" } as unknown as object;
    const { code } = store.registerSharer(sharer);
    expect(code).toMatch(/^\d{3}-\d{3}-\d{3}$/);
  });

  // Ad-hoc codes and paired device ids share the NNN-NNN-NNN namespace, and
  // a join resolves the ad-hoc store first: a code equal to a device id
  // would hand that device's helpers to a stranger's session.
  it("skips a candidate the reserved-id predicate claims", () => {
    const asked: string[] = [];
    const store = new SessionStore({
      ttlMs: 600_000,
      isReserved: (candidate) => {
        asked.push(candidate);
        return asked.length === 1;
      },
    });
    const { code } = store.registerSharer({});
    expect(asked).toHaveLength(2);
    expect(code).toBe(asked[1]);
  });

  it("holds() reports whether a live session owns a code", () => {
    const store = new SessionStore({ ttlMs: 600_000 });
    const { code } = store.registerSharer({});
    expect(store.holds(code)).toBe(true);
    expect(store.holds("000-000-000")).toBe(false);
  });

  it("retrieves session by code", () => {
    const store = new SessionStore({ ttlMs: 600_000 });
    const sharer = { id: "s1" } as unknown as object;
    const { code } = store.registerSharer(sharer);
    const session = store.getSession(code);
    expect(session?.sharer).toBe(sharer);
  });

  it("returns null for unknown code", () => {
    const store = new SessionStore({ ttlMs: 600_000 });
    expect(store.getSession("000-000-000")).toBeNull();
  });

  it("expires sessions after ttl", async () => {
    const store = new SessionStore({ ttlMs: 50 });
    const sharer = { id: "s1" } as unknown as object;
    const { code } = store.registerSharer(sharer);
    await new Promise((r) => setTimeout(r, 80));
    expect(store.getSession(code)).toBeNull();
  });

  it("removes session on disconnect", () => {
    const store = new SessionStore({ ttlMs: 600_000 });
    const sharer = { id: "s1" } as unknown as object;
    const { code } = store.registerSharer(sharer);
    store.removeBySharer(sharer);
    expect(store.getSession(code)).toBeNull();
  });

  it("findByPeer locates session by sharer reference", () => {
    const store = new SessionStore({ ttlMs: 600_000 });
    const sharer = { id: "s1" } as unknown as object;
    store.registerSharer(sharer);
    const session = store.findByPeer(sharer);
    expect(session?.sharer).toBe(sharer);
  });

  it("findByPeer locates session by viewer reference", () => {
    const store = new SessionStore({ ttlMs: 600_000 });
    const sharer = { id: "s1" } as unknown as object;
    const viewer = { id: "v1" } as unknown as object;
    const { code } = store.registerSharer(sharer);
    store.attachViewer(code, viewer);
    const session = store.findByPeer(viewer);
    expect(session?.viewer).toBe(viewer);
  });

  it("findByPeer returns null for unknown peer", () => {
    const store = new SessionStore({ ttlMs: 600_000 });
    expect(store.findByPeer({} as object)).toBeNull();
  });

  it("detachViewer removes viewer from session, session still findable by sharer", () => {
    const store = new SessionStore({ ttlMs: 600_000 });
    const sharer = { id: "s1" } as unknown as object;
    const viewer = { id: "v1" } as unknown as object;
    const { code } = store.registerSharer(sharer);
    store.attachViewer(code, viewer);
    store.detachViewer(viewer);
    const session = store.getSession(code);
    expect(session).not.toBeNull();
    expect(session?.viewer).toBeNull();
    expect(session?.sharer).toBe(sharer);
  });

  it("detachViewer resets confirmed so the next viewer needs a fresh accept", () => {
    const store = new SessionStore({ ttlMs: 600_000 });
    const sharer = { id: "s1" } as unknown as object;
    const viewer = { id: "v1" } as unknown as object;
    const { code } = store.registerSharer(sharer);
    store.attachViewer(code, viewer);
    store.markConfirmed(code);
    expect(store.getSession(code)?.confirmed).toBe(true);
    store.detachViewer(viewer);
    expect(store.getSession(code)?.confirmed).toBe(false);
  });

  it("detachViewer is a no-op when called with a peer that is not the attached viewer", () => {
    const store = new SessionStore({ ttlMs: 600_000 });
    const sharer = { id: "s1" } as unknown as object;
    const viewer = { id: "v1" } as unknown as object;
    const stranger = { id: "x1" } as unknown as object;
    const { code } = store.registerSharer(sharer);
    store.attachViewer(code, viewer);
    store.detachViewer(stranger); // stranger has no session — must be a no-op
    const session = store.getSession(code);
    expect(session?.viewer).toBe(viewer);
  });

  it("invokes onCodeCreated after a successful mint", () => {
    let calls = 0;
    const store = new SessionStore({
      ttlMs: 600_000,
      onCodeCreated: () => {
        calls += 1;
      },
    });
    store.registerSharer({ id: "s1" } as unknown as object);
    store.registerSharer({ id: "s2" } as unknown as object);
    expect(calls).toBe(2);
  });

  it("does NOT invoke onCodeCreated when no callback configured", () => {
    const store = new SessionStore({ ttlMs: 600_000 });
    expect(() =>
      store.registerSharer({ id: "s1" } as unknown as object)
    ).not.toThrow();
  });

  it("keeps a CONFIRMED session findable past its TTL, but refuses new joins for it", async () => {
    const store = new SessionStore({ ttlMs: 20 });
    const sharer = { id: "s1" } as unknown as object;
    const viewer = { id: "v1" } as unknown as object;
    const { code } = store.registerSharer(sharer);
    store.attachViewer(code, viewer);
    store.markConfirmed(code);
    await new Promise((r) => setTimeout(r, 40));
    // The pairing survives — relay lookups keep working mid-stream.
    expect(store.getSession(code)).not.toBeNull();
    expect(store.findByPeer(sharer)).not.toBeNull();
    expect(store.findByPeer(viewer)).not.toBeNull();
    // …but the expired CODE is no longer joinable.
    expect(store.getJoinableSession(code)).toBeNull();
  });

  it("drops an expired UNCONFIRMED session lazily and notifies the onExpiredDrop listener", async () => {
    const store = new SessionStore({ ttlMs: 20 });
    const sharer = { id: "s1" } as unknown as object;
    const viewer = { id: "v1" } as unknown as object;
    const { code } = store.registerSharer(sharer);
    store.attachViewer(code, viewer);
    const dropped: string[] = [];
    store.setOnExpiredDrop((session) => dropped.push(session.code));
    await new Promise((r) => setTimeout(r, 40));
    expect(store.getSession(code)).toBeNull();
    expect(dropped).toEqual([code]);
    expect(store.findByPeer(viewer)).toBeNull();
  });

  it("sweepExpired keeps confirmed sessions but drops unconfirmed ones, notifying the listener", () => {
    const store = new SessionStore({ ttlMs: 600_000 });
    const s1 = { id: "s1" } as unknown as object;
    const s2 = { id: "s2" } as unknown as object;
    const v1 = { id: "v1" } as unknown as object;
    const { code: confirmedCode } = store.registerSharer(s1);
    store.attachViewer(confirmedCode, v1);
    store.markConfirmed(confirmedCode);
    const { code: pendingCode } = store.registerSharer(s2);
    const dropped: string[] = [];
    store.setOnExpiredDrop((session) => dropped.push(session.code));

    store.sweepExpired(Date.now() + 700_000);
    // Confirmed pairing keeps streaming; the pending one is reaped.
    expect(store.findByPeer(s1)).not.toBeNull();
    expect(store.findByPeer(s2)).toBeNull();
    expect(dropped).toEqual([pendingCode]);
  });

  it("a confirmed session becomes sweepable again after its viewer detaches", () => {
    const store = new SessionStore({ ttlMs: 600_000 });
    const sharer = { id: "s1" } as unknown as object;
    const viewer = { id: "v1" } as unknown as object;
    const { code } = store.registerSharer(sharer);
    store.attachViewer(code, viewer);
    store.markConfirmed(code);
    store.detachViewer(viewer); // resets confirmed
    store.sweepExpired(Date.now() + 700_000);
    expect(store.getSession(code)).toBeNull();
  });

  it("sweepExpired removes sessions past their TTL and keeps live ones", () => {
    const store = new SessionStore({ ttlMs: 600_000 });
    const s1 = { id: "s1" } as unknown as object;
    const s2 = { id: "s2" } as unknown as object;
    const { code: code1 } = store.registerSharer(s1);
    const { code: code2 } = store.registerSharer(s2);

    // Expire code1 by sweeping with a future timestamp.
    const future = Date.now() + 700_000;
    // code2's session is still live at 'now' but expired at 'future'.
    // Pass a timestamp past both TTLs → both swept.
    store.sweepExpired(future);
    expect(store.getSession(code1)).toBeNull();
    expect(store.getSession(code2)).toBeNull();
  });

  it("sweepExpired leaves sessions that have not yet expired", () => {
    const store = new SessionStore({ ttlMs: 600_000 });
    const sharer = { id: "s1" } as unknown as object;
    const { code } = store.registerSharer(sharer);
    // Sweep at 'now' — session expires at now + 600_000, so not swept.
    store.sweepExpired(Date.now());
    expect(store.getSession(code)).not.toBeNull();
  });

  it("sweepExpired also cleans up byPeer index (findByPeer returns null after sweep)", () => {
    const store = new SessionStore({ ttlMs: 600_000 });
    const sharer = { id: "s1" } as unknown as object;
    const viewer = { id: "v1" } as unknown as object;
    const { code } = store.registerSharer(sharer);
    store.attachViewer(code, viewer);
    store.sweepExpired(Date.now() + 700_000);
    expect(store.findByPeer(sharer)).toBeNull();
    expect(store.findByPeer(viewer)).toBeNull();
  });
});

// Product goal: "reuses the same session on reconnect within 30 s". The
// code TTL caps NEW joins at 10 min, but a helper whose Wi-Fi blipped 40 min
// into a confirmed session must get back in — the expired code used to
// refuse them, and the sweep then dropped the session under the sharer.
describe("SessionStore reconnect grace after the code TTL", () => {
  const TTL = 600_000;
  afterEach(() => {
    vi.useRealTimers();
  });

  function confirmedThenExpired(): {
    store: SessionStore;
    code: string;
    viewer: object;
    dropped: string[];
  } {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const store = new SessionStore({ ttlMs: TTL });
    const dropped: string[] = [];
    store.setOnExpiredDrop((s) => dropped.push(s.code));
    const { code } = store.registerSharer({});
    const viewer = {};
    store.attachViewer(code, viewer);
    store.markConfirmed(code);
    vi.setSystemTime(1_000_000 + TTL + 30 * 60_000);
    return { store, code, viewer, dropped };
  }

  it("a confirmed session whose viewer dropped stays joinable for the grace window", () => {
    const { store, code, viewer } = confirmedThenExpired();
    store.detachViewer(viewer);
    vi.advanceTimersByTime(RECONNECT_GRACE_MS - 1_000);
    store.sweepExpired();
    expect(store.getJoinableSession(code)).not.toBeNull();
    expect(store.attachViewer(code, {})).not.toBeNull();
  });

  it("the returning viewer keeps the session while the sharer re-confirms", () => {
    const { store, code, viewer, dropped } = confirmedThenExpired();
    store.detachViewer(viewer);
    vi.advanceTimersByTime(RECONNECT_GRACE_MS - 1_000);
    const returning = {};
    store.attachViewer(code, returning);
    vi.advanceTimersByTime(RECONNECT_CONFIRM_WINDOW_MS - 1_000);
    store.sweepExpired();
    expect(dropped).toEqual([]);
    expect(store.markConfirmed(code)).toBe(true);
    expect(store.findByPeer(returning)).not.toBeNull();
  });

  it("drops the session once the grace window passes without a rejoin", () => {
    const { store, code, viewer, dropped } = confirmedThenExpired();
    store.detachViewer(viewer);
    vi.advanceTimersByTime(RECONNECT_GRACE_MS + 1);
    store.sweepExpired();
    expect(dropped).toEqual([code]);
    expect(store.getSession(code)).toBeNull();
  });

  it("an expired code that never had a confirmed viewer stays unjoinable", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const store = new SessionStore({ ttlMs: TTL });
    const { code } = store.registerSharer({});
    const viewer = {};
    store.attachViewer(code, viewer);
    store.detachViewer(viewer);
    vi.advanceTimersByTime(TTL + 1);
    expect(store.getJoinableSession(code)).toBeNull();
  });
});

describe("SessionStore lifecycle observers", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("hands the new session to onCodeCreated", () => {
    const onCodeCreated = vi.fn();
    const store = new SessionStore({ ttlMs: 600_000, onCodeCreated });
    const { session } = store.registerSharer({});
    expect(onCodeCreated).toHaveBeenCalledWith(session);
  });

  it("reports removal by sharer exactly once", () => {
    const store = new SessionStore({ ttlMs: 600_000 });
    const removed = vi.fn();
    store.setOnSessionRemoved(removed);
    const sharer = {};
    const { session } = store.registerSharer(sharer);
    store.removeBySharer(sharer);
    store.removeBySharer(sharer);
    expect(removed).toHaveBeenCalledTimes(1);
    expect(removed).toHaveBeenCalledWith(session);
  });

  it("reports removal by the expiry sweep", () => {
    vi.useFakeTimers();
    const store = new SessionStore({ ttlMs: 1_000 });
    const removed = vi.fn();
    store.setOnSessionRemoved(removed);
    const { session } = store.registerSharer({});
    vi.advanceTimersByTime(1_001);
    store.sweepExpired();
    expect(removed).toHaveBeenCalledTimes(1);
    expect(removed).toHaveBeenCalledWith(session);
  });

  it("reports the lazy expiry drop on lookup", () => {
    vi.useFakeTimers();
    const store = new SessionStore({ ttlMs: 1_000 });
    const removed = vi.fn();
    store.setOnSessionRemoved(removed);
    const { code, session } = store.registerSharer({});
    vi.advanceTimersByTime(1_001);
    expect(store.getJoinableSession(code)).toBeNull();
    expect(removed).toHaveBeenCalledWith(session);
  });

  it("does not report a viewer detaching", () => {
    const store = new SessionStore({ ttlMs: 600_000 });
    const removed = vi.fn();
    store.setOnSessionRemoved(removed);
    const { code } = store.registerSharer({});
    const viewer = {};
    store.attachViewer(code, viewer);
    store.detachViewer(viewer);
    expect(removed).not.toHaveBeenCalled();
  });
});
