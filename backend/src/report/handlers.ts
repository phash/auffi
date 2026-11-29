import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { checkIpRateLimit, type RateLimitConfig, type RateLimitEntry } from "../rate-limit.js";
import type { ReportClient } from "./client.js";
import {
  buildPreview,
  LIMITS,
  resanitize,
  ReportTooLongError,
  type ReportComponent,
  type ReportInput,
  type ReportKind,
  type ReportPreview,
} from "./payload.js";
import { ReportSanitizeError } from "./sanitize.js";
import { truncateUserAgent } from "./user_agent.js";

const BOARD_URL = "https://praxiszeit.mr-development.de/app/bugs?product=auffi";
const KINDS: readonly ReportKind[] = ["bug", "feedback", "crash"];
const COMPONENTS: readonly ReportComponent[] = ["viewer", "website", "dashboard", "sharer"];
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const SHORT_FIELD_MAX = 32;
const EMAIL_MAX = 254;
const SCREENSHOT_MAX_BYTES = 5 * 1024 * 1024;
const UPSTREAM_DETAIL_MAX = 500;
const PREVIEW_BODY_LIMIT = 1024 * 1024;
const SEND_BODY_LIMIT = 8 * 1024 * 1024;

// The client names every screenshot after its type, never after the user's file (which may carry a name).
const IMAGE_TYPES = {
  "image/png": { name: "screenshot.png", magic: [0x89, 0x50, 0x4e, 0x47] },
  "image/jpeg": { name: "screenshot.jpg", magic: [0xff, 0xd8, 0xff] },
} as const;
const SCREENSHOT_NAMES: readonly string[] = Object.values(IMAGE_TYPES).map((t) => t.name);
const SHARER_TOKEN = /^[A-Za-z0-9._+-]{1,32}$/;

const DEFAULT_SEND_LIMIT: RateLimitConfig = { windowMs: 60 * 60_000, max: 5 };
const DEFAULT_PREVIEW_LIMIT: RateLimitConfig = { windowMs: 10 * 60_000, max: 30 };

export interface ReportRoutesOptions {
  /** `null` = no REPORT_KEY configured: preview works, send answers 503. */
  client: ReportClient | null;
  buildSha: string;
  now?: () => Date;
  sendLimit?: RateLimitConfig;
  previewLimit?: RateLimitConfig;
  /** Injectable bucket stores so the server can sweep them periodically. */
  sendCounts?: Map<string, RateLimitEntry>;
  previewCounts?: Map<string, RateLimitEntry>;
}

class BadRequest extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

type Obj = Record<string, unknown>;

function asObject(v: unknown, what: string): Obj {
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    throw new BadRequest("bad-body", `${what} must be an object`);
  }
  return v as Obj;
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[], code: string): T {
  if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) {
    throw new BadRequest(code, `${code.replace("bad-", "")} must be one of: ${allowed.join(", ")}`);
  }
  return v as T;
}

function str(v: unknown, code: string, max: number, opts: { empty?: boolean } = {}): string {
  if (typeof v !== "string" || (!opts.empty && v.trim() === "") || v.length > max) {
    throw new BadRequest(code, `${code.replace("bad-", "")} must be a string of at most ${max} characters`);
  }
  return v;
}

function optStr(v: unknown, code: string, max: number): string | undefined {
  if (v === undefined || v === null) return undefined;
  return str(v, code, max, { empty: true });
}

function installId(v: unknown, code: string): string {
  if (typeof v !== "string" || !UUID_V4.test(v)) throw new BadRequest(code, "installId must be a UUIDv4");
  return v;
}

function contactEmail(v: unknown, code: string): string | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string" || v.length > EMAIL_MAX || !EMAIL_SHAPE.test(v.trim())) {
    throw new BadRequest(code, "contact email is not a valid address");
  }
  return v.trim();
}

function sharerToken(v: unknown, code: string): string {
  if (typeof v !== "string" || !SHARER_TOKEN.test(v)) {
    throw new BadRequest(code, `${code.replace("bad-", "")} must be 1-32 characters of A-Z a-z 0-9 . _ + -`);
  }
  return v;
}

