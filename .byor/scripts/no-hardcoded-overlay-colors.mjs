#!/usr/bin/env node
/**
 * Mechanical guard against hardcoded color literals in overlay stylesheets
 * outside `packages/overlay/src/styles/tokens.css`.
 *
 * Pure black/white alpha shadows (`rgba(0, 0, 0, ...)` / `rgba(255, 255, 255,
 * ...)`) remain allowed inside `box-shadow`, `text-shadow`, `filter`, and
 * `linear-gradient`. Every other hex / rgb(a) / hsl(a) / oklch / oklab color
 * literal must live as a semantic token in `tokens.css`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const OVERLAY_STYLES_DIR = "packages/overlay/src/styles";
const OVERLAY_CSS_RE = /^packages\/overlay\/src\/styles\/[^/]+\.css$/;
const TOKENS_CSS = "packages/overlay/src/styles/tokens.css";

const COLOR_LITERAL_RE =
  /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b|\b(?:rgba?|hsla?|oklch|oklab)\s*\([^)]*\)/gi;

const SHADOW_PROPS = new Set(["box-shadow", "text-shadow", "filter"]);

const PURE_NEUTRAL_RGBA_RE =
  /^rgba\(\s*(?:0\s*,\s*0\s*,\s*0|255\s*,\s*255\s*,\s*255)\s*,[^)]+\)$/i;

function normalizeRepoPath(filePath) {
  const rel = path.relative(process.cwd(), path.resolve(filePath));
  return rel.split(path.sep).join("/");
}

function stripCommentsAndStringsPreserveLines(css) {
  return css.replaceAll(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\//g,
    (match) => match.replaceAll(/[^\n]/g, " "),
  );
}

function lineAt(text, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i += 1) {
    if (text[i] === "\n") line += 1;
  }
  return line;
}

function findMatchingBrace(css, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return css.length - 1;
}

function findNextDelimiter(css, start) {
  for (let i = start; i < css.length; i += 1) {
    if (css[i] === "{" || css[i] === ";") return { ch: css[i], idx: i };
  }
  return null;
}

function isNestedContainerRule(prelude) {
  return (
    prelude.startsWith("@media") ||
    prelude.startsWith("@supports") ||
    prelude.startsWith("@layer") ||
    prelude.startsWith("@container") ||
    prelude.startsWith("@keyframes")
  );
}

function parseDeclChunk(chunk, start) {
  const colon = chunk.indexOf(":");
  if (colon === -1) return null;
  const prop = chunk.slice(0, colon).trim().toLowerCase();
  if (!prop || prop.includes("{") || prop.includes("}")) return null;
  return {
    prop,
    value: chunk.slice(colon + 1),
    valueOffset: start + colon + 1,
  };
}

function splitDeclarations(body) {
  const decls = [];
  let paren = 0;
  let start = 0;
  for (let i = 0; i <= body.length; i += 1) {
    const ch = body[i];
    if (ch === "(") paren += 1;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if ((ch === ";" || i === body.length) && paren === 0) {
      const parsed = parseDeclChunk(body.slice(start, i), start);
      if (parsed) decls.push(parsed);
      start = i + 1;
    }
  }
  return decls;
}

function isAllowedNeutralShadow(decl, literal, matchOffset) {
  if (!PURE_NEUTRAL_RGBA_RE.test(literal.trim())) return false;
  if (SHADOW_PROPS.has(decl.prop)) return true;
  const before = decl.value.slice(0, matchOffset).toLowerCase();
  return /linear-gradient\s*\([^)]*$/.test(before);
}

function checkDeclarationsInBlock(block, state) {
  for (const decl of splitDeclarations(block.body)) {
    for (const match of decl.value.matchAll(COLOR_LITERAL_RE)) {
      const literal = match[0];
      const idx = match.index ?? 0;
      if (isAllowedNeutralShadow(decl, literal, idx)) continue;
      const line = lineAt(
        state.rawCss,
        block.bodyBase + decl.valueOffset + idx,
      );
      state.violations.push(
        `${state.norm}:${line}: hardcoded color "${literal}" in "${decl.prop}"; move into a semantic token in tokens.css`,
      );
    }
  }
}

export function checkCssForHardcodedColors(filePath, rawCss) {
  const norm = normalizeRepoPath(filePath);
  if (!OVERLAY_CSS_RE.test(norm) || norm === TOKENS_CSS) return [];
  const clean = stripCommentsAndStringsPreserveLines(rawCss);
  const state = { norm, rawCss, violations: [] };

  function walk(str, baseOffset) {
    let i = 0;
    while (i < str.length) {
      while (i < str.length && /\s/.test(str[i])) i += 1;
      if (i >= str.length) break;
      const delim = findNextDelimiter(str, i);
      if (!delim) break;
      if (delim.ch === ";") {
        i = delim.idx + 1;
        continue;
      }
      const prelude = str.slice(i, delim.idx).trim();
      const closeIdx = findMatchingBrace(str, delim.idx);
      const body = str.slice(delim.idx + 1, closeIdx);
      const bodyBase = baseOffset + delim.idx + 1;

      if (isNestedContainerRule(prelude)) {
        walk(body, bodyBase);
      } else if (!prelude.startsWith("@")) {
        checkDeclarationsInBlock({ body, bodyBase }, state);
      }
      i = closeIdx + 1;
    }
  }

  walk(clean, 0);
  return state.violations;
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

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  const args = process.argv.slice(2);
  const targets =
    args.length > 0 ? args : collectDefaultOverlayCss(process.cwd());
  const allViolations = [];
  for (const file of targets) {
    if (!OVERLAY_CSS_RE.test(normalizeRepoPath(file))) continue;
    const raw = readFileSync(file, "utf8");
    allViolations.push(...checkCssForHardcodedColors(file, raw));
  }
  if (allViolations.length > 0) {
    for (const msg of allViolations) {
      process.stderr.write(`no-hardcoded-overlay-colors: ${msg}\n`);
    }
    process.exit(1);
  }
}
