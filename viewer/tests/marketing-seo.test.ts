import { describe, it, expect } from "vitest";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { JSDOM } from "jsdom";
import {
  computeServedHashes,
  caddyScriptSrcHashes,
  CADDYFILE_REL,
} from "../scripts/csp-hashes";

const REPO = resolve(__dirname, "../..");
const f = (p: string) => resolve(REPO, p);

// CSP hash parity: the recipe (which inline scripts hash to what) lives in
// scripts/csp-hashes.ts — the SAME module the `npm run csp:sync` regenerator
// uses, so the guard and the fixer can never disagree.

// --- Page registry ----------------------------------------------------------
type Page = { file: string; url: string; twin: string; lang: "de" | "en"; faqSync: boolean };
const BASE = "https://auffi.app";
const PAGES: Page[] = [
  // existing static marketing pages (baseline — already correct in repo)
  { file: "viewer/public/vergleich/index.html", url: `${BASE}/vergleich/`, twin: `${BASE}/en/compare/`, lang: "de", faqSync: true },
  { file: "viewer/public/en/compare/index.html", url: `${BASE}/en/compare/`, twin: `${BASE}/vergleich/`, lang: "en", faqSync: true },
  { file: "viewer/public/vergleich/teamviewer/index.html", url: `${BASE}/vergleich/teamviewer/`, twin: `${BASE}/en/compare/teamviewer/`, lang: "de", faqSync: false },
  { file: "viewer/public/en/compare/teamviewer/index.html", url: `${BASE}/en/compare/teamviewer/`, twin: `${BASE}/vergleich/teamviewer/`, lang: "en", faqSync: false },
  { file: "viewer/public/vergleich/anydesk/index.html", url: `${BASE}/vergleich/anydesk/`, twin: `${BASE}/en/compare/anydesk/`, lang: "de", faqSync: false },
  { file: "viewer/public/en/compare/anydesk/index.html", url: `${BASE}/en/compare/anydesk/`, twin: `${BASE}/vergleich/anydesk/`, lang: "en", faqSync: false },
  { file: "viewer/public/download/index.html", url: `${BASE}/download/`, twin: `${BASE}/en/download/`, lang: "de", faqSync: false },
  { file: "viewer/public/en/download/index.html", url: `${BASE}/en/download/`, twin: `${BASE}/download/`, lang: "en", faqSync: false },
  { file: "viewer/public/vergleich/teamviewer-kommerzielle-nutzung/index.html", url: `${BASE}/vergleich/teamviewer-kommerzielle-nutzung/`, twin: `${BASE}/en/compare/teamviewer-commercial-use/`, lang: "de", faqSync: true },
  { file: "viewer/public/en/compare/teamviewer-commercial-use/index.html", url: `${BASE}/en/compare/teamviewer-commercial-use/`, twin: `${BASE}/vergleich/teamviewer-kommerzielle-nutzung/`, lang: "en", faqSync: true },
  { file: "viewer/public/vergleich/rustdesk/index.html", url: `${BASE}/vergleich/rustdesk/`, twin: `${BASE}/en/compare/rustdesk/`, lang: "de", faqSync: true },
  { file: "viewer/public/en/compare/rustdesk/index.html", url: `${BASE}/en/compare/rustdesk/`, twin: `${BASE}/vergleich/rustdesk/`, lang: "en", faqSync: true },
  { file: "viewer/public/vergleich/chrome-remote-desktop/index.html", url: `${BASE}/vergleich/chrome-remote-desktop/`, twin: `${BASE}/en/compare/chrome-remote-desktop/`, lang: "de", faqSync: true },
  { file: "viewer/public/en/compare/chrome-remote-desktop/index.html", url: `${BASE}/en/compare/chrome-remote-desktop/`, twin: `${BASE}/vergleich/chrome-remote-desktop/`, lang: "en", faqSync: true },
  { file: "viewer/public/bildschirm-teilen-ohne-installation/index.html", url: `${BASE}/bildschirm-teilen-ohne-installation/`, twin: `${BASE}/en/screen-sharing-without-install/`, lang: "de", faqSync: true },
  { file: "viewer/public/en/screen-sharing-without-install/index.html", url: `${BASE}/en/screen-sharing-without-install/`, twin: `${BASE}/bildschirm-teilen-ohne-installation/`, lang: "en", faqSync: true },
  { file: "viewer/public/fernwartung-open-source/index.html", url: `${BASE}/fernwartung-open-source/`, twin: `${BASE}/en/open-source-remote-support/`, lang: "de", faqSync: true },
  { file: "viewer/public/en/open-source-remote-support/index.html", url: `${BASE}/en/open-source-remote-support/`, twin: `${BASE}/fernwartung-open-source/`, lang: "en", faqSync: true },
  { file: "viewer/public/vergleich/quick-assist/index.html", url: `${BASE}/vergleich/quick-assist/`, twin: `${BASE}/en/compare/quick-assist/`, lang: "de", faqSync: true },
  { file: "viewer/public/en/compare/quick-assist/index.html", url: `${BASE}/en/compare/quick-assist/`, twin: `${BASE}/vergleich/quick-assist/`, lang: "en", faqSync: true },
  { file: "viewer/public/vergleich/gotoassist/index.html", url: `${BASE}/vergleich/gotoassist/`, twin: `${BASE}/en/compare/gotoassist/`, lang: "de", faqSync: true },
  { file: "viewer/public/en/compare/gotoassist/index.html", url: `${BASE}/en/compare/gotoassist/`, twin: `${BASE}/vergleich/gotoassist/`, lang: "en", faqSync: true },
  { file: "viewer/public/vergleich/splashtop/index.html", url: `${BASE}/vergleich/splashtop/`, twin: `${BASE}/en/compare/splashtop/`, lang: "de", faqSync: true },
  { file: "viewer/public/en/compare/splashtop/index.html", url: `${BASE}/en/compare/splashtop/`, twin: `${BASE}/vergleich/splashtop/`, lang: "en", faqSync: true },
  { file: "viewer/public/vergleich/zoho-assist/index.html", url: `${BASE}/vergleich/zoho-assist/`, twin: `${BASE}/en/compare/zoho-assist/`, lang: "de", faqSync: true },
  { file: "viewer/public/en/compare/zoho-assist/index.html", url: `${BASE}/en/compare/zoho-assist/`, twin: `${BASE}/vergleich/zoho-assist/`, lang: "en", faqSync: true },
  { file: "viewer/public/vergleich/fixme-it/index.html", url: `${BASE}/vergleich/fixme-it/`, twin: `${BASE}/en/compare/fixme-it/`, lang: "de", faqSync: true },
  { file: "viewer/public/en/compare/fixme-it/index.html", url: `${BASE}/en/compare/fixme-it/`, twin: `${BASE}/vergleich/fixme-it/`, lang: "en", faqSync: true },
  { file: "viewer/public/fernwartung-kostenlos/index.html", url: `${BASE}/fernwartung-kostenlos/`, twin: `${BASE}/en/free-remote-support/`, lang: "de", faqSync: true },
  { file: "viewer/public/en/free-remote-support/index.html", url: `${BASE}/en/free-remote-support/`, twin: `${BASE}/fernwartung-kostenlos/`, lang: "en", faqSync: true },
];

