#!/usr/bin/env node
/**
 * Mechanical guard against dead overlay CSS class selectors and unstyled orphan
 * static className tokens in overlay TSX components.
 *
 * Cross-checks all CSS class selectors in `packages/overlay/src/styles/*.css`
 * against all class references across `packages/overlay/src/**\/*.{ts,tsx}`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const OVERLAY_SRC_DIR = "packages/overlay/src";
const OVERLAY_STYLES_DIR = "packages/overlay/src/styles";
const OVERLAY_COMPONENTS_DIR = "packages/overlay/src/components";
const OVERLAY_SRC_RE = /^packages\/overlay\/src\//;

/**
 * Classes constructed via template literals in overlay TSX where the suffix
 * comes from a union value (documented by source site so dead classes cannot
 * hide behind broad prefix wildcards).
 */
const DYNAMIC_CSS_CLASSES = new Set([
  // PinsLayer.tsx: `mark-frame mark-${kind}`
  "mark-element",
  "mark-region",
  // TopEdgeConsole.tsx: `tec-fill is-busy is-${activityBar}`
  "is-sweep",
  "is-pulse",
  "is-calm",
]);

/**
 * Semantic DOM hook classes intentionally queried by browser tests without
 * carrying standalone CSS rules.
 */
const TEST_HOOK_CLASSES = new Set([
  // tests/browser/outline-compare.browser.ts
  "outline-page-item",
  // tests/browser/m2-overlay-ui.browser.ts & overlay-drag.browser.ts
  "pop-whisper-hd",
  // tests/browser/ios-input-zoom.browser.ts
  "send-hd",
]);

function normalizeRepoPath(filePath) {
  const rel = path.relative(process.cwd(), path.resolve(filePath));
  return rel.split(path.sep).join("/");
}

function stripCssCommentsPreserveLines(css) {
  return css.replaceAll(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\//g,
    (match) =>
      match.startsWith("/*") ? match.replaceAll(/[^\n]/g, " ") : match,
  );
}

function stripTsCommentsPreserveLines(src) {
  return src.replaceAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (match) =>
    match.replaceAll(/[^\n]/g, " "),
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

function isNestedContainerRule(prelude) {
  return (
    prelude.startsWith("@media") ||
    prelude.startsWith("@supports") ||
    prelude.startsWith("@layer") ||
    prelude.startsWith("@container")
  );
}

/** Strips quoted attribute values (`[attr="..."]`) so dots inside values are ignored. */
function stripQuotedValues(selectorText) {
  return selectorText.replaceAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, (m) =>
    " ".repeat(m.length),
  );
}

function recordPreludeClasses(prelude, ctx, outMap) {
  const sanitized = stripQuotedValues(prelude);
  for (const match of sanitized.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)) {
    const cls = match[1];
    const line = lineAt(ctx.rawCss, ctx.offset + (match.index ?? 0));
    const list = outMap.get(cls) ?? [];
    list.push({ file: ctx.norm, line });
    outMap.set(cls, list);
  }
}

function collectCssClassesFromFile(filePath, rawCss, outMap) {
  const norm = normalizeRepoPath(filePath);
  const clean = stripCssCommentsPreserveLines(rawCss);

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
      const prelude = str.slice(i, delim.idx);
      const closeIdx = findMatchingBrace(str, delim.idx);
      const pTrim = prelude.trim();
      if (isNestedContainerRule(pTrim)) {
        walk(str.slice(delim.idx + 1, closeIdx), baseOffset + delim.idx + 1);
      } else if (!pTrim.startsWith("@")) {
        recordPreludeClasses(
          prelude,
          { norm, rawCss, offset: baseOffset + i },
          outMap,
        );
      }
      i = closeIdx + 1;
    }
  }

  walk(clean, 0);
}

function walkFiles(dir, extRe, out) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walkFiles(full, extRe, out);
    else if (extRe.test(entry)) out.push(full);
  }
}

