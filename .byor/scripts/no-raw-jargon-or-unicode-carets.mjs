#!/usr/bin/env node
/**
 * Mechanical guard against raw Unicode caret glyphs and internal workflow
 * jargon leaking into user-facing UI chrome.
 *
 * (a) Flags Unicode caret glyphs (▾ ▸ ▴ ◂ ▼ ▶ ▲ ◀ and CSS/JS escapes) across
 *     `packages/*\/src/**\/*.{ts,tsx,css}` — use crisp Lucide icons instead.
 * (b) Flags raw internal workflow jargon (`"iterate"`, `'iterate'`, `>iterate<`)
 *     in user-facing UI source files (overlay, ui, pair shell/cards, and all
 *     `.tsx` files), while permitting internal phase enum definitions/comparisons.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const PACKAGE_SRC_RE = /^packages\/[^/]+\/src\/.*\.(?:css|tsx?)$/;

const UI_JARGON_FILE_RE =
  /^(?:packages\/(?:overlay|ui)\/src\/|packages\/pair\/src\/(?:shell|cards\/|work-tabs\.ts)|packages\/[^/]+\/src\/.*\.tsx$)/;

const UNICODE_CARET_RE =
  /[▾▸▴◂▼▶▲◀]|\\u25(?:be|b8|b4|c2|bc|b6|b2|c0)\b|\\25(?:be|b8|b4|c2|bc|b6|b2|c0)\b/gi;

const JSX_ITERATE_TEXT_RE = />\s*iterate\s*</gi;
const STRING_ITERATE_RE = /(["'`])\s*iterate\s*\1/gi;

const ENUM_COMPARE_BEFORE_RE = /(?:===|!==|==|!=|\bcase)\s*$/;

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

function stripCssComments(css) {
  return css.replaceAll(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\//g,
    (match) =>
      match.startsWith("/*") ? match.replaceAll(/[^\n]/g, " ") : match,
  );
}

function stripJsComments(src) {
  return src.replaceAll(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (match) =>
      match.startsWith("//") || match.startsWith("/*")
        ? match.replaceAll(/[^\n]/g, " ")
        : match,
  );
}

function checkUnicodeCarets(ctx, violations) {
  const { norm, rawSource, clean } = ctx;
  for (const match of clean.matchAll(UNICODE_CARET_RE)) {
    const line = lineAt(rawSource, match.index ?? 0);
    violations.push(
      `${norm}:${line}: raw Unicode caret glyph "${match[0]}" is forbidden in UI chrome; use a Lucide chevron/triangle icon instead`,
    );
  }
}

function checkRawJargon(ctx, violations) {
  const { norm, rawSource, clean } = ctx;
  if (!UI_JARGON_FILE_RE.test(norm)) return;
  for (const match of clean.matchAll(JSX_ITERATE_TEXT_RE)) {
    const line = lineAt(rawSource, match.index ?? 0);
    violations.push(
      `${norm}:${line}: raw internal workflow jargon "${match[0].trim()}" must not appear in user-facing UI chrome`,
    );
  }
  for (const match of clean.matchAll(STRING_ITERATE_RE)) {
    const idx = match.index ?? 0;
    const before = clean.slice(Math.max(0, idx - 40), idx);
    if (ENUM_COMPARE_BEFORE_RE.test(before)) continue;
    const line = lineAt(rawSource, idx);
    violations.push(
      `${norm}:${line}: raw internal workflow jargon ${match[0]} must not appear in user-facing UI strings`,
    );
  }
}

export function checkSourceForJargonOrCarets(filePath, rawSource) {
  const norm = normalizeRepoPath(filePath);
  if (!PACKAGE_SRC_RE.test(norm)) return [];
  const clean = norm.endsWith(".css")
    ? stripCssComments(rawSource)
    : stripJsComments(rawSource);
  const ctx = { norm, rawSource, clean };
  const violations = [];
  checkUnicodeCarets(ctx, violations);
  checkRawJargon(ctx, violations);
  return violations;
}

function walkSourceFiles(dir, out) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walkSourceFiles(full, out);
    else if (/\.(?:css|tsx?)$/.test(entry)) out.push(full);
  }
}

function collectDefaultFiles(rootDir) {
  const files = [];
  const packagesDir = path.join(rootDir, "packages");
  for (const pkg of readdirSync(packagesDir)) {
    const srcDir = path.join(packagesDir, pkg, "src");
    try {
      if (statSync(srcDir).isDirectory()) walkSourceFiles(srcDir, files);
    } catch {
      // Skip packages without src/
    }
  }
  return files.toSorted((a, b) => a.localeCompare(b));
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  const args = process.argv.slice(2);
  const targets = args.length > 0 ? args : collectDefaultFiles(process.cwd());
  const allViolations = [];
  for (const file of targets) {
    const raw = readFileSync(file, "utf8");
    allViolations.push(...checkSourceForJargonOrCarets(file, raw));
  }
  if (allViolations.length > 0) {
    for (const msg of allViolations) {
      process.stderr.write(`no-raw-jargon-or-unicode-carets: ${msg}\n`);
    }
    process.exit(1);
  }
}
