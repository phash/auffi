import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syncReportUi, TARGET_DIRS, FILES } from "../scripts/sync-report-ui";

const read = (p: string) => readFileSync(join(import.meta.dirname, "../..", p), "utf8");

describe("report dialog sync", () => {
  for (const dir of TARGET_DIRS) {
    for (const file of FILES) {
      it(`${dir}/${file} is an exact copy of viewer/public/${file}`, () => {
        expect(
          read(`${dir}/${file}`) === read(`viewer/public/${file}`),
          `${dir}/${file} is stale — run \`npm run report-ui:sync\` in viewer/`,
        ).toBe(true);
      });
    }
  }

  it("check mode reports drift without writing, sync mode repairs it", () => {
    const root = mkdtempSync(join(tmpdir(), "report-ui-"));
    for (const d of ["viewer/public", ...TARGET_DIRS]) mkdirSync(join(root, d), { recursive: true });
    for (const f of FILES) writeFileSync(join(root, "viewer/public", f), `src ${f}`);
    expect(syncReportUi(root, true)).toBe(false);
    expect(syncReportUi(root, true)).toBe(false);
    expect(syncReportUi(root, false)).toBe(false);
    expect(syncReportUi(root, true)).toBe(true);
    writeFileSync(join(root, TARGET_DIRS[0], FILES[0]), "drift");
    expect(syncReportUi(root, true)).toBe(false);
  });
});
