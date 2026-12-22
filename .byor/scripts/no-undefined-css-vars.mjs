#!/usr/bin/env node
/**
 * Mechanical guard against undefined CSS custom properties in overlay styles.
 *
 * Scans `packages/overlay/src/styles/*.css` and flags any `var(--name)` (even
 * with a fallback) whose custom property is not defined in overlay stylesheets
 * or in the documented set of host-supplied theme and runtime geometry tokens.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const OVERLAY_STYLES_DIR = "packages/overlay/src/styles";
const OVERLAY_CSS_RE = /^packages\/overlay\/src\/styles\/[^/]+\.css$/;

/** Host theme tokens supplied by `@ryansaxe/pair-protocol` themes and design scale. */
const HOST_THEME_TOKENS = new Set([
  "--page",
  "--card",
  "--raise",
  "--bg",
  "--ink",
  "--line",
  "--line-2",
  "--line-subtle",
  "--fg",
  "--fg-2",
  "--fg-3",
  "--accent",
  "--accent-2",
  "--accent-soft",
  "--on-accent",
  "--ok",
  "--ok-fg",
  "--warn",
  "--warn-fg",
  "--note",
  "--note-fg",
  "--red",
  "--red-fg",
  "--radius-xs",
  "--radius-sm",
  "--radius-md",
  "--radius-lg",
  "--radius-xl",
  "--focus-ring",
]);

/** Runtime CSS variables written from overlay TypeScript (`viewport.ts`, `entry.tsx`, etc.). */
const RUNTIME_OVERLAY_TOKENS = new Set([
  "--vv-top",
  "--vv-left",
  "--vv-w",
  "--vv-h",
  "--vv-kb",
  "--ov-frame-bg",
  "--ov-frame-border",
  "--ov-sheet-rest",
  "--stage-z",
  "--stage-bottom-clear",
  "--tok-x",
]);

/** Optional host/inline-style prefixes allowed when referenced with a fallback `var(--prefix-*, fallback)`. */
const OPTIONAL_FALLBACK_PREFIXES = [
  "--pair-",
  "--vv-",
  "--dock-",
  "--sheet-",
  "--pop-",
  "--tec-",
  "--ov-",
  "--stage-",
  "--z-",
];

function normalizeRepoPath(filePath) {
  const rel = path.relative(process.cwd(), path.resolve(filePath));
  return rel.split(path.sep).join("/");
}

function stripCommentsPreserveLines(css) {
  return css.replaceAll(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\//g,
    (match) =>
      match.startsWith("/*") ? match.replaceAll(/[^\n]/g, " ") : match,
  );
}

function lineAt(text, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i += 1) {
    if (text[i] === "\n") line += 1;
  }
  return line;
}

function collectDefaultOverlayCss(rootDir) {
  const dir = path.join(rootDir, OVERLAY_STYLES_DIR);
  const files = [];
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith(".css")) continue;
    const full = path.join(dir, entry);
    if (statSync(full).isFile()) files.push(full);
  }
  return files.toSorted((a, b) => a.localeCompare(b));
}

function collectDefinedVars(cssFiles) {
  const defined = new Set([...HOST_THEME_TOKENS, ...RUNTIME_OVERLAY_TOKENS]);
  for (const file of cssFiles) {
    const clean = stripCommentsPreserveLines(readFileSync(file, "utf8"));
    for (const match of clean.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
      defined.add(match[1]);
    }
  }
  return defined;
}

function isAllowedOptionalWithFallback(name) {
  return OPTIONAL_FALLBACK_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/** Finds every `var(--name ...)` call, including nested `var(--a, var(--b))`. */
function extractVarReferences(clean) {
  const refs = [];
  const re = /\bvar\(\s*(--[a-zA-Z0-9_-]+)\s*([,)])/g;
  for (const match of clean.matchAll(re)) {
    refs.push({
      name: match[1],
      hasFallback: match[2] === ",",
      offset: match.index ?? 0,
    });
  }
  return refs;
}

export function checkCssForUndefinedVars(filePath, rawCss, definedVars) {
  const norm = normalizeRepoPath(filePath);
  if (!OVERLAY_CSS_RE.test(norm)) return [];
  const clean = stripCommentsPreserveLines(rawCss);
  const violations = [];
  for (const ref of extractVarReferences(clean)) {
    if (definedVars.has(ref.name)) continue;
    if (ref.hasFallback && isAllowedOptionalWithFallback(ref.name)) continue;
    const line = lineAt(rawCss, ref.offset);
    violations.push(
      `${norm}:${line}: undefined CSS custom property "${ref.name}" (define it in tokens.css or fix the token name)`,
    );
  }
  return violations;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  const rootDir = process.cwd();
  const allOverlayCss = collectDefaultOverlayCss(rootDir);
  const args = process.argv.slice(2);
  const targets =
    args.length > 0
      ? args.filter((f) => OVERLAY_CSS_RE.test(normalizeRepoPath(f)))
      : allOverlayCss;

  if (targets.length === 0) process.exit(0);

  const definedVars = collectDefinedVars(allOverlayCss);
  const allViolations = [];
  for (const file of targets) {
    const raw = readFileSync(file, "utf8");
    allViolations.push(...checkCssForUndefinedVars(file, raw, definedVars));
  }
  if (allViolations.length > 0) {
    for (const msg of allViolations) {
      process.stderr.write(`no-undefined-css-vars: ${msg}\n`);
    }
    process.exit(1);
  }
}
