#!/usr/bin/env node
/**
 * Mechanical iOS Safari auto-zoom guard:
 * Parses CSS rules targeting `input`, `textarea`, `select`, or `.cw-q` /
 * `.cw-q-mirror` / `.stage-text-input` / `.settings-select`. Any rule setting
 * font-size (or `font:` shorthand) < 16px outside `@media (hover: hover) and
 * (pointer: fine)` MUST be explicitly overridden to >= 16px inside
 * `@media (pointer: coarse)` in the same stylesheet, unless its size is
 * `max(<size>, var(--ov-input-fs))`, the token that is 16px on touch.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const MIN_IOS_FONT_PX = 16;

const INPUT_CLASS_RE =
  /(?:^|[\s>+~,(])(?:\.cw-q(?:-mirror)?|\.stage-text-input|\.settings-select)(?=[\s>+~,:.[#)]|$)/;
const INPUT_TAG_RE =
  /(?:^|[\s>+~,(])(input|textarea|select)(?=[\s>+~,:.[#)]|$)/i;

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

function parseLengthPx(raw) {
  const match = /^([0-9]*\.?[0-9]+)(px|rem)$/i.exec(raw.trim());
  if (!match) return null;
  const value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value)) return null;
  return match[2].toLowerCase() === "rem" ? value * 16 : value;
}

/** Replaces `max(...)` with its px floor, or drops it when the touch token sets it. */
function resolveMaxSizes(value) {
  return value.replaceAll(
    /max\(((?:[^()]|\([^()]*\))*)\)/gi,
    (_match, args) => {
      if (/var\(--ov-input-fs\)/.test(args)) return "inherit";
      const sizes = args.split(",").map(parseLengthPx);
      const known = sizes.filter((px) => px !== null);
      return known.length > 0 ? `${Math.max(...known)}px` : "inherit";
    },
  );
}

function parseDeclarationFontSizePx(prop, val) {
  const clean = resolveMaxSizes(val.replace(/!important$/i, "").trim());
  if (!clean || /^(inherit|initial|unset|revert)$/i.test(clean)) return null;
  if (prop === "font-size") return parseLengthPx(clean);
  if (prop !== "font") return null;
  const match = /(?:^|\s)([0-9]*\.?[0-9]+(?:px|rem))(?:\/|\s|$)/i.exec(clean);
  return match ? parseLengthPx(match[1]) : null;
}

function extractFontSizePx(declsText) {
  let resolved = null;
  for (const rawDecl of declsText.split(";")) {
    const colon = rawDecl.indexOf(":");
    if (colon === -1) continue;
    const prop = rawDecl.slice(0, colon).trim().toLowerCase();
    const px = parseDeclarationFontSizePx(prop, rawDecl.slice(colon + 1));
    if (px !== null) resolved = px;
  }
  return resolved;
}

function normalizeSelector(sel) {
  return sel.replaceAll(/\s+/g, " ").trim();
}

function classifyInputSelector(sel) {
  const norm = normalizeSelector(sel);
  if (INPUT_CLASS_RE.test(norm)) {
    return { isInput: true, tag: null, norm };
  }
  const tagMatch = INPUT_TAG_RE.exec(norm);
  if (tagMatch) {
    return { isInput: true, tag: tagMatch[1].toLowerCase(), norm };
  }
  return { isInput: false, tag: null, norm };
}

function advancePastString(css, index) {
  const quote = css[index];
  for (let i = index + 1; i < css.length; i += 1) {
    if (css[i] === "\\") {
      i += 1;
      continue;
    }
    if (css[i] === quote) return i;
  }
  return css.length - 1;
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
    prelude.startsWith("@supports") ||
    prelude.startsWith("@layer") ||
    prelude.startsWith("@container")
  );
}

function parseRules(css, ctx) {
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
    const prelude = css.slice(i, delim.idx).trim();
    const closeIdx = findMatchingBrace(css, delim.idx);
    const body = css.slice(delim.idx + 1, closeIdx);
    const nextOffset = ctx.baseOffset + delim.idx + 1;

    if (prelude.startsWith("@media")) {
      parseRules(body, {
        baseOffset: nextOffset,
        media: [...ctx.media, prelude.slice(6).trim().toLowerCase()],
        out: ctx.out,
      });
    } else if (isNestedContainerRule(prelude)) {
      parseRules(body, { ...ctx, baseOffset: nextOffset });
    } else if (!prelude.startsWith("@")) {
      ctx.out.push({
        selectors: prelude.split(",").map(normalizeSelector).filter(Boolean),
        body,
        offset: ctx.baseOffset + i,
        media: ctx.media,
      });
    }
    i = closeIdx + 1;
  }
}

