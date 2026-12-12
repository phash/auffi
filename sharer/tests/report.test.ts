// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from "vitest";

const { invokeMock, getVersionMock, openUrlMock, storeData, storeSave } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  getVersionMock: vi.fn(),
  openUrlMock: vi.fn(),
  storeData: new Map<string, unknown>(),
  storeSave: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: getVersionMock }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: openUrlMock }));
vi.mock("@tauri-apps/plugin-store", () => ({
  load: () =>
    Promise.resolve({
      get: (k: string) => Promise.resolve(storeData.get(k)),
      set: (k: string, v: unknown) => {
        storeData.set(k, v);
        return Promise.resolve();
      },
      save: storeSave,
    }),
}));

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const BOARD = "https://praxiszeit.mr-development.de/app/bugs?product=auffi";

let configured: AuffiReportConfig[];
let opened: unknown[];

async function loadReport(): Promise<typeof import("../src/report.js")> {
  vi.resetModules();
  return import("../src/report.js");
}

function configuredTransport(): AuffiReportTransport {
  const t = configured[configured.length - 1]?.transport;
  if (!t) throw new Error("no transport configured");
  return t;
}

beforeEach(() => {
  invokeMock.mockReset();
  getVersionMock.mockReset();
  getVersionMock.mockResolvedValue("0.8.0");
  openUrlMock.mockReset();
  openUrlMock.mockResolvedValue(undefined);
  storeSave.mockReset();
  storeSave.mockResolvedValue(undefined);
  storeData.clear();
  document.body.replaceChildren();
  configured = [];
  opened = [];
  window.AuffiReport = {
    configure: (c) => configured.push(c),
    mountFab: () => undefined,
    open: (o) => opened.push(o),
  };
});