function doc(page: Page): Document {
  return new JSDOM(readFileSync(f(page.file), "utf-8")).window.document;
}

describe("marketing pages — CSP hash parity", () => {
  it("Caddyfile script-src whitelists exactly the inline JSON-LD blocks that are served", () => {
    const computed = computeServedHashes(REPO);
    const caddy = caddyScriptSrcHashes(readFileSync(f(CADDYFILE_REL), "utf-8"));
    expect(caddy).toEqual(computed);
  });
});

describe("llms.txt lists the comparison surface (GEO)", () => {
  const llms = readFileSync(f("viewer/public/llms.txt"), "utf-8");
  const mustContain = [
    "https://auffi.app/vergleich/",
    "https://auffi.app/vergleich/teamviewer/",
    "https://auffi.app/vergleich/anydesk/",
    "https://auffi.app/vergleich/rustdesk/",
    "https://auffi.app/vergleich/chrome-remote-desktop/",
    "https://auffi.app/vergleich/teamviewer-kommerzielle-nutzung/",
    "https://auffi.app/bildschirm-teilen-ohne-installation/",
    "https://auffi.app/vergleich/quick-assist/",
    "https://auffi.app/vergleich/gotoassist/",
    "https://auffi.app/vergleich/splashtop/",
    "https://auffi.app/vergleich/zoho-assist/",
    "https://auffi.app/vergleich/fixme-it/",
  ];
  for (const url of mustContain) {
    it(`mentions ${url}`, () => expect(llms).toContain(url));
  }
  it("states free for commercial use", () => {
    expect(llms.toLowerCase()).toContain("gewerblich");
  });
});

