#!/usr/bin/env node
/**
 * Ratcheted refactor and sprawl budget gate across all workspace packages and
 * high-churn subdirectories.
 *
 * Hard gate (exits non-zero when --strict <pkg,...> or --all is passed):
 *   - Every source file (.ts, .tsx, .css) in checked packages is <= 700 lines.
 *   - Total LOC for each checked package and tracked subdirectory stays at or
 *     below its ratcheted ceiling.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const MAX_FILE_LINES = 700;

const PACKAGE_BUDGETS = {
  protocol: { dir: "packages/protocol/src", ceilingLoc: 2750 },
  wake: { dir: "packages/wake/src", ceilingLoc: 4900 },
  mcp: { dir: "packages/mcp/src", ceilingLoc: 8100 },
  server: { dir: "packages/server/src", ceilingLoc: 20300 },
  ui: { dir: "packages/ui/src", ceilingLoc: 9250 },
  pair: { dir: "packages/pair/src", ceilingLoc: 18000 },
  overlay: { dir: "packages/overlay/src", ceilingLoc: 65800 },
};

const DIRECTORY_BUDGETS = {
  "overlay/hooks": { dir: "packages/overlay/src/hooks", ceilingLoc: 11000 },
  "overlay/styles": { dir: "packages/overlay/src/styles", ceilingLoc: 10100 },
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

function measureDir(root, relDir) {
  const files = collectFiles(path.join(root, relDir));
  let loc = 0;
  let maxLines = 0;
  const over = [];
  for (const file of files) {
    const lines = countLines(file);
    loc += lines;
    if (lines > maxLines) maxLines = lines;
    if (lines > MAX_FILE_LINES) {
      over.push({ file: path.relative(root, file), lines });
    }
  }
  over.sort((a, b) => b.lines - a.lines);
  return { fileCount: files.length, loc, maxLines, over };
}

function parseStrictPackages(argv) {
  if (argv.includes("--all")) {
    return new Set([
      ...Object.keys(PACKAGE_BUDGETS),
      ...Object.keys(DIRECTORY_BUDGETS),
    ]);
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

function resolveRowStatus(isStrict, failed) {
  if (failed) return "FAIL";
  return isStrict ? "PASS" : "track";
}

function recordEntryFailures(cfg, m, failures) {
  for (const item of m.over) {
    failures.push(`${item.file}: ${item.lines} lines (cap ${MAX_FILE_LINES})`);
  }
  if (m.loc > cfg.ceilingLoc) {
    failures.push(
      `${cfg.dir}: ${m.loc} LOC exceeds ceiling ${cfg.ceilingLoc} (+${m.loc - cfg.ceilingLoc})`,
    );
  }
}

function evaluateEntries(entries, opts) {
  const { root, strictSet, quiet, failures } = opts;
  let totalFiles = 0;
  let totalLoc = 0;
  let totalCeiling = 0;
  let totalOver = 0;
  for (const [name, cfg] of Object.entries(entries)) {
    const m = measureDir(root, cfg.dir);
    totalFiles += m.fileCount;
    totalLoc += m.loc;
    totalCeiling += cfg.ceilingLoc;
    totalOver += m.over.length;
    const isStrict = strictSet.has(name);
    const failed = isStrict && (m.over.length > 0 || m.loc > cfg.ceilingLoc);
    if (failed) recordEntryFailures(cfg, m, failures);
    if (!quiet) {
      const delta = m.loc - cfg.ceilingLoc;
      const deltaStr = `${delta >= 0 ? "+" : ""}${delta}`;
      const status = resolveRowStatus(isStrict, failed);
      console.log(
        `${name.padEnd(14)} | ${String(m.fileCount).padStart(5)} | ${String(m.loc).padStart(6)} | ${String(cfg.ceilingLoc).padStart(7)} | ${deltaStr.padStart(7)} | ${String(m.maxLines).padStart(4)} | ${String(m.over.length).padStart(5)} | ${status}`,
      );
    }
  }
  return { totalFiles, totalLoc, totalCeiling, totalOver };
}

const argv = process.argv.slice(2);
const quiet = argv.includes("--quiet");
const strictSet = parseStrictPackages(argv);
const root = process.cwd();
const failures = [];

if (!quiet) {
  console.log(
    "Area           | Files |    LOC | Ceiling | Delta   | Max  | >700L | Status",
  );
  console.log(
    "---------------|-------|--------|---------|---------|------|-------|-------",
  );
}

const pkgTotals = evaluateEntries(PACKAGE_BUDGETS, {
  root,
  strictSet,
  quiet,
  failures,
});
if (!quiet) {
  console.log(
    "---------------|-------|--------|---------|---------|------|-------|-------",
  );
}
evaluateEntries(DIRECTORY_BUDGETS, { root, strictSet, quiet, failures });

if (!quiet) {
  const totalDelta = pkgTotals.totalLoc - pkgTotals.totalCeiling;
  console.log(
    "---------------|-------|--------|---------|---------|------|-------|-------",
  );
  console.log(
    `${"PACKAGES TOTAL".padEnd(14)} | ${String(pkgTotals.totalFiles).padStart(5)} | ${String(pkgTotals.totalLoc).padStart(6)} | ${String(pkgTotals.totalCeiling).padStart(7)} | ${`${totalDelta >= 0 ? "+" : ""}${totalDelta}`.padStart(7)} | ${"-".padStart(4)} | ${String(pkgTotals.totalOver).padStart(5)} | ${failures.length > 0 ? "FAIL" : "OK"}`,
  );
}

if (failures.length > 0) {
  console.error("\nRefactor budget violations:");
  for (const line of failures) console.error(`  - ${line}`);
  process.exit(1);
}
