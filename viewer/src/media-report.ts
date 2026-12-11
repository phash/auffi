// Ad-hoc media outcome for the backend's per-code statistics
// (docs/protocol.md § media-report). One report per connect attempt at
// most; nothing at all unless the backend offered it via peer-confirmed.

import type { MediaReport } from "./protocol.js";

type ConnectionType = "p2p" | "relay";
type FailureReason = Extract<MediaReport, { result: "failed" }>["reason"];

/**
 * The connection type comes from a single getStats() at ICE connected and
 * can be missing; past this wait the first frame is reported as `unknown`
 * rather than not at all, which would read as "confirmed, no media".
 */
export const CONNECTION_TYPE_WAIT_MS = 3_000;

export interface MediaReporter {
  enable(): void;
  firstFrame(): void;
  connectionType(type: ConnectionType): void;
  failed(reason: FailureReason): void;
  /** Send a pending connected report now; call before closing signaling. */
  flush(): void;
}

export function createMediaReporter(
  send: (report: MediaReport) => void,
  opts: { setTimeoutFn?: typeof setTimeout; clearTimeoutFn?: typeof clearTimeout } = {},
): MediaReporter {
  const setTimer = opts.setTimeoutFn ?? setTimeout;
  const clearTimer = opts.clearTimeoutFn ?? clearTimeout;
  let enabled = false;
  let done = false;
  let framed = false;
  let type: ConnectionType | null = null;
  let waitTimer: ReturnType<typeof setTimeout> | null = null;

  const emit = (report: MediaReport): void => {
    if (done) return;
    done = true;
    if (waitTimer !== null) {
      clearTimer(waitTimer);
      waitTimer = null;
    }
    try {
      send(report);
    } catch {
      // A closed socket only costs the statistic, never the session.
    }
  };

  const connected = (connectionType: ConnectionType | "unknown"): void => {
    emit({ type: "media-report", result: "connected", connectionType });
  };

  return {
    enable() {
      enabled = true;
    },
    firstFrame() {
      if (framed) return;
      framed = true;
      if (!enabled) return;
      if (type !== null) {
        connected(type);
        return;
      }
      waitTimer = setTimer(() => {
        waitTimer = null;
        connected("unknown");
      }, CONNECTION_TYPE_WAIT_MS);
    },
    connectionType(t) {
      type = t;
      if (enabled && framed) connected(t);
    },
    failed(reason) {
      if (!enabled || framed) return;
      emit({ type: "media-report", result: "failed", reason });
    },
    flush() {
      if (enabled && framed) connected(type ?? "unknown");
    },
  };
}