// Only the sharer supplies app version and os; for web components the server derives both.
function serverSide(
  component: ReportComponent,
  ua: string | undefined,
  sha: string,
  supplied: { appVersion: unknown; os: unknown },
): { appVersion: string; os: string } {
  if (component === "sharer") {
    return { appVersion: sharerToken(supplied.appVersion, "bad-app-version"), os: sharerToken(supplied.os, "bad-os") };
  }
  return { appVersion: `web-${sha}`, os: truncateUserAgent(ua).slice(0, SHORT_FIELD_MAX) };
}

function attachmentName(v: unknown): string {
  if (typeof v !== "string" || !SCREENSHOT_NAMES.includes(v)) {
    throw new BadRequest("bad-attachment", `attachment name must be one of: ${SCREENSHOT_NAMES.join(", ")}`);
  }
  return v;
}

function parsePreviewInput(raw: unknown, ua: string | undefined, sha: string): ReportInput {
  const b = asObject(raw, "body");
  const component = oneOf(b.component, COMPONENTS, "bad-component");
  const { appVersion, os } = serverSide(component, ua, sha, { appVersion: b.appVersion, os: b.os });

  let log: string[] | undefined;
  if (b.log !== undefined && b.log !== null) {
    if (!Array.isArray(b.log) || b.log.some((l) => typeof l !== "string")) {
      throw new BadRequest("bad-log", "log must be an array of strings");
    }
    log = b.log as string[];
  }
  let attachment: ReportInput["attachment"];
  if (b.attachment !== undefined && b.attachment !== null) {
    const a = asObject(b.attachment, "attachment");
    const size = a.size;
    if (typeof size !== "number" || !Number.isInteger(size) || size < 0 || size > SCREENSHOT_MAX_BYTES) {
      throw new BadRequest("bad-attachment", "attachment size must be an integer within the screenshot limit");
    }
    attachment = { name: attachmentName(a.name), size };
  }
  return {
    kind: oneOf(b.kind, KINDS, "bad-kind"),
    title: str(b.title, "bad-title", LIMITS.title),
    text: str(b.text, "bad-text", LIMITS.text, { empty: true }),
    component,
    appVersion,
    os,
    installId: installId(b.installId, "bad-install-id"),
    contactEmail: contactEmail(b.contactEmail, "bad-contact-email"),
    page: optStr(b.page, "bad-page", 2000),
    lastError: optStr(b.lastError, "bad-last-error", 20_000),
    log,
    attachment,
  };
}

interface SendInput {
  preview: ReportPreview;
  screenshot?: { name: string; mime: keyof typeof IMAGE_TYPES; bytes: Buffer };
}

function parseScreenshot(raw: unknown): SendInput["screenshot"] {
  if (raw === undefined || raw === null) return undefined;
  const s = asObject(raw, "screenshot");
  const mime = oneOf(s.mime, Object.keys(IMAGE_TYPES) as (keyof typeof IMAGE_TYPES)[], "bad-screenshot");
  const data = str(s.dataBase64, "bad-screenshot", SEND_BODY_LIMIT);
  const spec = IMAGE_TYPES[mime];
  if (s.name !== spec.name || !BASE64.test(data)) {
    throw new BadRequest("bad-screenshot", "screenshot name, type or encoding is invalid");
  }
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  if ((data.length * 3) / 4 - padding > SCREENSHOT_MAX_BYTES) throw new PayloadTooLarge();
  const bytes = Buffer.from(data, "base64");
  if (!spec.magic.every((m, i) => bytes[i] === m)) {
    throw new BadRequest("bad-screenshot", "screenshot content does not match its type");
  }
  return { name: spec.name, mime, bytes };
}

class PayloadTooLarge extends Error {}

function parseSendInput(raw: unknown, ua: string | undefined, sha: string): SendInput {
  const b = asObject(raw, "body");
  const p = asObject(b.preview, "preview");
  const f = asObject(p.fields, "preview.fields");
  if (f.protocol !== "mrd-report-1" || f.product !== "auffi" || f.channel !== "stable") {
    throw new BadRequest("bad-fields", "protocol, product and channel are fixed");
  }
  const component = oneOf(f.component, COMPONENTS, "bad-component");
  const { appVersion, os } = serverSide(component, ua, sha, { appVersion: f.app_version, os: f.os });
  const email = contactEmail(f.contact_email, "bad-contact-email");

  if (typeof p.title !== "string" || typeof p.description !== "string") {
    throw new BadRequest("bad-preview", "preview title and description must be strings");
  }
  // Cheap guards ahead of the sanitizer; a genuine preview is within these. resanitize makes the exact check.
  if (p.title.length > LIMITS.title * 2 || p.description.length > LIMITS.description) throw new ReportTooLongError();
  const { title, description } = p as { title: string; description: string };

  const preview: ReportPreview = {
    title,
    description,
    fields: {
      protocol: "mrd-report-1",
      product: "auffi",
      kind: oneOf(f.kind, KINDS, "bad-kind"),
      component,
      app_version: appVersion,
      os,
      channel: "stable",
      install_id: installId(f.install_id, "bad-install-id"),
      ...(email ? { contact_email: email } : {}),
    },
    credential: "mrk_auffi_… (nicht angezeigt)",
  };
  return { preview, screenshot: parseScreenshot(b.screenshot) };
}

