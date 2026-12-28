#!/usr/bin/env node
/**
 * Per-file line-cap gate and per-package LOC visibility report.
 *
 * Hard gate:
 *   - Every source file (.ts, .tsx, .css) under packages/<pkg>/src/ is <= 700 lines.
 *   - In `--files <paths...>` mode (used by prek `max-file-lines`), other
 *     non-skipped text files are capped at 1,000 lines.
 *
 * Usage:
 *   node scripts/check-file-size.mjs --all            # print LOC table + enforce 700L cap
 *   node scripts/check-file-size.mjs --all --quiet    # enforce 700L cap quietly
 *   node scripts/check-file-size.mjs --strict a,b     # enforce 700L cap on selected areas
 *   node scripts/check-file-size.mjs --files <f...>   # check explicit file list (pre-commit)
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const MAX_SRC_FILE_LINES = 700;
const MAX_OTHER_FILE_LINES = 1000;

const PACKAGE_DIRS = {
  protocol: "packages/protocol/src",
  wake: "packages/wake/src",
  mcp: "packages/mcp/src",
  server: "packages/server/src",
  ui: "packages/ui/src",
  pair: "packages/pair/src",
  overlay: "packages/overlay/src",
};

const TRACKED_SUBDIRS = {
  "overlay/hooks": "packages/overlay/src/hooks",
  "overlay/styles": "packages/overlay/src/styles",
};

const SOURCE_EXTS = new Set([".ts", ".tsx", ".css"]);

const SKIP_TEXT_EXTS = new Set([
  ".lock",
  ".svg",
  ".json",
  ".jsonc",
  ".csv",
  ".tsv",
  ".jsonl",
  ".ndjson",
  ".sql",
  ".xml",
  ".md",
  ".mdx",
  ".markdown",
  ".map",
  ".snap",
  ".po",
  ".pot",
]);

const SKIP_FILE_RE =
  /(^|\/)([^/]+-lock\.[^/]+|[^/]+\.(min|generated|gen)\.[^/]+|[^/]+_pb2\.py|[^/]+\.pb\.go)$/;
const PKG_SRC_FILE_RE = /^packages\/[^/]+\/src\/.*\.(tsx?|css)$/;

function normalizeRelPath(root, filePath) {
  return path
    .relative(root, path.resolve(root, filePath))
    .split(path.sep)
    .join("/");
}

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
    if (lines > MAX_SRC_FILE_LINES) {
      over.push({ file: normalizeRelPath(root, file), lines });
    }
  }
  over.sort((a, b) => b.lines - a.lines);
  return { fileCount: files.length, loc, maxLines, over };
}

function parseStrictAreas(argv) {
  const idx = argv.indexOf("--strict");
  if (idx === -1) {
    return new Set([
      ...Object.keys(PACKAGE_DIRS),
      ...Object.keys(TRACKED_SUBDIRS),
    ]);
  }
  const raw = argv[idx + 1] ?? "";
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
  );
}

function checkExplicitFiles(root, fileArgs) {
  const violations = [];
  for (const arg of fileArgs) {
    const full = path.resolve(root, arg);
    if (!existsSync(full) || !statSync(full).isFile()) continue;
    const rel = normalizeRelPath(root, full);
    const ext = path.extname(rel).toLowerCase();
    if (SKIP_TEXT_EXTS.has(ext) || SKIP_FILE_RE.test(rel)) continue;
    const cap = PKG_SRC_FILE_RE.test(rel)
      ? MAX_SRC_FILE_LINES
      : MAX_OTHER_FILE_LINES;
    const lines = countLines(full);
    if (lines > cap) {
      violations.push(
        `${rel}: ${lines} lines (limit ${cap}) - split this file along a domain boundary.`,
      );
    }
  }
  if (violations.length > 0) {
    for (const msg of violations) console.error(msg);
    process.exit(1);
  }
}

function resolveRowStatus(isStrict, failed) {
  if (failed) return "FAIL";
  return isStrict ? "PASS" : "info";
}

function evaluateEntries(entries, opts) {
  const { root, strictSet, quiet, failures } = opts;
  let totalFiles = 0;
  let totalLoc = 0;
  let maxLines = 0;
  let totalOver = 0;
  for (const [name, relDir] of Object.entries(entries)) {
    const m = measureDir(root, relDir);
    totalFiles += m.fileCount;
    totalLoc += m.loc;
    if (m.maxLines > maxLines) maxLines = m.maxLines;
    totalOver += m.over.length;
    const isStrict = strictSet.has(name);
    const failed = isStrict && m.over.length > 0;
    if (failed) {
      for (const item of m.over) {
        failures.push(
          `${item.file}: ${item.lines} lines (cap ${MAX_SRC_FILE_LINES})`,
        );
      }
    }
    if (!quiet) {
      const status = resolveRowStatus(isStrict, failed);
      console.log(
        `${name.padEnd(14)} | ${String(m.fileCount).padStart(5)} | ${String(m.loc).padStart(6)} | ${String(m.maxLines).padStart(4)} | ${String(m.over.length).padStart(5)} | ${status}`,
      );
    }
  }
  return { totalFiles, totalLoc, maxLines, totalOver };
}

function runSummaryReport(argv, root) {
  const quiet = argv.includes("--quiet");
  const strictSet = parseStrictAreas(argv);
  const failures = [];
  const divider = "---------------|-------|--------|------|-------|-------";

  if (!quiet) {
    console.log("Area           | Files |    LOC | Max  | >700L | Status");
    console.log(divider);
  }

  const pkgTotals = evaluateEntries(PACKAGE_DIRS, {
    root,
    strictSet,
    quiet,
    failures,
  });
  if (!quiet) console.log(divider);
  evaluateEntries(TRACKED_SUBDIRS, { root, strictSet, quiet, failures });

  if (!quiet) {
    console.log(divider);
    console.log(
      `${"PACKAGES TOTAL".padEnd(14)} | ${String(pkgTotals.totalFiles).padStart(5)} | ${String(pkgTotals.totalLoc).padStart(6)} | ${String(pkgTotals.maxLines).padStart(4)} | ${String(pkgTotals.totalOver).padStart(5)} | ${failures.length > 0 ? "FAIL" : "OK"}`,
    );
  }

  if (failures.length > 0) {
    console.error("\nFile size cap violations:");
    for (const line of failures) console.error(`  - ${line}`);
    process.exit(1);
  }
}

const argv = process.argv.slice(2);
const root = process.cwd();
const filesIdx = argv.indexOf("--files");
if (filesIdx === -1) {
  runSummaryReport(argv, root);
} else {
  checkExplicitFiles(root, argv.slice(filesIdx + 1));
}