function isFineOnlyMedia(mediaList) {
  return mediaList.some(
    (m) =>
      /pointer\s*:\s*fine/.test(m) &&
      /hover\s*:\s*hover/.test(m) &&
      !/pointer\s*:\s*coarse/.test(m),
  );
}

function hasCoarsePointerMedia(mediaList) {
  return mediaList.some(
    (m) => /pointer\s*:\s*coarse/.test(m) && !/pointer\s*:\s*fine/.test(m),
  );
}

function isCoveredByCoarse(subRule, coarseOverrides) {
  return coarseOverrides.some((ov) => {
    if (ov.sizePx < MIN_IOS_FONT_PX) return false;
    if (ov.norm === subRule.norm) return true;
    return (
      subRule.tag !== null &&
      ov.tag === subRule.tag &&
      (ov.norm === subRule.tag ||
        ov.norm === `.ov-root ${subRule.tag}` ||
        subRule.norm.endsWith(` ${ov.norm}`))
    );
  });
}

function recordRuleSelectors(rule, state) {
  const sizePx = extractFontSizePx(rule.body);
  if (sizePx === null) return;
  const fineOnly = isFineOnlyMedia(rule.media);
  const coarse = hasCoarsePointerMedia(rule.media);
  const line = lineAt(state.rawCss, rule.offset);

  for (const sel of rule.selectors) {
    const info = classifyInputSelector(sel);
    if (!info.isInput) continue;
    if (coarse) {
      if (sizePx < MIN_IOS_FONT_PX) {
        state.violations.push(
          `${state.filePath}:${line}: "${info.norm}" sets font-size ${sizePx}px (< 16px) inside @media (pointer: coarse)`,
        );
      } else {
        state.coarseOverrides.push({ ...info, sizePx, line });
      }
    } else if (!fineOnly && sizePx < MIN_IOS_FONT_PX) {
      state.subRules.push({ ...info, sizePx, line });
    }
  }
}

const PACKAGE_SRC_CSS_RE = /^packages\/[^/]+\/src\/.*\.css$/;

export function checkCssTextForIosZoom(filePath, rawCss) {
  const norm = path
    .relative(process.cwd(), path.resolve(filePath))
    .split(path.sep)
    .join("/");
  if (!PACKAGE_SRC_CSS_RE.test(norm)) return [];
  const clean = stripCommentsPreserveLines(rawCss);
  const rules = [];
  parseRules(clean, { baseOffset: 0, media: [], out: rules });

  const state = {
    filePath,
    rawCss,
    violations: [],
    subRules: [],
    coarseOverrides: [],
  };
  for (const rule of rules) recordRuleSelectors(rule, state);

  for (const sub of state.subRules) {
    if (!isCoveredByCoarse(sub, state.coarseOverrides)) {
      state.violations.push(
        `${filePath}:${sub.line}: "${sub.norm}" sets font-size ${sub.sizePx}px (< 16px) without a >= 16px override inside @media (pointer: coarse) in the same stylesheet`,
      );
    }
  }
  return state.violations;
}

function walkCssFiles(dir, out) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walkCssFiles(full, out);
    else if (entry.endsWith(".css")) out.push(full);
  }
}

function collectDefaultCssFiles(rootDir) {
  const files = [];
  const packagesDir = path.join(rootDir, "packages");
  for (const pkg of readdirSync(packagesDir)) {
    const srcDir = path.join(packagesDir, pkg, "src");
    try {
      if (statSync(srcDir).isDirectory()) walkCssFiles(srcDir, files);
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
  const targets =
    args.length > 0 ? args : collectDefaultCssFiles(process.cwd());
  const allViolations = [];
  for (const file of targets) {
    const raw = readFileSync(file, "utf8");
    allViolations.push(...checkCssTextForIosZoom(file, raw));
  }
  if (allViolations.length > 0) {
    for (const msg of allViolations) {
      process.stderr.write(`no-ios-input-zoom: ${msg}\n`);
    }
    process.exit(1);
  }
}