function replyError(reply: FastifyReply, e: unknown): FastifyReply {
  if (e instanceof BadRequest) return reply.status(400).send({ error: e.code, message: e.message });
  if (e instanceof ReportTooLongError) return reply.status(400).send({ error: "too-long", message: e.message });
  if (e instanceof PayloadTooLarge) return reply.status(413).send({ error: "too-large" });
  if (e instanceof ReportSanitizeError) return reply.status(422).send({ error: "unsanitizable" });
  throw e;
}

export function registerReportRoutes(app: FastifyInstance, opts: ReportRoutesOptions): void {
  const { client, buildSha } = opts;
  const now = opts.now ?? (() => new Date());
  const sendCfg = opts.sendLimit ?? DEFAULT_SEND_LIMIT;
  const previewCfg = opts.previewLimit ?? DEFAULT_PREVIEW_LIMIT;
  const sendCounts = opts.sendCounts ?? new Map<string, RateLimitEntry>();
  const previewCounts = opts.previewCounts ?? new Map<string, RateLimitEntry>();

  // Scoped so the body-limit rejection reports the documented contract instead of Fastify's default shape,
  // and so no framework error path can put a request body into a log line.
  app.register(async (scope) => {
    scope.setErrorHandler((err: FastifyError, req, reply) => {
      if (err.statusCode === 413) return reply.status(413).send({ error: "too-large" });
      if (err.statusCode !== undefined && err.statusCode >= 400 && err.statusCode < 500) {
        return reply.status(err.statusCode).send({ error: "bad-request", message: "request body is malformed" });
      }
      req.log.error({ code: err.code }, "report route failed");
      return reply.status(500).send({ error: "internal" });
    });

    scope.post(
      "/api/report/preview",
      {
        bodyLimit: PREVIEW_BODY_LIMIT,
        onRequest: async (req: FastifyRequest, reply: FastifyReply) => {
          if (!checkIpRateLimit(req.ip, previewCounts, previewCfg)) {
            return reply.status(429).send({ error: "rate-limited" });
          }
        },
      },
      async (req, reply) => {
        try {
          const input = parsePreviewInput(req.body, req.headers["user-agent"], buildSha);
          return reply.status(200).send(buildPreview(input, now()));
        } catch (e) {
          return replyError(reply, e);
        }
      },
    );

    scope.post(
      "/api/report/send",
      {
        bodyLimit: SEND_BODY_LIMIT,
        onRequest: async (req: FastifyRequest, reply: FastifyReply) => {
          if (client === null) return reply.status(503).send({ error: "report-disabled" });
          if (!checkIpRateLimit(req.ip, sendCounts, sendCfg)) {
            return reply.status(429).send({ error: "rate-limited" });
          }
        },
      },
      async (req, reply) => {
        if (client === null) return reply.status(503).send({ error: "report-disabled" });
        try {
          const { preview, screenshot } = parseSendInput(req.body, req.headers["user-agent"], buildSha);
          const { title, description } = resanitize(preview);
          const result = await client.send(
            { ...preview, title, description },
            screenshot && { name: screenshot.name, mime: screenshot.mime, bytes: screenshot.bytes },
          );
          if (result.ok) return reply.status(201).send({ ref: result.ref, boardUrl: BOARD_URL });
          req.log.warn({ upstreamStatus: result.status }, "report upstream failed");
          return reply.status(502).send({
            error: "upstream",
            status: result.status,
            ...(result.detail === undefined ? {} : { detail: result.detail.slice(0, UPSTREAM_DETAIL_MAX) }),
          });
        } catch (e) {
          return replyError(reply, e);
        }
      },
    );
  });
}
