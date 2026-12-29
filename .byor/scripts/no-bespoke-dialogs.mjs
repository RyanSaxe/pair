#!/usr/bin/env node
/**
 * Mechanical guard against bespoke `<dialog>`, `role="dialog"`, or `aria-modal`
 * markup outside the overlay's shared surface primitives.
 *
 * Every modal, popover, drawer, or bottom sheet MUST render through
 * `OverlaySurface` (or the overlay's `window.__PAIR_OVERLAY_API__.openModal`
 * bridge for host pages) so drag, resize, bottom-sheet ergonomics, visualViewport
 * fitting, and scrim dismissal stay unified across the codebase.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const ALLOWED_DIALOG_FILES = new Set([
  "packages/overlay/src/components/OverlaySurface.tsx",
  "packages/overlay/src/components/DrawingStage.tsx",
  "packages/overlay/src/components/Lightbox.tsx",
  "packages/overlay/src/components/MessageReactions.tsx",
]);

const DIALOG_MARKUP_RE =
  /<dialog\b|(?<!\[)\brole\s*=\s*["']dialog["']|(?<!\[)\baria-modal\s*=/g;

const QUERY_SELECTOR_RE =
  /querySelector(?:All)?\s*\(\s*[\s\S]{0,200}$|matches\s*\(\s*[\s\S]{0,200}$/;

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

function stripLineAndBlockComments(src) {
  return src.replaceAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (match) =>
    match.replaceAll(/[^\n]/g, " "),
  );
}

function isSelectorCheckContext(clean, offset) {
  const lineStart = clean.lastIndexOf("\n", offset - 1) + 1;
  const lineEnd = clean.indexOf("\n", offset);
  const lineText = clean.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
  if (
    /querySelector(?:All)?\s*\(/.test(lineText) ||
    /\.matches\s*\(/.test(lineText) ||
    /\.closest\s*\(/.test(lineText) ||
    /DIALOG_SELECTOR|MODAL_SELECTOR|MODAL_QUERY/.test(lineText)
  ) {
    return true;
  }
  const before = clean.slice(Math.max(0, offset - 220), offset);
  return QUERY_SELECTOR_RE.test(before);
}

const PACKAGE_SRC_RE = /^packages\/[^/]+\/src\//;

export function checkSourceForBespokeDialogs(filePath, rawSource) {
  const norm = normalizeRepoPath(filePath);
  if (!PACKAGE_SRC_RE.test(norm)) return [];
  if (ALLOWED_DIALOG_FILES.has(norm)) return [];
  const clean = stripLineAndBlockComments(rawSource);
  const violations = [];
  for (const match of clean.matchAll(DIALOG_MARKUP_RE)) {
    const idx = match.index ?? 0;
    if (isSelectorCheckContext(clean, idx)) continue;
    const line = lineAt(rawSource, idx);
    violations.push(
      `${norm}:${line}: bespoke dialog markup "${match[0]}" is forbidden outside OverlaySurface.tsx; use OverlaySurface or window.__PAIR_OVERLAY_API__.openModal()`,
    );
  }
  return violations;
}

function walkSourceFiles(dir, out) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walkSourceFiles(full, out);
    else if (/\.(?:[cm]?[jt]sx?|html)$/.test(entry)) out.push(full);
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
    allViolations.push(...checkSourceForBespokeDialogs(file, raw));
  }
  if (allViolations.length > 0) {
    for (const msg of allViolations) {
      process.stderr.write(`no-bespoke-dialogs: ${msg}\n`);
    }
    process.exit(1);
  }
}
