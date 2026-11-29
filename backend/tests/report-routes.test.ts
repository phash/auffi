import Fastify, { type FastifyInstance } from "fastify";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerReportRoutes } from "../src/report/handlers.js";
import type { ReportClient } from "../src/report/client.js";
import type { ReportPreview } from "../src/report/payload.js";
import { createServer } from "../src/server.js";
import type { RateLimitEntry } from "../src/rate-limit.js";

vi.mock("../src/report/sanitize.js", async (importActual) => {
  const actual = await importActual<typeof import("../src/report/sanitize.js")>();
  return {
    ...actual,
    sanitizeReportText(text: string): string {
      if (text.includes("TRIGGER-UNSANITIZABLE")) throw new actual.ReportSanitizeError();
      return actual.sanitizeReportText(text);
    },
  };
});

const INSTALL_ID = "0b8e3f56-6f4c-4d0e-9a3b-1f2e3d4c5b6a";
const CHROME_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const NOW = new Date("2026-11-29T10:00:00.000Z");

type SendCall = { preview: ReportPreview; attachment?: { name: string; mime: string; bytes: Uint8Array } };

function stubClient(result: Awaited<ReturnType<ReportClient["send"]>> = { ok: true, ref: "AUF-42" }) {
  const calls: SendCall[] = [];
  const client: ReportClient = {
    async send(preview, attachment) {
      calls.push({ preview, attachment });
      return result;
    },
  };
  return { client, calls };
}

let app: FastifyInstance | null = null;
afterEach(async () => {
  await app?.close();
  app = null;
});

async function build(
  client: ReportClient | null,
  extra: Partial<Parameters<typeof registerReportRoutes>[1]> = {},
  logger: ConstructorParameters<typeof Writable>[0] | false = false,
): Promise<FastifyInstance> {
  app = Fastify(logger ? { logger: { level: "debug", stream: new Writable(logger) } } : {});
  registerReportRoutes(app, { client, buildSha: "abc1234", now: () => NOW, ...extra });
  await app.ready();
  return app;
}

