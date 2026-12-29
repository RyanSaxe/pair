#!/usr/bin/env node
/**
 * Mechanical guard against duplicate CSS declarations in overlay stylesheets.
 *
 * Flags:
 * (a) Duplicate property declarations inside the same rule block (excluding
 *     progressive-enhancement fallback pairs such as `vh` -> `dvh` or a plain
 *     color followed by `color-mix(...)`).
 * (b) Cross-file duplicate identical selector + at-rule scope + property
 *     collisions across concatenated `packages/overlay/src/styles/*.css` files.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const OVERLAY_STYLES_DIR = "packages/overlay/src/styles";
const OVERLAY_CSS_RE = /^packages\/overlay\/src\/styles\/[^/]+\.css$/;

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

function findMatchingBrace(css, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === '"' || ch === "'") {
      i = advancePastString(css, i);
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return css.length - 1;
}

function findNextDelimiter(css, start) {
  for (let i = start; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === '"' || ch === "'") {
      i = advancePastString(css, i);
      continue;
    }
    if (ch === "{" || ch === ";") return { ch, idx: i };
  }
  return null;
}

function normalizeWhitespace(str) {
  return str.replaceAll(/\s+/g, " ").trim();
}

function updateNestingDepth(ch, state) {
  if (ch === "(") state.paren += 1;
  else if (ch === ")") state.paren = Math.max(0, state.paren - 1);
  else if (ch === "[") state.bracket += 1;
  else if (ch === "]") state.bracket = Math.max(0, state.bracket - 1);
}

function splitTopLevelSelectors(prelude) {
  const selectors = [];
  const depth = { paren: 0, bracket: 0 };
  let start = 0;
  for (let i = 0; i < prelude.length; i += 1) {
    const ch = prelude[i];
    if (ch === '"' || ch === "'") {
      i = advancePastString(prelude, i);
      continue;
    }
    updateNestingDepth(ch, depth);
    if (ch === "," && depth.paren === 0 && depth.bracket === 0) {
      const sel = normalizeWhitespace(prelude.slice(start, i));
      if (sel) selectors.push(sel);
      start = i + 1;
    }
  }
  const tail = normalizeWhitespace(prelude.slice(start));
  if (tail) selectors.push(tail);
  return selectors;
}

function parseDeclaration(chunk, start) {
  const colon = chunk.indexOf(":");
  if (colon === -1) return null;
  const rawProp = chunk.slice(0, colon);
  const prop = rawProp.trim().toLowerCase();
  if (!prop || prop.includes("{") || prop.includes("}")) return null;
  const value = normalizeWhitespace(chunk.slice(colon + 1));
  const leadingWs = rawProp.length - rawProp.trimStart().length;
  return { prop, value, relOffset: start + leadingWs };
}

function splitDeclarations(body) {
  const decls = [];
  let paren = 0;
  let start = 0;
  for (let i = 0; i <= body.length; i += 1) {
    const ch = body[i];
    if (ch === '"' || ch === "'") {
      i = advancePastString(body, i);
      continue;
    }
    if (ch === "(") paren += 1;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if ((ch === ";" || i === body.length) && paren === 0) {
      const parsed = parseDeclaration(body.slice(start, i), start);
      if (parsed) decls.push(parsed);
      start = i + 1;
    }
  }
  return decls;
}

function isProgressiveFallback(prevVal, nextVal) {
  const prev = prevVal.toLowerCase();
  const next = nextVal.toLowerCase();
  if (prev === next) return false;
  // Viewport unit upgrade: vh/vw -> dvh/svh/lvh/dvw/svw/lvw
  if (
    /\b\d+(?:\.\d+)?v[hw]\b/.test(prev) &&
    /\b\d+(?:\.\d+)?[dsl]v[hw]\b/.test(next)
  ) {
    return true;
  }
  // Modern color function enhancement over legacy fallback
  if (
    !/(?:color-mix|oklch|oklab|light-dark)\(/.test(prev) &&
    /(?:color-mix|oklch|oklab|light-dark)\(/.test(next)
  ) {
    return true;
  }
  // Vendor-prefixed value followed by standard value (e.g. -webkit-sticky -> sticky)
  if (/^-(?:webkit|moz|ms)-/.test(prev) && !next.startsWith("-")) {
    return true;
  }
  return false;
}

function isNestedContainerRule(prelude) {
  return (
    prelude.startsWith("@media") ||
    prelude.startsWith("@supports") ||
    prelude.startsWith("@layer") ||
    prelude.startsWith("@container")
  );
}

function parseRules(css, ctx, out) {
  let i = 0;
  while (i < css.length) {
    while (i < css.length && /\s/.test(css[i])) i += 1;
    if (i >= css.length) break;
    const delim = findNextDelimiter(css, i);
    if (!delim) break;
    if (delim.ch === ";") {
      i = delim.idx + 1;
      continue;
    }
    const prelude = normalizeWhitespace(css.slice(i, delim.idx));
    const closeIdx = findMatchingBrace(css, delim.idx);
    const body = css.slice(delim.idx + 1, closeIdx);
    const bodyBase = ctx.baseOffset + delim.idx + 1;

    if (isNestedContainerRule(prelude)) {
      const nextScope = ctx.scope
        ? `${ctx.scope} > ${prelude.toLowerCase()}`
        : prelude.toLowerCase();
      parseRules(body, { ...ctx, baseOffset: bodyBase, scope: nextScope }, out);
    } else if (!prelude.startsWith("@")) {
      out.push({
        file: ctx.file,
        rawCss: ctx.rawCss,
        scope: ctx.scope,
        selectors: splitTopLevelSelectors(prelude),
        decls: splitDeclarations(body),
        line: lineAt(ctx.rawCss, ctx.baseOffset + i),
        bodyBase,
      });
    }
    i = closeIdx + 1;
  }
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

function findIntraBlockDuplicates(allRules, filterSet) {
  const violations = [];
  for (const rule of allRules) {
    if (filterSet && !filterSet.has(rule.file)) continue;
    const seen = new Map();
    for (const decl of rule.decls) {
      const line = lineAt(rule.rawCss, rule.bodyBase + decl.relOffset);
      const prev = seen.get(decl.prop);
      if (prev && !isProgressiveFallback(prev.value, decl.value)) {
        violations.push(
          `${rule.file}:${line}: duplicate "${decl.prop}" declaration inside "${rule.selectors.join(", ")}" (previously set on line ${prev.line})`,
        );
      }
      seen.set(decl.prop, { value: decl.value, line });
    }
  }
  return violations;
}

function indexCrossFileDeclarations(allRules) {
  const crossFile = new Map();
  for (const rule of allRules) {
    for (const sel of rule.selectors) {
      for (const decl of rule.decls) {
        const key = `${rule.scope}\0${sel}\0${decl.prop}`;
        const list = crossFile.get(key) ?? [];
        list.push({
          file: rule.file,
          line: lineAt(rule.rawCss, rule.bodyBase + decl.relOffset),
          sel,
          scope: rule.scope,
          prop: decl.prop,
        });
        crossFile.set(key, list);
      }
    }
  }
  return crossFile;
}

function findCrossFileCollisions(allRules, filterSet) {
  const violations = [];
  const crossFile = indexCrossFileDeclarations(allRules);
  for (const entries of crossFile.values()) {
    const distinctFiles = new Set(entries.map((e) => e.file));
    if (distinctFiles.size < 2) continue;
    if (filterSet && !entries.some((e) => filterSet.has(e.file))) continue;
    const first = entries[0];
    const others = entries
      .slice(1)
      .filter((e) => e.file !== first.file)
      .map((e) => `${e.file}:${e.line}`);
    const scopeNote = first.scope ? ` inside ${first.scope}` : "";
    violations.push(
      `${first.file}:${first.line}: cross-file duplicate "${first.prop}" on "${first.sel}"${scopeNote} also declared in ${others.join(", ")}`,
    );
  }
  return violations;
}

export function checkOverlayDuplicateDeclarations(
  cssFiles,
  filterFiles = null,
) {
  const filterSet = filterFiles
    ? new Set(filterFiles.map(normalizeRepoPath))
    : null;
  const allRules = [];
  for (const file of cssFiles) {
    const norm = normalizeRepoPath(file);
    const rawCss = readFileSync(file, "utf8");
    const clean = stripCommentsPreserveLines(rawCss);
    parseRules(
      clean,
      { file: norm, rawCss, baseOffset: 0, scope: "" },
      allRules,
    );
  }
  return [
    ...findIntraBlockDuplicates(allRules, filterSet),
    ...findCrossFileCollisions(allRules, filterSet),
  ];
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  const rootDir = process.cwd();
  const allOverlayCss = collectDefaultOverlayCss(rootDir);
  const args = process.argv.slice(2);
  const filtered =
    args.length > 0
      ? args.filter((f) => OVERLAY_CSS_RE.test(normalizeRepoPath(f)))
      : null;

  if (filtered && filtered.length === 0) process.exit(0);

  const violations = checkOverlayDuplicateDeclarations(allOverlayCss, filtered);
  if (violations.length > 0) {
    for (const msg of violations) {
      process.stderr.write(`no-duplicate-css-declarations: ${msg}\n`);
    }
    process.exit(1);
  }
}
