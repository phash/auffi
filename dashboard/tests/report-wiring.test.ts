import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { _setApiClientForTests as SetClient } from "../src/api.js";

interface Config {
  component: string;
  contactEmail?: string;
}

const ME = {
  id: 1,
  email: "helfer@example.com",
  emailVerifiedAt: 1,
  createdAt: 1,
  admin: false,
  pendingEmail: null,
  pendingEmailExpiresAt: null,
};

function respond(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

let configured: Config[];
let fabMounts: number;
let setClient: typeof SetClient | null = null;

function stubReport(): void {
  configured = [];
  fabMounts = 0;
  window.AuffiReport = {
    configure: (c) => configured.push(c),
    mountFab: () => {
      fabMounts += 1;
    },
    open: () => undefined,
  };
}

async function bootDashboard(meStatus: number, path = "/dashboard/login"): Promise<void> {
  vi.resetModules();
  const { _setApiClientForTests } = await import("../src/api.js");
  setClient = _setApiClientForTests;
  _setApiClientForTests({
    base: "",
    fetch: vi.fn(async () =>
      meStatus === 200 ? respond(ME, 200) : respond({ error: "unauthorized", message: "x" }, 401),
    ) as unknown as typeof fetch,
  });
  window.history.pushState({}, "", path);
  await import("../src/main.js");
  await vi.waitFor(() => expect(configured.length).toBeGreaterThan(0));
  await new Promise((r) => setTimeout(r, 20));
}

beforeEach(() => {
  document.body.innerHTML = `
    <header class="topbar"><div class="topbar-meta"></div><nav id="dashboard-nav"></nav></header>
    <main id="dashboard-root"></main>`;
  stubReport();
});

afterEach(() => {
  delete window.AuffiReport;
  setClient?.(null);
});

describe("report wiring", () => {
  it("configures component dashboard and prefills contact email from /api/me", async () => {
    await bootDashboard(200);
    await vi.waitFor(() => {
      const last = configured[configured.length - 1];
      expect(last.component).toBe("dashboard");
      expect(last.contactEmail).toBe("helfer@example.com");
    });
  });

  it("drops the contact email when the session ends", async () => {
    await bootDashboard(200);
    await vi.waitFor(() =>
      expect(configured[configured.length - 1].contactEmail).toBe("helfer@example.com"),
    );
    const { _setApiClientForTests } = await import("../src/api.js");
    const { refreshSession } = await import("../src/session.js");
    _setApiClientForTests({
      base: "",
      fetch: vi.fn(async () =>
        respond({ error: "unauthorized", message: "x" }, 401),
      ) as unknown as typeof fetch,
    });
    await refreshSession();
    const last = configured[configured.length - 1];
    expect(last.component).toBe("dashboard");
    expect(last.contactEmail).toBeUndefined();
  });

  it("mounts the FAB also when logged out, without an email", async () => {
    await bootDashboard(401);
    expect(fabMounts).toBeGreaterThan(0);
    for (const c of configured) {
      expect(c.component).toBe("dashboard");
      expect(c.contactEmail ?? "").toBe("");
    }
  });

  it("/admin/feedback route is gone", async () => {
    await bootDashboard(200, "/dashboard/admin/feedback");
    expect(document.getElementById("dashboard-root")?.textContent).toContain("Seite nicht gefunden");
  });
});