const previewBody = (over: Record<string, unknown> = {}) => ({
  kind: "bug",
  title: "Verbindung bricht ab",
  text: "Nach dem Akzeptieren friert das Bild ein.",
  component: "viewer",
  installId: INSTALL_ID,
  ...over,
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

async function previewOf(a: FastifyInstance, over: Record<string, unknown> = {}) {
  const res = await a.inject({
    method: "POST",
    url: "/api/report/preview",
    headers: { "user-agent": CHROME_UA },
    payload: previewBody(over),
  });
  expect(res.statusCode).toBe(200);
  return res.json<ReportPreview>();
}

const sendBody = (preview: ReportPreview, extra: Record<string, unknown> = {}) => ({
  preview: { title: preview.title, description: preview.description, fields: preview.fields },
  ...extra,
});

describe("POST /api/report/preview", () => {
  it("returns sanitized payload with web-<sha> app_version and UA-derived os", async () => {
    const a = await build(null);
    const res = await a.inject({
      method: "POST",
      url: "/api/report/preview",
      headers: { "user-agent": CHROME_UA },
      payload: previewBody({ text: "Mail an max@example.com bitte", appVersion: "9.9.9", os: "evil", page: "/x?code=123-456-789" }),
    });
    expect(res.statusCode).toBe(200);
    const p = res.json<ReportPreview>();
    expect(p.fields).toMatchObject({
      protocol: "mrd-report-1",
      product: "auffi",
      kind: "bug",
      component: "viewer",
      app_version: "web-abc1234",
      os: "Chrome/Linux",
      install_id: INSTALL_ID,
    });
    expect(p.description).not.toContain("max@example.com");
    expect(p.description).toContain("Produkt: Auffi web-abc1234 (stable)");
    expect(p.description).toContain("Zeit: 2026-11-29T10:00:00Z");
    expect(p.description).toMatch(/^Seite: \/x$/m);
    expect(p.credential).toBe("mrk_auffi_… (nicht angezeigt)");
  });

  it("lets only the sharer supply appVersion and os", async () => {
    const a = await build(null);
    const p = await previewOf(a, { component: "sharer", appVersion: "0.9.0", os: "linux-x86_64" });
    expect(p.fields.app_version).toBe("0.9.0");
    expect(p.fields.os).toBe("linux-x86_64");
    expect(p.description).toContain("Installationsart: desktop");
  });

  it.each(["screenshot.png", "screenshot.jpg"])("accepts the attachment name %s", async (name) => {
    const a = await build(null);
    const p = await previewOf(a, { attachment: { name, size: 10 } });
    expect(p.attachment).toEqual({ name, size: 10 });
  });

  it.each([
    ["appVersion", { appVersion: "0.8.0 (Hans)", os: "linux" }, "bad-app-version"],
    ["os", { appVersion: "0.8.0", os: "linux/Hans" }, "bad-os"],
  ])("names the rejected sharer %s in the error code", async (_n, over, code) => {
    const a = await build(null);
    const res = await a.inject({ method: "POST", url: "/api/report/preview", payload: previewBody({ component: "sharer", ...over }) });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: code });
  });

  it("rejects a sharer preview without appVersion/os", async () => {
    const a = await build(null);
    const res = await a.inject({ method: "POST", url: "/api/report/preview", payload: previewBody({ component: "sharer" }) });
    expect(res.statusCode).toBe(400);
  });

  it.each([
    ["non-UUID installId", { installId: "not-a-uuid" }],
    ["unknown component", { component: "toaster" }],
    ["unknown kind", { kind: "praise" }],
    ["text > 4000", { text: "x".repeat(4001) }],
    ["missing title", { title: "" }],
    ["title > 200", { title: "t".repeat(201) }],
    ["bad contactEmail", { contactEmail: "no-at-sign" }],
    ["non-string log line", { log: ["ok", 5] }],
    ["bad attachment size", { attachment: { name: "screenshot.png", size: -1 } }],
    ["attachment named after the user's file", { attachment: { name: "Screenshot (1).png", size: 10 } }],
    ["attachment with a .jpeg name", { attachment: { name: "screenshot.jpeg", size: 10 } }],
    ["sharer appVersion with free text", { component: "sharer", appVersion: "0.8.0 max@example.com", os: "linux" }],
    ["sharer os with a space", { component: "sharer", appVersion: "0.8.0", os: "linux x86_64" }],
    ["sharer os over 32 chars", { component: "sharer", appVersion: "0.8.0", os: "o".repeat(33) }],
  ])("rejects %s with 400", async (_n, over) => {
    const a = await build(null);
    const res = await a.inject({ method: "POST", url: "/api/report/preview", payload: previewBody(over) });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: expect.any(String), message: expect.any(String) });
  });

  it("masks a real sharer log tail", async () => {
    const a = await build(null);
    const log = [
      "[start_streaming] enter monitor_id=1 session_code=123-456-789 os=linux arch=x86_64 v0.8.0",
      "[local-ice] candidate:1 1 udp 2130706431 192.168.178.20 50123 typ host",
      "[heartbeat] sending Bearer q8Vd2xLpW9nRt4KsYb7MzA3h.sig",
      "[ice-state] connected",
    ];
    const p = await previewOf(a, { component: "sharer", appVersion: "0.8.0", os: "linux-x86_64", log });
    expect(p.description).toContain("Protokoll (bereinigt, letzte 4 Zeilen):");
    expect(p.description).toContain("[ice-state] connected");
    expect(p.description).not.toContain("123-456-789");
    expect(p.description).not.toContain("192.168.178.20");
    expect(p.description).not.toContain("q8Vd2xLpW9nRt4KsYb7MzA3h");
  });

  it("answers 422 when the text cannot be sanitized", async () => {
    const a = await build(null);
    const res = await a.inject({
      method: "POST",
      url: "/api/report/preview",
      payload: previewBody({ text: "TRIGGER-UNSANITIZABLE" }),
    });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({ error: "unsanitizable" });
  });

  it("limits preview to 30 per 10 minutes per /64", async () => {
    const a = await build(null, { previewLimit: { windowMs: 600_000, max: 2 } });
    const post = (remoteAddress: string) =>
      a.inject({ method: "POST", url: "/api/report/preview", remoteAddress, payload: previewBody() });
    expect((await post("2001:db8:1:2:aaaa::1")).statusCode).toBe(200);
    expect((await post("2001:db8:1:2:bbbb::2")).statusCode).toBe(200);
    expect((await post("2001:db8:1:2:cccc::3")).statusCode).toBe(429);
    expect((await post("2001:db8:1:3::1")).statusCode).toBe(200);
  });

  it("does not require the report key", async () => {
    const a = await build(null);
    expect((await a.inject({ method: "POST", url: "/api/report/preview", payload: previewBody() })).statusCode).toBe(200);
  });
});

