#!/usr/bin/env node
/**
 * Mechanical guard against native browser textarea resize grips and new
 * bespoke editable `<textarea>` composers in the overlay.
 *
 * (a) In `packages/*\/src/**\/*.css`: forbids `resize: vertical|horizontal|both`
 *     (only `resize: none` is permitted).
 * (b) In `packages/overlay/src/**\/*.tsx`: allows editable `<textarea>` markup
 *     only in the frozen list of existing composers (read-only copy fallbacks
 *     with `readOnly` are permitted).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const PACKAGE_SRC_CSS_RE = /^packages\/[^/]+\/src\/.*\.css$/;
const OVERLAY_SRC_TSX_RE = /^packages\/overlay\/src\/.*\.tsx$/;

const FROZEN_OVERLAY_COMPOSERS = new Set([
  "packages/overlay/src/components/Composer.tsx",
  "packages/overlay/src/components/HostModal.tsx",
  "packages/overlay/src/components/SendPopover.tsx",
  "packages/overlay/src/components/WorkbenchReplyForm.tsx",
]);

const RESIZE_GRIP_RE =
  /(?:^|[;{\s])resize\s*:\s*(vertical|horizontal|both)\b/gi;
const TEXTAREA_OPEN_RE = /<textarea(?=[\s/>])/g;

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
  return src.replaceAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (match) =>
    match.replaceAll(/[^\n]/g, " "),
  );
}

function advancePastQuoted(clean, startIdx) {
  const quote = clean[startIdx];
  for (let i = startIdx + 1; i < clean.length; i += 1) {
    if (clean[i] === "\\") {
      i += 1;
      continue;
    }
    if (clean[i] === quote) return i;
  }
  return clean.length - 1;
}

function readJsxOpeningTag(clean, startIdx) {
  let depth = 0;
  for (let i = startIdx + 9; i < clean.length; i += 1) {
    const ch = clean[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = advancePastQuoted(clean, i);
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}" && depth > 0) depth -= 1;
    else if (ch === ">" && depth === 0) return clean.slice(startIdx, i + 1);
  }
  return clean.slice(startIdx);
}

function isReadOnlyTextareaTag(tagSlice) {
  return /\breadOnly(?:\s*=\s*\{\s*true\s*\}|(?=\s|\/?>))/.test(tagSlice);
}

export function checkSourceForTextareaGripsAndComposers(filePath, rawSource) {
  const norm = normalizeRepoPath(filePath);
  const violations = [];

  if (PACKAGE_SRC_CSS_RE.test(norm)) {
    const clean = stripCssComments(rawSource);
    for (const match of clean.matchAll(RESIZE_GRIP_RE)) {
      const idx = match.index ?? 0;
      const line = lineAt(rawSource, idx);
      violations.push(
        `${norm}:${line}: "resize: ${match[1]}" is forbidden; use "resize: none" with controlled autosize instead`,
      );
    }
    return violations;
  }

  if (OVERLAY_SRC_TSX_RE.test(norm) && !FROZEN_OVERLAY_COMPOSERS.has(norm)) {
    const clean = stripJsComments(rawSource);
    for (const match of clean.matchAll(TEXTAREA_OPEN_RE)) {
      const idx = match.index ?? 0;
      const tagSlice = readJsxOpeningTag(clean, idx);
      if (isReadOnlyTextareaTag(tagSlice)) continue;
      const line = lineAt(rawSource, idx);
      violations.push(
        `${norm}:${line}: new bespoke editable <textarea> is forbidden in packages/overlay/src/; reuse an existing composer surface instead`,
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
    else if (/\.(?:css|[jt]sx?)$/.test(entry)) out.push(full);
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
    allViolations.push(...checkSourceForTextareaGripsAndComposers(file, raw));
  }
  if (allViolations.length > 0) {
    for (const msg of allViolations) {
      process.stderr.write(`no-bespoke-textarea-grips-and-composers: ${msg}\n`);
    }
    process.exit(1);
  }
}