/** Collects classes referenced inside DOM selector strings in overlay TS/TSX. */
function collectDomQueriedClasses(cleanTsSources) {
  const queried = new Set();
  const selectorCallRe =
    /(?:querySelector(?:All)?|closest|matches)\s*\(\s*(['"`])([\s\S]*?)\1|restoreSelector\s*:\s*(['"`])([\s\S]*?)\3/g;
  for (const src of cleanTsSources) {
    for (const match of src.matchAll(selectorCallRe)) {
      const selector = match[2] ?? match[4] ?? "";
      for (const clsMatch of selector.matchAll(
        /\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g,
      )) {
        queried.add(clsMatch[1]);
      }
    }
  }
  return queried;
}

function findDeadCssViolations(cssClasses, combinedTs) {
  const violations = [];
  for (const [cls, locs] of cssClasses) {
    if (DYNAMIC_CSS_CLASSES.has(cls)) continue;
    const escaped = cls.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const tokenRe = new RegExp(`(?<![a-zA-Z0-9_-])${escaped}(?![a-zA-Z0-9_-])`);
    if (!tokenRe.test(combinedTs)) {
      const first = locs[0];
      violations.push(
        `${first.file}:${first.line}: dead CSS class ".${cls}" is never referenced in packages/overlay/src/`,
      );
    }
  }
  return violations;
}

function isKnownComponentClass(token, cssClasses, domQueried) {
  return (
    !token ||
    cssClasses.has(token) ||
    domQueried.has(token) ||
    TEST_HOOK_CLASSES.has(token)
  );
}

function findUnstyledTsxViolations(componentsDir, cssClasses, domQueried) {
  const componentFiles = [];
  walkFiles(componentsDir, /\.tsx$/, componentFiles);
  componentFiles.sort((a, b) => a.localeCompare(b));
  const violations = [];

  for (const file of componentFiles) {
    const norm = normalizeRepoPath(file);
    const raw = readFileSync(file, "utf8");
    const clean = stripTsCommentsPreserveLines(raw);
    for (const match of clean.matchAll(/\bclassName\s*=\s*"([^"]+)"/g)) {
      const line = lineAt(raw, match.index ?? 0);
      for (const token of match[1].trim().split(/\s+/)) {
        if (isKnownComponentClass(token, cssClasses, domQueried)) continue;
        violations.push(
          `${norm}:${line}: unstyled TSX class "${token}" has no matching rule in packages/overlay/src/styles/*.css`,
        );
      }
    }
  }
  return violations;
}

export function checkOverlayCssClasses(rootDir) {
  const stylesDir = path.join(rootDir, OVERLAY_STYLES_DIR);
  const srcDir = path.join(rootDir, OVERLAY_SRC_DIR);
  const componentsDir = path.join(rootDir, OVERLAY_COMPONENTS_DIR);

  const cssFiles = [];
  walkFiles(stylesDir, /\.css$/, cssFiles);
  cssFiles.sort((a, b) => a.localeCompare(b));

  const cssClasses = new Map();
  for (const file of cssFiles) {
    collectCssClassesFromFile(file, readFileSync(file, "utf8"), cssClasses);
  }

  const tsFiles = [];
  walkFiles(srcDir, /\.(?:ts|tsx)$/, tsFiles);
  tsFiles.sort((a, b) => a.localeCompare(b));

  const cleanTsSources = tsFiles.map((file) =>
    stripTsCommentsPreserveLines(readFileSync(file, "utf8")),
  );
  const combinedTs = cleanTsSources.join("\n");
  const domQueried = collectDomQueriedClasses(cleanTsSources);

  return [
    ...findDeadCssViolations(cssClasses, combinedTs),
    ...findUnstyledTsxViolations(componentsDir, cssClasses, domQueried),
  ];
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  const args = process.argv.slice(2);
  if (
    args.length > 0 &&
    !args.some((file) => OVERLAY_SRC_RE.test(normalizeRepoPath(file)))
  ) {
    process.exit(0);
  }
  const violations = checkOverlayCssClasses(process.cwd());
  if (violations.length > 0) {
    for (const msg of violations) {
      process.stderr.write(`no-orphan-or-dead-css-classes: ${msg}\n`);
    }
    process.exit(1);
  }
}