describe("POST /api/report/send", () => {
  it("forwards resanitized strings to the client", async () => {
    const { client, calls } = stubClient();
    const a = await build(client);
    const p = await previewOf(a);
    const res = await a.inject({
      method: "POST",
      url: "/api/report/send",
      headers: { "user-agent": CHROME_UA },
      payload: {
        preview: {
          title: "Titel von 84.173.12.9",
          description: `${p.description}\nnoch eine Zeile mit max@example.com`,
          fields: p.fields,
        },
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ ref: "AUF-42", boardUrl: "https://praxiszeit.mr-development.de/app/bugs?product=auffi" });
    expect(calls).toHaveLength(1);
    expect(calls[0].preview.title).not.toContain("84.173.12.9");
    expect(calls[0].preview.description).not.toContain("max@example.com");
    expect(calls[0].preview.fields).toEqual(p.fields);
    expect(calls[0].attachment).toBeUndefined();
  });

  it("rebuilds fields from validated values and drops unknown keys", async () => {
    const { client, calls } = stubClient();
    const a = await build(client);
    const p = await previewOf(a);
    const res = await a.inject({
      method: "POST",
      url: "/api/report/send",
      headers: { "user-agent": CHROME_UA },
      payload: {
        preview: {
          title: p.title,
          description: p.description,
          fields: {
            ...p.fields,
            app_version: "forged",
            os: "forged",
            extra_key: "x",
            credential: "mrk_auffi_stolen",
            contact_email: "max@example.com",
          },
        },
      },
    });
    expect(res.statusCode).toBe(201);
    expect(calls[0].preview.fields).toEqual({ ...p.fields, contact_email: "max@example.com" });
    expect(calls[0].preview).not.toHaveProperty("attachment");
  });

  it("keeps sharer-supplied app_version and os", async () => {
    const { client, calls } = stubClient();
    const a = await build(client);
    const p = await previewOf(a, { component: "sharer", appVersion: "0.9.0", os: "windows-x86_64" });
    await a.inject({ method: "POST", url: "/api/report/send", payload: sendBody(p) });
    expect(calls[0].preview.fields).toMatchObject({ app_version: "0.9.0", os: "windows-x86_64" });
  });

  it.each([
    ["wrong protocol", { protocol: "mrd-report-2" }],
    ["wrong product", { product: "other" }],
    ["unknown component", { component: "toaster" }],
    ["unknown kind", { kind: "x" }],
    ["non-UUID install_id", { install_id: "nope" }],
    ["bad contact_email", { contact_email: "a b@c" }],
    ["overlong contact_email", { contact_email: `${"a".repeat(250)}@x.de` }],
    ["overlong os", { component: "sharer", os: "o".repeat(33) }],
    ["sharer os with a space", { component: "sharer", app_version: "0.8.0", os: "linux x86_64" }],
    ["sharer app_version with free text", { component: "sharer", app_version: "a@b.de x", os: "linux" }],
  ])("rejects %s with 400", async (_n, over) => {
    const { client, calls } = stubClient();
    const a = await build(client);
    const p = await previewOf(a);
    const res = await a.inject({
      method: "POST",
      url: "/api/report/send",
      payload: { preview: { title: p.title, description: p.description, fields: { ...p.fields, ...over } } },
    });
    expect(res.statusCode).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("rejects an over-long description with 400 too-long", async () => {
    const { client, calls } = stubClient();
    const a = await build(client);
    const p = await previewOf(a);
    const res = await a.inject({
      method: "POST",
      url: "/api/report/send",
      payload: sendBody({ ...p, description: "x ".repeat(10001) }),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: "too-long" });
    expect(calls).toHaveLength(0);
  });

  it("answers 422 when a string cannot be sanitized", async () => {
    const { client, calls } = stubClient();
    const a = await build(client);
    const p = await previewOf(a);
    const res = await a.inject({
      method: "POST",
      url: "/api/report/send",
      payload: sendBody({ ...p, title: "TRIGGER-UNSANITIZABLE" }),
    });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({ error: "unsanitizable" });
    expect(calls).toHaveLength(0);
  });

  it("send without key returns 503 and makes no request", async () => {
    const a = await build(null);
    const p = await previewOf(a);
    const res = await a.inject({ method: "POST", url: "/api/report/send", payload: sendBody(p) });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: "report-disabled" });
  });

  it("limits send to 5 per hour per /64", async () => {
    const { client, calls } = stubClient();
    const a = await build(client);
    const p = await previewOf(a);
    const post = (remoteAddress: string) =>
      a.inject({ method: "POST", url: "/api/report/send", remoteAddress, payload: sendBody(p) });
    for (let i = 0; i < 4; i++) expect((await post(`2001:db8:1:2:${i + 1}::1`)).statusCode).toBe(201);
    expect((await post("2001:db8:1:2:ffff::9")).statusCode).toBe(201);
    const sixth = await post("2001:db8:1:2:eeee::7");
    expect(sixth.statusCode).toBe(429);
    expect(sixth.json()).toEqual({ error: "rate-limited" });
    expect(calls).toHaveLength(5);
  });

  it("shares injected bucket maps so the server can sweep them", async () => {
    const sendCounts = new Map<string, RateLimitEntry>();
    const { client } = stubClient();
    const a = await build(client, { sendCounts });
    const p = await previewOf(a);
    await a.inject({ method: "POST", url: "/api/report/send", payload: sendBody(p) });
    expect(sendCounts.size).toBe(1);
  });

  it("forwards a PNG screenshot with its bytes", async () => {
    const { client, calls } = stubClient();
    const a = await build(client);
    const p = await previewOf(a);
    const res = await a.inject({
      method: "POST",
      url: "/api/report/send",
      payload: sendBody(p, { screenshot: { name: "screenshot.png", mime: "image/png", dataBase64: PNG.toString("base64") } }),
    });
    expect(res.statusCode).toBe(201);
    expect(calls[0].attachment).toMatchObject({ name: "screenshot.png", mime: "image/png" });
    expect(Buffer.from(calls[0].attachment!.bytes).equals(PNG)).toBe(true);
  });

  it("forwards a JPEG screenshot", async () => {
    const { client, calls } = stubClient();
    const a = await build(client);
    const p = await previewOf(a);
    const res = await a.inject({
      method: "POST",
      url: "/api/report/send",
      payload: sendBody(p, { screenshot: { name: "screenshot.jpg", mime: "image/jpeg", dataBase64: JPEG.toString("base64") } }),
    });
    expect(res.statusCode).toBe(201);
    expect(calls[0].attachment?.mime).toBe("image/jpeg");
  });

  it("rejects oversized screenshot", async () => {
    const { client, calls } = stubClient();
    const a = await build(client);
    const p = await previewOf(a);
    const big = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]);
    const res = await a.inject({
      method: "POST",
      url: "/api/report/send",
      payload: sendBody(p, { screenshot: { name: "screenshot.png", mime: "image/png", dataBase64: big.toString("base64") } }),
    });
    expect(res.statusCode).toBe(413);
    expect(res.json()).toEqual({ error: "too-large" });
    expect(calls).toHaveLength(0);
  });

  it("answers a body above the 8 MiB limit with 413 too-large", async () => {
    const { client, calls } = stubClient();
    const a = await build(client);
    const p = await previewOf(a);
    const res = await a.inject({
      method: "POST",
      url: "/api/report/send",
      payload: sendBody(p, { screenshot: { name: "screenshot.png", mime: "image/png", dataBase64: "A".repeat(9 * 1024 * 1024) } }),
    });
    expect(res.statusCode).toBe(413);
    expect(res.json()).toEqual({ error: "too-large" });
    expect(calls).toHaveLength(0);
  });

  it.each([
    ["wrong magic bytes", { name: "screenshot.png", mime: "image/png", dataBase64: Buffer.from("GIF89a....").toString("base64") }],
    ["png bytes under jpeg mime", { name: "screenshot.jpg", mime: "image/jpeg", dataBase64: PNG.toString("base64") }],
    ["unsupported mime", { name: "screenshot.gif", mime: "image/gif", dataBase64: PNG.toString("base64") }],
    ["unsafe name", { name: "../../x.png", mime: "image/png", dataBase64: PNG.toString("base64") }],
    ["the user's file name", { name: "Screenshot (3).png", mime: "image/png", dataBase64: PNG.toString("base64") }],
    ["a plain other name", { name: "bild.png", mime: "image/png", dataBase64: PNG.toString("base64") }],
    ["a .jpeg name", { name: "screenshot.jpeg", mime: "image/jpeg", dataBase64: JPEG.toString("base64") }],
    ["name/mime mismatch", { name: "screenshot.jpg", mime: "image/png", dataBase64: PNG.toString("base64") }],
    ["invalid base64", { name: "screenshot.png", mime: "image/png", dataBase64: "###" }],
    ["empty data", { name: "screenshot.png", mime: "image/png", dataBase64: "" }],
  ])("rejects screenshot with %s (400)", async (_n, screenshot) => {
    const { client, calls } = stubClient();
    const a = await build(client);
    const p = await previewOf(a);
    const res = await a.inject({ method: "POST", url: "/api/report/send", payload: sendBody(p, { screenshot }) });
    expect(res.statusCode).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("upstream failure → 502 with status/detail, detail capped at 500 chars", async () => {
    const { client } = stubClient({ ok: false, status: 429, detail: "d".repeat(900) });
    const a = await build(client);
    const p = await previewOf(a);
    const res = await a.inject({ method: "POST", url: "/api/report/send", payload: sendBody(p) });
    expect(res.statusCode).toBe(502);
    const body = res.json<{ error: string; status: number; detail: string }>();
    expect(body.error).toBe("upstream");
    expect(body.status).toBe(429);
    expect(body.detail).toHaveLength(500);
  });

  it("upstream failure without response → 502 status null, no detail", async () => {
    const { client } = stubClient({ ok: false, status: null });
    const a = await build(client);
    const p = await previewOf(a);
    const res = await a.inject({ method: "POST", url: "/api/report/send", payload: sendBody(p) });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: "upstream", status: null });
  });

  it("rejects a malformed body with 400", async () => {
    const { client } = stubClient();
    const a = await build(client);
    const res = await a.inject({ method: "POST", url: "/api/report/send", payload: { preview: "x" } });
    expect(res.statusCode).toBe(400);
  });
});

