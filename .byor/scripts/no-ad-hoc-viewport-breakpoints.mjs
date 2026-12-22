#!/usr/bin/env node
/**
 * Mechanical guard enforcing the single visualViewport geometry source of truth.
 *
 * Checks:
 * (a) `packages/overlay/src/styles/*.css`: forbids `@media` viewport width or
 *     height breakpoints (`max-width`, `min-width`, `max-height`, `min-height`,
 *     range syntax). Use `data-vv-*` / `data-surface-mode` attributes driven by
 *     `packages/overlay/src/viewport.ts` (media feature queries like
 *     `hover: hover`, `pointer: coarse`, `prefers-reduced-motion` stay allowed).
 * (b) `packages/overlay/src/**\/*.{ts,tsx}` (except `viewport.ts`): forbids
 *     direct reads of `window.innerWidth`, `window.innerHeight`,
 *     `globalThis.innerWidth`, `globalThis.innerHeight`, `window.visualViewport`,
 *     or `globalThis.visualViewport`.
 * (c) `packages/pair/src/**\/*.{ts,tsx}`: forbids direct `visualViewport` reads
 *     outside `readShellViewportBox()` in `packages/pair/src/shell-client-work.ts`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const OVERLAY_CSS_RE = /^packages\/overlay\/src\/styles\/[^/]+\.css$/;
const OVERLAY_TS_RE = /^packages\/overlay\/src\/.*\.(?:ts|tsx)$/;
const PAIR_TS_RE = /^packages\/pair\/src\/.*\.(?:ts|tsx)$/;

const VIEWPORT_SOURCE_OF_TRUTH = "packages/overlay/src/viewport.ts";
const PAIR_SHELL_VIEWPORT_FILE = "packages/pair/src/shell-client-work.ts";

const MEDIA_VIEWPORT_DIM_RE =
  /\b(?:min|max)-(?:width|height)\s*:|\b(?:width|height)\s*(?:<=|>=|<|>)|(?:<=|>=|<|>)\s*(?:width|height)\b/i;

const OVERLAY_DIRECT_VP_RE =
  /\b(?:window|globalThis)\s*\.\s*(?:innerWidth|innerHeight|visualViewport)\b/g;

const PAIR_DIRECT_VV_RE = /\b(?:window|globalThis)\s*\.\s*visualViewport\b/g;

function normalizeRepoPath(filePath) {
  const rel = path.relative(process.cwd(), path.resolve(filePath));
  return rel.split(path.sep).join("/");
}

function lineAt(text, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i += 1) {
    if (text[i] === "\n") line += 1;
  }
  return line;
}

function stripCssCommentsPreserveLines(css) {
  return css.replaceAll(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\//g,
    (match) =>
      match.startsWith("/*") ? match.replaceAll(/[^\n]/g, " ") : match,
  );
}

function stripTsCommentsAndStringsPreserveLines(src) {
  return src.replaceAll(
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g,
    (match) => match.replaceAll(/[^\n]/g, " "),
  );
}

function findMatchingBrace(text, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return text.length - 1;
}

function findShellViewportBoxRange(clean) {
  const match = /\bfunction\s+readShellViewportBox\s*\([^)]*\)\s*\{/.exec(
    clean,
  );
  if (!match) return null;
  const openIdx = (match.index ?? 0) + match[0].length - 1;
  const closeIdx = findMatchingBrace(clean, openIdx);
  return { start: match.index ?? 0, end: closeIdx };
}

export function checkCssForViewportBreakpoints(filePath, rawCss) {
  const norm = normalizeRepoPath(filePath);
  if (!OVERLAY_CSS_RE.test(norm)) return [];
  const clean = stripCssCommentsPreserveLines(rawCss);
  const violations = [];
  for (const match of clean.matchAll(/@media\b([^{;]*)\{/gi)) {
    const query = match[1].replaceAll(/\s+/g, " ").trim();
    if (!MEDIA_VIEWPORT_DIM_RE.test(query)) continue;
    const line = lineAt(rawCss, match.index ?? 0);
    violations.push(
      `${norm}:${line}: ad-hoc viewport breakpoint "@media ${query}" is forbidden; use .ov-root[data-vv-*] or [data-surface-mode] attributes from viewport.ts`,
    );
  }
  return violations;
}

function checkOverlayViewportReads(norm, rawSource) {
  if (norm === VIEWPORT_SOURCE_OF_TRUTH) return [];
  const clean = stripTsCommentsAndStringsPreserveLines(rawSource);
  const violations = [];
  for (const match of clean.matchAll(OVERLAY_DIRECT_VP_RE)) {
    const line = lineAt(rawSource, match.index ?? 0);
    violations.push(
      `${norm}:${line}: direct "${match[0]}" read is forbidden outside viewport.ts; use readViewportSize(), readLayoutViewportSize(), or readVisualViewport()`,
    );
  }
  return violations;
}

function checkPairViewportReads(norm, rawSource) {
  const clean = stripTsCommentsAndStringsPreserveLines(rawSource);
  const allowedRange =
    norm === PAIR_SHELL_VIEWPORT_FILE ? findShellViewportBoxRange(clean) : null;
  const violations = [];
  for (const match of clean.matchAll(PAIR_DIRECT_VV_RE)) {
    const idx = match.index ?? 0;
    if (allowedRange && idx >= allowedRange.start && idx <= allowedRange.end) {
      continue;
    }
    const line = lineAt(rawSource, idx);
    violations.push(
      `${norm}:${line}: direct "${match[0]}" read is forbidden outside readShellViewportBox() in ${PAIR_SHELL_VIEWPORT_FILE}`,
    );
  }
  return violations;
}

export function checkSourceForViewportReads(filePath, rawSource) {
  const norm = normalizeRepoPath(filePath);
  if (OVERLAY_TS_RE.test(norm)) {
    return checkOverlayViewportReads(norm, rawSource);
  }
  if (PAIR_TS_RE.test(norm)) {
    return checkPairViewportReads(norm, rawSource);
  }
  return [];
}

function walkFiles(dir, extRe, out) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walkFiles(full, extRe, out);
    else if (extRe.test(entry)) out.push(full);
  }
}

function collectDefaultFiles(rootDir) {
  const files = [];
  walkFiles(
    path.join(rootDir, "packages/overlay/src"),
    /\.(?:css|ts|tsx)$/,
    files,
  );
  walkFiles(path.join(rootDir, "packages/pair/src"), /\.(?:ts|tsx)$/, files);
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
    const norm = normalizeRepoPath(file);
    if (OVERLAY_CSS_RE.test(norm)) {
      allViolations.push(
        ...checkCssForViewportBreakpoints(file, readFileSync(file, "utf8")),
      );
    } else if (OVERLAY_TS_RE.test(norm) || PAIR_TS_RE.test(norm)) {
      allViolations.push(
        ...checkSourceForViewportReads(file, readFileSync(file, "utf8")),
      );
    }
  }
  if (allViolations.length > 0) {
    for (const msg of allViolations) {
      process.stderr.write(`no-ad-hoc-viewport-breakpoints: ${msg}\n`);
    }
    process.exit(1);
  }
}
