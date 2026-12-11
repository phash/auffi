import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openDb, applyMigrations, defaultMigrationsDir, type Db } from "../src/db.js";
import { queryCodeOutcomes } from "../src/tracking/code_outcome_stats.js";

const DAY = 24 * 60 * 60 * 1000;

interface Seed {
  created_at: number;
  joined_at?: number;
  confirmed_at?: number;
  connected_at?: number;
  connection_type?: string;
  media_failure?: string;
  end_reason?: string;
  rejoins?: number;
  last_viewer_left_at?: number;
  ended_at?: number | null;
}

describe("queryCodeOutcomes", () => {
  let db: Db;
  let since: number;
  let now: number;

  function seed(r: Seed): void {
    const full = { ended_at: r.created_at + 60_000, ...r };
    db.prepare(
      `INSERT INTO code_events (created_at, joined_at, confirmed_at, connected_at, connection_type,
         media_failure, end_reason, rejoins, last_viewer_left_at, ended_at)
       VALUES (@created_at, @joined_at, @confirmed_at, @connected_at, @connection_type,
         @media_failure, @end_reason, @rejoins, @last_viewer_left_at, @ended_at)`,
    ).run({
      joined_at: null,
      confirmed_at: null,
      connected_at: null,
      connection_type: null,
      media_failure: null,
      end_reason: null,
      rejoins: 0,
      last_viewer_left_at: null,
      ...full,
    });
  }

  /** A row created `ageDays` before `now`, with stage timestamps a few seconds later. */
  const at = (ageDays: number): number => now - ageDays * DAY;

  beforeEach(() => {
    db = openDb(":memory:");
    applyMigrations(db, defaultMigrationsDir());
    since = (
      db
        .prepare("SELECT applied_at FROM schema_migrations WHERE filename = '0017_code_outcome.sql'")
        .get() as { applied_at: number }
    ).applied_at;
    now = since + 40 * DAY;
  });
  afterEach(() => {
    db.close();
  });

  it("reports the migration time as since", () => {
    expect(queryCodeOutcomes(db, now).since).toBe(since);
  });

  it("assigns each row to exactly one stage", () => {
    const t = at(2);
    seed({ created_at: t, joined_at: t + 1, confirmed_at: t + 2, connected_at: t + 1_002, connection_type: "p2p" });
    seed({ created_at: t, joined_at: t + 1, confirmed_at: t + 2, connected_at: t + 3_002, connection_type: "relay" });
    seed({ created_at: t, joined_at: t + 1, confirmed_at: t + 2, connected_at: t + 5_002, connection_type: "unknown" });
    seed({ created_at: t, joined_at: t + 1, confirmed_at: t + 2, media_failure: "timeout" });
    seed({ created_at: t, joined_at: t + 1, confirmed_at: t + 2, end_reason: "sharer-left" });
    seed({ created_at: t, joined_at: t + 1, confirmed_at: t + 2 });
    seed({ created_at: t, joined_at: t + 1, end_reason: "declined" });
    seed({ created_at: t, joined_at: t + 1, end_reason: "viewer-left" });
    seed({ created_at: t, joined_at: t + 1 });
    seed({ created_at: t });

    const w = queryCodeOutcomes(db, now).last7d;
    expect(w.attempts).toBe(10);
    expect(w.joined).toBe(9);
    expect(w.confirmed).toBe(6);
    expect(w.connected).toBe(3);
    expect(w.p2p).toBe(1);
    expect(w.relay).toBe(1);
    expect(w.unknownType).toBe(1);
    expect(w.failed).toBe(2);
    expect(w.failedBy).toEqual({ timeout: 1, "sharer-left": 1 });
    expect(w.confirmedUnknown).toBe(1);
    expect(w.declined).toBe(1);
    expect(w.abandonedBy).toEqual({ "viewer-left": 1, unknown: 1 });
    expect(w.unused).toBe(1);
    expect(w.medianTimeToMediaMs).toBe(3_000);
  });

  it("skips rows from before the migration", () => {
    seed({ created_at: since - 1 });
    expect(queryCodeOutcomes(db, since + DAY).last30d.attempts).toBe(0);
  });

  it("skips sessions that may still run, but counts stale unended ones", () => {
    seed({ created_at: now - 1_000, ended_at: null });
    seed({ created_at: at(2), ended_at: null });
    expect(queryCodeOutcomes(db, now).last7d.attempts).toBe(1);
  });

  it("puts a ten-day-old row only into the 30-day window", () => {
    seed({ created_at: at(10) });
    const o = queryCodeOutcomes(db, now);
    expect(o.last7d.attempts).toBe(0);
    expect(o.last30d.attempts).toBe(1);
  });

  it("computes the median duration only from rows with a viewer leave", () => {
    const t = at(1);
    const conn = (secs: number | null): Seed => ({
      created_at: t,
      joined_at: t,
      confirmed_at: t,
      connected_at: t + 1_000,
      connection_type: "p2p",
      ...(secs === null ? {} : { last_viewer_left_at: t + 1_000 + secs * 1_000 }),
    });
    seed(conn(10));
    seed(conn(20));
    seed(conn(90));
    seed(conn(null));
    expect(queryCodeOutcomes(db, now).last7d.medianDurationS).toBe(20);
  });

  it("has no medians without data", () => {
    const w = queryCodeOutcomes(db, now).last7d;
    expect(w.medianTimeToMediaMs).toBeNull();
    expect(w.medianDurationS).toBeNull();
  });

  it("sums rejoins", () => {
    seed({ created_at: at(1), joined_at: at(1), rejoins: 2 });
    seed({ created_at: at(1), joined_at: at(1), rejoins: 1 });
    expect(queryCodeOutcomes(db, now).last7d.rejoins).toBe(3);
  });

  it("buckets per UTC day, newest first", () => {
    const dayStart = Math.floor(now / DAY) * DAY;
    const today = dayStart + 1;
    const yesterday = dayStart - DAY + 1;
    seed({ created_at: today, joined_at: today, confirmed_at: today, connected_at: today, connection_type: "p2p" });
    seed({ created_at: yesterday, joined_at: yesterday, confirmed_at: yesterday, media_failure: "timeout" });
    seed({ created_at: yesterday, joined_at: yesterday, confirmed_at: yesterday });
    seed({ created_at: yesterday });
    const fmt = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
    expect(queryCodeOutcomes(db, now + 1).perDay).toEqual([
      { day: fmt(today), connected: 1, failed: 0, confirmedUnknown: 0, other: 0 },
      { day: fmt(yesterday), connected: 0, failed: 1, confirmedUnknown: 1, other: 1 },
    ]);
  });
});