describe("report logging", () => {
  it("never logs title, description or email", async () => {
    const chunks: string[] = [];
    const { client } = stubClient({ ok: false, status: 500, detail: "UPSTREAMDETAIL" });
    const a = await build(client, {}, {
      write(chunk: Buffer, _enc: string, cb: () => void) {
        chunks.push(chunk.toString());
        cb();
      },
    });
    const markers = { title: "MARKERTITLE9a1", text: "MARKERTEXT7b2", email: "markermail7c3@example.org" };
    const prev = await a.inject({
      method: "POST",
      url: "/api/report/preview",
      payload: previewBody({ title: markers.title, text: markers.text, contactEmail: markers.email }),
    });
    const p = prev.json<ReportPreview>();
    await a.inject({ method: "POST", url: "/api/report/send", payload: sendBody(p) });
    await a.inject({ method: "POST", url: "/api/report/send", payload: { preview: { title: markers.title } } });
    const logged = chunks.join("");
    expect(logged).toContain("/api/report/send");
    for (const m of Object.values(markers)) expect(logged).not.toContain(m);
    expect(logged).not.toContain("UPSTREAMDETAIL");
  });
});

describe("removed feedback surface", () => {
  it("GET /api/feedback and /api/admin/feedback are gone (404)", async () => {
    const dbApp = await createServer({ dbPath: ":memory:" });
    try {
      for (const [method, url] of [
        ["POST", "/api/feedback"],
        ["GET", "/api/admin/feedback"],
        ["PATCH", "/api/admin/feedback/1"],
        ["DELETE", "/api/admin/feedback/1"],
        ["POST", "/api/admin/feedback/1/reply"],
      ] as const) {
        const res = await dbApp.inject({ method, url, payload: method === "GET" ? undefined : {} });
        expect(res.statusCode, `${method} ${url}`).toBe(404);
      }
    } finally {
      await dbApp.close();
    }
  });
});
