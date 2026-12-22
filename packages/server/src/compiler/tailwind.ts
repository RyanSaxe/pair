/**
 * Pure-JS offline Tailwind v4 JIT compiler for HTML and TSX artifacts.
 * Resolves Tailwind's built-in theme and utilities stylesheets locally from
 * disk (cached in memory), maps pair semantic theme tokens via `@theme inline`,
 * supports both `[data-theme="dark"]` and system dark mode via `@custom-variant
 * dark`, and caches minified CSS in LRUs keyed by source and candidate digests.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { compile } from "tailwindcss";
import { LruCache } from "./lru.ts";

const TAILWIND_CACHE_MAX = 128;
const sourceCssCache = new LruCache<string, string>(TAILWIND_CACHE_MAX);
const MAX_CANDIDATE_LEN = 120;

const requireFromHere = createRequire(import.meta.url);
const stylesheetCache = new Map<string, string>();
const compiledCssCache = new LruCache<string, string>(TAILWIND_CACHE_MAX);

type EsbuildModule = typeof import("esbuild");
let esbuildPromise: Promise<EsbuildModule> | null = null;

const TAILWIND_ENTRY_CSS = `
@layer theme, base, components, utilities;
@import "tailwindcss/theme.css" layer(theme);
@import "tailwindcss/utilities.css" layer(utilities);

@custom-variant dark {
  &:where([data-theme="dark"], [data-theme="dark"] *) {
    @slot;
  }
  @media (prefers-color-scheme: dark) {
    &:where(:not([data-theme="light"], [data-theme="light"] *)) {
      @slot;
    }
  }
}

@theme inline {
  --color-background: var(--page);
  --color-foreground: var(--fg);
  --color-card: var(--card);
  --color-card-foreground: var(--fg);
  --color-popover: var(--raise);
  --color-popover-foreground: var(--fg);
  --color-primary: var(--accent);
  --color-primary-foreground: var(--on-accent);
  --color-secondary: var(--wash);
  --color-secondary-foreground: var(--fg);
  --color-muted: var(--wash);
  --color-muted-foreground: var(--fg-2);
  --color-accent: var(--accent);
  --color-accent-foreground: var(--on-accent);
  --color-border: var(--line);
  --color-input: var(--line-2);
  --color-ring: var(--accent);
  --color-destructive: var(--red);
  --color-destructive-foreground: var(--on-accent);
  --color-success: var(--ok);
  --color-warning: var(--warn, light-dark(#df8e1d, #f9e2af));
  --radius-sm: calc(var(--radius, 10px) - 4px);
  --radius-md: calc(var(--radius, 10px) - 2px);
  --radius-lg: var(--radius, 10px);
  --radius-xl: calc(var(--radius, 10px) + 4px);
  --radius-2xl: calc(var(--radius, 10px) + 8px);
}
`.trim();

const HARD_BREAK_CHARS = new Set([" ", "\t", "\n", "\r", "\f", "{", "}", ";"]);
const OUTER_BREAK_CHARS = new Set([
  '"',
  "'",
  "`",
  "<",
  ">",
  "(",
  ")",
  ",",
  "=",
]);
const VALID_CANDIDATE_START_RE = /^[A-Za-z0-9!@_*[\]-]/;
const HAS_WORD_CHAR_RE = /[A-Za-z0-9]/;
const FULL_HTML_DOC_RE = /^\s*(?:<!doctype\s+html\b|<html\b)/i;
const RAW_BUTTON_RE = /<button\b|\btype\s*=\s*["'](?:button|submit|reset)["']/i;
const TSX_BUTTON_RESET_CSS = `
@layer theme, base, components, utilities;
@layer base {
  :where(#__pair_tsx_root__) :where(button, [type="button"], [type="submit"], [type="reset"]) {
    appearance: none;
    -webkit-appearance: none;
    font: inherit;
    letter-spacing: inherit;
    color: inherit;
    background-color: transparent;
    border: 0 solid var(--border);
    padding: 0;
    margin: 0;
  }
}
`.trim();

async function loadEsbuild(): Promise<EsbuildModule> {
  if (!esbuildPromise) {
    esbuildPromise = import("esbuild").catch((err: unknown) => {
      esbuildPromise = null;
      throw err;
    });
  }
  return esbuildPromise;
}

function resolveStylesheetPath(id: string, base: string): string {
  if (id.startsWith(".") && base.length > 0) {
    return path.resolve(base, id);
  }
  return requireFromHere.resolve(id);
}

function loadLocalStylesheet(
  id: string,
  base: string,
): Promise<{ path: string; base: string; content: string }> {
  const resolved = resolveStylesheetPath(id, base);
  let content = stylesheetCache.get(resolved);
  if (content === undefined) {
    content = readFileSync(resolved, "utf8");
    stylesheetCache.set(resolved, content);
  }
  return Promise.resolve({
    path: resolved,
    base: path.dirname(resolved),
    content,
  });
}

function isTokenBreak(ch: string, bracketDepth: number): boolean {
  if (HARD_BREAK_CHARS.has(ch)) return true;
  return bracketDepth === 0 && OUTER_BREAK_CHARS.has(ch);
}

function recordCandidate(raw: string, out: Set<string>): void {
  if (raw.length === 0 || raw.length > MAX_CANDIDATE_LEN) return;
  if (!VALID_CANDIDATE_START_RE.test(raw) || !HAS_WORD_CHAR_RE.test(raw)) {
    return;
  }
  out.add(raw);
}

export function extractTailwindCandidates(source: string): string[] {
  const candidates = new Set<string>();
  let tokenStart = -1;
  let bracketDepth = 0;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i] ?? "";
    if (isTokenBreak(ch, bracketDepth)) {
      if (tokenStart !== -1) {
        recordCandidate(source.slice(tokenStart, i), candidates);
        tokenStart = -1;
      }
      bracketDepth = 0;
      continue;
    }
    if (tokenStart === -1) tokenStart = i;
    if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth -= 1;
    }
  }
  if (tokenStart !== -1) {
    recordCandidate(source.slice(tokenStart), candidates);
  }
  return [...candidates].toSorted();
}

function hasEmittedCssRules(css: string): boolean {
  const withoutComments = css.replaceAll(/\/\*[\s\S]*?\*\//g, "");
  const withoutLayerDecls = withoutComments.replaceAll(/@layer[^{;]+;/g, "");
  return withoutLayerDecls.includes("{") && withoutLayerDecls.trim().length > 0;
}

export async function compileTailwindCss(source: string): Promise<string> {
  const digest = createHash("sha256").update(source).digest("hex");
  const hit = sourceCssCache.get(digest);
  if (hit !== undefined) return hit;
  const css = await compileSourceCss(source);
  sourceCssCache.set(digest, css);
  return css;
}

function needsTsxButtonReset(source: string): boolean {
  return !FULL_HTML_DOC_RE.test(source) && RAW_BUTTON_RE.test(source);
}

async function buildRawTailwindCss(
  candidates: readonly string[],
  includeTsxButtonReset: boolean,
): Promise<string> {
  let utilitiesCss = "";
  if (candidates.length > 0) {
    const builder = await compile(TAILWIND_ENTRY_CSS, {
      loadStylesheet: loadLocalStylesheet,
    });
    const built = builder.build([...candidates]);
    if (hasEmittedCssRules(built)) utilitiesCss = built;
  }
  if (!utilitiesCss && !includeTsxButtonReset) return "";
  if (!includeTsxButtonReset) return utilitiesCss;
  return utilitiesCss
    ? `${TSX_BUTTON_RESET_CSS}\n${utilitiesCss}`
    : TSX_BUTTON_RESET_CSS;
}

async function compileSourceCss(source: string): Promise<string> {
  const candidates = extractTailwindCandidates(source);
  const includeTsxButtonReset = needsTsxButtonReset(source);
  if (candidates.length === 0 && !includeTsxButtonReset) return "";

  const cacheKey = createHash("sha256")
    .update(includeTsxButtonReset ? "btn:1\n" : "btn:0\n")
    .update(candidates.join("\n"))
    .digest("hex");
  const cached = compiledCssCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const rawCss = await buildRawTailwindCss(candidates, includeTsxButtonReset);
  if (!rawCss) {
    compiledCssCache.set(cacheKey, "");
    return "";
  }

  const esbuild = await loadEsbuild();
  const transformed = await esbuild.transform(rawCss, {
    loader: "css",
    minify: true,
    legalComments: "none",
  });
  const output = transformed.code.trim();
  compiledCssCache.set(cacheKey, output);
  return output;
}
