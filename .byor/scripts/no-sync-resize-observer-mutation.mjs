#!/usr/bin/env node
/**
 * Mechanical guard against synchronous DOM, style, or React state mutations
 * directly inside `new ResizeObserver(...)` callbacks.
 *
 * Mutating layout or component state synchronously inside a ResizeObserver
 * callback triggers Chrome/WebKit "ResizeObserver loop completed with
 * undelivered notifications" errors and layout thrash. Defer layout/state work
 * through `requestAnimationFrame`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const PACKAGE_SRC_TS_RE = /^packages\/[^/]+\/src\/.*\.[cm]?[jt]sx?$/;
const NEW_RO_RE = /\bnew\s+ResizeObserver\s*\(/g;

const SYNC_MUTATION_PATTERNS = [
  {
    label: "React state setter",
    re: /(?<![A-Za-z0-9_$.])\bset[A-Z][A-Za-z0-9_$]*\s*\(/,
  },
  {
    label: "inline style mutation",
    re: /\.style(?:\.[A-Za-z_$][\w$]*\s*=|\.(?:setProperty|removeProperty)\s*\()/,
  },
  {
    label: "synchronous DOM/layout mutation",
    re: /\.(?:resize|replaceChildren|appendChild|removeChild|insertBefore|append|prepend|replaceWith)\s*\(|(?:\.innerHTML|\.outerHTML|\.textContent)\s*=/,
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

function advancePastString(text, index) {
  const quote = text[index];
  for (let i = index + 1; i < text.length; i += 1) {
    if (text[i] === "\\") {
      i += 1;
      continue;
    }
    if (text[i] === quote) return i;
  }
  return text.length - 1;
}

function findMatchingDelim(text, openIdx, pair) {
  const openChar = pair[0];
  const closeChar = pair[1];
  let depth = 0;
  for (let i = openIdx; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = advancePastString(text, i);
      continue;
    }
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function stripRafCallbacks(body) {
  const rafRe = /\brequestAnimationFrame\s*\(/g;
  let result = "";
  let cursor = 0;
  for (const match of body.matchAll(rafRe)) {
    const idx = match.index ?? 0;
    if (idx < cursor) continue;
    const openParen = body.indexOf("(", idx);
    const closeParen = findMatchingDelim(body, openParen, "()");
    if (closeParen === -1) break;
    result += body.slice(cursor, idx);
    result += " ".repeat(closeParen - idx + 1);
    cursor = closeParen + 1;
  }
  result += body.slice(cursor);
  return result;
}

function findFirstSyncMutation(body) {
  const syncPart = stripRafCallbacks(body);
  for (const pattern of SYNC_MUTATION_PATTERNS) {
    const hit = pattern.re.exec(syncPart);
    if (hit) return { label: pattern.label, snippet: hit[0].trim() };
  }
  return null;
}

function extractHelperBody(clean, fnName) {
  const escaped = fnName.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const declRe = new RegExp(
    `(?:\\bfunction\\s+${escaped}\\s*\\(|\\b(?:const|let|var)\\s+${escaped}\\s*=\\s*(?:async\\s*)?(?:function\\b|\\([^)]*\\)\\s*(?::[^=]+)?=>|[A-Za-z_$][\\w$]*\\s*=>))`,
  );
  const match = declRe.exec(clean);
  if (!match) return null;
  const searchFrom = match.index + match[0].length - 1;
  const openBrace = clean.indexOf("{", searchFrom);
  if (openBrace === -1) return null;
  const closeBrace = findMatchingDelim(clean, openBrace, "{}");
  if (closeBrace === -1) return null;
  return clean.slice(openBrace + 1, closeBrace);
}

function resolveCallbackBody(clean, argText) {
  const trimmed = argText.trim();
  if (/^[A-Za-z_$][\w$]*$/.test(trimmed)) {
    return extractHelperBody(clean, trimmed);
  }
  const singleCall =
    /^(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*$/.exec(
      trimmed,
    );
  if (singleCall?.[1]) {
    const helper = extractHelperBody(clean, singleCall[1]);
    if (helper !== null) return helper;
  }
  return trimmed;
}

export function checkSourceForSyncResizeObserver(filePath, rawSource) {
  const norm = normalizeRepoPath(filePath);
  if (!PACKAGE_SRC_TS_RE.test(norm)) return [];
  const clean = stripCommentsPreserveLines(rawSource);
  const violations = [];

  for (const match of clean.matchAll(NEW_RO_RE)) {
    const startIdx = match.index ?? 0;
    const openParen = clean.indexOf("(", startIdx);
    const closeParen = findMatchingDelim(clean, openParen, "()");
    if (closeParen === -1) continue;
    const argText = clean.slice(openParen + 1, closeParen);
    const body = resolveCallbackBody(clean, argText);
    if (!body) continue;
    const hit = findFirstSyncMutation(body);
    if (!hit) continue;
    const line = lineAt(rawSource, startIdx);
    violations.push(
      `${norm}:${line}: ResizeObserver callback performs ${hit.label} ("${hit.snippet}") synchronously; defer it through requestAnimationFrame`,
    );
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
    allViolations.push(...checkSourceForSyncResizeObserver(file, raw));
  }
  if (allViolations.length > 0) {
    for (const msg of allViolations) {
      process.stderr.write(`no-sync-resize-observer-mutation: ${msg}\n`);
    }
    process.exit(1);
  }
}
