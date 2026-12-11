import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import type { SessionStore, Peer } from "./codes.js";
import { normalizeCode } from "./codes.js";
import { lookupCountry, type CountryLookup } from "./geoip.js";
import type {
  IncomingMessage,
  OutgoingMessage,
  TurnCredentialsPayload,
  ViewerInfo,
} from "./protocol.js";
import type { Db } from "./db.js";
import {
  getAutoAccept,
  parseBearerAuth,
  verifyBearerAuth,
  WS_CLOSE,
  UnattendedRegistry,
} from "./unattended.js";
import {
  checkLockout,
  recordPwFail,
  resetPwFail,
  UnattendedSessions,
} from "./unattended_sessions.js";
import { startConnectionLog, endConnectionLog, setConnectionLogBytes } from "./connection_log.js";
import { redactIp } from "./lib/redact-ip.js";
import {
  NOOP_CODE_OUTCOMES,
  isMediaConnectionType,
  isMediaFailureReason,
  type CodeOutcomeSink,
} from "./tracking/code_outcome.js";
import {
  checkIpRateLimit as checkRateLimit,
  rateLimitKey,
  stripIpv4Mapped,
  type RateLimitConfig,
  type RateLimitEntry,
} from "./rate-limit.js";

// Re-exported so existing importers keep a stable surface; the canonical
// home is rate-limit.ts.
export type { RateLimitConfig, RateLimitEntry } from "./rate-limit.js";

function checkPerPeerLimit(
  entry: RateLimitEntry,
  cfg: RateLimitConfig
): boolean {
  const now = Date.now();
  if (now > entry.resetAt) {
    entry.count = 1;
    entry.resetAt = now + cfg.windowMs;
    return true;
  }
  entry.count += 1;
  return entry.count <= cfg.max;
}

/**
 * `JSON.parse` accepts bare literals, so a frame of `null` parses fine and then
 * throws on the first property access — out of the ws "message" listener, past
 * the parse try/catch, into an uncaughtException that took the process down.
 * Every other non-object literal is harmless (`.type` is undefined), but the
 * whole class is rejected here so the handlers below can assume an object.
 */
