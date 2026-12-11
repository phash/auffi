import Fastify, { FastifyInstance } from "fastify";
import websocketPlugin from "@fastify/websocket";
import rateLimitPlugin from "@fastify/rate-limit";
import corsPlugin from "@fastify/cors";
import { SessionStore } from "./codes.js";
import { DEFAULT_SOCKET_LIMITS, registerSignaling } from "./signaling.js";
import type { RateLimitEntry } from "./signaling.js";
import { makeCredentials, registerTurnEndpoint, type TurnConfig } from "./turn-credentials.js";
import { openDb, applyMigrations, defaultMigrationsDir, type Db } from "./db.js";
import { mailerFromEnv } from "./email/mailer.js";
import { decorateRequireSession } from "./auth/middleware.js";
import { decorateRequireAdmin } from "./admin/middleware.js";
import { registerAuthRoutes } from "./auth/handlers.js";
import { registerMeRoutes } from "./account/me.js";
import { registerDeviceRoutes } from "./devices/handlers.js";
import { registerAdminUsersRoutes } from "./admin/users.js";
import { registerAdminStatsRoutes } from "./admin/stats.js";
import { registerReportRoutes } from "./report/handlers.js";
import { createReportClient, parseReportBaseUrl, REPORT_FALLBACK_URL } from "./report/client.js";
import { registerDownloadRoutes } from "./downloads/handlers.js";
import { bootstrapInitialAdmin } from "./admin/bootstrap.js";
import { UnattendedRegistry } from "./unattended.js";
import { UnattendedSessions } from "./unattended_sessions.js";
import { purgeReportTotal, startPurgeScheduler } from "./purge.js";
import { matomoTrackerFromEnv } from "./tracking/matomo.js";
import { CodeOutcomeTracker } from "./tracking/code_outcome.js";
import { openCountryDb } from "./geoip.js";
import { redactEmail } from "./email/log_safe.js";

export type ServerConfig = {
  /**
   * Override the DB path. When undefined the server falls back to
   * `process.env.AUFFI_DB_PATH` / `db.ts:DEFAULT_DB_PATH`. Tests pass
   * `:memory:` for hermetic runs.
   */
  dbPath?: string;
  /**
   * Optional pre-built DB handle. When provided, the server skips
   * `openDb` entirely and uses this one as-is. Tests that need to
   * pre-seed rows before any route registers will pass their own
   * handle here.
   */
  db?: Db;
  /**
   * Whether to schedule the periodic retention purge. Defaults to
   * `true` when the server owns the DB (production path) and
   * `false` when an injected handle is passed (tests). Tests that
   * specifically need the scheduler can set this to `true` even
   * with an injected handle — and tests that own the DB but don't
   * want the timer running can pass `false`. CQ M-31: previously
   * coupled to `ownsDb` with no override.
   */
  startPurgeScheduler?: boolean;
};

/**
 * Hard ceiling on the ad-hoc 9-digit-code session TTL. CLAUDE.md § Product
 * Goals pins this at 10 minutes "server-enforced, hard cap". The
 * `SESSION_TTL_MS` env can lower it but MUST NOT be able to raise it — an
 * oversized/misconfigured value is clamped here, not trusted.
 */
// Total budget for one upstream report incl. the DNS/TLS fallback (mrd-report-1 §12); never configurable above this.
const REPORT_TIMEOUT_MS = 15_000;

export const CODE_TTL_HARD_CAP_MS = 10 * 60 * 1000;

