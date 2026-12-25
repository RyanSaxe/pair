#!/usr/bin/env node
/**
 * Refactor quality gate for the full-repo simplification waves.
 *
 * Hard gate (exits non-zero when --strict <pkg,...> or --all is passed):
 *   - Every source file (.ts, .tsx, .css) in checked packages is <= 450 lines.
 *
 * Visibility guide (always printed):
 *   - Package file count, total LOC, target LOC, max file LOC, and files > 450L.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const MAX_FILE_LINES = 450;

const PACKAGE_TARGETS = {
  protocol: { dir: "packages/protocol/src", targetLoc: 2100 },
  wake: { dir: "packages/wake/src", targetLoc: 3450 },
  mcp: { dir: "packages/mcp/src", targetLoc: 5450 },
  server: { dir: "packages/server/src", targetLoc: 12850 },
  ui: { dir: "packages/ui/src", targetLoc: 5736 },
  pair: { dir: "packages/pair/src", targetLoc: 12200 },
  overlay: { dir: "packages/overlay/src", targetLoc: 39000 },
};

const SOURCE_EXTS = new Set([".ts", ".tsx", ".css"]);

function collectFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      out.push(...collectFiles(full));
    } else if (SOURCE_EXTS.has(path.extname(entry))) {
      out.push(full);
    }
  }
  return out;
}

function countLines(filePath) {
  const raw = readFileSync(filePath, "utf8");
  if (raw.length === 0) return 0;
  const lines = raw.split("\n");
  return lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
}

function parseStrictPackages(argv) {
  if (argv.includes("--all")) {
    return new Set(Object.keys(PACKAGE_TARGETS));
  }
  const idx = argv.indexOf("--strict");
  if (idx === -1) return new Set();
  const raw = argv[idx + 1] ?? "";
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
  );
}

const strictPkgs = parseStrictPackages(process.argv.slice(2));
const root = process.cwd();
let totalFiles = 0;
let totalLoc = 0;
let totalTarget = 0;
let totalOver = 0;
const failures = [];

console.log(
  "Package    | Files |    LOC | Target | Delta   | Max  | >450L | Status",
);
console.log(
  "-----------|-------|--------|--------|---------|------|-------|-------",
);

for (const [pkg, cfg] of Object.entries(PACKAGE_TARGETS)) {
  const files = collectFiles(path.join(root, cfg.dir));
  let pkgLoc = 0;
  let maxLines = 0;
  const over = [];
  for (const file of files) {
    const lines = countLines(file);
    pkgLoc += lines;
    if (lines > maxLines) maxLines = lines;
    if (lines > MAX_FILE_LINES) {
      over.push({ file: path.relative(root, file), lines });
    }
  }
  over.sort((a, b) => b.lines - a.lines);
  totalFiles += files.length;
  totalLoc += pkgLoc;
  totalTarget += cfg.targetLoc;
  totalOver += over.length;

  const isStrict = strictPkgs.has(pkg);
  const failed = isStrict && over.length > 0;
  if (failed) {
    for (const item of over) {
      failures.push(
        `${item.file}: ${item.lines} lines (cap ${MAX_FILE_LINES})`,
      );
    }
  }
  const delta = pkgLoc - cfg.targetLoc;
  const deltaStr = `${delta >= 0 ? "+" : ""}${delta}`;
  let status = "track";
  if (failed) status = "FAIL";
  else if (isStrict) status = "PASS";

  console.log(
    `${pkg.padEnd(10)} | ${String(files.length).padStart(5)} | ${String(pkgLoc).padStart(6)} | ${String(cfg.targetLoc).padStart(6)} | ${deltaStr.padStart(7)} | ${String(maxLines).padStart(4)} | ${String(over.length).padStart(5)} | ${status}`,
  );
}

const totalDelta = totalLoc - totalTarget;
console.log(
  "-----------|-------|--------|--------|---------|------|-------|-------",
);
console.log(
  `${"TOTAL".padEnd(10)} | ${String(totalFiles).padStart(5)} | ${String(totalLoc).padStart(6)} | ${String(totalTarget).padStart(6)} | ${`${totalDelta >= 0 ? "+" : ""}${totalDelta}`.padStart(7)} | ${"-".padStart(4)} | ${String(totalOver).padStart(5)} | ${failures.length > 0 ? "FAIL" : "OK"}`,
);

if (failures.length > 0) {
  console.error("\nFiles exceeding the 450-line cap in strict packages:");
  for (const line of failures) console.error(`  - ${line}`);
  process.exit(1);
}