function isMessageObject(value: unknown): value is IncomingMessage {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/// Standard WebSocket close code "Internal Error" (RFC 6455 §7.4.1).
const CLOSE_INTERNAL_ERROR = 1011;

/**
 * Application close codes on the ad-hoc path, documented in
 * docs/protocol.md § WebSocket close codes on the ad-hoc path. The bearer
 * path has its own set (`WS_CLOSE` in unattended.ts).
 */
export const SIGNAL_CLOSE = {
  /** No register / join within the role deadline. */
  ROLE_TIMEOUT: 4400,
  /** The sharer's session was dropped: code TTL / reconnect grace over. */
  CODE_EXPIRED: 4410,
  /** The client address already holds the maximum of concurrent sockets. */
  TOO_MANY_SOCKETS: 4429,
} as const;

type RawFrame = Buffer | ArrayBuffer | Buffer[];

/**
 * Module boundary for a socket's message handler. A throw out of a ws
 * "message" listener is an uncaughtException that takes the process — every
 * live session — down; the handlers' DB calls (lockout, auto-accept, …)
 * throw on a locked or failing database. Such a socket is closed with 1011:
 * both clients treat a close as an ordinary disconnect (the viewer shows its
 * connection error, the unattended heartbeat reconnects with backoff).
 */
function guarded(
  peer: WebSocket,
  log: FastifyBaseLogger,
  handler: (raw: RawFrame) => void,
): (raw: RawFrame) => void {
  return (raw) => {
    try {
      handler(raw);
    } catch (err) {
      log.warn({ err }, "signal message handler failed; closing socket");
      peer.close(CLOSE_INTERNAL_ERROR, "internal error");
    }
  };
}

function newPerPeerEntry(cfg: RateLimitConfig): RateLimitEntry {
  return { count: 0, resetAt: Date.now() + cfg.windowMs };
}

const DEFAULT_PER_PEER_LIMIT: RateLimitConfig = { windowMs: 10_000, max: 50 };

/**
 * How long after the backend finalised a session row a trailing
 * `connection-ended` may still record its byte count. The frame follows the
 * viewer close by one round-trip plus the sharer teardown; 30 s matches the
 * reconnect grace and is far above both.
 */
const TRAILING_BYTES_WINDOW_MS = 30_000;

/// Allowed values of `payload.kind` in a relay message. Anything else is a
/// protocol error and gets rejected before being forwarded to the other peer.
const RELAY_KINDS = new Set<string>(["sdp", "ice", "hello", "bye"]);

/// Per-IP cap on `register`-as-sharer messages. Caddy's `/signal`
/// path is excluded from its rate-limit zone (the WS connection itself
/// is long-lived), so without an app-level gate a single IP could open
/// thousands of WS upgrades and flood the SessionStore. Sharers
/// legitimately re-register on bootstrap-after-F5 / "Neuer Code", but 5
/// per minute is well above that pattern.
const DEFAULT_REGISTER_LIMIT: RateLimitConfig = { windowMs: 60_000, max: 5 };

/// Per-IP cap on WSS Bearer-auth attempts. Each attempt costs ~250 ms
/// of argon2 CPU on the backend (see Sec H-1, review 2026-05-13).
/// Without this cap an attacker can mount a CPU-exhaustion DoS by
/// opening WSS connections with syntactically valid but unknown
/// device-id/token pairs. Legitimate unattended sharers reconnect via
/// the heartbeat backoff loop (1s → 60s), so a healthy reconnect
/// pattern is well below 10/min. We pick 10/min/IP — generous for a
/// NAT'd network hosting multiple paired devices, tight enough to
/// blunt enumeration.
const DEFAULT_BEARER_AUTH_LIMIT: RateLimitConfig = { windowMs: 60_000, max: 10 };

export type KeepaliveConfig = {
  /** How often every open /signal socket is pinged. */
  pingIntervalMs: number;
  /** Silence (no pong) after which a socket is terminated. */
  pongDeadlineMs: number;
};

/// Server-side liveness for /signal. A peer whose TCP path dies without a
/// FIN (lid close, Wi-Fi → LTE, NAT mapping expiry) never fires `close` on
/// its own; without this sweep its `session.viewer` slot stayed occupied and
/// every rejoin of the still-displayed code answered "session full" until
/// Caddy's TCP keepalive (~150 s) noticed. Mirrors the sharer's own client
/// schedule (signaling.rs: 30 s ping / 90 s pong timeout) so both ends
/// declare death on the same clock — the deadline must stay ≥ the sharer's
/// PONG_TIMEOUT or a merely slow sharer gets killed.
export const DEFAULT_KEEPALIVE: KeepaliveConfig = {
  pingIntervalMs: 30_000,
  pongDeadlineMs: 90_000,
};

export type SocketLimits = {
  /** A socket still without a role (no register / join) after this is closed. */
  roleDeadlineMs: number;
  /** Concurrent ad-hoc sockets one client address (IPv6: its /64) may hold. */
  maxSocketsPerIp: number;
};

/// A browser viewer sends `join` and a sharer `register` right after the
/// socket opens, so 15 s only ever catches sockets opened to sit idle — the
/// keepalive answered their pings and kept them alive forever. 20 per
/// address leaves room for an office NAT full of helpers and sharers.
export const DEFAULT_SOCKET_LIMITS: SocketLimits = {
  roleDeadlineMs: 15_000,
  maxSocketsPerIp: 20,
};

export interface UnattendedDeps {
  db: Db;
  registry: UnattendedRegistry;
  sessions: UnattendedSessions;
  /**
   * Mint ephemeral TURN credentials for an authenticated unattended
   * sharer (`turn-credentials-request` frame), issued only while its
   * session is confirmed and within the per-join budget
   * (`UnattendedSessions.claimSharerTurnCredential`). Omitted / returning
   * null when the deployment has no TURN configured — the sharer then
   * proceeds STUN-less. Same HMAC credentials as POST /turn-credentials.
   */
  turnCredentials?: () => TurnCredentialsPayload | null;
}

export function registerSignaling(
  app: FastifyInstance,
  store: SessionStore,
  rateLimitCfg: RateLimitConfig = { windowMs: 60_000, max: 5 },
  attemptCounts: Map<string, RateLimitEntry> = new Map(),
  perPeerCfg: RateLimitConfig = DEFAULT_PER_PEER_LIMIT,
  registerCfg: RateLimitConfig = DEFAULT_REGISTER_LIMIT,
  registerCounts: Map<string, RateLimitEntry> = new Map(),
  /**
   * Optional unattended-sharer wiring. When omitted (legacy callers,
   * tests that don't care about unattended), every WSS upgrade falls
   * through to the ad-hoc browser-viewer path. When provided, an
   * incoming upgrade with `Authorization: Bearer <token>` +
   * `X-Auffi-Device-Id: <id>` is verified against the devices table
   * BEFORE the message handler runs; on success the peer is
   * registered with the registry and last_seen_at is bumped (gh #16).
   */
  unattended?: UnattendedDeps,
  /**
   * Per-IP rate-limit for bearer-auth attempts (Sec H-1). Defaults to
   * 10/min/IP; passing a tighter map+config lets tests force-trip the
   * gate quickly. The map is held by the caller so the sweep-task in
   * `createServer` can GC stale entries.
   */
  bearerCfg: RateLimitConfig = DEFAULT_BEARER_AUTH_LIMIT,
  bearerCounts: Map<string, RateLimitEntry> = new Map(),
  countryLookup: CountryLookup | null = null,
  keepalive: KeepaliveConfig = DEFAULT_KEEPALIVE,
  /**
   * Role deadline + per-address concurrency cap for the ad-hoc path.
   * Bearer-authenticated sockets are exempt: they are gated by the bearer
   * rate limit and argon2, and one NAT may host many paired devices.
   */
  socketLimits: SocketLimits = DEFAULT_SOCKET_LIMITS,
  /** Per-code ad-hoc outcome recording (tracking/code_outcome.ts). */
  outcomes: CodeOutcomeSink = NOOP_CODE_OUTCOMES,
): Map<string, RateLimitEntry> {
  const openSocketsPerIp = new Map<string, number>();

  function send(peer: WebSocket, msg: OutgoingMessage): void {
    if (peer.readyState === peer.OPEN) peer.send(JSON.stringify(msg));
  }

  // `terminate()` fires the socket's ordinary `close` handler, so the
  // existing detachViewer / removeBySharer / unattended teardown runs
  // unchanged — no second teardown path. Seeded at connect time so a fresh
  // socket is never reaped before its first pong. WeakMap: entries die with
  // the socket, nothing to clear in the close handler.
  const lastPong = new WeakMap<WebSocket, number>();
  const keepaliveTimer = setInterval(() => {
    const now = Date.now();
    for (const ws of app.websocketServer.clients) {
      if (ws.readyState !== ws.OPEN) continue;
      const seen = lastPong.get(ws) ?? now;
      if (now - seen > keepalive.pongDeadlineMs) {
        app.log.debug(
          { silentMs: now - seen },
          "signal socket terminated: no pong within the keepalive deadline",
        );
        ws.terminate();
      } else {
        ws.ping();
      }
    }
  }, keepalive.pingIntervalMs);
  if (typeof keepaliveTimer.unref === "function") keepaliveTimer.unref();
  app.addHook("onClose", () => {
    clearInterval(keepaliveTimer);
  });

  // A code expiring out from under a waiting viewer must not be a
  // silent dead-end: tell the viewer the code expired (the protocol
  // reason existed but was never emitted) and hand the sharer the bye
  // its confirm dialog is waiting on. Registered here — not in
  // server.ts — so every signaling setup (tests included) gets the
  // wiring for free. Only unconfirmed sessions ever reach this
  // callback; confirmed ones are exempt from expiry (see SessionStore).
  //
  // The sharer's socket is closed either way: a dropped session leaves it a
  // dead registration (no re-register on the same socket, nothing can join
  // it), and without the close a sharer whose helper did not make it back
  // inside the reconnect grace was never told. Every sharer treats a close
  // as "signaling lost" and offers a fresh code.
  store.setOnExpiredDrop((session) => {
    const sharer = session.sharer as WebSocket;
    if (session.viewer) {
      outcomes.expired(session);
      const viewer = session.viewer as WebSocket;
      send(viewer, { type: "peer-rejected", reason: "expired" });
      viewer.close();
      send(sharer, { type: "relay", payload: { kind: "bye" } });
    }
    sharer.close(SIGNAL_CLOSE.CODE_EXPIRED, "code expired");
  });

  // Same idea for the unattended pre-confirm timeout: when the 60 s
  // sweep reaps a session stuck before "confirmed" (PW_ENTRY_TIMEOUT_MS),
  // close the abandoned viewer socket AND hand the sharer the bye its
  // pending pw wait / confirm dialog needs — without it the sharer only
  // learns via its own 60 s auto-decline, if at all.
  unattended?.sessions.setOnStaleReap((sess) => {
    send(sess.sharer, { type: "relay", payload: { kind: "bye" } });
    sess.viewer.close();
  });

  // gh #109: close any connection_log row the session still has open. The
  // sharer's `connection-ended` only arrives while the session lives, which
  // on the common ending (viewer closes the tab) it no longer does — and a
  // crashed sharer never sends one. Without this the row keeps ended_at NULL
  // forever and the device log renders it as still running.
  //
  // The row it finalised is remembered per sharer socket for
  // TRAILING_BYTES_WINDOW_MS, so the `connection-ended` that follows a
  // round-trip later still lands its byte count (never its end time). One
  // entry per sharer socket, overwritten by the next session's, dropped
  // with the socket.
  const trailingBytes = new Map<WebSocket, { logId: number; until: number }>();
  if (unattended) {
    const { db: logDb, sessions: logSessions } = unattended;
    logSessions.setOnRemove((sess) => {
      if (sess.logId === null) return;
      try {
        // An unreported session honestly logs 0 rather than a guess.
        endConnectionLog(logDb, sess.logId, 0);
        trailingBytes.set(sess.sharer, {
          logId: sess.logId,
          until: Date.now() + TRAILING_BYTES_WINDOW_MS,
        });
      } catch (e) {
        app.log.warn({ err: e }, "connection_log finalise on session removal failed");
      }
      sess.logId = null;
    });
  }

  app.get("/signal", { websocket: true }, (socket, req) => {
    const peer = socket;
    let role: "sharer" | "viewer" | "unattended-sharer" | null = null;
    const peerMsgEntry = newPerPeerEntry(perPeerCfg);
    // What the sharer's confirm dialog shows about a joining viewer — the
    // same on the ad-hoc and the unattended path.
    const viewerInfo = (): ViewerInfo => ({
      ipPrefix: redactIp(req.ip),
      country: lookupCountry(countryLookup, stripIpv4Mapped(req.ip ?? "")),
    });
    lastPong.set(peer, Date.now());
    peer.on("pong", () => lastPong.set(peer, Date.now()));

    // ── Unattended bearer-auth path (gh #16) ──────────────────────
    // Runs BEFORE the message handler attaches so a wrong token never
    // observes ad-hoc protocol behaviour.
    const parsed = parseBearerAuth(req.headers);
    if (parsed === "malformed") {
      peer.close(WS_CLOSE.AUTH_FAILED, "invalid bearer auth");
      return;
    }
    if (parsed !== null) {
      if (!unattended) {
        // Server doesn't have device storage wired up yet; reject
        // the bearer attempt so a misconfigured deploy doesn't
        // silently look "authenticated" to the sharer.
        peer.close(WS_CLOSE.AUTH_FAILED, "unattended mode not configured");
        return;
      }
      // Sec H-1 (review 2026-05-13): cap argon2-verify rate per IP
      // BEFORE calling verifyBearerAuth. Without this an attacker
      // can mount a CPU-exhaustion DoS at ~250 ms/attempt. The close
      // code is deliberately NOT 4401: the heartbeat treats 4401 as
      // "token revoked" and stops retrying for good, and a fleet
      // behind one NAT reconnecting after a deploy restart does hit
      // this cap. 4429 tells it to back off to the ceiling instead.
      if (!checkRateLimit(req.ip ?? "unknown", bearerCounts, bearerCfg)) {
        peer.close(WS_CLOSE.RATE_LIMITED, "rate limit");
        return;
      }
      const auth = parsed;
      const { db, registry, sessions, turnCredentials } = unattended;
      // verify is async (argon2). The message listener below attaches
      // synchronously while the verify is still in flight, but its
      // role guard answers every premature frame with the same generic
      // bad-message error until the verify resolves and promotes this
      // connection to unattended-sharer — so a wrong token never gets
      // to observe ad-hoc protocol behaviour (Sec H-1).
      verifyBearerAuth(db, auth).then(
        (ok) => {
          if (peer.readyState !== peer.OPEN) return;
          if (!ok) {
            peer.close(WS_CLOSE.AUTH_FAILED, "invalid device token");
            return;
          }
          role = "unattended-sharer";
          registry.register(auth.deviceId, peer);
          peer.on("close", () => {
            registry.unregister(auth.deviceId, peer);
          });
          // Hello message so the sharer knows the bearer was
          // accepted and last_seen_at was bumped. The #17 flow
          // builds on top of this — for now the connection just
          // idles waiting for `pw-check` etc. frames forwarded by
          // the backend.
          send(peer, {
            type: "unattended-hello",
            deviceId: auth.deviceId,
          });
        },
        () => {
          // Unexpected error (DB closed during verify, …). Fail
          // closed: the sharer's reconnect loop will retry with
          // backoff.
          if (peer.readyState === peer.OPEN) {
            peer.close(WS_CLOSE.AUTH_FAILED, "verification error");
          }
        },
      );
      // Real message handler for an authenticated unattended sharer.
      // Three kinds of frame are accepted:
      //   - pw-check-result: backend records the outcome and routes
      //     status to the paired viewer (gh #17)
      //   - relay:           after pw-ok, normal SDP/ICE flows
      //   - anything else:   protocol error
      peer.on("message", guarded(peer, req.log, (raw) => {
        if (role !== "unattended-sharer") {
          send(peer, {
            type: "error",
            code: "bad-message",
            message: "wait for unattended-hello before sending",
          });
          return;
        }
        if (!checkPerPeerLimit(peerMsgEntry, perPeerCfg)) {
          send(peer, { type: "error", code: "rate-limit", message: "message rate exceeded" });
          peer.close();
          return;
        }
        let msg: IncomingMessage;
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          send(peer, { type: "error", code: "bad-message", message: "invalid JSON" });
          return;
        }
        if (!isMessageObject(msg)) {
          send(peer, { type: "error", code: "bad-message", message: "expected a JSON object" });
          return;
        }

        if (msg.type === "pw-check-result") {
          const sess = sessions.findBySharer(peer);
          if (!sess || sess.state !== "pw-in-flight") {
            // TC C-2 (review 2026-05-13): a sharer that took a long
            // manual-confirm window can land its result AFTER the
            // viewer gave up and dropped the WSS (the session is
            // removed in `peer.on("close")` for the viewer). Don't
            // surface that as a backend-error frame — the sharer's
            // heartbeat treats `error`/`backend-error` as a fatal
            // disconnect and would reconnect, killing every other
            // queued viewer attempt in the process. Silent drop is
            // the documented intent (signaling.ts close-handler
            // comment).
            return;
          }
          if (typeof msg.attemptId === "number" && msg.attemptId !== sess.attemptId) {
            // F053: the answer belongs to an attempt this session no
            // longer holds (a sharer waiter that outlived its viewer).
            // Same silent-drop rule as above — never an error frame.
            return;
          }
          if (sess.viewer.readyState !== sess.viewer.OPEN) {
            // Same TC C-2 give-up, caught mid-handshake: the viewer's
            // close frame has been received (readyState CLOSING/CLOSED)
            // but its "close" event — which reaps the session — may not
            // have fired yet, so the session still looks intact here.
            // Reap it now and drop the result silently; forwarding
            // would hand the sharer a stray peer-joined for a viewer
            // that no longer exists.
            sessions.remove(sess.deviceId);
            return;
          }
          if (msg.result === "ok") {
            resetPwFail(db, sess.deviceId);
            const turnToken = sessions.confirm(sess.deviceId);
            if (turnToken === null) return;
            send(sess.viewer, { type: "peer-confirmed", turnToken });
            // Mirror peer-joined to the sharer so its WebRTC code path
            // matches the ad-hoc one (the viewer creates the offer once
            // confirmed; the sharer waits for it). NB: `req` here is
            // the SHARER's own upgrade request — the viewer's redacted
            // IP and country were captured at join time on the session.
            send(peer, {
              type: "peer-joined",
              viewerInfo: sess.viewerInfo,
            });
            return;
          }
          if (msg.result === "rejected") {
            send(sess.viewer, { type: "rejected-by-user" });
            sess.viewer.close();
            sessions.remove(sess.deviceId);
            return;
          }
          // result === "fail"
          const outcome = recordPwFail(db, sess.deviceId);
          if (outcome.locked) {
            send(sess.viewer, {
              type: "locked",
              retryAfterSec: outcome.retryAfterSec,
            });
            sess.viewer.close();
            sessions.remove(sess.deviceId);
          } else {
            send(sess.viewer, {
              type: "wrong-password",
              attemptsLeft: outcome.attemptsLeft,
            });
            // Stay paired — viewer can try again. Back to awaiting-pw.
            sessions.transition(sess.deviceId, "awaiting-pw");
          }
          return;
        }

        // gh #109: unattended telemetry. Confirmed sessions only — before
        // that there is no agreed pairing to attribute a row to. Both frames
        // are advisory: a malformed or unexpected one is dropped silently
        // rather than answered with an error, because the heartbeat treats
        // `error` as a fatal disconnect.
        if (msg.type === "connection-started") {
          const sess = sessions.findBySharer(peer);
          if (!sess || sess.state !== "confirmed" || sess.logId !== null) return;
          if (msg.connectionType !== "p2p" && msg.connectionType !== "relay") return;
          try {
            sess.logId = startConnectionLog(
              db,
              sess.deviceId,
              sess.viewerInfo.ipPrefix,
              msg.connectionType,
            );
          } catch (e) {
            // The device row can vanish mid-session (account or device
            // delete racing the evict), and the FK then rejects the insert.
            // Telemetry must never take the socket down with it.
            req.log.warn({ err: e }, "connection-started: log insert failed");
          }
          return;
        }

        if (msg.type === "connection-ended") {
          // Clamp both ends: SQLite binds a non-integer JS number as a float,
          // which would land a REAL in an INTEGER column and break the SUM in
          // the admin stats. MAX_SAFE_INTEGER is far above any real session.
          const raw = typeof msg.bytesRelayed === "number" ? msg.bytesRelayed : 0;
          const bytes = Number.isFinite(raw)
            ? Math.min(Math.max(0, Math.floor(raw)), Number.MAX_SAFE_INTEGER)
            : 0;
          const sess = sessions.findBySharer(peer);
          if (!sess || sess.logId === null) {
            const trailing = trailingBytes.get(peer);
            if (!trailing) return;
            trailingBytes.delete(peer);
            if (Date.now() > trailing.until) return;
            try {
              setConnectionLogBytes(db, trailing.logId, bytes);
            } catch (e) {
              req.log.warn({ err: e }, "connection-ended: trailing byte update failed");
            }
            return;
          }
          try {
            endConnectionLog(db, sess.logId, bytes);
          } catch (e) {
            req.log.warn({ err: e }, "connection-ended: log update failed");
          }
          sess.logId = null;
          return;
        }

        if (msg.type === "relay") {
          const sess = sessions.findBySharer(peer);
          if (!sess || sess.state !== "confirmed") return;
          const payload = msg.payload as { kind?: unknown } | null;
          if (
            !payload ||
            typeof payload !== "object" ||
            typeof payload.kind !== "string" ||
            !RELAY_KINDS.has(payload.kind)
          ) {
            send(peer, { type: "error", code: "bad-message", message: "invalid relay payload" });
            return;
          }
          send(sess.viewer, { type: "relay", payload: msg.payload });
          return;
        }

        if (msg.type === "turn-credentials-request") {
          send(peer, {
            type: "turn-credentials",
            credentials: sessions.claimSharerTurnCredential(peer)
              ? (turnCredentials?.() ?? null)
              : null,
          });
          return;
        }

        send(peer, { type: "error", code: "bad-message", message: "unexpected message" });
      }));

      // Tear down any pending session if the sharer drops. The viewer
      // gets the same "sharer-gone" treatment as the ad-hoc flow.
      peer.on("close", () => {
        const sess = sessions.detachSharer(peer);
        trailingBytes.delete(peer);
        if (sess) {
          send(sess.viewer, { type: "peer-rejected", reason: "sharer-gone" });
          sess.viewer.close();
        }
      });
      return;
    }

    const ipKey = rateLimitKey(req.ip ?? "unknown");
    const openFromIp = openSocketsPerIp.get(ipKey) ?? 0;
    if (openFromIp >= socketLimits.maxSocketsPerIp) {
      peer.close(SIGNAL_CLOSE.TOO_MANY_SOCKETS, "too many connections");
      return;
    }
    openSocketsPerIp.set(ipKey, openFromIp + 1);
    const roleDeadline = setTimeout(() => {
      if (role === null) peer.close(SIGNAL_CLOSE.ROLE_TIMEOUT, "no register or join");
    }, socketLimits.roleDeadlineMs);
    peer.on("close", () => {
      clearTimeout(roleDeadline);
      const left = (openSocketsPerIp.get(ipKey) ?? 1) - 1;
      if (left > 0) openSocketsPerIp.set(ipKey, left);
      else openSocketsPerIp.delete(ipKey);
    });

    peer.on("message", guarded(peer, req.log, (raw) => {
      if (!checkPerPeerLimit(peerMsgEntry, perPeerCfg)) {
        send(peer, { type: "error", code: "rate-limit", message: "message rate exceeded" });
        peer.close();
        return;
      }

      let msg: IncomingMessage;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        send(peer, { type: "error", code: "bad-message", message: "invalid JSON" });
        return;
      }
      if (!isMessageObject(msg)) {
        send(peer, { type: "error", code: "bad-message", message: "expected a JSON object" });
        return;
      }

      if (msg.type === "register" && msg.role === "sharer" && role === null) {
        if (!checkRateLimit(req.ip ?? "unknown", registerCounts, registerCfg)) {
          send(peer, { type: "error", code: "rate-limit", message: "too many registrations" });
          peer.close();
          return;
        }
        role = "sharer";
        const { code, session } = store.registerSharer(peer as Peer);
        const ttlSec = Math.floor((session.expiresAt - Date.now()) / 1000);
        send(peer, { type: "code-assigned", code, expiresInSec: ttlSec });
        return;
      }

      if (msg.type === "join" && msg.role === "viewer" && role === null) {
        const normalized = normalizeCode(msg.code);
        if (!normalized) {
          send(peer, { type: "error", code: "bad-message", message: "invalid code format" });
          peer.close();
          return;
        }
        // Every well-formed attempt — hit, miss, full or busy — costs one unit
        // BEFORE any lookup. Consulting the budget only on a miss would let an
        // IP that already burned it keep guessing at full speed and still get
        // attached on the first correct code; the documented 5/min guessing
        // bound (CLAUDE.md § Product Goals) only exists if it gates hits too.
        if (!checkRateLimit(req.ip ?? "unknown", attemptCounts, rateLimitCfg)) {
          send(peer, { type: "error", code: "rate-limit", message: "too many attempts" });
          peer.close();
          return;
        }
        const session = store.getJoinableSession(normalized);
        if (!session) {
          // gh #17: ad-hoc lookup miss → try registered unattended
          // device with the same code shape. The normaliser already
          // returned `NNN-NNN-NNN`, which is also the device-id
          // shape, so we can look up directly.
          if (unattended) {
            const live = unattended.registry.peer(normalized);
            if (live) {
              const lock = checkLockout(unattended.db, normalized);
              if (lock.locked) {
                send(peer, { type: "locked", retryAfterSec: lock.retryAfterSec });
                peer.close();
                return;
              }
              const begin = unattended.sessions.begin(
                normalized,
                peer,
                live,
                viewerInfo(),
                rateLimitKey(req.ip ?? "unknown"),
              );
              if (begin === "busy") {
                send(peer, { type: "error", code: "invalid-code", message: "session full" });
                peer.close();
                return;
              }
              role = "viewer";
              send(peer, { type: "needs-password" });
              return;
            }
          }
          send(peer, { type: "error", code: "invalid-code", message: "no such session" });
          peer.close();
          return;
        }
        if (session.viewer) {
          send(peer, { type: "error", code: "invalid-code", message: "session full" });
          peer.close();
          return;
        }
        role = "viewer";
        const rejoin = session.reconnectUntil !== null;
        store.attachViewer(normalized, peer as Peer);
        outcomes.joined(session, rejoin);
        send(session.sharer as WebSocket, { type: "peer-joined", viewerInfo: viewerInfo() });
        return;
      }

      if (msg.type === "confirm" && role === "sharer") {
        const found = store.findByPeer(peer as Peer);
        if (!found) return;
        if (msg.accepted) {
          // Accept is only meaningful while a viewer is attached AND still
          // open. If the viewer bailed while the dialog was up, leave the
          // session unconfirmed — otherwise the relay gate would stand
          // pre-opened for whichever viewer joins next (sharer confirmation
          // is mandatory). A viewer whose close frame has arrived but whose
          // `close` event is still pending (Abbrechen racing Akzeptieren by
          // ~1 RTT) counts as gone too: confirming it would swallow the
          // synthesized bye that pending close is about to deliver, and the
          // sharer would open the portal and stream to nobody.
          const viewer = found.viewer as WebSocket | null;
          if (viewer && viewer.readyState === viewer.OPEN) {
            store.markConfirmed(found.code);
            outcomes.confirmed(found);
            send(viewer, { type: "peer-confirmed", mediaReport: true });
          }
        } else {
          // Ignore a `confirm:false` against a live confirmed session:
          // a sharer-side bug could otherwise tear down a running
          // stream by reaching this branch unintentionally. This guard
          // never swallows a user-driven decline: `detachViewer` resets
          // `confirmed`, so a decline aimed at a swapped-in (not yet
          // re-accepted) viewer passes it normally.
          if (found.confirmed) return;
          outcomes.declined(found);
          if (found.viewer) {
            const viewerSocket = found.viewer as WebSocket;
            send(viewerSocket, { type: "peer-rejected", reason: "declined" });
            viewerSocket.close();
          }
          store.removeBySharer(peer as Peer);
          peer.close();
        }
        return;
      }

      // gh #17: viewer-side handler for the unattended pw flow.
      if (msg.type === "pw-attempt" && role === "viewer" && unattended) {
        const sess = unattended.sessions.findByViewer(peer);
        if (!sess || sess.state !== "awaiting-pw") {
          send(peer, {
            type: "error",
            code: "bad-message",
            message: "no pw-check expected",
          });
          return;
        }
        if (typeof msg.password !== "string" || msg.password.length === 0) {
          send(peer, {
            type: "error",
            code: "bad-message",
            message: "password missing",
          });
          return;
        }
        // Sec H-4 (review 2026-05-13): cap server-side BEFORE
        // forwarding. The WSS maxPayload (65 536 B) was the only
        // ceiling, letting a malicious viewer push ~60 KB strings
        // through the relay to the sharer on every attempt — pure
        // bandwidth/log abuse since argon2 cost doesn't scale with
        // input length. 256 chars matches `isAcceptablePassword`
        // upper-bound in auth/handlers.ts.
        if (msg.password.length > 256) {
          send(peer, {
            type: "error",
            code: "bad-message",
            message: "password too long",
          });
          return;
        }
        // gh #25: thread the device's auto_accept flag through to the
        // sharer so it knows whether to skip the manual-confirm step
        // after a successful argon2-verify. The flag is read fresh on
        // every pw-check so a dashboard toggle takes effect without
        // sharer reconnect.
        const autoAccept = getAutoAccept(unattended.db, sess.deviceId);
        const attemptId = unattended.sessions.beginPwCheck(sess.deviceId);
        if (attemptId === null) return;
        send(sess.sharer, {
          type: "pw-check",
          attempt: msg.password,
          autoAccept,
          attemptId,
        });
        return;
      }

      // Advisory and ad-hoc only: whatever does not fit is dropped WITHOUT an
      // answer — the viewer treats an `error` after confirm as fatal, and a
      // telemetry frame must never cost a working stream.
      if (msg.type === "media-report") {
        if (role !== "viewer") return;
        const found = store.findByPeer(peer as Peer);
        if (!found || found.viewer !== peer || !found.confirmed) return;
        if (msg.result === "connected" && isMediaConnectionType(msg.connectionType)) {
          outcomes.mediaConnected(found, msg.connectionType);
        } else if (msg.result === "failed" && isMediaFailureReason(msg.reason)) {
          outcomes.mediaFailed(found, msg.reason);
        }
        return;
      }

      if (msg.type === "relay") {
        // First check for an unattended session this peer might be in
        // (state must be "confirmed"). Falls through to ad-hoc on miss.
        if (unattended) {
          const usess = unattended.sessions.findByViewer(peer);
          if (usess) {
            if (usess.state !== "confirmed") return;
            const payload = msg.payload as { kind?: unknown } | null;
            if (
              !payload ||
              typeof payload !== "object" ||
              typeof payload.kind !== "string" ||
              !RELAY_KINDS.has(payload.kind)
            ) {
              send(peer, { type: "error", code: "bad-message", message: "invalid relay payload" });
              return;
            }
            send(usess.sharer, { type: "relay", payload: msg.payload });
            return;
          }
        }
        const found = store.findByPeer(peer as Peer);
        if (!found) return;
        if (!found.confirmed) return;
        // Runtime validate the payload shape — TS types are erased at runtime
        // and a malicious peer can send arbitrarily-shaped JSON. Reject any
        // payload whose `kind` is not one of the documented values; the
        // payload itself is forwarded opaquely but we want the discriminant
        // to be sane so the receiver can't be tricked into dispatching on a
        // confused tag.
        const payload = msg.payload as { kind?: unknown } | null;
        if (
          !payload ||
          typeof payload !== "object" ||
          typeof payload.kind !== "string" ||
          !RELAY_KINDS.has(payload.kind)
        ) {
          send(peer, { type: "error", code: "bad-message", message: "invalid relay payload" });
          return;
        }
        const target = role === "sharer" ? found.viewer : found.sharer;
        if (target) send(target as WebSocket, { type: "relay", payload: msg.payload });
        return;
      }

      send(peer, { type: "error", code: "bad-message", message: "unexpected message" });
    }));

    peer.on("close", () => {
      // gh #17: viewer might be in an unattended session — tear that
      // down first so we don't accidentally fall through into the
      // ad-hoc cleanup.
      if (unattended) {
        const usess = unattended.sessions.detachViewer(peer);
        if (usess) {
          // The sharer's WSS stays open for the next viewer. If the
          // session was in flight, the sharer's pw-check-result (if it
          // ever arrives) will just be ignored by findBySharer
          // returning null. Pre-confirm, mirror the ad-hoc synthesized
          // bye: a tab-close sends nothing itself, and without the bye
          // the sharer's pending pw wait / confirm dialog points at a
          // gone viewer. Confirmed sessions deliberately get NO
          // synthesized bye — a Wi-Fi blip must keep the ICE grace /
          // reconnect window alive instead of tearing the stream down.
          if (usess.state !== "confirmed") {
            send(usess.sharer, { type: "relay", payload: { kind: "bye" } });
          }
          return;
        }
      }
      const found = store.findByPeer(peer as Peer);
      if (!found) return;
      if (found.sharer === peer) {
        if (found.viewer) {
          outcomes.sharerLeft(found);
          const viewerSocket = found.viewer as WebSocket;
          send(viewerSocket, { type: "peer-rejected", reason: "sharer-gone" });
          viewerSocket.close();
        }
        store.removeBySharer(peer as Peer);
      } else if (found.viewer === peer) {
        const wasConfirmed = found.confirmed;
        store.detachViewer(peer as Peer);
        outcomes.viewerLeft(found, wasConfirmed);
        if (!wasConfirmed) {
          // The pre-confirm relay gate swallowed any courteous bye the
          // viewer sent before bailing (and a tab-close sends nothing
          // at all), leaving the sharer's confirm dialog pointing at a
          // gone viewer. Deliver the bye on the viewer's behalf; a
          // later peer-joined re-opens the dialog for the next viewer.
          // Confirmed sessions deliberately get NO synthesized bye —
          // a Wi-Fi blip must keep the ICE grace / reconnect window
          // alive instead of tearing the stream down.
          send(found.sharer as WebSocket, { type: "relay", payload: { kind: "bye" } });
        }
      }
    });
  });

  return attemptCounts;
}
