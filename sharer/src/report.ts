// "Problem melden" in the sharer. The shared dialog (public/report-dialog.js,
// a synced classic script) owns all UI; the webview CSP only allows
// `connect-src 'self' ipc:`, so its transport goes through the Rust commands
// in src-tauri/src/report_cmd.rs, which forward to the backend.
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { getStore } from "./settings-store.js";

const INSTALL_KEY = "report_install_id";
const BOARD_URL = "https://praxiszeit.mr-development.de/app/bugs?product=auffi";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let installIdPromise: Promise<string> | null = null;

async function loadOrCreateInstallId(): Promise<string> {
  const store = await getStore();
  const stored = await store.get<string>(INSTALL_KEY);
  if (typeof stored === "string" && UUID_RE.test(stored)) return stored;
  const id = crypto.randomUUID();
  await store.set(INSTALL_KEY, id);
  await store.save();
  return id;
}

/** One id per installation; concurrent callers share the first lookup. */
export function reportInstallId(): Promise<string> {
  if (!installIdPromise) {
    installIdPromise = loadOrCreateInstallId().catch((e: unknown) => {
      installIdPromise = null;
      throw e;
    });
  }
  return installIdPromise;
}

// The backend accepts only [A-Za-z0-9._+-]{1,32} here, so an undeterminable value is a fixed token.
const UNKNOWN = "unknown";

/**
 * The sharer ships for Linux and Windows only; the webview UA names both
 * (WebKitGTK: "X11; Linux x86_64", WebView2: "Windows NT …; Win64; x64").
 */
export function sharerOs(userAgent: string): string {
  const os = /Windows/.test(userAgent) ? "windows" : /Linux/.test(userAgent) ? "linux" : null;
  if (!os) return UNKNOWN;
  if (/aarch64|arm64/i.test(userAgent)) return `${os}-aarch64`;
  if (/x86_64|x64|amd64/i.test(userAgent)) return `${os}-x86_64`;
  return os;
}

function asResponse([status, value]: [number, unknown]): AuffiReportResponse {
  return { status, json: async () => value };
}

const tauriTransport: AuffiReportTransport = {
  preview: async (body) => asResponse(await invoke<[number, unknown]>("report_preview", { body })),
  send: async (body) => asResponse(await invoke<[number, unknown]>("report_send", { body })),
  // false = the user cancelled the save dialog; the dialog then shows no status line.
  saveFile: (name, text) => invoke<boolean>("report_save_file", { name, text }),
  installId: reportInstallId,
};

async function reportContext(): Promise<AuffiReportContext> {
  const [log, appVersion] = await Promise.all([
    invoke<string[]>("report_log_tail").catch((): string[] => []),
    getVersion().catch(() => ""),
  ]);
  return { log, appVersion: appVersion || UNKNOWN, os: sharerOs(navigator.userAgent) };
}

// The dialog renders the board as a target=_blank link, which the webview
// would not open in the system browser.
function openBoardLinkExternally(e: MouseEvent): void {
  const link = e.target instanceof Element ? e.target.closest("a[href]") : null;
  if (!link || link.getAttribute("href") !== BOARD_URL) return;
  e.preventDefault();
  openUrl(BOARD_URL).catch(() => {});
}

function configureReport(): void {
  window.AuffiReport?.configure({
    component: "sharer",
    transport: tauriTransport,
    getContext: reportContext,
  });
}

// The production build hoists the module bundle above the deferred
// report-dialog.js, so AuffiReport is usually not there yet; without the
// Tauri transport the dialog would fetch /api/report on the webview's own
// origin. Every deferred script has run by DOMContentLoaded.
export function installReport(): void {
  if (window.AuffiReport || document.readyState === "complete") {
    configureReport();
  } else {
    document.addEventListener("DOMContentLoaded", configureReport, { once: true });
  }
  document.addEventListener("click", openBoardLinkExternally, true);
}

/**
 * Puts a „Problem melden“ link right after `target`, visible while
 * `isError(target)` holds; it opens the dialog with the shown error text.
 */
export function attachReportLink(target: HTMLElement, isError: (el: HTMLElement) => boolean): void {
  const link = document.createElement("button");
  link.type = "button";
  link.className = "report-error-link";
  link.textContent = "Problem melden";
  link.setAttribute("aria-haspopup", "dialog");
  link.hidden = !isError(target);
  link.addEventListener("click", () => {
    window.AuffiReport?.open({ kind: "crash", lastError: target.textContent?.trim() ?? "" });
  });
  target.after(link);
  new MutationObserver(() => {
    link.hidden = !isError(target);
  }).observe(target, { attributes: true, childList: true, characterData: true, subtree: true });
}
