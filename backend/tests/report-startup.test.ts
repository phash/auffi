import { describe, it, expect } from "vitest";
import { spawn } from "node:child_process";
import { join } from "node:path";

const KEY = "mrk_auffi_startup-secret-0123456789";

// Boots the real entry point (production logger = JSON lines) and returns its
// output once it listens.
async function bootLog(reportKey: string): Promise<string> {
  const backendDir = join(import.meta.dirname, "..");
  const child = spawn(join(backendDir, "node_modules", ".bin", "tsx"), ["src/index.ts"], {
    cwd: backendDir,
    env: {
      ...process.env,
      PORT: "0",
      HOST: "127.0.0.1",
      AUFFI_DB_PATH: ":memory:",
      NODE_ENV: "production",
      ALLOWED_ORIGINS: "http://127.0.0.1",
      REPORT_KEY: reportKey,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d: Buffer) => (out += d.toString()));
  child.stderr.on("data", (d: Buffer) => (out += d.toString()));
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`server never listened:\n${out}`)), 15_000);
      const poll = setInterval(() => {
        if (out.includes('"msg":"server listening"')) {
          clearTimeout(timer);
          clearInterval(poll);
          resolve();
        }
      }, 50);
    });
  } finally {
    child.kill("SIGTERM");
    await exited;
  }
  return out;
}

describe("report startup log", () => {
  it("says once that reporting is disabled when REPORT_KEY is empty", async () => {
    const out = await bootLog("");
    expect(out.split('"msg":"reporting disabled (REPORT_KEY empty)"')).toHaveLength(2);
  }, 30_000);

  it("stays silent about reporting and never logs the key when one is set", async () => {
    const out = await bootLog(KEY);
    expect(out).not.toContain("reporting disabled");
    expect(out).not.toContain("startup-secret");
  }, 30_000);
});