describe("sharer report wiring", () => {
  it("configures the dialog as the sharer with a Tauri transport", async () => {
    const { installReport } = await loadReport();
    installReport();
    expect(configured).toHaveLength(1);
    expect(configured[0]!.component).toBe("sharer");
    expect(configured[0]!.transport).toBeDefined();
  });

  // The production build hoists the module bundle above the deferred
  // report-dialog.js, so installReport() runs before AuffiReport exists.
  it("configures the Tauri transport once the deferred dialog script has run", async () => {
    const dialog = window.AuffiReport;
    delete (window as { AuffiReport?: unknown }).AuffiReport;
    Object.defineProperty(document, "readyState", { value: "interactive", configurable: true });
    try {
      const { installReport } = await loadReport();
      installReport();
      window.AuffiReport = dialog;
      document.dispatchEvent(new Event("DOMContentLoaded"));
      expect(configured).toHaveLength(1);
      expect(configured[0]!.component).toBe("sharer");
      expect(configured[0]!.transport).toBeDefined();
    } finally {
      delete (document as { readyState?: unknown }).readyState;
    }
  });

  it("install id persists across calls", async () => {
    const first = await (await loadReport()).reportInstallId();
    expect(first).toMatch(UUID_RE);
    expect(storeData.get("report_install_id")).toBe(first);
    expect(storeSave).toHaveBeenCalled();
    // A fresh module (next app start) reads the stored id back.
    const second = await (await loadReport()).reportInstallId();
    expect(second).toBe(first);
  });

  it("replaces a stored install id that is not a UUIDv4", async () => {
    storeData.set("report_install_id", "kaputt");
    const id = await (await loadReport()).reportInstallId();
    expect(id).toMatch(UUID_RE);
    expect(storeData.get("report_install_id")).toBe(id);
  });

  it("transport maps invoke result to {status,json}", async () => {
    const { installReport } = await loadReport();
    installReport();
    invokeMock.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "report_preview" ? [200, { title: "t" }] : [201, { ref: 42 }]),
    );
    const t = configuredTransport();
    const pv = await t.preview({ title: "t" });
    expect(pv.status).toBe(200);
    expect(await pv.json()).toEqual({ title: "t" });
    expect(invokeMock).toHaveBeenCalledWith("report_preview", { body: { title: "t" } });
    const sent = await t.send({ preview: {} });
    expect(sent.status).toBe(201);
    expect(await sent.json()).toEqual({ ref: 42 });
    expect(invokeMock).toHaveBeenCalledWith("report_send", { body: { preview: {} } });
  });

  it("transport rejects when the backend is unreachable", async () => {
    const { installReport } = await loadReport();
    installReport();
    invokeMock.mockRejectedValue("report request failed");
    await expect(configuredTransport().send({})).rejects.toBeDefined();
  });

  it("saveFile resolves false when the user cancels the save dialog, true when saved", async () => {
    const { installReport } = await loadReport();
    installReport();
    invokeMock.mockResolvedValue(false);
    await expect(configuredTransport().saveFile("meldung.txt", "x")).resolves.toBe(false);
    expect(invokeMock).toHaveBeenCalledWith("report_save_file", { name: "meldung.txt", text: "x" });
    invokeMock.mockResolvedValue(true);
    await expect(configuredTransport().saveFile("meldung.txt", "x")).resolves.toBe(true);
  });

  it("saveFile rejects when writing the file fails", async () => {
    const { installReport } = await loadReport();
    installReport();
    invokeMock.mockRejectedValue("permission denied");
    await expect(configuredTransport().saveFile("meldung.txt", "x")).rejects.toBeDefined();
  });

  it("context falls back to unknown when version and os cannot be determined", async () => {
    const { installReport } = await loadReport();
    installReport();
    invokeMock.mockResolvedValue([]);
    getVersionMock.mockRejectedValue(new Error("no app handle"));
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh)");
    const ctx = await configured[0]!.getContext!();
    expect(ctx).toMatchObject({ appVersion: "unknown", os: "unknown" });
  });

  it("context includes log tail", async () => {
    const { installReport } = await loadReport();
    installReport();
    invokeMock.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "report_log_tail" ? ["[1] eins", "[2] zwei"] : null),
    );
    const ctx = await configured[0]!.getContext!();
    expect(ctx.log).toEqual(["[1] eins", "[2] zwei"]);
    expect(ctx.appVersion).toBe("0.8.0");
  });

  it("context survives a failing log tail", async () => {
    const { installReport } = await loadReport();
    installReport();
    invokeMock.mockRejectedValue("boom");
    const ctx = await configured[0]!.getContext!();
    expect(ctx.log).toEqual([]);
  });

  it("opens the board link through the opener plugin", async () => {
    const { installReport } = await loadReport();
    installReport();
    const a = document.createElement("a");
    a.href = BOARD;
    a.target = "_blank";
    document.body.append(a);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    a.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(openUrlMock).toHaveBeenCalledWith(BOARD);

    const other = document.createElement("a");
    other.href = "https://auffi.app/";
    document.body.append(other);
    let preventedBefore: boolean | null = null;
    // Records the capture listener's verdict, then stops jsdom's navigation.
    other.addEventListener("click", (e) => {
      preventedBefore = e.defaultPrevented;
      e.preventDefault();
    });
    other.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(preventedBefore).toBe(false);
    expect(openUrlMock).not.toHaveBeenCalledWith("https://auffi.app/");
  });
});

describe("sharerOs", () => {
  it("names the OS and arch the way the backend expects", async () => {
    const { sharerOs } = await loadReport();
    expect(sharerOs("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15")).toBe("linux-x86_64");
    expect(
      sharerOs("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Edg/131.0"),
    ).toBe("windows-x86_64");
    expect(sharerOs("Mozilla/5.0 (X11; Linux aarch64)")).toBe("linux-aarch64");
    expect(sharerOs("Mozilla/5.0 (Macintosh)")).toBe("unknown");
  });
});

describe("error-adjacent report link", () => {
  async function setup(): Promise<{ status: HTMLElement; link: () => HTMLButtonElement }> {
    const { attachReportLink } = await loadReport();
    const status = document.createElement("div");
    document.body.append(status);
    attachReportLink(status, (el) => el.className === "error");
    return {
      status,
      link: () => status.nextElementSibling as HTMLButtonElement,
    };
  }

  const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

  it("shows only while the element shows an error", async () => {
    const { status, link } = await setup();
    expect(link().hidden).toBe(true);
    status.textContent = "Verbindung fehlgeschlagen.";
    status.className = "error";
    await tick();
    expect(link().hidden).toBe(false);
    status.textContent = "Streaming läuft.";
    status.className = "success";
    await tick();
    expect(link().hidden).toBe(true);
  });

  it("opens the dialog as crash with the shown text", async () => {
    const { status, link } = await setup();
    status.textContent = "Bildschirmaufnahme fehlgeschlagen.";
    status.className = "error";
    await tick();
    link().click();
    expect(opened).toEqual([{ kind: "crash", lastError: "Bildschirmaufnahme fehlgeschlagen." }]);
  });
});
