#!/usr/bin/env node
/**
 * Mechanical guard enforcing strict decoupling between the 6 core packages
 * (`protocol`, `wake`, `overlay`, `ui`, `server`, `mcp`) and `@ryansaxe/pair`.
 *
 * Forbids:
 * (a) Importing `@ryansaxe/pair` (or any subpath) from a core package.
 * (b) Hardcoding Pair-only workflow/route/UI literals (`"Round "`, `` `Round ${ ``,
 *     `"round "`, `"/agreed"`, `"Agreed"`, or `"agreed"` route/UI strings) inside
 *     any core package source file.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

export const CORE_PACKAGES = [
  "protocol",
  "wake",
  "overlay",
  "ui",
  "server",
  "mcp",
];

const CORE_SRC_RE = new RegExp(
  `^packages/(?:${CORE_PACKAGES.join("|")})/src/.*\\.[cm]?[jt]sx?$`,
);

const PAIR_IMPORT_RE =
  /(?:from\s+["']@ryansaxe\/pair(?:\/[^"']*)?["']|\bimport\s*\(\s*["']@ryansaxe\/pair(?:\/[^"']*)?["']\s*\))/g;

const PAIR_CONCEPT_PATTERNS = [
  {
    label: 'Pair round literal ("Round" / "Round " / "round ")',
    re: /["'`]Round["'`]|["'`][Rr]ound\s(?:\$\{|[^"'`\n]*)/g,
  },
  {
    label: 'Pair "/agreed" route or slug literal',
    re: /\/agreed(?:\b|\/|["'`$?\\])/g,
  },
  {
    label: 'Pair "Agreed" / "agreed" UI or workflow string literal',
    re: /["'](?:Agreed|agreed)["']/g,
  },
];

function lineAt(text, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i += 1) {
    if (text[i] === "\n") line += 1;
  }
  return line;
}

function normalizeRepoPath(filePath) {
  const rel = path.relative(process.cwd(), path.resolve(filePath));
  return rel.split(path.sep).join("/");
}

function stripCommentsPreserveLines(src) {
  return src.replaceAll(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (match) =>
      match.startsWith("//") || match.startsWith("/*")
        ? match.replaceAll(/[^\n]/g, " ")
        : match,
  );
}

export function checkSourceForCorePairConceptLeaks(filePath, rawSource) {
  const norm = normalizeRepoPath(filePath);
  if (!CORE_SRC_RE.test(norm)) return [];
  const clean = stripCommentsPreserveLines(rawSource);
  const violations = [];

  for (const match of clean.matchAll(PAIR_IMPORT_RE)) {
    const line = lineAt(rawSource, match.index ?? 0);
    violations.push(
      `${norm}:${line}: core package must not import @ryansaxe/pair (${match[0]})`,
    );
  }

  for (const pattern of PAIR_CONCEPT_PATTERNS) {
    for (const match of clean.matchAll(pattern.re)) {
      const line = lineAt(rawSource, match.index ?? 0);
      violations.push(
        `${norm}:${line}: core package must not hardcode ${pattern.label} (${match[0].trim()}); route Pair-specific workflow behavior through PairPlugin hooks`,
      );
    }
  }

  return violations;
}

function walkSourceFiles(dir, out) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walkSourceFiles(full, out);
    else if (/\.[cm]?[jt]sx?$/.test(entry)) out.push(full);
  }
}

export function collectCoreSourceFiles(rootDir = process.cwd()) {
  const files = [];
  for (const pkg of CORE_PACKAGES) {
    const srcDir = path.join(rootDir, "packages", pkg, "src");
    try {
      if (statSync(srcDir).isDirectory()) walkSourceFiles(srcDir, files);
    } catch {
      // Skip missing packages
    }
  }
  return files.toSorted((a, b) => a.localeCompare(b));
}

export function checkCorePackagesForPairConceptLeaks(rootDir = process.cwd()) {
  const violations = [];
  for (const file of collectCoreSourceFiles(rootDir)) {
    const raw = readFileSync(file, "utf8");
    violations.push(...checkSourceForCorePairConceptLeaks(file, raw));
  }
  return violations;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  const args = process.argv.slice(2);
  const targets =
    args.length > 0 ? args : collectCoreSourceFiles(process.cwd());
  const allViolations = [];
  for (const file of targets) {
    const raw = readFileSync(file, "utf8");
    allViolations.push(...checkSourceForCorePairConceptLeaks(file, raw));
  }
  if (allViolations.length > 0) {
    for (const msg of allViolations) {
      process.stderr.write(`no-core-pair-concept-leaks: ${msg}\n`);
    }
    process.exit(1);
  }
}