// --- Hub/spoke keyword targeting -------------------------------------------
// Search Console (2026-07-26) showed the hub /vergleich/ taking 190 impressions at
// position 51 for "teamviewer alternative" while its own spoke /vergleich/teamviewer/
// sat at position 8 with 3 impressions: the hub title led with the head term and every
// spoke title led with the near-zero-volume "Auffi vs X", so Google kept picking the
// hub. Contract: exactly one page per intent — the hub owns list intent, each spoke
// owns one "<tool> alternative" head term — and the hub passes equity down with
// exact-match anchors.
type Target = { path: string; lang: "de" | "en"; role: "hub" | "spoke"; keyword: string };

const TARGETS: Target[] = [
  { path: "/vergleich/", lang: "de", role: "hub", keyword: "fernwartungssoftware im vergleich" },
  { path: "/vergleich/teamviewer/", lang: "de", role: "spoke", keyword: "teamviewer alternative" },
  { path: "/vergleich/anydesk/", lang: "de", role: "spoke", keyword: "anydesk alternative" },
  { path: "/vergleich/rustdesk/", lang: "de", role: "spoke", keyword: "rustdesk alternative" },
  { path: "/vergleich/chrome-remote-desktop/", lang: "de", role: "spoke", keyword: "chrome remote desktop alternative" },
  { path: "/vergleich/teamviewer-kommerzielle-nutzung/", lang: "de", role: "spoke", keyword: "teamviewer kommerzielle nutzung" },
  { path: "/vergleich/quick-assist/", lang: "de", role: "spoke", keyword: "quick assist alternative" },
  { path: "/vergleich/gotoassist/", lang: "de", role: "spoke", keyword: "gotoassist alternative" },
  { path: "/vergleich/splashtop/", lang: "de", role: "spoke", keyword: "splashtop alternative" },
  { path: "/vergleich/zoho-assist/", lang: "de", role: "spoke", keyword: "zoho assist alternative" },
  { path: "/vergleich/fixme-it/", lang: "de", role: "spoke", keyword: "fixme it alternative" },
  { path: "/bildschirm-teilen-ohne-installation/", lang: "de", role: "spoke", keyword: "bildschirm teilen ohne installation" },
  { path: "/fernwartung-open-source/", lang: "de", role: "spoke", keyword: "fernwartung open source" },
  { path: "/fernwartung-kostenlos/", lang: "de", role: "spoke", keyword: "fernwartung kostenlos" },
  { path: "/en/compare/", lang: "en", role: "hub", keyword: "remote support software compared" },
  { path: "/en/compare/teamviewer/", lang: "en", role: "spoke", keyword: "teamviewer alternative" },
  { path: "/en/compare/anydesk/", lang: "en", role: "spoke", keyword: "anydesk alternative" },
  { path: "/en/compare/rustdesk/", lang: "en", role: "spoke", keyword: "rustdesk alternative" },
  { path: "/en/compare/chrome-remote-desktop/", lang: "en", role: "spoke", keyword: "chrome remote desktop alternative" },
  { path: "/en/compare/teamviewer-commercial-use/", lang: "en", role: "spoke", keyword: "teamviewer commercial use" },
  { path: "/en/compare/quick-assist/", lang: "en", role: "spoke", keyword: "quick assist alternative" },
  { path: "/en/compare/gotoassist/", lang: "en", role: "spoke", keyword: "gotoassist alternative" },
  { path: "/en/compare/splashtop/", lang: "en", role: "spoke", keyword: "splashtop alternative" },
  { path: "/en/compare/zoho-assist/", lang: "en", role: "spoke", keyword: "zoho assist alternative" },
  { path: "/en/compare/fixme-it/", lang: "en", role: "spoke", keyword: "fixme it alternative" },
  { path: "/en/screen-sharing-without-install/", lang: "en", role: "spoke", keyword: "screen sharing without installation" },
  { path: "/en/open-source-remote-support/", lang: "en", role: "spoke", keyword: "open source remote support" },
  { path: "/en/free-remote-support/", lang: "en", role: "spoke", keyword: "free remote support" },
];

const targetFile = (t: Target) => `viewer/public${t.path}index.html`;
const targetDoc = (t: Target) => new JSDOM(readFileSync(f(targetFile(t)), "utf-8")).window.document;

