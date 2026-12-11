import { describe, it, expect, afterEach, vi } from "vitest";
import { _setApiClientForTests } from "../src/api.js";
import { renderAdminStats } from "../src/views/admin-stats.js";

function makeRoot(): HTMLElement {
  while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
  const root = document.createElement("div");
  document.body.appendChild(root);
  return root;
}

function jsonResponse(body: unknown, status: number = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function flush(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

const okStats = {
  users: {
    total: 12,
    verified: 10,
    suspended: 0,
    active_24h: 3,
    active_7d: 7,
    active_30d: 11,
    new_24h: 1,
    new_7d: 2,
  },
  devices: { total: 4, online_now: 1, paired_24h: 0 },
  connections: {
    today: 5,
    week: 22,
    p2p_today: 4,
    relay_today: 1,
    relay_bytes_today: 1024 * 1024 * 3,
  },
  system: { db_size_bytes: 1234567, uptime_seconds: 3600 },
};

const okCodes = {
  total: 42,
  last24h: 5,
  last7d: 18,
  last30d: 33,
  perDay: [
    { day: "2026-05-21", count: 5 },
    { day: "2026-05-20", count: 7 },
  ],
  outcomes: {
    since: null,
    last7d: emptyWindow(),
    last30d: emptyWindow(),
    perDay: [],
  },
};

function emptyWindow() {
  return {
    attempts: 0,
    joined: 0,
    confirmed: 0,
    connected: 0,
    p2p: 0,
    relay: 0,
    unknownType: 0,
    failed: 0,
    failedBy: {},
    confirmedUnknown: 0,
    declined: 0,
    abandonedBy: {},
    unused: 0,
    rejoins: 0,
    medianTimeToMediaMs: null,
    medianDurationS: null,
  };
}

const outcomeWindow = {
  attempts: 10,
  joined: 9,
  confirmed: 6,
  connected: 3,
  p2p: 2,
  relay: 1,
  unknownType: 0,
  failed: 2,
  failedBy: { timeout: 1, "sharer-left": 1 },
  confirmedUnknown: 1,
  declined: 1,
  abandonedBy: { "viewer-left": 1, unknown: 1 },
  unused: 1,
  rejoins: 2,
  medianTimeToMediaMs: 2_345,
  medianDurationS: 754,
};

const codesWithOutcomes = {
  ...okCodes,
  outcomes: {
    since: Date.UTC(2026, 11, 11, 12),
    last7d: outcomeWindow,
    last30d: { ...outcomeWindow, attempts: 20 },
    perDay: [
      { day: "2026-12-12", connected: 2, failed: 1, confirmedUnknown: 0, other: 1 },
      { day: "2026-12-11", connected: 1, failed: 0, confirmedUnknown: 1, other: 0 },
    ],
  },
};

describe("renderAdminStats", () => {
  afterEach(() => _setApiClientForTests(null));

  it("shows a loading state until both responses land", () => {
    _setApiClientForTests({
      base: "",
      fetch: vi.fn(
        () => new Promise(() => undefined) as Promise<Response>,
      ) as unknown as typeof fetch,
    });
    const root = makeRoot();
    renderAdminStats(root, {
      path: "/admin/stats",
      segments: ["admin", "stats"],
      params: {},
      query: new URLSearchParams(),
    });
    expect((root.querySelector(".loading") as HTMLElement).textContent).toBe(
      "Lade Statistiken …",
    );
  });

  it("renders all four cards plus the perDay bars on a happy 200", async () => {
    _setApiClientForTests({
      base: "",
      fetch: vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u.endsWith("/api/admin/stats")) return jsonResponse(okStats);
        if (u.endsWith("/api/admin/stats/codes")) return jsonResponse(okCodes);
        return jsonResponse({}, 404);
      }) as unknown as typeof fetch,
    });
    const root = makeRoot();
    renderAdminStats(root, {
      path: "/admin/stats",
      segments: ["admin", "stats"],
      params: {},
      query: new URLSearchParams(),
    });
    await flush();
    await flush();

    // Section headers come through
    const headings = Array.from(root.querySelectorAll("h2")).map(
      (h) => h.textContent ?? "",
    );
    expect(headings).toContain("Code-Mints (DB)");
    expect(headings).toContain("Nutzer");
    expect(headings).toContain("Geräte (Unattended)");
    expect(headings).toContain("Verbindungen");
    expect(headings).toContain("System");
    expect(headings).toContain("Code-Mints pro Tag (letzte 30 Tage)");

    // Code-mint total renders verbatim
    expect(root.textContent).toContain("42");
    expect(root.textContent).toContain("5"); // last24h
    // Per-day rows
    expect(root.querySelectorAll(".perday-row").length).toBe(2);
  });

  it("shows an admin-only notice on 403", async () => {
    _setApiClientForTests({
      base: "",
      fetch: vi.fn(async () =>
        jsonResponse({ error: "admin-required", message: "admin privileges required" }, 403),
      ) as unknown as typeof fetch,
    });
    const root = makeRoot();
    renderAdminStats(root, {
      path: "/admin/stats",
      segments: ["admin", "stats"],
      params: {},
      query: new URLSearchParams(),
    });
    await flush();
    await flush();
    const err = root.querySelector(".error") as HTMLElement;
    expect(err).not.toBeNull();
    expect(err.textContent).toContain("Admin");
  });

  it("does not navigate away after unmount when an in-flight request 401s", async () => {
    let release: null | (() => void) = null;
    _setApiClientForTests({
      base: "",
      fetch: vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            release = () => resolve(jsonResponse({ error: "unauthorized" }, 401));
          }),
      ) as unknown as typeof fetch,
    });
    const before = window.location.pathname;
    const root = makeRoot();
    const cleanup = renderAdminStats(root, {
      path: "/admin/stats",
      segments: ["admin", "stats"],
      params: {},
      query: new URLSearchParams(),
    });
    await flush();
    expect(typeof cleanup, "renderer must return a cleanup for the router").toBe("function");
    (cleanup as () => void)();
    release!();
    await flush();
    await flush();
    expect(window.location.pathname, "must not have navigated after unmount").toBe(before);
  });

  it("renders uptime as a duration, not an 'ago' phrase", async () => {
    _setApiClientForTests({
      base: "",
      fetch: vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u.endsWith("/api/admin/stats")) return jsonResponse(okStats);
        if (u.endsWith("/api/admin/stats/codes")) return jsonResponse(okCodes);
        return jsonResponse({}, 404);
      }) as unknown as typeof fetch,
    });
    const root = makeRoot();
    renderAdminStats(root, {
      path: "/admin/stats",
      segments: ["admin", "stats"],
      params: {},
      query: new URLSearchParams(),
    });
    await flush();
    await flush();

    // uptime_seconds: 3600 → "1 Std" as a duration ("vor 1 Std" would be
    // a relative timestamp, semantically wrong for an uptime).
    expect(root.textContent).toContain("1 Std");
    expect(root.textContent).not.toContain("vor 1 Std");
  });

  it("renders an empty perDay block when codes.perDay is empty", async () => {
    _setApiClientForTests({
      base: "",
      fetch: vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u.endsWith("/api/admin/stats")) return jsonResponse(okStats);
        if (u.endsWith("/api/admin/stats/codes")) {
          return jsonResponse({ ...okCodes, perDay: [] });
        }
        return jsonResponse({}, 404);
      }) as unknown as typeof fetch,
    });
    const root = makeRoot();
    renderAdminStats(root, {
      path: "/admin/stats",
      segments: ["admin", "stats"],
      params: {},
      query: new URLSearchParams(),
    });
    await flush();
    await flush();
    expect(root.querySelectorAll(".perday-row").length).toBe(0);
    expect(root.textContent).toContain("Noch keine Code-Mints");
  });

  describe("ad-hoc connection funnel", () => {
    async function render(codes: unknown): Promise<HTMLElement> {
      _setApiClientForTests({
        base: "",
        fetch: vi.fn(async (url: unknown) => {
          const u = String(url);
          if (u.endsWith("/api/admin/stats")) return jsonResponse(okStats);
          if (u.endsWith("/api/admin/stats/codes")) return jsonResponse(codes);
          return jsonResponse({}, 404);
        }) as unknown as typeof fetch,
      });
      const root = makeRoot();
      renderAdminStats(root, {
        path: "/admin/stats",
        segments: ["admin", "stats"],
        params: {},
        query: new URLSearchParams(),
      });
      await flush();
      await flush();
      return root;
    }

    function section(root: HTMLElement, title: string): HTMLElement {
      const h2 = Array.from(root.querySelectorAll("h2")).find((h) => h.textContent === title);
      if (!h2) throw new Error(`no section ${title}`);
      return h2.parentElement as HTMLElement;
    }

    function dl(card: HTMLElement): Record<string, string> {
      const out: Record<string, string> = {};
      const dts = card.querySelectorAll("dt");
      dts.forEach((dt) => {
        out[dt.textContent ?? ""] = (dt.nextElementSibling as HTMLElement).textContent ?? "";
      });
      return out;
    }

    it("shows the 7- and 30-day funnel with shares of the previous stage", async () => {
      const root = await render(codesWithOutcomes);
      const week = dl(section(root, "Ad-hoc-Verbindungen (7 Tage)"));
      expect(week["Versuche"]).toBe("10");
      expect(week["Beigetreten"]).toBe("9 (90 %)");
      expect(week["Akzeptiert"]).toBe("6 (67 %)");
      expect(week["Mit Bild"]).toBe("3 (50 %)");
      expect(week["Fehlgeschlagen"]).toBe("2");
      expect(week["Akzeptiert, Ergebnis unklar"]).toBe("1");
      expect(week["Erfolgsquote"]).toBe("50 %");
      expect(week["Direkt / Relay / unbekannt"]).toBe("2 / 1 / 0");
      expect(week["Median Zeit bis Bild"]).toBe("2,3 s");
      expect(week["Median Dauer"]).toBe("13 min");
      expect(week["Abgelehnt"]).toBe("1");
      expect(week["Abgebrochen vor Akzeptieren"]).toBe("2");
      expect(week["Wiederbeitritte"]).toBe("2");
      expect(dl(section(root, "Ad-hoc-Verbindungen (30 Tage)"))["Versuche"]).toBe("20");
    });

    it("names the failure reasons in German", async () => {
      const root = await render(codesWithOutcomes);
      const reasons = dl(section(root, "Fehlgründe (30 Tage)"));
      expect(reasons).toEqual({ "Zeitüberschreitung": "1", "Sharer beendet": "1" });
    });

    it("says since when outcomes are recorded", async () => {
      const root = await render(codesWithOutcomes);
      expect(section(root, "Ad-hoc-Verbindungen (7 Tage)").textContent).toContain(
        "Daten seit 11.12.2026",
      );
    });

    it("shows dashes where a rate or median has no data", async () => {
      const root = await render({
        ...codesWithOutcomes,
        outcomes: { ...codesWithOutcomes.outcomes, last7d: emptyWindow() },
      });
      const week = dl(section(root, "Ad-hoc-Verbindungen (7 Tage)"));
      expect(week["Erfolgsquote"]).toBe("–");
      expect(week["Median Zeit bis Bild"]).toBe("–");
      expect(week["Median Dauer"]).toBe("–");
      expect(week["Beigetreten"]).toBe("0");
    });

    it("stacks the per-day outcome in four segments with a legend", async () => {
      const root = await render(codesWithOutcomes);
      const card = section(root, "Ergebnis pro Tag (Ad-hoc, letzte 30 Tage)");
      const rows = card.querySelectorAll(".outcome-row");
      expect(rows).toHaveLength(2);
      const segs = rows[0].querySelectorAll(".outcome-seg");
      expect(Array.from(segs).map((s) => s.className)).toEqual([
        "outcome-seg outcome-connected",
        "outcome-seg outcome-failed",
        "outcome-seg outcome-unknown",
        "outcome-seg outcome-other",
      ]);
      expect(rows[0].textContent).toContain("2026-12-12");
      expect(card.querySelector(".outcome-legend")?.textContent).toContain("Mit Bild");
    });

    it("explains when nothing has been recorded yet", async () => {
      const root = await render(okCodes);
      expect(section(root, "Ad-hoc-Verbindungen (7 Tage)").textContent).toContain(
        "Noch keine Daten",
      );
    });
  });
});
