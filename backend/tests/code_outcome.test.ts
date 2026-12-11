import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openDb, applyMigrations, defaultMigrationsDir, type Db } from "../src/db.js";
import type { Session } from "../src/codes.js";
import {
  CodeOutcomeTracker,
  NOOP_CODE_OUTCOMES,
  isMediaConnectionType,
  isMediaFailureReason,
} from "../src/tracking/code_outcome.js";

interface Row {
  joined_at: number | null;
  confirmed_at: number | null;
  connected_at: number | null;
  connection_type: string | null;
  media_failure: string | null;
  end_reason: string | null;
  rejoins: number;
  last_viewer_left_at: number | null;
  ended_at: number | null;
}

function fakeSession(code = "123-456-789"): Session {
  return {
    code,
    sharer: {},
    viewer: null,
    expiresAt: 0,
    confirmed: false,
    reconnectUntil: null,
    turnCredentialsIssued: 0,
    turnCredentialBudget: 4,
  };
}

describe("CodeOutcomeTracker", () => {
  let db: Db;
  let clock: number;
  let tracker: CodeOutcomeTracker;
  let s: Session;

  const row = (): Row =>
    db
      .prepare(
        `SELECT joined_at, confirmed_at, connected_at, connection_type, media_failure,
                end_reason, rejoins, last_viewer_left_at, ended_at FROM code_events`,
      )
      .get() as Row;

  beforeEach(() => {
    db = openDb(":memory:");
    applyMigrations(db, defaultMigrationsDir());
    clock = 1_000;
    tracker = new CodeOutcomeTracker(db, () => ++clock);
    s = fakeSession();
    tracker.created(s);
  });
  afterEach(() => {
    db.close();
  });

  it("creates a bare row on created", () => {
    const r = row();
    expect(r.joined_at).toBeNull();
    expect(r.rejoins).toBe(0);
    expect(r.ended_at).toBeNull();
  });

  it("keeps the first joined_at and counts rejoins", () => {
    tracker.joined(s, false);
    const first = row().joined_at;
    expect(first).not.toBeNull();
    tracker.joined(s, true);
    expect(row().joined_at).toBe(first);
    expect(row().rejoins).toBe(1);
  });

  it("keeps the first confirmed_at", () => {
    tracker.confirmed(s);
    const first = row().confirmed_at;
    tracker.confirmed(s);
    expect(row().confirmed_at).toBe(first);
  });

  it("keeps the first connected report", () => {
    tracker.mediaConnected(s, "relay");
    const first = row().connected_at;
    tracker.mediaConnected(s, "p2p");
    expect(row().connection_type).toBe("relay");
    expect(row().connected_at).toBe(first);
  });

  it("ignores a failure after connected", () => {
    tracker.mediaConnected(s, "p2p");
    tracker.mediaFailed(s, "timeout");
    expect(row().media_failure).toBeNull();
  });

  it("keeps the first media failure", () => {
    tracker.mediaFailed(s, "timeout");
    tracker.mediaFailed(s, "error");
    expect(row().media_failure).toBe("timeout");
  });

  it("lets the last end reason win before any media outcome", () => {
    tracker.viewerLeft(s, false);
    expect(row().end_reason).toBe("viewer-left");
    tracker.sharerLeft(s);
    expect(row().end_reason).toBe("sharer-left");
  });

  it("records the viewer leaving a connected session without an end reason", () => {
    tracker.mediaConnected(s, "p2p");
    tracker.viewerLeft(s, true);
    expect(row().last_viewer_left_at).not.toBeNull();
    expect(row().end_reason).toBeNull();
  });

  it("sets no end reason after a media failure", () => {
    tracker.mediaFailed(s, "ice-failed");
    tracker.sharerLeft(s);
    expect(row().end_reason).toBeNull();
  });

  it("records declined and expired", () => {
    tracker.declined(s);
    expect(row().end_reason).toBe("declined");
    tracker.expired(s);
    expect(row().end_reason).toBe("expired");
  });

  it("keeps the first ended_at", () => {
    tracker.ended(s);
    const first = row().ended_at;
    tracker.ended(s);
    expect(row().ended_at).toBe(first);
  });

  it("ignores sessions it never saw created", () => {
    const other = fakeSession("999-999-999");
    expect(() => {
      tracker.joined(other, false);
      tracker.confirmed(other);
      tracker.declined(other);
      tracker.viewerLeft(other, true);
      tracker.sharerLeft(other);
      tracker.expired(other);
      tracker.mediaConnected(other, "p2p");
      tracker.mediaFailed(other, "timeout");
      tracker.ended(other);
    }).not.toThrow();
    expect(row().joined_at).toBeNull();
  });

  it("never throws when the table is gone", () => {
    db.exec("DROP TABLE code_events");
    const fresh = fakeSession("111-111-111");
    expect(() => {
      tracker.created(fresh);
      tracker.joined(s, false);
      tracker.confirmed(s);
      tracker.declined(s);
      tracker.viewerLeft(s, true);
      tracker.sharerLeft(s);
      tracker.expired(s);
      tracker.mediaConnected(s, "p2p");
      tracker.mediaFailed(s, "timeout");
      tracker.ended(s);
    }).not.toThrow();
  });

  it("offers a no-op sink", () => {
    expect(() => NOOP_CODE_OUTCOMES.joined(s, false)).not.toThrow();
  });
});

describe("media report guards", () => {
  it("accepts only the documented connection types", () => {
    expect(isMediaConnectionType("p2p")).toBe(true);
    expect(isMediaConnectionType("relay")).toBe(true);
    expect(isMediaConnectionType("unknown")).toBe(true);
    expect(isMediaConnectionType("tcp")).toBe(false);
    expect(isMediaConnectionType(3)).toBe(false);
  });

  it("accepts only the documented failure reasons", () => {
    for (const r of ["timeout", "ice-failed", "ice-disconnected", "cancelled", "error"]) {
      expect(isMediaFailureReason(r)).toBe(true);
    }
    expect(isMediaFailureReason("x")).toBe(false);
    expect(isMediaFailureReason(null)).toBe(false);
  });
});
