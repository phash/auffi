import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { JSDOM } from "jsdom";

// report-dialog.js is a classic script shared by the static pages, the viewer
// app, the dashboard and the sharer. Each test gets its own JSDOM so the
// document-level click delegation and the in-memory install id of one test
// never leak into the next.

const SRC = readFileSync(resolve(__dirname, "../public/report-dialog.js"), "utf-8");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const PREVIEW = {
  title: "Bild bleibt schwarz",
  description:
    "Nach <b>Verbinden</b> & warten bleibt alles schwarz.\n\n---- Kontext (automatisch) ----\nProdukt: Auffi web-abc123 (stable)\nKomponente: website",
  fields: {
    protocol: "mrd-report-1",
    product: "auffi",
    kind: "bug",
    component: "website",
    app_version: "web-abc123",
    os: "Firefox/Linux",
    channel: "stable",
    install_id: "3f0c1a52-8b1e-4c7d-9a2f-0e6b5d4c3b2a",
  },
  credential: "mrk_auffi_… (nicht angezeigt)",
};

type Reply = { status: number; body?: unknown } | Error | Promise<{ status: number; body?: unknown }>;

function deferred(): { promise: Promise<{ status: number; body?: unknown }>; resolve(v: { status: number; body?: unknown }): void } {
  let resolve!: (v: { status: number; body?: unknown }) => void;
  const promise = new Promise<{ status: number; body?: unknown }>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

interface Env {
  window: JSDOM["window"];
  document: Document;
  fetch: ReturnType<typeof vi.fn>;
  bodies(path: string): Record<string, unknown>[];
}

function setup(opts: { lang?: string; replies?: Reply[]; before?: (w: JDOMWindow) => void } = {}): Env {
  const dom = new JSDOM(
    `<!doctype html><html lang="${opts.lang ?? "de"}"><body><footer><button type="button" data-auffi-report>Problem melden</button></footer></body></html>`,
    { url: "https://auffi.app/download/?x=1", runScripts: "outside-only", pretendToBeVisual: true },
  );
  const replies = [...(opts.replies ?? [])];
  const fetch = vi.fn(async (_url: string, _init: { body: string }) => {
    const next = replies.shift();
    if (next === undefined) throw new Error("unexpected fetch");
    if (next instanceof Error) throw next;
    const r = await next;
    return { status: r.status, json: async () => r.body };
  });
  (dom.window as unknown as { fetch: unknown }).fetch = fetch;
  opts.before?.(dom.window);
  dom.window.eval(SRC);
  return {
    window: dom.window,
    document: dom.window.document,
    fetch,
    bodies: (path) =>
      fetch.mock.calls
        .filter((c) => String(c[0]) === path)
        .map((c) => JSON.parse(c[1].body)),
  };
}
type JDOMWindow = JSDOM["window"];

function q<T extends Element = HTMLElement>(env: Env, sel: string): T {
  const el = env.document.querySelector<T>(sel);
  if (!el) throw new Error(`missing ${sel}`);
  return el;
}

function openFromFooter(env: Env): HTMLElement {
  q(env, "[data-auffi-report]").click();
  return q(env, ".auffi-report-dialog");
}

function type(env: Env, sel: string, value: string): void {
  const el = q<HTMLInputElement>(env, sel);
  el.value = value;
  el.dispatchEvent(new env.window.Event("input", { bubbles: true }));
}

async function fillAndPreview(env: Env, title = "Bild bleibt schwarz"): Promise<void> {
  type(env, "#auffi-report-title-input", title);
  type(env, "#auffi-report-text", "Nach Verbinden bleibt alles schwarz.");
  q(env, "[data-report-action=preview]").click();
  await vi.waitFor(() => expect(env.document.querySelector(".auffi-report-pre")).not.toBeNull());
}

async function toSendResult(env: Env): Promise<HTMLElement> {
  await fillAndPreview(env);
  q(env, "[data-report-action=send]").click();
  await vi.waitFor(() =>
    expect(env.document.querySelector("[data-report-view=result],[data-report-view=failure]")).not.toBeNull(),
  );
  return q(env, ".auffi-report-dialog");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("report dialog", () => {
  it("opens without login and posts preview with installId", async () => {
    const env = setup({ replies: [{ status: 200, body: PREVIEW }] });
    const dialog = openFromFooter(env);
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const labelled = dialog.getAttribute("aria-labelledby") ?? "";
    expect(env.document.getElementById(labelled)?.textContent).toBe("Problem melden");
    await fillAndPreview(env);
    expect(env.fetch).toHaveBeenCalledTimes(1);
    expect(String(env.fetch.mock.calls[0][0])).toBe("/api/report/preview");
    const [body] = env.bodies("/api/report/preview");
    expect(body).toMatchObject({
      kind: "bug",
      title: "Bild bleibt schwarz",
      text: "Nach Verbinden bleibt alles schwarz.",
      component: "website",
      page: "/download/",
    });
    expect(String(body.installId)).toMatch(UUID);
    expect(body).not.toHaveProperty("log");
    expect(body).not.toHaveProperty("contactEmail");
    expect(env.window.localStorage.getItem("auffi_report_install_id")).toBe(body.installId);
  });

  it("refuses an empty title without a request", () => {
    const env = setup();
    openFromFooter(env);
    q(env, "[data-report-action=preview]").click();
    expect(env.fetch).not.toHaveBeenCalled();
    expect(q(env, "#auffi-report-title-input").getAttribute("aria-invalid")).toBe("true");
  });

  it("preview shows exactly the server description", async () => {
    const env = setup({ replies: [{ status: 200, body: PREVIEW }] });
    openFromFooter(env);
    await fillAndPreview(env);
    const pre = q(env, ".auffi-report-pre");
    expect(pre.textContent).toBe(PREVIEW.description);
    expect(pre.querySelector("b")).toBeNull();
    const dialog = q(env, ".auffi-report-dialog");
    expect(dialog.textContent).toContain(PREVIEW.title);
    expect(dialog.textContent).toContain("install_id");
    expect(dialog.textContent).toContain(PREVIEW.fields.install_id);
    expect(dialog.textContent).toContain(PREVIEW.credential);
    expect(q(env, "[data-report-action=send]").textContent).toBe("Senden");
    expect(q(env, "[data-report-action=back]").textContent).toBe("Zurück");
  });

  it("send posts the previewed strings unchanged", async () => {
    const env = setup({
      replies: [
        { status: 200, body: PREVIEW },
        { status: 201, body: { ref: "AUF-42", boardUrl: "https://praxiszeit.mr-development.de/app/bugs?product=auffi" } },
      ],
    });
    openFromFooter(env);
    await toSendResult(env);
    const [send] = env.bodies("/api/report/send");
    expect(send).toEqual({
      preview: { title: PREVIEW.title, description: PREVIEW.description, fields: PREVIEW.fields },
    });
  });

  it("201 shows ref and board link", async () => {
    const env = setup({
      replies: [
        { status: 200, body: PREVIEW },
        { status: 201, body: { ref: "AUF-42", boardUrl: "https://praxiszeit.mr-development.de/app/bugs?product=auffi" } },
      ],
    });
    openFromFooter(env);
    const dialog = await toSendResult(env);
    expect(dialog.querySelector("[data-report-view=result]")).not.toBeNull();
    expect(dialog.textContent).toContain("AUF-42");
    const link = q<HTMLAnchorElement>(env, ".auffi-report-board");
    expect(link.textContent).toBe("Bekannte Probleme ansehen");
    expect(link.href).toBe("https://praxiszeit.mr-development.de/app/bugs?product=auffi");
  });

  it("shows save-file path on 503", async () => {
    const env = setup({ replies: [{ status: 200, body: PREVIEW }, { status: 503, body: { error: "report-disabled" } }] });
    openFromFooter(env);
    const dialog = await toSendResult(env);
    expect(dialog.querySelector("[data-report-view=failure]")).not.toBeNull();
    expect(q(env, "#auffi-report-heading").textContent).toBe("Senden fehlgeschlagen – als Datei speichern?");
    expect(dialog.textContent).toContain("Melden ist auf diesem Server gerade nicht eingerichtet.");
    expect(q(env, "[data-report-action=save]").textContent).toBe("Als Datei speichern");
  });

  it("shows save-file path on 502 with the upstream detail as text", async () => {
    const detail = "<img src=x onerror=alert(1)> board busy";
    const env = setup({
      replies: [{ status: 200, body: PREVIEW }, { status: 502, body: { error: "upstream", status: 500, detail } }],
    });
    openFromFooter(env);
    const dialog = await toSendResult(env);
    expect(dialog.querySelector("[data-report-view=failure]")).not.toBeNull();
    expect(dialog.textContent).toContain(detail);
    expect(dialog.querySelector("img")).toBeNull();
    expect(dialog.querySelector("[data-report-action=save]")).not.toBeNull();
  });

  it.each([413, 507])("tells to resend without the screenshot on upstream %i", async (upstream) => {
    const env = setup({
      replies: [{ status: 200, body: PREVIEW }, { status: 502, body: { error: "upstream", status: upstream } }],
    });
    openFromFooter(env);
    const dialog = await toSendResult(env);
    expect(dialog.textContent).toContain(
      "Das Bildschirmfoto ist zu groß oder kann gerade nicht angenommen werden – bitte ohne Bildschirmfoto erneut senden.",
    );
    expect(dialog.querySelector("[data-report-action=save]")).not.toBeNull();
  });

  it("English copy for an upstream 413", async () => {
    const env = setup({
      lang: "en",
      replies: [{ status: 200, body: PREVIEW }, { status: 502, body: { error: "upstream", status: 413 } }],
    });
    openFromFooter(env);
    type(env, "#auffi-report-title-input", "Black screen");
    q(env, "[data-report-action=preview]").click();
    await vi.waitFor(() => expect(env.document.querySelector(".auffi-report-pre")).not.toBeNull());
    q(env, "[data-report-action=send]").click();
    await vi.waitFor(() => expect(env.document.querySelector("[data-report-view=failure]")).not.toBeNull());
    expect(q(env, ".auffi-report-dialog").textContent).toContain(
      "The screenshot is too large or can't be accepted right now – please send again without the screenshot.",
    );
  });

  it("aborts a hung send after 30 s and offers the save-file path", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const env = setup({ replies: [{ status: 200, body: PREVIEW }] });
      openFromFooter(env);
      await fillAndPreview(env);
      const signals: AbortSignal[] = [];
      (env.window as unknown as { fetch: unknown }).fetch = (_url: string, init: { signal: AbortSignal }) => {
        signals.push(init.signal);
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(init.signal.reason));
        });
      };
      q(env, "[data-report-action=send]").click();
      await vi.advanceTimersByTimeAsync(29_000);
      expect(signals).toHaveLength(1);
      expect(env.document.querySelector("[data-report-view=failure]")).toBeNull();
      await vi.advanceTimersByTimeAsync(1_500);
      await vi.waitFor(() => expect(env.document.querySelector("[data-report-view=failure]")).not.toBeNull());
      expect(q(env, ".auffi-report-dialog").textContent).toContain("Keine Verbindung zum Server.");
      expect(env.document.querySelector("[data-report-action=save]")).not.toBeNull();
      q(env, ".auffi-report-close").click();
      expect(env.document.querySelector(".auffi-report-dialog")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // Safari < 16 and Chrome < 103 have AbortController but no AbortSignal.timeout;
  // calling it there threw before the fetch, so reporting failed outright.
  it("still previews and times out a hung send without AbortSignal.timeout", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const env = setup({
        replies: [{ status: 200, body: PREVIEW }],
        before: (w) => {
          delete (w.AbortSignal as unknown as { timeout?: unknown }).timeout;
        },
      });
      expect((env.window.AbortSignal as unknown as { timeout?: unknown }).timeout).toBeUndefined();
      openFromFooter(env);
      await fillAndPreview(env);
      const signals: AbortSignal[] = [];
      (env.window as unknown as { fetch: unknown }).fetch = (_url: string, init: { signal: AbortSignal }) => {
        signals.push(init.signal);
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(init.signal.reason));
        });
      };
      q(env, "[data-report-action=send]").click();
      await vi.advanceTimersByTimeAsync(29_000);
      expect(signals).toHaveLength(1);
      expect(env.document.querySelector("[data-report-view=failure]")).toBeNull();
      await vi.advanceTimersByTimeAsync(1_500);
      await vi.waitFor(() => expect(env.document.querySelector("[data-report-view=failure]")).not.toBeNull());
      expect(q(env, ".auffi-report-dialog").textContent).toContain("Keine Verbindung zum Server.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts a send whose headers arrived but whose body stalls", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const env = setup({ replies: [{ status: 200, body: PREVIEW }] });
      openFromFooter(env);
      await fillAndPreview(env);
      (env.window as unknown as { fetch: unknown }).fetch = async (_url: string, init: { signal: AbortSignal }) => ({
        status: 201,
        json: () =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      });
      q(env, "[data-report-action=send]").click();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(env.document.querySelector("[data-report-view=preview]")).not.toBeNull();
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.waitFor(() => expect(env.document.querySelector("[data-report-view=preview]")).toBeNull());
    } finally {
      vi.useRealTimers();
    }
  });

  // A throw inside the dialog's promise chain surfaces as an unhandled rejection
  // (as it would in the browser console); collect it instead of failing the run.
  async function withUnhandled(run: (errors: unknown[]) => Promise<void>): Promise<void> {
    const errors: unknown[] = [];
    const saved = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection");
    const collect = (e: unknown) => errors.push(e);
    process.on("unhandledRejection", collect);
    try {
      await run(errors);
    } finally {
      process.off("unhandledRejection", collect);
      for (const l of saved) process.on("unhandledRejection", l);
    }
  }

  it("unlocks the form even when rendering the preview throws", async () => {
    await withUnhandled(async (errors) => {
      const reply = deferred();
      const env = setup({ replies: [reply.promise] });
      openFromFooter(env);
      type(env, "#auffi-report-title-input", "Bild bleibt schwarz");
      q(env, "[data-report-action=preview]").click();
      await vi.waitFor(() => expect(env.fetch).toHaveBeenCalledTimes(1));
      expect(q<HTMLFieldSetElement>(env, ".auffi-report-lock").disabled).toBe(true);
      const boom = vi.spyOn(env.document, "createElement").mockImplementation(() => {
        throw new Error("render failed");
      });
      reply.resolve({ status: 200, body: PREVIEW });
      await vi.waitFor(() => expect(errors).toHaveLength(1));
      boom.mockRestore();
      expect(q<HTMLFieldSetElement>(env, ".auffi-report-lock").disabled).toBe(false);
    });
  });

  it("releases the send lock even when rendering the outcome throws", async () => {
    await withUnhandled(async (errors) => {
      const env = setup({ replies: [{ status: 200, body: PREVIEW }, { status: 201, body: { ref: "AUF-1" } }] });
      openFromFooter(env);
      await fillAndPreview(env);
      const boom = vi.spyOn(env.document, "createElement").mockImplementation(() => {
        throw new Error("render failed");
      });
      q(env, "[data-report-action=send]").click();
      await vi.waitFor(() => expect(errors).toHaveLength(1));
      boom.mockRestore();
      q(env, ".auffi-report-close").click();
      expect(env.document.querySelector(".auffi-report-dialog")).toBeNull();
    });
  });

  it("maps an upstream 429 to the rate-limit line", async () => {
    const env = setup({
      replies: [{ status: 200, body: PREVIEW }, { status: 502, body: { error: "upstream", status: 429 } }],
    });
    openFromFooter(env);
    const dialog = await toSendResult(env);
    expect(dialog.textContent).toContain("Zu viele Meldungen – bitte später noch einmal.");
    expect(dialog.querySelector("[data-report-action=save]")).not.toBeNull();
  });

  it("shows save-file path on network error and back returns to the preview", async () => {
    const env = setup({ replies: [{ status: 200, body: PREVIEW }, new TypeError("Failed to fetch")] });
    openFromFooter(env);
    const dialog = await toSendResult(env);
    expect(dialog.querySelector("[data-report-view=failure]")).not.toBeNull();
    expect(dialog.querySelector("[data-report-action=save]")).not.toBeNull();
    q(env, "[data-report-action=back]").click();
    expect(q(env, ".auffi-report-pre").textContent).toBe(PREVIEW.description);
  });

  it("save file contains the preview and no credential", async () => {
    let saved: Blob | undefined;
    let downloadName = "";
    const env = setup({
      replies: [{ status: 200, body: PREVIEW }, { status: 503, body: { error: "report-disabled" } }],
      before: (w) => {
        Object.assign(w.URL, {
          createObjectURL: (b: Blob) => {
            saved = b;
            return "blob:auffi";
          },
          revokeObjectURL: () => undefined,
        });
        w.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
          downloadName = this.download;
        };
      },
    });
    openFromFooter(env);
    await toSendResult(env);
    q(env, "[data-report-action=save]").click();
    await vi.waitFor(() => expect(saved).toBeDefined());
    expect(downloadName).toMatch(/^auffi-meldung-\d{8}-\d{4}\.txt$/);
    const text = await new Promise<string>((res) => {
      const r = new env.window.FileReader();
      r.onload = () => res(String(r.result));
      r.readAsText(saved as Blob);
    });
    expect(text.startsWith(`Titel: ${PREVIEW.title}\n\n${PREVIEW.description}\n\n---- Felder ----\n`)).toBe(true);
    expect(text).toContain(`install_id: ${PREVIEW.fields.install_id}`);
    expect(text).toContain("protocol: mrd-report-1");
    expect(text).not.toContain("mrk_");
  });

  it.each([
    ["resolves false (cancelled)", () => Promise.resolve(false), ""],
    ["resolves true", () => Promise.resolve(true), "Gespeichert."],
    ["resolves undefined", () => Promise.resolve(undefined), "Gespeichert."],
    ["rejects", () => Promise.reject(new Error("disk full")), "Speichern hat nicht geklappt."],
  ])("save status when saveFile %s", async (_n, saveFile, shown) => {
    const env = setup();
    const api = (env.window as unknown as { AuffiReport: { configure(o: object): void; open(): void } }).AuffiReport;
    api.configure({
      component: "sharer",
      getContext: async () => ({ appVersion: "0.8.1", os: "linux-x86_64" }),
      transport: {
        preview: async () => ({ status: 200, json: async () => PREVIEW }),
        send: async () => ({ status: 503, json: async () => ({ error: "report-disabled" }) }),
        saveFile,
        installId: async () => "0b7e7c2a-1d3f-4a5b-8c6d-7e8f9a0b1c2d",
      },
    });
    api.open();
    const dialog = await toSendResult(env);
    const status = dialog.querySelector(".auffi-report-status");
    q(env, "[data-report-action=save]").click();
    await tick();
    await tick();
    expect((status?.textContent ?? "").trim()).toBe(shown);
  });

  it("works when localStorage throws", async () => {
    const env = setup({
      replies: [
        { status: 200, body: PREVIEW },
        { status: 200, body: PREVIEW },
      ],
      before: (w) => {
        Object.defineProperty(w, "localStorage", {
          get() {
            throw new w.DOMException("blocked", "SecurityError");
          },
        });
      },
    });
    openFromFooter(env);
    await fillAndPreview(env);
    q(env, "[data-report-action=back]").click();
    q(env, "[data-report-action=preview]").click();
    await vi.waitFor(() => expect(env.fetch).toHaveBeenCalledTimes(2));
    const [a, b] = env.bodies("/api/report/preview");
    expect(String(a.installId)).toMatch(UUID);
    expect(b.installId).toBe(a.installId);
  });

  it("crash kind prefills lastError", async () => {
    const env = setup({ replies: [{ status: 200, body: PREVIEW }] });
    const api = (env.window as unknown as { AuffiReport: { open(o: object): void } }).AuffiReport;
    api.open({ kind: "crash", lastError: "Verbindung abgebrochen (ICE failed)" });
    const dialog = q(env, ".auffi-report-dialog");
    expect(dialog.textContent).toContain("Verbindung abgebrochen (ICE failed)");
    expect(q<HTMLInputElement>(env, "input[name=auffi-report-kind][value=crash]").checked).toBe(true);
    await fillAndPreview(env);
    const [body] = env.bodies("/api/report/preview");
    expect(body.kind).toBe("crash");
    expect(body.lastError).toBe("Verbindung abgebrochen (ICE failed)");
  });

  it("English strings on lang=en", async () => {
    const env = setup({ lang: "en", replies: [{ status: 200, body: PREVIEW }] });
    openFromFooter(env);
    expect(q(env, "#auffi-report-heading").textContent).toBe("Report a problem");
    expect(q(env, "[data-report-action=preview]").textContent).toBe("Show preview");
    expect(q(env, ".auffi-report-dialog").textContent).toContain("only if you'd like a reply");
    await fillAndPreview(env);
    expect(q(env, "[data-report-action=send]").textContent).toBe("Send");
    expect(q(env, "[data-report-action=back]").textContent).toBe("Back");
  });

  it("screenshot over 5 MB is refused client-side", async () => {
    const env = setup({ replies: [{ status: 200, body: PREVIEW }] });
    openFromFooter(env);
    const input = q<HTMLInputElement>(env, "#auffi-report-shot");
    expect(input.accept).toBe(".png,.jpg,.jpeg");
    const big = new env.window.File([new Uint8Array(5 * 1024 * 1024 + 1)], "gross.png", { type: "image/png" });
    Object.defineProperty(input, "files", { configurable: true, value: [big] });
    input.dispatchEvent(new env.window.Event("change", { bubbles: true }));
    expect(q(env, ".auffi-report-dialog").textContent).toContain("größer als 5 MB");
    await fillAndPreview(env);
    const [body] = env.bodies("/api/report/preview");
    expect(body).not.toHaveProperty("attachment");
  });

  it("sends a small screenshot as base64 and announces it in the preview", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const env = setup({
      replies: [
        { status: 200, body: { ...PREVIEW, attachment: { name: "screenshot.png", size: 8 } } },
        { status: 201, body: { ref: "AUF-7", boardUrl: "x" } },
      ],
    });
    openFromFooter(env);
    const input = q<HTMLInputElement>(env, "#auffi-report-shot");
    const file = new env.window.File([png], "Screenshot (1).png", { type: "image/png" });
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    input.dispatchEvent(new env.window.Event("change", { bubbles: true }));
    await toSendResult(env);
    const [preview] = env.bodies("/api/report/preview");
    expect(preview.attachment).toEqual({ name: "screenshot.png", size: 8 });
    const [send] = env.bodies("/api/report/send");
    expect(send.screenshot).toEqual({ name: "screenshot.png", mime: "image/png", dataBase64: "iVBORw0KGgo=" });
  });

  it.each([
    ["Urlaub 2026 – Müller.JPEG", "image/jpeg"],
    ["Bildschirmfoto 2026-11-29 um 10.00.00\u202fPM.jpg", "image/jpeg"],
  ])("names the screenshot after its type, not the file %s", async (fileName, mime) => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    const env = setup({ replies: [{ status: 200, body: PREVIEW }] });
    openFromFooter(env);
    const input = q<HTMLInputElement>(env, "#auffi-report-shot");
    Object.defineProperty(input, "files", { configurable: true, value: [new env.window.File([jpeg], fileName, { type: mime })] });
    input.dispatchEvent(new env.window.Event("change", { bubbles: true }));
    await fillAndPreview(env);
    const [preview] = env.bodies("/api/report/preview");
    expect(preview.attachment).toEqual({ name: "screenshot.jpg", size: 4 });
  });

  it("attaches the log only while the checkbox is on", async () => {
    const env = setup({
      replies: [
        { status: 200, body: PREVIEW },
        { status: 200, body: PREVIEW },
      ],
    });
    const api = (env.window as unknown as { AuffiReport: { configure(o: object): void; open(): void } }).AuffiReport;
    api.configure({
      component: "viewer",
      contactEmail: "hilfe@example.org",
      getContext: async () => ({ log: ["12:00 ice=checking", "12:01 ice=failed"], lastError: "ICE failed" }),
    });
    api.open();
    await vi.waitFor(() => expect(env.document.querySelector("#auffi-report-log")).not.toBeNull());
    const box = q<HTMLInputElement>(env, "#auffi-report-log");
    expect(box.checked).toBe(true);
    expect(q<HTMLInputElement>(env, "#auffi-report-email").value).toBe("hilfe@example.org");
    await fillAndPreview(env);
    q(env, "[data-report-action=back]").click();
    q<HTMLInputElement>(env, "#auffi-report-log").click();
    q(env, "[data-report-action=preview]").click();
    await vi.waitFor(() => expect(env.fetch).toHaveBeenCalledTimes(2));
    const [on, off] = env.bodies("/api/report/preview");
    expect(on).toMatchObject({
      component: "viewer",
      contactEmail: "hilfe@example.org",
      log: ["12:00 ice=checking", "12:01 ice=failed"],
      lastError: "ICE failed",
    });
    expect(off).not.toHaveProperty("log");
  });

  it("hides the log checkbox when the context has no log", async () => {
    const env = setup();
    const api = (env.window as unknown as { AuffiReport: { configure(o: object): void; open(): void } }).AuffiReport;
    api.configure({ component: "dashboard", getContext: async () => ({ log: [] }) });
    api.open();
    await new Promise((r) => setTimeout(r, 0));
    expect(env.document.querySelector("#auffi-report-log")).toBeNull();
  });

  it("uses a configured transport including sharer appVersion and os", async () => {
    const calls: Record<string, unknown>[] = [];
    const env = setup();
    const api = (env.window as unknown as { AuffiReport: { configure(o: object): void; open(): void } }).AuffiReport;
    api.configure({
      component: "sharer",
      getContext: async () => ({ log: ["a"], appVersion: "0.8.1", os: "linux-x86_64" }),
      transport: {
        preview: async (b: Record<string, unknown>) => {
          calls.push(b);
          return { status: 200, json: async () => PREVIEW };
        },
        send: async () => ({ status: 201, json: async () => ({ ref: "AUF-9" }) }),
        saveFile: async () => undefined,
        installId: async () => "0b7e7c2a-1d3f-4a5b-8c6d-7e8f9a0b1c2d",
      },
    });
    api.open();
    await vi.waitFor(() => expect(env.document.querySelector("#auffi-report-log")).not.toBeNull());
    await fillAndPreview(env);
    expect(env.fetch).not.toHaveBeenCalled();
    expect(calls[0]).toMatchObject({
      component: "sharer",
      installId: "0b7e7c2a-1d3f-4a5b-8c6d-7e8f9a0b1c2d",
      appVersion: "0.8.1",
      os: "linux-x86_64",
      log: ["a"],
    });
    expect(calls[0]).not.toHaveProperty("page");
  });

  it("Escape closes and returns focus to the trigger; the draft survives", () => {
    const env = setup();
    const trigger = q(env, "[data-auffi-report]");
    trigger.focus();
    trigger.click();
    type(env, "#auffi-report-title-input", "Entwurf");
    env.document.dispatchEvent(new env.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(env.document.querySelector(".auffi-report-dialog")).toBeNull();
    expect(env.document.activeElement).toBe(trigger);
    trigger.click();
    expect(q<HTMLInputElement>(env, "#auffi-report-title-input").value).toBe("Entwurf");
  });

  it("traps Tab inside the dialog", () => {
    const env = setup();
    const dialog = openFromFooter(env);
    const items = Array.from(
      dialog.querySelectorAll<HTMLElement>("button:not([disabled]),input:not([disabled]),textarea,a[href]"),
    ).filter((el) => !(el instanceof env.window.HTMLInputElement && el.type === "radio" && !el.checked));
    items[items.length - 1].focus();
    env.document.dispatchEvent(new env.window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(env.document.activeElement).toBe(items[0]);
  });

  it("traps Shift+Tab from the first element to the last", () => {
    const env = setup();
    const dialog = openFromFooter(env);
    const items = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => !(el instanceof env.window.HTMLInputElement && el.type === "radio" && !el.checked));
    items[0].focus();
    env.document.dispatchEvent(
      new env.window.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }),
    );
    expect(env.document.activeElement).toBe(items[items.length - 1]);
  });

  it("ignores a stale preview reply after close and reopen", async () => {
    const late = deferred();
    const env = setup({ replies: [late.promise] });
    openFromFooter(env);
    type(env, "#auffi-report-title-input", "Alt");
    q(env, "[data-report-action=preview]").click();
    await vi.waitFor(() => expect(env.fetch).toHaveBeenCalledTimes(1));
    env.document.dispatchEvent(new env.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    openFromFooter(env);
    late.resolve({ status: 200, body: PREVIEW });
    await tick();
    await tick();
    expect(env.document.querySelector(".auffi-report-pre")).toBeNull();
    expect(env.document.querySelector("[data-report-view=form]")).not.toBeNull();
    expect(q<HTMLButtonElement>(env, "[data-report-action=preview]").disabled).toBe(false);
  });

  it("locks the form while the preview runs and sends only the previewed screenshot", async () => {
    const pending = deferred();
    const env = setup({ replies: [pending.promise, { status: 201, body: { ref: "AUF-1" } }] });
    openFromFooter(env);
    type(env, "#auffi-report-title-input", "Ohne Bild");
    q(env, "[data-report-action=preview]").click();
    await vi.waitFor(() => expect(env.fetch).toHaveBeenCalledTimes(1));
    expect(q<HTMLFieldSetElement>(env, ".auffi-report-lock").disabled).toBe(true);
    const input = q<HTMLInputElement>(env, "#auffi-report-shot");
    const late = new env.window.File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "spaet.png", { type: "image/png" });
    Object.defineProperty(input, "files", { configurable: true, value: [late] });
    input.dispatchEvent(new env.window.Event("change", { bubbles: true }));
    pending.resolve({ status: 200, body: PREVIEW });
    await vi.waitFor(() => expect(env.document.querySelector(".auffi-report-pre")).not.toBeNull());
    q(env, "[data-report-action=send]").click();
    await vi.waitFor(() => expect(env.document.querySelector("[data-report-view=result]")).not.toBeNull());
    expect(env.bodies("/api/report/preview")[0]).not.toHaveProperty("attachment");
    expect(env.bodies("/api/report/send")[0]).not.toHaveProperty("screenshot");
  });

  it("keeps the dialog open during a send and still shows the outcome", async () => {
    const pending = deferred();
    const env = setup({ replies: [{ status: 200, body: PREVIEW }, pending.promise] });
    openFromFooter(env);
    await fillAndPreview(env);
    q(env, "[data-report-action=send]").click();
    await vi.waitFor(() => expect(env.fetch).toHaveBeenCalledTimes(2));
    env.document.dispatchEvent(new env.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    q(env, ".auffi-report-close").click();
    q(env, ".auffi-report").click();
    (env.window as unknown as { AuffiReport: { open(o?: object): void } }).AuffiReport.open({ kind: "feedback" });
    expect(env.document.querySelector(".auffi-report-pre")).not.toBeNull();
    pending.resolve({ status: 201, body: { ref: "AUF-77" } });
    await vi.waitFor(() => expect(env.document.querySelector("[data-report-view=result]")).not.toBeNull());
    expect(q(env, ".auffi-report-dialog").textContent).toContain("AUF-77");
    env.document.dispatchEvent(new env.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    openFromFooter(env);
    expect(q<HTMLInputElement>(env, "#auffi-report-title-input").value).toBe("");
    expect(q<HTMLTextAreaElement>(env, "#auffi-report-text").value).toBe("");
  });

  it("a double click on Senden sends exactly once", async () => {
    const pending = deferred();
    const env = setup({ replies: [{ status: 200, body: PREVIEW }, pending.promise] });
    openFromFooter(env);
    await fillAndPreview(env);
    const send = q(env, "[data-report-action=send]");
    send.click();
    send.click();
    pending.resolve({ status: 201, body: { ref: "AUF-2" } });
    await vi.waitFor(() => expect(env.document.querySelector("[data-report-view=result]")).not.toBeNull());
    expect(env.bodies("/api/report/send")).toHaveLength(1);
  });

  it("returns focus to the preview button after a failed preview", async () => {
    const env = setup({ replies: [{ status: 400, body: { error: "bad-contact-email", message: "x" } }] });
    openFromFooter(env);
    type(env, "#auffi-report-title-input", "Mail falsch");
    q(env, "[data-report-action=preview]").click();
    await vi.waitFor(() => expect(q(env, ".auffi-report-status").textContent).toContain("E-Mail-Adresse"));
    expect(env.document.activeElement).toBe(q(env, "[data-report-action=preview]"));
  });

  it("counts characters against the 200/4000 limits", () => {
    const env = setup();
    openFromFooter(env);
    expect(q<HTMLInputElement>(env, "#auffi-report-title-input").maxLength).toBe(200);
    expect(q<HTMLTextAreaElement>(env, "#auffi-report-text").maxLength).toBe(4000);
    type(env, "#auffi-report-text", "Hallo");
    expect(q(env, "#auffi-report-text-count").textContent).toBe("5 / 4000");
  });

  it("a later configure overrides the auto-configured website component", async () => {
    const env = setup({ replies: [{ status: 200, body: PREVIEW }] });
    const api = (env.window as unknown as { AuffiReport: { configure(o: object): void } }).AuffiReport;
    api.configure({ component: "dashboard" });
    openFromFooter(env);
    await fillAndPreview(env);
    expect(env.bodies("/api/report/preview")[0].component).toBe("dashboard");
  });

  it("mountFab adds one labelled floating button", () => {
    const env = setup();
    const api = (env.window as unknown as { AuffiReport: { mountFab(): void } }).AuffiReport;
    api.mountFab();
    api.mountFab();
    const fabs = env.document.querySelectorAll(".auffi-report-fab");
    expect(fabs).toHaveLength(1);
    expect((fabs[0] as HTMLElement).textContent).toContain("Problem melden");
    (fabs[0] as HTMLElement).click();
    expect(env.document.querySelector(".auffi-report-dialog")).not.toBeNull();
  });

  it("keeps the form and offers saving when the preview cannot reach the server", async () => {
    const env = setup({ replies: [new TypeError("Failed to fetch")] });
    openFromFooter(env);
    type(env, "#auffi-report-title-input", "Offline");
    q(env, "[data-report-action=preview]").click();
    await vi.waitFor(() => expect(env.document.querySelector("[data-report-action=save]")).not.toBeNull());
    expect(q<HTMLInputElement>(env, "#auffi-report-title-input").value).toBe("Offline");
  });
});
