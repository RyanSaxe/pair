#!/usr/bin/env node
/**
 * Unified single-process runner for all 13 Pair mechanical lint guards.
 * Imports every guard module in-process and caches file reads so `byor` and
 * `prek` pay Node startup once instead of 8-13 times per edit/commit.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import {
  checkCssForViewportBreakpoints,
  checkSourceForViewportReads,
} from "./no-ad-hoc-viewport-breakpoints.mjs";
import { checkSourceForBespokeDialogs } from "./no-bespoke-dialogs.mjs";
import { checkSourceForTextareaGripsAndComposers } from "./no-bespoke-textarea-grips-and-composers.mjs";
import { checkSourceForCorePairConceptLeaks } from "./no-core-pair-concept-leaks.mjs";
import { checkOverlayDuplicateDeclarations } from "./no-duplicate-css-declarations.mjs";
import { checkCssForHardcodedColors } from "./no-hardcoded-overlay-colors.mjs";
import { checkCssTextForIosZoom } from "./no-ios-input-zoom.mjs";
import { checkOverlayCssClasses } from "./no-orphan-or-dead-css-classes.mjs";
import { checkSourceForOverlayIsolation } from "./no-overlay-click-swallow-or-host-mutation.mjs";
import { checkSourceForJargonOrCarets } from "./no-raw-jargon-or-unicode-carets.mjs";
import { checkSourceForStrayWaapi } from "./no-stray-waapi.mjs";
import { checkSourceForSyncResizeObserver } from "./no-sync-resize-observer-mutation.mjs";
import {
  checkCssForUndefinedVars,
  collectDefaultOverlayCss,
  collectDefinedVars,
} from "./no-undefined-css-vars.mjs";

const PKG_CSS_RE = /^packages\/[^/]+\/src\/.*\.css$/;
const PKG_DIALOG_RE = /^packages\/[^/]+\/src\/.*\.([cm]?[jt]sx?|html)$/;
const OVERLAY_CSS_RE = /^packages\/overlay\/src\/styles\/[^/]+\.css$/;
const OVERLAY_SRC_RE = /^packages\/overlay\/src\/.*\.(css|tsx?)$/;
const OVERLAY_TS_RE = /^packages\/overlay\/src\/.*\.tsx?$/;
const VIEWPORT_RE = /^packages\/(overlay|pair)\/src\/.*\.(css|tsx?)$/;
const PKG_TS_RE = /^packages\/[^/]+\/src\/.*\.tsx?$/;
const PKG_SRC_RE = /^packages\/[^/]+\/src\/.*\.(css|tsx?)$/;
const CORE_CODE_RE =
  /^packages\/(protocol|wake|overlay|ui|server|mcp)\/src\/.*\.[cm]?[jt]sx?$/;
const MOTION_TS_RE = /^packages\/(overlay|pair|ui)\/src\/.*\.tsx?$/;

function normalizeRepoPath(rootDir, filePath) {
  const rel = path.relative(rootDir, path.resolve(rootDir, filePath));
  return rel.split(path.sep).join("/");
}

function walkSourceFiles(dir, out) {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist") continue;
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (/\.(css|html|[cm]?[jt]sx?)$/.test(entry)) {
      out.push(full);
    }
  }
}

function collectAllPackageSources(rootDir) {
  const pkgRoot = path.join(rootDir, "packages");
  const files = [];
  if (!existsSync(pkgRoot)) return files;
  for (const pkg of readdirSync(pkgRoot)) {
    const srcDir = path.join(pkgRoot, pkg, "src");
    if (existsSync(srcDir) && statSync(srcDir).isDirectory()) {
      walkSourceFiles(srcDir, files);
    }
  }
  return files.toSorted((a, b) => a.localeCompare(b));
}

function pushTagged(out, rule, list) {
  for (const msg of list) out.push(`${rule}: ${msg}`);
}

const PER_FILE_PATTERNS = [
  PKG_CSS_RE,
  PKG_DIALOG_RE,
  VIEWPORT_RE,
  PKG_TS_RE,
  PKG_SRC_RE,
  OVERLAY_TS_RE,
  CORE_CODE_RE,
  OVERLAY_CSS_RE,
];

function isPerFileCandidate(norm) {
  return PER_FILE_PATTERNS.some((re) => re.test(norm));
}

const PER_FILE_RULES = [
  {
    re: PKG_CSS_RE,
    rule: "no-ios-input-zoom",
    check: (ctx) => checkCssTextForIosZoom(ctx.file, ctx.raw),
  },
  {
    re: PKG_DIALOG_RE,
    rule: "no-bespoke-dialogs",
    check: (ctx) => checkSourceForBespokeDialogs(ctx.file, ctx.raw),
  },
  {
    re: VIEWPORT_RE,
    rule: "no-ad-hoc-viewport-breakpoints",
    check: (ctx) =>
      ctx.norm.endsWith(".css")
        ? checkCssForViewportBreakpoints(ctx.file, ctx.raw)
        : checkSourceForViewportReads(ctx.file, ctx.raw),
  },
  {
    re: PKG_TS_RE,
    rule: "no-sync-resize-observer-mutation",
    check: (ctx) => checkSourceForSyncResizeObserver(ctx.file, ctx.raw),
  },
  {
    re: PKG_SRC_RE,
    rule: "no-bespoke-textarea-grips-and-composers",
    check: (ctx) => checkSourceForTextareaGripsAndComposers(ctx.file, ctx.raw),
  },
  {
    re: PKG_SRC_RE,
    rule: "no-raw-jargon-or-unicode-carets",
    check: (ctx) => checkSourceForJargonOrCarets(ctx.file, ctx.raw),
  },
  {
    re: MOTION_TS_RE,
    rule: "no-stray-waapi",
    check: (ctx) => checkSourceForStrayWaapi(ctx.file, ctx.raw),
  },
  {
    re: OVERLAY_TS_RE,
    rule: "no-overlay-click-swallow-or-host-mutation",
    check: (ctx) => checkSourceForOverlayIsolation(ctx.file, ctx.raw),
  },
  {
    re: CORE_CODE_RE,
    rule: "no-core-pair-concept-leaks",
    check: (ctx) => checkSourceForCorePairConceptLeaks(ctx.file, ctx.raw),
  },
  {
    re: OVERLAY_CSS_RE,
    rule: "no-hardcoded-overlay-colors",
    check: (ctx) => checkCssForHardcodedColors(ctx.file, ctx.raw),
  },
];

function runPerFileChecks(ctx, violations) {
  for (const entry of PER_FILE_RULES) {
    if (entry.re.test(ctx.norm)) {
      pushTagged(violations, entry.rule, entry.check(ctx));
    }
  }
}

function runOverlayCssChecks(opts, violations) {
  const allOverlayCss = collectDefaultOverlayCss(opts.rootDir);
  const definedVars = collectDefinedVars(allOverlayCss);
  const cssTargets = opts.isAll ? allOverlayCss : opts.touchedOverlayCss;
  for (const cssFile of cssTargets) {
    pushTagged(
      violations,
      "no-undefined-css-vars",
      checkCssForUndefinedVars(cssFile, opts.readCached(cssFile), definedVars),
    );
  }
  pushTagged(
    violations,
    "no-duplicate-css-declarations",
    checkOverlayDuplicateDeclarations(
      allOverlayCss,
      opts.isAll ? null : opts.touchedOverlayCss,
    ),
  );
}

function createFileReader() {
  const cache = new Map();
  return (file) => {
    let text = cache.get(file);
    if (text === undefined) {
      text = readFileSync(file, "utf8");
      cache.set(file, text);
    }
    return text;
  };
}

function scanTargetFiles(opts) {
  const touchedOverlayCss = [];
  let touchedOverlaySrc = opts.isAll;
  for (const file of opts.targets) {
    if (!existsSync(file) || !statSync(file).isFile()) continue;
    const norm = normalizeRepoPath(opts.rootDir, file);
    if (OVERLAY_CSS_RE.test(norm)) touchedOverlayCss.push(file);
    if (OVERLAY_SRC_RE.test(norm)) touchedOverlaySrc = true;
    if (isPerFileCandidate(norm)) {
      runPerFileChecks(
        { file, norm, raw: opts.readCached(file) },
        opts.violations,
      );
    }
  }
  return { touchedOverlayCss, touchedOverlaySrc };
}

export function runPairChecks(rawArgs = [], rootDir = process.cwd()) {
  const isAll = rawArgs.length === 0;
  const targets = isAll ? collectAllPackageSources(rootDir) : rawArgs;
  const readCached = createFileReader();
  const violations = [];
  const { touchedOverlayCss, touchedOverlaySrc } = scanTargetFiles({
    targets,
    rootDir,
    isAll,
    readCached,
    violations,
  });

  if (isAll || touchedOverlayCss.length > 0) {
    runOverlayCssChecks(
      { rootDir, isAll, touchedOverlayCss, readCached },
      violations,
    );
  }
  if (touchedOverlaySrc) {
    pushTagged(
      violations,
      "no-orphan-or-dead-css-classes",
      checkOverlayCssClasses(rootDir),
    );
  }

  return violations;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  const violations = runPairChecks(process.argv.slice(2), process.cwd());
  if (violations.length > 0) {
    for (const msg of violations) {
      process.stderr.write(`${msg}\n`);
    }
    process.exit(1);
  }
}