/** Case- and separator-insensitive so "TeamViewer-Alternative" matches "teamviewer alternative". */
const norm = (s: string) =>
  s.toLowerCase().replace(/[-–—_/&:,.?!"'|]/g, " ").replace(/\s+/g, " ").trim();

const titleOf = (t: Target) => norm(targetDoc(t).querySelector("title")?.textContent ?? "");
const h1Of = (t: Target) => norm(targetDoc(t).querySelector("h1")?.textContent ?? "");

describe("comparison cluster — hub/spoke keyword targeting", () => {
  for (const t of TARGETS) {
    describe(t.path, () => {
      it("title carries its own primary keyword", () => {
        expect(titleOf(t), `title of ${t.path}`).toContain(t.keyword);
      });

      it("h1 carries its own primary keyword", () => {
        expect(h1Of(t), `h1 of ${t.path}`).toContain(t.keyword);
      });

      it("does not claim another page's primary keyword in title or h1", () => {
        const foreign = TARGETS.filter(
          (o) => o.lang === t.lang && o.path !== t.path && !t.keyword.includes(o.keyword),
        );
        const title = titleOf(t);
        const h1 = h1Of(t);
        for (const o of foreign) {
          expect(title, `${t.path} title must not target ${o.path}`).not.toContain(o.keyword);
          expect(h1, `${t.path} h1 must not target ${o.path}`).not.toContain(o.keyword);
        }
      });
    });
  }

  for (const lang of ["de", "en"] as const) {
    const hub = TARGETS.find((t) => t.lang === lang && t.role === "hub")!;
    const spokes = TARGETS.filter((t) => t.lang === lang && t.role === "spoke");

    describe(`${hub.path} passes equity to its spokes`, () => {
      for (const spoke of spokes) {
        it(`links to ${spoke.path} with an anchor containing "${spoke.keyword}"`, () => {
          const anchors = Array.from(targetDoc(hub).querySelectorAll(`a[href="${spoke.path}"]`));
          expect(anchors.length, `hub links to ${spoke.path}`).toBeGreaterThan(0);
          const texts = anchors.map((a) => norm(a.textContent ?? ""));
          expect(texts.some((x) => x.includes(spoke.keyword)), `anchor texts: ${texts.join(" | ")}`).toBe(true);
        });
      }

      it("declares itself a list page via ItemList schema covering every spoke", () => {
        const schema = Array.from(targetDoc(hub).querySelectorAll('script[type="application/ld+json"]'))
          .map((s) => JSON.parse(s.textContent ?? "{}"))
          .find((j) => j["@type"] === "ItemList");
        expect(schema, "ItemList schema present").toBeTruthy();
        const urls = schema.itemListElement.map((e: { url: string }) => e.url);
        for (const spoke of spokes) expect(urls).toContain(`${BASE}${spoke.path}`);
      });
    });

    describe(`${hub.path} spokes link back`, () => {
      for (const spoke of spokes) {
        it(`${spoke.path} links up to the hub`, () => {
          const up = targetDoc(spoke).querySelectorAll(`a[href="${hub.path}"]`);
          expect(up.length, `${spoke.path} → ${hub.path}`).toBeGreaterThan(0);
        });
      }

      // Search engines render breadcrumbs from this markup; a middle crumb
      // that points at the spoke itself loses the hub link exactly where it
      // matters most.
      for (const spoke of spokes.filter((s) => s.path.startsWith(hub.path))) {
        it(`${spoke.path} BreadcrumbList routes the middle crumb to the hub`, () => {
          const crumbs = Array.from(targetDoc(spoke).querySelectorAll('script[type="application/ld+json"]'))
            .map((s) => JSON.parse(s.textContent ?? "{}"))
            .find((j) => j["@type"] === "BreadcrumbList");
          expect(crumbs, "BreadcrumbList schema present").toBeTruthy();
          const items = crumbs.itemListElement as Array<{ position: number; item: string }>;
          expect(items).toHaveLength(3);
          expect(items[1].item).toBe(`${BASE}${hub.path}`);
          expect(items[2].item).toBe(`${BASE}${spoke.path}`);
        });
      }
    });
  }
});

// --- Equity into the intent spokes from outside the cluster -----------------
// Search Console (2026-09-27): "fernwartung opensource" drew 176 impressions, and
// Google answered them with the hub at position 52 while /fernwartung-open-source/
// itself saw 1 impression. Every link into that spoke came from inside the cluster;
// the landing page — the only page with real click signal, all of it brand traffic —
// linked the hub and nothing else. Contract: the landing page links each intent spoke
// of its language, and the tool spoke closest to an intent links it too, each with an
// anchor carrying the spoke's own head term.
const CROSS_LINKS: Array<{ from: string; to: string }> = [
  { from: "viewer/index.html", to: "/bildschirm-teilen-ohne-installation/" },
  { from: "viewer/index.html", to: "/fernwartung-open-source/" },
  { from: "viewer/index.html", to: "/fernwartung-kostenlos/" },
  { from: "viewer/en/index.html", to: "/en/screen-sharing-without-install/" },
  { from: "viewer/en/index.html", to: "/en/open-source-remote-support/" },
  { from: "viewer/en/index.html", to: "/en/free-remote-support/" },
  // Search Console (2026-10-23): the EN RustDesk and AnyDesk spokes sat at position
  // 16–21 for their head terms and Quick Assist had demand at 9–35 without any page —
  // the landing page, the only page with click signal, linked none of them.
  { from: "viewer/index.html", to: "/vergleich/rustdesk/" },
  { from: "viewer/index.html", to: "/vergleich/anydesk/" },
  { from: "viewer/index.html", to: "/vergleich/quick-assist/" },
  { from: "viewer/en/index.html", to: "/en/compare/rustdesk/" },
  { from: "viewer/en/index.html", to: "/en/compare/anydesk/" },
  { from: "viewer/en/index.html", to: "/en/compare/quick-assist/" },
  { from: "viewer/public/vergleich/rustdesk/index.html", to: "/fernwartung-open-source/" },
  { from: "viewer/public/en/compare/rustdesk/index.html", to: "/en/open-source-remote-support/" },
];

describe("intent spokes receive equity from outside the cluster", () => {
  for (const { from, to } of CROSS_LINKS) {
    const keyword = TARGETS.find((t) => t.path === to)!.keyword;
    it(`${from} links to ${to} with an anchor containing "${keyword}"`, () => {
      const d = new JSDOM(readFileSync(f(from), "utf-8")).window.document;
      const texts = Array.from(d.querySelectorAll(`a[href="${to}"]`)).map((a) => norm(a.textContent ?? ""));
      expect(texts.some((x) => x.includes(keyword)), `anchor texts: ${texts.join(" | ") || "(none)"}`).toBe(true);
    });
  }
});

// Search Console (2026-10-23): the brand query "auffi" sat at position 4 — homonyms
// (Aufi, Uffi, AFFI) compete for the name. A WebSite node tells Google the site's
// name is the brand, which also feeds the site-name line in the SERP.
describe("landing pages declare the brand as the site name", () => {
  for (const file of ["viewer/index.html", "viewer/en/index.html"]) {
    it(`${file} carries a WebSite node named Auffi for https://auffi.app/`, () => {
      const d = new JSDOM(readFileSync(f(file), "utf-8")).window.document;
      const nodes = Array.from(d.querySelectorAll('script[type="application/ld+json"]'))
        .map((s) => JSON.parse(s.textContent ?? "{}"))
        .flatMap((j) => (Array.isArray(j["@graph"]) ? j["@graph"] : [j]));
      const site = nodes.find((n) => n["@type"] === "WebSite");
      expect(site, "WebSite node present").toBeTruthy();
      expect(site.name).toBe("Auffi");
      expect(site.url).toBe("https://auffi.app/");
    });
  }
});

// "fernwartung ohne installation" ranked at position 23.5 although the no-install
// page never said "Fernwartung" outside its footer link. The page owns the
// no-install intent under both names searchers use for it.
describe("no-install spoke carries the remote-support variant of its intent", () => {
  const variants = [
    { path: "/bildschirm-teilen-ohne-installation/", phrase: "fernwartung ohne installation" },
    { path: "/en/screen-sharing-without-install/", phrase: "remote support without installation" },
  ];
  for (const { path, phrase } of variants) {
    const t = TARGETS.find((x) => x.path === path)!;
    it(`${path} says "${phrase}" in its description and its lead`, () => {
      const d = targetDoc(t);
      const desc = norm(d.querySelector('meta[name="description"]')?.getAttribute("content") ?? "");
      const lead = norm(d.querySelector("main .vs-lead")?.textContent ?? "");
      expect(desc, "description").toContain(phrase);
      expect(lead, "lead").toContain(phrase);
    });
  }
});

// --- Hub/spoke authority balance -------------------------------------------
// Search Console (2026-08-25) showed the split from the 2026-07-26 title fix had not
// landed: the hub /vergleich/ still drew 509 impressions at position 51 with 0 clicks
// while its spoke /vergleich/teamviewer/ sat at position 7 with 4 impressions. The
// body text explained why — the hub ran 998 words and said "TeamViewer-Alternative"
// three times; the spoke ran 486 words and said it once. Google was picking the
// stronger page, and that was the hub. Contract: for its own head term the spoke must
// be both the heavier page and the one that says it more often.
// A spoke below this is a stub that Google will pass over for the hub; the hub is
// allowed to run longer than its spokes — it legitimately carries an 8-tool table —
// but not so much longer that it becomes the better answer for a spoke's head term.
const SPOKE_MIN_WORDS = 700;
const HUB_MAX_RATIO = 1.3;

const mainOf = (t: Target) => targetDoc(t).querySelector("main");
const bodyTextOf = (t: Target) => norm(mainOf(t)?.textContent ?? "");
const wordsOf = (t: Target) => bodyTextOf(t).split(" ").filter(Boolean).length;
const keywordHitsOf = (t: Target, keyword: string) =>
  bodyTextOf(t).split(norm(keyword)).length - 1;

describe("comparison cluster — the spoke outweighs its hub", () => {
  for (const lang of ["de", "en"] as const) {
    const hub = TARGETS.find((t) => t.lang === lang && t.role === "hub")!;
    const spokes = TARGETS.filter((t) => t.lang === lang && t.role === "spoke");

    it(`${hub.path} does not dwarf its thinnest spoke`, () => {
      const thinnest = Math.min(...spokes.map(wordsOf));
      expect(
        wordsOf(hub),
        `hub ${wordsOf(hub)} words vs thinnest spoke ${thinnest}`,
      ).toBeLessThanOrEqual(Math.round(thinnest * HUB_MAX_RATIO));
    });

    for (const spoke of spokes) {
      describe(spoke.path, () => {
        it(`says "${spoke.keyword}" in its body more often than ${hub.path} does`, () => {
          const mine = keywordHitsOf(spoke, spoke.keyword);
          const hubs = keywordHitsOf(hub, spoke.keyword);
          expect(mine, `${spoke.path} must use its own head term`).toBeGreaterThan(0);
          expect(
            mine,
            `${spoke.path} says it ${mine}x, hub says it ${hubs}x`,
          ).toBeGreaterThan(hubs);
        });

        it("carries enough body text to stand on its own", () => {
          const mine = wordsOf(spoke);
          expect(mine, `${spoke.path} has ${mine} words`).toBeGreaterThanOrEqual(SPOKE_MIN_WORDS);
        });
      });
    }
  }
});

describe("marketing pages — on-page SEO invariants", () => {
  for (const page of PAGES) {
    describe(page.url, () => {
      it("file exists", () => expect(existsSync(f(page.file)), page.file).toBe(true));

      it("canonical equals its own URL", () => {
        const c = doc(page).querySelector('link[rel="canonical"]')?.getAttribute("href");
        expect(c).toBe(page.url);
      });

      it("has reciprocal hreflang (self, twin, x-default→de)", () => {
        const d = doc(page);
        const alts = Array.from(d.querySelectorAll('link[rel="alternate"][hreflang]')).map((l) => ({
          lang: l.getAttribute("hreflang"),
          href: l.getAttribute("href"),
        }));
        const self = page.url;
        const twin = page.twin;
        const de = page.lang === "de" ? self : twin;
        expect(alts).toEqual(
          expect.arrayContaining([
            { lang: "de", href: de },
            { lang: "en", href: page.lang === "en" ? self : twin },
            { lang: "x-default", href: de },
          ]),
        );
      });

      it("has a non-empty title and a non-trivial description", () => {
        const d = doc(page);
        const title = d.querySelector("title")?.textContent?.trim() ?? "";
        const desc = d.querySelector('meta[name="description"]')?.getAttribute("content")?.trim() ?? "";
        expect(title.length).toBeGreaterThan(10);
        // No upper bound: the existing pages deliberately run 200–270 chars.
        // Google truncates the SERP snippet; over-length is not an error.
        expect(desc.length).toBeGreaterThanOrEqual(50);
      });

      it("is listed in sitemap.xml and indexnow-ping.sh", () => {
        const sitemap = readFileSync(f("viewer/public/sitemap.xml"), "utf-8");
        const indexnow = readFileSync(f("ops/indexnow-ping.sh"), "utf-8");
        expect(sitemap, "sitemap").toContain(`<loc>${page.url}</loc>`);
        expect(indexnow, "indexnow").toContain(`"${page.url}"`);
      });

      if (page.faqSync) {
        it("every visible FAQ <h3>/<p> pair matches the FAQPage schema verbatim", () => {
          const d = doc(page);
          const schema = Array.from(d.querySelectorAll('script[type="application/ld+json"]'))
            .map((s) => JSON.parse(s.textContent ?? "{}"))
            .find((j) => j["@type"] === "FAQPage");
          expect(schema, "FAQPage schema present").toBeTruthy();
          const pairs = new Map<string, string>();
          for (const q of schema.mainEntity) pairs.set(q.name.trim(), q.acceptedAnswer.text.trim());
          const faqSection = Array.from(d.querySelectorAll("section")).find((s) =>
            /Häufige Fragen|Frequently asked|FAQ/i.test(s.querySelector("h2")?.textContent ?? ""),
          );
          expect(faqSection, "visible FAQ section present").toBeTruthy();
          const h3s = Array.from(faqSection!.querySelectorAll("h3"));
          expect(h3s.length).toBeGreaterThan(0);
          for (const h3 of h3s) {
            const q = (h3.textContent ?? "").trim();
            const a = (h3.nextElementSibling?.textContent ?? "").trim();
            expect(pairs.has(q), `schema has question: ${q}`).toBe(true);
            expect(pairs.get(q)).toBe(a);
          }
        });
      }
    });
  }
});

// --- CSP style-src parity -----------------------------------------------------
// The Caddyfile sends `style-src 'self'` for every page, so an inline <style>
// block is silently dropped in production (the comparison tables shipped
// unstyled for weeks that way). Styles belong in a file the page links.
describe("static pages — CSP style-src 'self'", () => {
  const caddy = readFileSync(f(CADDYFILE_REL), "utf8");
  it("the Caddyfile still forbids inline styles (or this guard is moot)", () => {
    expect(caddy).toMatch(/style-src 'self'[;"]/);
  });

  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = resolve(dir, e.name);
      return e.isDirectory() ? walk(p) : p.endsWith(".html") ? [p] : [];
    });
  const pages = [f("viewer/index.html"), f("viewer/en/index.html"), ...walk(f("viewer/public"))];
  it("covers the marketing surface", () => {
    expect(pages.length).toBeGreaterThan(20);
  });
  for (const page of pages) {
    it(`${page.slice(REPO.length + 1)} has no inline <style> block`, () => {
      expect(readFileSync(page, "utf8")).not.toMatch(/<style[\s>]/);
    });
    // Without 'unsafe-inline' the same CSP drops style="…" attributes too,
    // inline SVG included.
    it(`${page.slice(REPO.length + 1)} has no inline style="…" attribute`, () => {
      expect(readFileSync(page, "utf8")).not.toMatch(/\sstyle\s*=/i);
    });
  }
});

// --- Problem melden: every static page carries the shared report dialog ------
describe("report dialog on static pages", () => {
  const extra = [
    "viewer/index.html",
    "viewer/en/index.html",
    "viewer/public/datenschutz/index.html",
    "viewer/public/impressum/index.html",
  ];
  const files = [...new Set([...PAGES.map((p) => p.file), ...extra])];

  it.each(files)("%s loads /report-dialog.js and links a footer trigger", (file) => {
    const html = readFileSync(f(file), "utf-8");
    const d = new JSDOM(html).window.document;
    expect(d.querySelector('script[src="/report-dialog.js"]')).not.toBeNull();
    expect(d.querySelector('link[href="/report-dialog.css"]')).not.toBeNull();
    const btn = d.querySelector("#site-footer button.site-footer__report[data-auffi-report]");
    expect(btn).not.toBeNull();
    const en = /<html[^>]*lang="en"/.test(html);
    expect(btn?.textContent?.trim()).toBe(en ? "Report a problem" : "Problem melden");
    expect(html).not.toMatch(/feedback-fab\.(js|css)/);
  });
});