function envNumber(key: string, fallback: number): number {
  const raw = process.env[key];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function envList(key: string, fallback: string[]): string[] {
  const raw = process.env[key];
  if (!raw) return fallback;
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

function readEnvConfig() {
  return {
    sessionTtlMs: envNumber("SESSION_TTL_MS", 600_000),
    rateLimitWindowMs: envNumber("RATE_LIMIT_WINDOW_MS", 60_000),
    rateLimitMax: envNumber("RATE_LIMIT_MAX", 5),
    registerRateLimitWindowMs: envNumber("REGISTER_RATE_LIMIT_WINDOW_MS", 60_000),
    registerRateLimitMax: envNumber("REGISTER_RATE_LIMIT_MAX", 5),
    // Sec H-1 (review 2026-05-13): WSS bearer-auth per-IP cap. Default
    // 10/min/IP — generous for legitimate NAT'd networks hosting
    // multiple unattended devices, tight enough to gate argon2-verify
    // CPU exhaustion attempts.
    bearerAuthRateLimitWindowMs: envNumber("BEARER_AUTH_RATE_LIMIT_WINDOW_MS", 60_000),
    bearerAuthRateLimitMax: envNumber("BEARER_AUTH_RATE_LIMIT_MAX", 10),
    // Ad-hoc /signal sockets: deadline for register/join, and how many one
    // address may hold open at once (signaling.ts DEFAULT_SOCKET_LIMITS).
    signalRoleDeadlineMs: envNumber("SIGNAL_ROLE_DEADLINE_MS", DEFAULT_SOCKET_LIMITS.roleDeadlineMs),
    signalMaxSocketsPerIp: envNumber("SIGNAL_MAX_SOCKETS_PER_IP", DEFAULT_SOCKET_LIMITS.maxSocketsPerIp),
    allowedOrigins: envList("ALLOWED_ORIGINS", [
      "http://localhost:5173",
      "http://localhost:5174",
      "http://localhost",
      "http://127.0.0.1",
    ]),
  };
}

const REDACT_PATHS = [
  "req.remoteAddress",
  "req.remotePort",
  'req.headers["x-forwarded-for"]',
  'req.headers["x-real-ip"]',
  "req.headers.cookie",
  "req.headers.authorization",
];

// The mailed one-shot tokens (verify, reset, email-change) travel in the
// path. Logged verbatim, every line is a live account-takeover link for
// anyone who can read the logs while the token is unexpired.
const TOKEN_IN_PATH = /^(\/api\/(?:auth\/(?:verify|reset)|me\/email-change)\/)[^/?#]+/;

export function serializeRequest(request: { method: string; url: string }): {
  method: string;
  url: string;
} {
  return { method: request.method, url: request.url.replace(TOKEN_IN_PATH, "$1[redacted]") };
}

const REQ_SERIALIZER = { req: serializeRequest };

function buildLoggerOptions(nodeEnv: string | undefined) {
  const redact = { paths: REDACT_PATHS, remove: true };
  if (nodeEnv !== "production") {
    return {
      level: "debug",
      base: null,
      redact,
      serializers: REQ_SERIALIZER,
      transport: {
        target: "pino-pretty",
        options: { colorize: true, ignore: "pid,hostname" },
      },
    };
  }
  return {
    level: "info",
    base: null,
    redact,
    serializers: REQ_SERIALIZER,
  };
}

export async function createServer(cfg: ServerConfig = {}): Promise<FastifyInstance> {
  // Read env at call-time so tests can override values per-server.
  const env = readEnvConfig();
  // Fail closed: never let a production deploy fall back to the localhost
  // dev allow-list. That list feeds CORS (with credentials:true), the WS
  // upgrade gate, AND TURN-credential issuance — a forgotten ALLOWED_ORIGINS
  // would otherwise reflect cookies and mint TURN creds for http://localhost.
  if (process.env.NODE_ENV === "production" && !process.env.ALLOWED_ORIGINS) {
    throw new Error(
      "ALLOWED_ORIGINS must be set in production — refusing to start with the localhost dev allow-list",
    );
  }
  // Clamp the ad-hoc code TTL to the hard cap regardless of env (see
  // CODE_TTL_HARD_CAP_MS). The browser-session TTL is separate (sessions.ts).
  const codeTtlMs = Math.min(env.sessionTtlMs, CODE_TTL_HARD_CAP_MS);
  const turnSharedSecret = process.env.TURN_SHARED_SECRET ?? "";
  const turnHosts = envList("TURN_HOSTS", []);
  const turnTtlSec = envNumber("TURN_TTL_SEC", 3600);
  const app = Fastify({
    logger: buildLoggerOptions(process.env.NODE_ENV),
    // We run behind exactly one reverse-proxy hop (the cluster's Caddy in
    // production, our own Caddy in standalone), which sets X-Forwarded-For.
    // Without trusting it, req.ip resolves to the proxy's address for every
    // request and the per-IP rate limiters (signaling joins,
    // /turn-credentials, auth endpoints) collapse to a single bucket. We
    // trust by ADDRESS RANGE rather than `true` or a hop count: `true`
    // trusts the ENTIRE client-supplied XFF chain (spoofable — a caller
    // could mint a fresh rate-limit bucket per request), and the numeric
    // hop-count form fails closed since fastify 5.12 (it cannot validate
    // the immediate peer). Private ranges cover the docker-bridge Caddy in
    // every deployment shape; proxy-addr walks the XFF chain right-to-left
    // and stops at the first non-private address, so an attacker-prepended
    // XFF entry is never reached. Bonus over the old `1`: if the backend
    // port is ever published by misconfiguration, a direct public client is
    // NOT trusted at all and its spoofed XFF is ignored outright.
    trustProxy: "loopback, linklocal, uniquelocal",
  });

  await app.register(rateLimitPlugin, { global: true, max: 1000, timeWindow: "1 minute" });

  await app.register(corsPlugin, {
    origin: env.allowedOrigins,
    methods: ["GET", "POST", "PATCH", "DELETE"],
    // The dashboard sends credentials (__Host-auffi_session cookie) on every
    // authenticated request. Without this the browser strips the
    // cookie on cross-origin requests in dev mode.
    credentials: true,
  });

  await app.register(websocketPlugin, {
    options: {
      maxPayload: 65_536,
      verifyClient(info, cb) {
        const origin = info.req.headers.origin as string | undefined;
        if (!origin || !env.allowedOrigins.includes(origin)) {
          // 403 is the correct pre-handshake reject status. 1008 (Policy
          // Violation) is a WebSocket close code, NOT a valid HTTP status —
          // reverse proxies reject the malformed response as 502.
          cb(false, 403, "Origin not allowed");
          return;
        }
        cb(true);
      },
    },
  });

  // Aggregate "are we being used" counter — fires on every successful
  // code mint. ENV-gated (MATOMO_TRACKER_URL + MATOMO_SITE_ID); when the
  // env vars are absent the tracker is a silent no-op. Carries no PII —
  // see src/tracking/matomo.ts and viewer/public/datenschutz.
  const matomo = matomoTrackerFromEnv();
  if (codeTtlMs !== env.sessionTtlMs) {
    app.log.warn(
      { requested: env.sessionTtlMs, cap: CODE_TTL_HARD_CAP_MS },
      "SESSION_TTL_MS exceeds the 10-minute code-TTL hard cap; clamping",
    );
  }
  const store = new SessionStore({
    ttlMs: codeTtlMs,
    isReserved: (code) =>
      db.prepare<[string], { id: string }>("SELECT id FROM devices WHERE id = ?").get(code) !==
      undefined,
    onCodeCreated: (session) => {
      // DB ist die verlaessliche Single-Source-of-Truth fuer die
      // "wie oft wurde ein Code gemintet"-Statistik (plus Verbindungs-
      // ergebnis pro Code). Matomo bleibt als sekundaerer Sink dabei
      // (Aggregat-Dashboard ohne SQL-Zugang).
      outcomes.created(session);
      void matomo.trackCodeCreated();
    },
  });
  const registerCounts: Map<string, RateLimitEntry> = new Map();
  // Unattended-sharer registry: shared between the signaling handler
  // (which registers on a verified bearer auth) and the device DELETE
  // route (which evicts when the owner revokes the device). Live only
  // for the lifetime of this process — restarts drop every connection
  // anyway.
  const unattendedRegistry = new UnattendedRegistry();
  const unattendedSessions = new UnattendedSessions();
  // DB is opened below for the auth/me/device/admin routes; we share
  // the same handle with the signaling Bearer-auth path.
  const ownsDb = cfg.db === undefined;
  const db: Db = cfg.db ?? openDb(cfg.dbPath);
  if (ownsDb) {
    applyMigrations(db, defaultMigrationsDir());
  }
  const outcomes = new CodeOutcomeTracker(db);
  store.setOnSessionRemoved((session) => outcomes.ended(session));

  // Sec H-1: per-IP cap on WSS Bearer-auth attempts (argon2-DoS gate).
  const bearerCounts: Map<string, RateLimitEntry> = new Map();
  // Report-route buckets are declared here (not inside registerReportRoutes)
  // so they are swept alongside the signaling maps below — otherwise they
  // would grow one entry per source IP for the process lifetime.
  const reportSendCounts: Map<string, RateLimitEntry> = new Map();
  const reportPreviewCounts: Map<string, RateLimitEntry> = new Map();
  const countryLookup = openCountryDb(process.env.GEOIP_DB_PATH);
  // Built up-front (not at the registerTurnEndpoint call below) so the
  // signaling handler can mint the SAME ephemeral credentials for
  // unattended sharers asking over their WSS (turn-credentials-request).
  const turnCfg: TurnConfig | null = turnSharedSecret
    ? {
        sharedSecret: turnSharedSecret,
        urls: turnHosts,
        ttlSec: turnTtlSec,
        allowedOrigins: env.allowedOrigins,
        sessionStore: store,
        unattendedSessions,
      }
    : null;
  const attemptCounts = registerSignaling(
    app,
    store,
    { windowMs: env.rateLimitWindowMs, max: env.rateLimitMax },
    undefined,
    undefined,
    { windowMs: env.registerRateLimitWindowMs, max: env.registerRateLimitMax },
    registerCounts,
    {
      db,
      registry: unattendedRegistry,
      sessions: unattendedSessions,
      turnCredentials: turnCfg ? () => makeCredentials(turnCfg) : undefined,
    },
    { windowMs: env.bearerAuthRateLimitWindowMs, max: env.bearerAuthRateLimitMax },
    bearerCounts,
    countryLookup,
    undefined,
    { roleDeadlineMs: env.signalRoleDeadlineMs, maxSocketsPerIp: env.signalMaxSocketsPerIp },
    outcomes,
  );

  const sweepHandle = setInterval(() => {
    const now = Date.now();
    for (const map of [attemptCounts, registerCounts, bearerCounts, reportSendCounts, reportPreviewCounts]) {
      for (const [key, entry] of map) {
        if (entry.resetAt < now) map.delete(key);
      }
    }
    store.sweepExpired(now);
    // Free unattended device slots whose viewer never finished the
    // password step (see PW_ENTRY_TIMEOUT_MS). Closing the abandoned
    // viewer socket + notifying the sharer happens in the onStaleReap
    // callback registered by registerSignaling.
    unattendedSessions.sweepStale(now);
  }, 60_000);
  // Don't hold the Node.js event loop open just for this timer
  // (matches the purge scheduler's pattern below).
  if (typeof sweepHandle.unref === "function") sweepHandle.unref();

  app.addHook("onClose", () => {
    clearInterval(sweepHandle);
  });

  const healthPayload = () => ({
    status: "ok",
    version: process.env.APP_VERSION ?? "dev",
    uptime: Math.floor(process.uptime()),
  });

  app.get("/healthz", async () => healthPayload());
  app.get("/readyz", async () => healthPayload());

  if (!turnCfg) {
    app.log.warn("TURN_SHARED_SECRET not set — /turn-credentials endpoint disabled");
  } else {
    registerTurnEndpoint(app, turnCfg);
  }

  // ── SQLite-backed surfaces: accounts, devices, /me, admin ──────────
  // The DB handle was opened above so the signaling Bearer-auth path
  // can share it. Auth/device/me/admin routes attach here.
  //
  // Before this hook landed, all of these route registrars existed in
  // the codebase but were never invoked from `createServer` — the
  // /api/auth/*, /api/me/*, /api/devices/*, /api/admin/* surfaces were
  // dead code in v0.3.0 (Sec OBS-1, fixed here). End-to-end pairing,
  // the unattended WSS Bearer flow (gh #16/#17), and the dashboard all
  // depend on these being live.
  //
  // Tests pass an in-memory DB (or a pre-seeded handle) via `cfg`. In
  // production we open a file-backed connection from AUFFI_DB_PATH (or
  // the volume-mounted default at /var/lib/auffi/auffi.db) and apply
  // migrations every boot — idempotent if no new files appear.

  const { mailer, accountMailer } = mailerFromEnv();

  decorateRequireSession(app, db);
  decorateRequireAdmin(app, db);

  registerAuthRoutes(app, { db, mailer });
  registerMeRoutes(app, { db, mailer: accountMailer, registry: unattendedRegistry });
  registerDeviceRoutes(app, {
    db,
    registry: unattendedRegistry,
    isAdHocCode: (id) => store.holds(id),
  });
  registerAdminUsersRoutes(app, db, unattendedRegistry);
  registerAdminStatsRoutes(app, db);
  // Empty REPORT_KEY = reporting off (self-hosted forks never report into the
  // MRD tracker by default). The base URL is validated either way so a typo
  // fails the boot instead of the first report.
  const reportBaseUrl = parseReportBaseUrl(process.env.REPORT_BASE_URL);
  const reportKey = (process.env.REPORT_KEY ?? "").trim();
  if (!reportKey) app.log.info("reporting disabled (REPORT_KEY empty)");
  registerReportRoutes(app, {
    client: reportKey
      ? createReportClient({ baseUrl: reportBaseUrl, fallbackUrl: REPORT_FALLBACK_URL, key: reportKey, timeoutMs: REPORT_TIMEOUT_MS })
      : null,
    buildSha: process.env.AUFFI_BUILD_SHA?.trim() || "dev",
    sendCounts: reportSendCounts,
    previewCounts: reportPreviewCounts,
  });
  registerDownloadRoutes(app, db);

  // Promote the configured INITIAL_ADMIN_EMAIL on every boot.
  // Idempotent — if the account doesn't exist yet (first deploy), the
  // next signup will trigger the same check via `maybePromoteToAdmin`.
  const bootstrap = bootstrapInitialAdmin(db);
  if (bootstrap.promoted && bootstrap.email !== null) {
    // The operator's own address, but still PII in a log stream.
    app.log.info({ email: redactEmail(bootstrap.email) }, "promoted initial admin account");
  }

  // Periodic retention purge (gh #19), every 6 h — see `runPurge` for the
  // exact table list (expired sessions / pairings / mail tokens, aged
  // connection_log / audit_log / code_events, recovered rate-limit
  // buckets, abandoned signups).
  // Default: on for production (owns its own DB), off for tests
  // (injected handle), with an explicit `startPurgeScheduler` opt
  // for cases that need the other side (CQ M-31).
  const shouldPurge = cfg.startPurgeScheduler ?? ownsDb;
  if (shouldPurge) {
    const stopPurge = startPurgeScheduler(db, {
      log: (report) => {
        // Don't log when nothing happened; once-per-six-hours of
        // "purge ran, deleted nothing" is just noise.
        if (purgeReportTotal(report) > 0) {
          app.log.info({ purge: report }, "retention purge complete");
        }
      },
      onError: (err) => app.log.warn({ err }, "retention purge failed"),
    });
    app.addHook("onClose", () => {
      stopPurge();
    });
  }

  // Close the DB on shutdown only if we opened it; injected handles
  // belong to the caller.
  if (ownsDb) {
    app.addHook("onClose", () => {
      db.close();
    });
  }

  return app;
}
