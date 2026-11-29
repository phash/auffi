// Copy the shared "Problem melden" dialog (viewer/public/report-dialog.{js,css})
// into the dashboard and sharer public dirs. Each Vite bundle serves its own
// public/ as-is, so none of them can load the file from another package.
//
//   npm run report-ui:sync    write the copies (idempotent)
//   npm run report-ui:check   verify only; exit 1 if stale

import { copyFileSync, readFileSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const FILES = ["report-dialog.js", "report-dialog.css"];
export const TARGET_DIRS = ["dashboard/public", "sharer/public"];
const SOURCE_DIR = "viewer/public";

function readOrEmpty(path: string): Buffer {
  try {
    return readFileSync(path);
  } catch {
    return Buffer.alloc(0);
  }
}

export function syncReportUi(root: string, check: boolean): boolean {
  let inSync = true;
  for (const file of FILES) {
    const source = join(root, SOURCE_DIR, file);
    const want = readFileSync(source);
    for (const dir of TARGET_DIRS) {
      const copy = join(root, dir, file);
      if (want.equals(readOrEmpty(copy))) continue;
      inSync = false;
      if (!check) copyFileSync(source, copy);
    }
  }
  return inSync;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const check = process.argv.includes("--check");
  const inSync = syncReportUi(repoRoot, check);
  if (inSync) {
    console.log("✓ report dialog copies in sync");
  } else if (check) {
    console.error("✗ report dialog copies are stale — run `npm run report-ui:sync`");
    process.exit(1);
  } else {
    console.log("↻ wrote report dialog copies");
  }
}
