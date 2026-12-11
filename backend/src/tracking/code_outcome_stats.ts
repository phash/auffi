/**
 * Read side of the ad-hoc outcome rows (tracking/code_outcome.ts): the
 * funnel for `GET /api/admin/stats/codes`. The stage mapping lives here and
 * only here; dashboard/src/api.ts mirrors the response shape by hand.
 */

import type { Db } from "../db.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const OUTCOME_MIGRATION = "0017_code_outcome.sql";

type FailedReason =
  | "timeout"
  | "ice-failed"
  | "ice-disconnected"
  | "cancelled"
  | "error"
  | "viewer-left"
  | "sharer-left";
type AbandonedReason = "viewer-left" | "sharer-left" | "expired" | "unknown";

export interface CodeOutcomeWindow {
  attempts: number;
  joined: number;
  confirmed: number;
  connected: number;
  p2p: number;
  relay: number;
  unknownType: number;
  failed: number;
  failedBy: Partial<Record<FailedReason, number>>;
  confirmedUnknown: number;
  declined: number;
  abandonedBy: Partial<Record<AbandonedReason, number>>;
  unused: number;
  rejoins: number;
  /** connected_at − confirmed_at. */
  medianTimeToMediaMs: number | null;
  /** last_viewer_left_at − connected_at, rows with both only. */
  medianDurationS: number | null;
}

export interface CodeOutcomes {
  /** When outcome recording started (applied_at of migration 0017), ms. */
  since: number | null;
  last7d: CodeOutcomeWindow;
  last30d: CodeOutcomeWindow;
  /** Last 30 days, newest first; days without attempts are absent. */
  perDay: Array<{
    day: string;
    connected: number;
    failed: number;
    confirmedUnknown: number;
    other: number;
  }>;
}

interface OutcomeRow {
  created_at: number;
  joined_at: number | null;
  confirmed_at: number | null;
  connected_at: number | null;
  connection_type: string | null;
  media_failure: string | null;
  end_reason: string | null;
  rejoins: number;
  last_viewer_left_at: number | null;
}

type Stage =
  | { kind: "connected" }
  | { kind: "failed"; reason: FailedReason }
  | { kind: "confirmedUnknown" }
  | { kind: "declined" }
  | { kind: "abandoned"; reason: AbandonedReason }
  | { kind: "unused" };

function classify(r: OutcomeRow): Stage {
  if (r.connected_at !== null) return { kind: "connected" };
  if (r.confirmed_at !== null) {
    if (r.media_failure !== null) return { kind: "failed", reason: r.media_failure as FailedReason };
    if (r.end_reason === "viewer-left" || r.end_reason === "sharer-left") {
      return { kind: "failed", reason: r.end_reason };
    }
    return { kind: "confirmedUnknown" };
  }
  if (r.end_reason === "declined") return { kind: "declined" };
  if (r.joined_at !== null) {
    const reason =
      r.end_reason === "viewer-left" || r.end_reason === "sharer-left" || r.end_reason === "expired"
        ? r.end_reason
        : "unknown";
    return { kind: "abandoned", reason };
  }
  return { kind: "unused" };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function bump<K extends string>(counts: Partial<Record<K, number>>, key: K): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

function summarize(rows: OutcomeRow[]): CodeOutcomeWindow {
  const w: CodeOutcomeWindow = {
    attempts: rows.length,
    joined: 0,
    confirmed: 0,
    connected: 0,
    p2p: 0,
    relay: 0,
    unknownType: 0,
    failed: 0,
    failedBy: {},
    confirmedUnknown: 0,
    declined: 0,
    abandonedBy: {},
    unused: 0,
    rejoins: 0,
    medianTimeToMediaMs: null,
    medianDurationS: null,
  };
  const toMedia: number[] = [];
  const durations: number[] = [];
  for (const r of rows) {
    if (r.joined_at !== null) w.joined++;
    if (r.confirmed_at !== null) w.confirmed++;
    w.rejoins += r.rejoins;
    const stage = classify(r);
    switch (stage.kind) {
      case "connected":
        w.connected++;
        if (r.connection_type === "p2p") w.p2p++;
        else if (r.connection_type === "relay") w.relay++;
        else w.unknownType++;
        if (r.confirmed_at !== null && r.connected_at !== null) {
          toMedia.push(r.connected_at - r.confirmed_at);
        }
        if (r.last_viewer_left_at !== null && r.connected_at !== null) {
          durations.push(Math.round((r.last_viewer_left_at - r.connected_at) / 1000));
        }
        break;
      case "failed":
        w.failed++;
        bump(w.failedBy, stage.reason);
        break;
      case "confirmedUnknown":
        w.confirmedUnknown++;
        break;
      case "declined":
        w.declined++;
        break;
      case "abandoned":
        bump(w.abandonedBy, stage.reason);
        break;
      case "unused":
        w.unused++;
        break;
    }
  }
  w.medianTimeToMediaMs = median(toMedia);
  w.medianDurationS = median(durations);
  return w;
}

/**
 * Funnel over the last 7 / 30 days. Rows from before outcome recording
 * started are left out (they would all look unused), and so are sessions
 * that may still be running: no `ended_at` yet and younger than a day. A
 * row a backend restart lost never gets `ended_at`; after a day it counts
 * with whatever stage it reached.
 */
export function queryCodeOutcomes(db: Db, now: number): CodeOutcomes {
  const migration = db
    .prepare<[string], { applied_at: number }>(
      "SELECT applied_at FROM schema_migrations WHERE filename = ?",
    )
    .get(OUTCOME_MIGRATION);
  const since = migration?.applied_at ?? null;
  const from30 = Math.max(now - 30 * DAY_MS, since ?? now);
  const from7 = now - 7 * DAY_MS;

  const rows = db
    .prepare<[number, number], OutcomeRow>(
      `SELECT created_at, joined_at, confirmed_at, connected_at, connection_type,
              media_failure, end_reason, rejoins, last_viewer_left_at
       FROM code_events
       WHERE created_at >= ? AND (ended_at IS NOT NULL OR created_at < ?)`,
    )
    .all(from30, now - DAY_MS);

  const byDay = new Map<string, CodeOutcomes["perDay"][number]>();
  for (const r of rows) {
    const day = new Date(r.created_at).toISOString().slice(0, 10);
    let bucket = byDay.get(day);
    if (!bucket) {
      bucket = { day, connected: 0, failed: 0, confirmedUnknown: 0, other: 0 };
      byDay.set(day, bucket);
    }
    const kind = classify(r).kind;
    if (kind === "connected" || kind === "failed" || kind === "confirmedUnknown") bucket[kind]++;
    else bucket.other++;
  }

  return {
    since,
    last7d: summarize(rows.filter((r) => r.created_at >= from7)),
    last30d: summarize(rows),
    perDay: [...byDay.values()].sort((a, b) => (a.day < b.day ? 1 : -1)),
  };
}
