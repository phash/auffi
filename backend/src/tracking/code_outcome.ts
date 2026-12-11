/**
 * Ad-hoc-Verbindungsergebnis pro Code (Spec
 * docs/superpowers/specs/2026-12-11-adhoc-connection-outcome-design.md).
 *
 * Einziger Schreiber der Outcome-Spalten von `code_events`. Haelt die
 * Zuordnung Session -> Row-ID im Speicher, damit der SessionStore DB-frei
 * bleibt. Keine PII: nur Zeitstempel, Stufen, Gruende.
 *
 * Jeder Fehler wird geschluckt — Telemetrie darf weder Mint noch Join noch
 * Stream stoeren. Die "nur einmal"-Regeln stehen im SQL (`… IS NULL`), so
 * sind Wiederholungen (Rejoin, doppelter Report) folgenlos.
 */

import type { Db } from "../db.js";
import type { Session } from "../codes.js";
import { recordCodeCreated } from "./code_events.js";

export type MediaConnectionType = "p2p" | "relay" | "unknown";
export type MediaFailureReason =
  | "timeout"
  | "ice-failed"
  | "ice-disconnected"
  | "cancelled"
  | "error";
type EndReason = "declined" | "viewer-left" | "sharer-left" | "expired";

const CONNECTION_TYPES: ReadonlySet<string> = new Set(["p2p", "relay", "unknown"]);
const FAILURE_REASONS: ReadonlySet<string> = new Set([
  "timeout",
  "ice-failed",
  "ice-disconnected",
  "cancelled",
  "error",
]);

export function isMediaConnectionType(v: unknown): v is MediaConnectionType {
  return typeof v === "string" && CONNECTION_TYPES.has(v);
}

export function isMediaFailureReason(v: unknown): v is MediaFailureReason {
  return typeof v === "string" && FAILURE_REASONS.has(v);
}

export interface CodeOutcomeSink {
  created(session: Session): void;
  joined(session: Session, rejoin: boolean): void;
  confirmed(session: Session): void;
  declined(session: Session): void;
  viewerLeft(session: Session, wasConfirmed: boolean): void;
  /** Only when a viewer was attached. */
  sharerLeft(session: Session): void;
  /** Expiry drop while a viewer was waiting. */
  expired(session: Session): void;
  mediaConnected(session: Session, type: MediaConnectionType): void;
  mediaFailed(session: Session, reason: MediaFailureReason): void;
  ended(session: Session): void;
}

const noop = (): void => {};
export const NOOP_CODE_OUTCOMES: CodeOutcomeSink = {
  created: noop,
  joined: noop,
  confirmed: noop,
  declined: noop,
  viewerLeft: noop,
  sharerLeft: noop,
  expired: noop,
  mediaConnected: noop,
  mediaFailed: noop,
  ended: noop,
};

// An end reason only explains attempts that never produced a media outcome,
// and the latest one wins: "helper 1 left, helper 2 was accepted, then the
// sharer quit" must read sharer-left.
const NO_MEDIA_OUTCOME = "connected_at IS NULL AND media_failure IS NULL";

export class CodeOutcomeTracker implements CodeOutcomeSink {
  private readonly rows = new WeakMap<Session, number>();

  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  created(session: Session): void {
    const id = recordCodeCreated(this.db, this.now());
    if (id !== null) this.rows.set(session, id);
  }

  joined(session: Session, rejoin: boolean): void {
    this.update(session, "joined_at = COALESCE(joined_at, ?), rejoins = rejoins + ?", [
      this.now(),
      rejoin ? 1 : 0,
    ]);
  }

  confirmed(session: Session): void {
    this.update(session, "confirmed_at = ?", [this.now()], "confirmed_at IS NULL");
  }

  declined(session: Session): void {
    this.endReason(session, "declined");
  }

  viewerLeft(session: Session, wasConfirmed: boolean): void {
    if (wasConfirmed) {
      this.update(session, "last_viewer_left_at = ?", [this.now()]);
    }
    this.endReason(session, "viewer-left");
  }

  sharerLeft(session: Session): void {
    this.endReason(session, "sharer-left");
  }

  expired(session: Session): void {
    this.endReason(session, "expired");
  }

  mediaConnected(session: Session, type: MediaConnectionType): void {
    this.update(
      session,
      "connected_at = ?, connection_type = ?",
      [this.now(), type],
      "connected_at IS NULL",
    );
  }

  mediaFailed(session: Session, reason: MediaFailureReason): void {
    this.update(session, "media_failure = ?", [reason], NO_MEDIA_OUTCOME);
  }

  ended(session: Session): void {
    this.update(session, "ended_at = ?", [this.now()], "ended_at IS NULL");
  }

  private endReason(session: Session, reason: EndReason): void {
    this.update(session, "end_reason = ?", [reason], NO_MEDIA_OUTCOME);
  }

  private update(
    session: Session,
    assignments: string,
    params: Array<number | string>,
    condition?: string,
  ): void {
    const id = this.rows.get(session);
    if (id === undefined) return;
    try {
      const where = condition ? `id = ? AND ${condition}` : "id = ?";
      this.db.prepare(`UPDATE code_events SET ${assignments} WHERE ${where}`).run(...params, id);
    } catch {
      // bewusst leise — Telemetrie darf den Verbindungsaufbau nie stoeren.
    }
  }
}
