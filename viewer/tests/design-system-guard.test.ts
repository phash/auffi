import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";

const REPO = resolve(__dirname, "../..");

// Surfaces that are migrated to design/tokens.css. Each migration task adds
// its stylesheets here; once listed, a file may not bring back its own
// palette or its own light/dark switch.
const SURFACES: string[] = [
  "viewer/public/topbar-footer.css",
  "viewer/public/report-dialog.css",
  "viewer/public/compare.css",
  "viewer/public/404.css",
  "viewer/public/download/style.css",
  "viewer/public/legal/style.css",
  "viewer/src/styles.css",
  "viewer/public/site-chrome.css",
  "dashboard/src/styles.css",
  "sharer/src/styles.css",
];

const LEGACY = [
  "--paper", "--surface", "--ink", "--ink-soft", "--ink-on-brand", "--brand", "--brand-2",
  "--brand-strong", "--cyan", "--cyan-deep", "--edge", "--signal-on", "--signal-off",
  "--shadow", "--shadow-sm", "--shadow-lift", "--card-bg", "--text", "--text-secondary",
  "--accent", "--accent-hover", "--accent-active", "--border", "--paper-edge", "--focus",
  "--amber", "--amber-deep", "--amber-ink", "--rule", "--font", "--success", "--warning",
  "--error-deep", "--radius-card", "--radius-input",
];

const read = (rel: string) =>
  readFileSync(resolve(REPO, rel), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );

describe("design system guard", () => {
  it("lists only existing stylesheets", () => {
    for (const f of SURFACES) expect(() => read(f), f).not.toThrow();
  });
  it.each(SURFACES)("%s has no own light/dark switch", (f) => {
    expect(read(f)).not.toMatch(/prefers-color-scheme/);
  });
  it.each(SURFACES)("%s neither defines nor uses legacy token names", (f) => {
    const css = read(f);
    const hits = LEGACY.filter((n) => new RegExp(`${n}(?![\\w-])\\s*:|var\\(\\s*${n}(?![\\w-])`).test(css));
    expect(hits).toEqual([]);
  });
  it.each(SURFACES)("%s defines no colour-valued custom properties", (f) => {
    const defs = [...read(f).matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)]
      .filter(([, , v]) => /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(v))
      .map(([, n]) => n);
    expect(defs).toEqual([]);
  });
  // UI refresh 2026-12: labels are sentence case, surfaces are plain.
  it.each(SURFACES)("%s uses no all-caps labels and no gradients", (f) => {
    expect(read(f)).not.toMatch(/text-transform:\s*uppercase|(linear|radial)-gradient\(/);
  });
  // Controls drawn on top of the video sit on a fixed dark overlay in both
  // modes, so their ring is white rather than --fg.
  const ON_VIDEO = /#video-controls|\.pan-btn|#input-toggle|#file-send-btn|#disconnect/;
  it.each(SURFACES)("%s draws focus rings with --fg", (f) => {
    const css = read(f);
    for (const m of css.matchAll(/([^{}]*):focus-visible[^{]*{([^}]*)}/g)) {
      const [, selector, body] = m;
      if (!/outline\s*:/.test(body) || /outline\s*:\s*(none|0)/.test(body)) continue;
      expect(body, selector.trim()).toMatch(ON_VIDEO.test(selector) ? /var\(--fg\)|#ffffff/ : /var\(--fg\)/);
    }
  });
});

describe("site footer", () => {
  it("sits at the end of the page instead of covering the content", () => {
    const rule = read("viewer/public/site-chrome.css").match(/#site-footer \{([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule![1]).not.toMatch(/position:\s*(fixed|sticky)/);
  });
});

// With every surface migrated, the light/dark switch lives in exactly one
// place: design/tokens.css (and its byte-copy for the static pages).
const SCAN = ["viewer/src", "viewer/public", "viewer/index.html", "viewer/en", "dashboard/src",
  "dashboard/index.html", "sharer/src", "sharer/index.html"];
const TOKEN_FILES = new Set(["design/tokens.css", "viewer/public/tokens.css"]);

function files(rel: string): string[] {
  const abs = resolve(REPO, rel);
  if (!statSync(abs).isDirectory()) return [rel];
  return readdirSync(abs).flatMap((e) => files(`${rel}/${e}`));
}

describe("received files", () => {
  it("sit above the floating report button once the session is over", () => {
    const bottom = (css: string, sel: RegExp) => Number(css.match(sel)?.[1] ?? NaN);
    const fab = bottom(read("viewer/public/report-dialog.css"), /\.auffi-report-fab \{[^}]*?bottom: ([\d.]+)rem/);
    const list = bottom(
      read("viewer/src/styles.css"),
      /body:not\(\.streaming\) \.file-status-list \{ bottom: ([\d.]+)rem/,
    );
    expect(list - fab).toBeGreaterThanOrEqual(3);
  });
});

describe("one light/dark switch", () => {
  it("only the token files mention prefers-color-scheme in CSS", () => {
    const hits = SCAN.flatMap(files)
      .filter((f) => /\.(css|html|ts)$/.test(f) && !TOKEN_FILES.has(f))
      .filter((f) => {
        const text = readFileSync(resolve(REPO, f), "utf8");
        // theme-color metas legitimately carry a media query per scheme
        return /prefers-color-scheme/.test(text.replace(/<meta name="theme-color"[^>]*>/g, ""));
      });
    expect(hits).toEqual([]);
  });
});

// Inline styles built in markup or TS (element.style, cssText, style="…")
// bypass the stylesheet guard above. A removed token name there resolves to
// nothing: borders vanish, status dots turn transparent, muted text loses
// its hierarchy. Same legacy list, plus names that never existed.
const NEVER_DEFINED = ["--danger"];

describe("inline styles in markup and scripts", () => {
  const sources = SCAN.flatMap(files).filter(
    (f) => /\.(ts|js|html)$/.test(f) && !/\.test\.ts$/.test(f),
  );
  it("reference no removed or undefined token names", () => {
    const hits = sources.flatMap((f) => {
      const text = readFileSync(resolve(REPO, f), "utf8");
      return [...LEGACY, ...NEVER_DEFINED]
        .filter((n) => new RegExp(`var\\(\\s*${n}(?![\\w-])`).test(text))
        .map((n) => `${f}: ${n}`);
    });
    expect(hits).toEqual([]);
  });
  it("never put white text on the error colour (fails AA on the dark default)", () => {
    const hits = sources.filter((f) =>
      // CSS text or element.style assignments within a few lines of each other
      /background["']?\s*[:=]\s*["']?var\(--error\)[\s\S]{0,200}?color["']?\s*[:=]\s*["']?(#fff\b|#ffffff|white)|color["']?\s*[:=]\s*["']?(#fff\b|#ffffff|white)[\s\S]{0,200}?background["']?\s*[:=]\s*["']?var\(--error\)/.test(
        readFileSync(resolve(REPO, f), "utf8"),
      ),
    );
    expect(hits).toEqual([]);
  });
});
