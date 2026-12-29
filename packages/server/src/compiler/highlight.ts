/**
 * Lazy-loaded server-side syntax highlighting powered by Shiki with a bounded
 * 256-entry LRU cache, single-flight language/theme loads, and batch support.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type {
  BundledLanguage,
  BundledTheme,
  Highlighter,
  ThemeRegistrationRaw,
} from "shiki";
import { z } from "zod";
import {
  getConfigSnapshot,
  resolveConfigDir,
  resolveConfigFilePath,
} from "../config.ts";
import { singleFlight } from "./js-scan.ts";
import { LruCache } from "./lru.ts";

const DEFAULT_LIGHT_THEME = "catppuccin-latte";
const DEFAULT_DARK_THEME = "catppuccin-mocha";
const MAX_HIGHLIGHT_BATCH = 64;
const RESULT_CACHE_MAX = 256;

type ShikiModule = typeof import("shiki");

interface ShikiRuntime {
  shiki: ShikiModule;
  highlighter: Highlighter;
}

interface HighlightToken {
  content: string;
  color?: string;
  fontStyle?: number;
}

interface HighlightResult {
  lines: HighlightToken[][];
  bg?: string;
  fg?: string;
  themeName: string;
  diffOverrides?: Record<string, string>;
}

const HighlightRequestSchema = z.object({
  code: z.string().max(400_000),
  language: z.string().max(64).optional(),
  lang: z.string().max(64).optional(),
  theme: z.enum(["light", "dark"]).optional(),
});

type HighlightRequest = z.infer<typeof HighlightRequestSchema>;

export const HighlightBatchRequestSchema = z.object({
  items: z.array(HighlightRequestSchema).max(MAX_HIGHLIGHT_BATCH),
});

const LANG_ALIASES: Readonly<Record<string, BundledLanguage>> = {
  ts: "typescript",
  js: "javascript",
  sh: "bash",
  shell: "bash",
  yml: "yaml",
  py: "python",
  md: "markdown",
  rs: "rust",
};

function isKnownTheme(shiki: ShikiModule, name: string): name is BundledTheme {
  return name.length > 0 && Object.hasOwn(shiki.bundledThemes, name);
}

function isKnownLanguage(
  shiki: ShikiModule,
  name: string,
): name is BundledLanguage {
  return name.length > 0 && Object.hasOwn(shiki.bundledLanguages, name);
}

function isThemeRegistration(value: unknown): value is ThemeRegistrationRaw {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "tokenColors" in value
  );
}

export class ShikiHighlightService {
  private readonly configDir: string;
  private runtimePromise: Promise<ShikiRuntime> | null = null;
  private readonly resultCache = new LruCache<string, HighlightResult>(
    RESULT_CACHE_MAX,
  );
  private readonly inFlightLoads = new Map<string, Promise<void>>();
  private readonly customThemeNames = new Map<string, string>();

  constructor(configDir: string = resolveConfigDir()) {
    this.configDir = configDir;
  }

  private getRuntime(): Promise<ShikiRuntime> {
    this.runtimePromise ??= (async () => {
      const shiki = await import("shiki");
      const highlighter = await shiki.createHighlighter({
        themes: [DEFAULT_LIGHT_THEME, DEFAULT_DARK_THEME],
        langs: [
          "typescript",
          "tsx",
          "javascript",
          "json",
          "css",
          "html",
          "bash",
        ],
      });
      return { shiki, highlighter };
    })().catch((err: unknown) => {
      this.runtimePromise = null;
      throw err;
    });
    return this.runtimePromise;
  }

  private async readAndRegisterCustomTheme(
    highlighter: Highlighter,
    spec: string,
  ): Promise<void> {
    const filePath = resolveConfigFilePath(this.configDir, spec);
    try {
      const parsed: unknown = JSON.parse(await readFile(filePath, "utf8"));
      if (!isThemeRegistration(parsed)) {
        console.error(
          `[pair-mcp] Custom codeTheme file ${filePath} is not a valid Shiki theme (missing tokenColors); falling back to default theme.`,
        );
        return;
      }
      const customName =
        typeof parsed.name === "string" && parsed.name.trim() !== ""
          ? parsed.name.trim()
          : `custom:${filePath}`;
      if (!highlighter.getLoadedThemes().includes(customName)) {
        await highlighter.loadTheme({ ...parsed, name: customName });
      }
      this.customThemeNames.set(spec, customName);
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err);
      console.error(
        `[pair-mcp] Failed to load custom codeTheme "${spec}" from ${filePath}: ${reason}; falling back to default theme.`,
      );
    }
  }

  private async resolveThemeName(
    runtime: ShikiRuntime,
    requested: string | undefined,
    fallback: string,
  ): Promise<string> {
    const spec = requested?.trim();
    if (!spec) return fallback;
    if (runtime.highlighter.getLoadedThemes().includes(spec)) return spec;

    if (/[\\/]|(?:\.json|\.tmTheme)$/i.test(spec)) {
      const cached = this.customThemeNames.get(spec);
      if (cached && runtime.highlighter.getLoadedThemes().includes(cached)) {
        return cached;
      }
      await singleFlight(this.inFlightLoads, `custom:${spec}`, () =>
        this.readAndRegisterCustomTheme(runtime.highlighter, spec),
      );
      return this.customThemeNames.get(spec) ?? fallback;
    }

    if (isKnownTheme(runtime.shiki, spec)) {
      await singleFlight(this.inFlightLoads, `theme:${spec}`, () =>
        runtime.highlighter.loadTheme(spec),
      );
      return spec;
    }
    return fallback;
  }

  private async resolveLanguage(
    runtime: ShikiRuntime,
    language: string | undefined,
  ): Promise<BundledLanguage | "text"> {
    const raw = (language ?? "text").trim().toLowerCase();
    const normalized = LANG_ALIASES[raw] ?? raw;
    if (!normalized || normalized === "text" || normalized === "plaintext") {
      return "text";
    }
    if (!isKnownLanguage(runtime.shiki, normalized)) return "text";
    if (!runtime.highlighter.getLoadedLanguages().includes(normalized)) {
      await singleFlight(this.inFlightLoads, `lang:${normalized}`, () =>
        runtime.highlighter.loadLanguage(normalized),
      );
    }
    return normalized;
  }

  private tokenizeCached(
    highlighter: Highlighter,
    code: string,
    opts: { lang: BundledLanguage | "text"; themeName: string },
  ): HighlightResult {
    const codeHash = createHash("sha256").update(code).digest("hex");
    const cacheKey = `${opts.themeName}:${opts.lang}:${codeHash}`;
    const cached = this.resultCache.get(cacheKey);
    if (cached) return cached;

    const tokenized = highlighter.codeToTokens(code, {
      lang: opts.lang,
      theme: opts.themeName,
    });
    const result: HighlightResult = {
      lines: tokenized.tokens.map((line) =>
        line.map((tok) => ({
          content: tok.content,
          color: tok.color,
          fontStyle: tok.fontStyle,
        })),
      ),
      bg: tokenized.bg,
      fg: tokenized.fg,
      themeName: opts.themeName,
    };
    this.resultCache.set(cacheKey, result);
    return result;
  }

  async highlight(req: HighlightRequest): Promise<HighlightResult> {
    const isDark = req.theme === "dark";
    const fallback = isDark ? DEFAULT_DARK_THEME : DEFAULT_LIGHT_THEME;
    const { codeTheme } = (await getConfigSnapshot(this.configDir)).config;
    const requestedTheme = isDark ? codeTheme?.dark : codeTheme?.light;
    const diffOverrides = codeTheme?.diff;

    if (req.code.length === 0) {
      const themeName =
        typeof requestedTheme === "string" && requestedTheme.trim() !== ""
          ? requestedTheme.trim()
          : fallback;
      return { lines: [], themeName, diffOverrides };
    }

    const runtime = await this.getRuntime();
    const [themeName, lang] = await Promise.all([
      this.resolveThemeName(runtime, requestedTheme, fallback),
      this.resolveLanguage(runtime, req.language ?? req.lang),
    ]);
    return {
      ...this.tokenizeCached(runtime.highlighter, req.code, {
        lang,
        themeName,
      }),
      diffOverrides,
    };
  }

  highlightBatch(
    items: ReadonlyArray<HighlightRequest>,
  ): Promise<HighlightResult[]> {
    if (items.length > MAX_HIGHLIGHT_BATCH) {
      return Promise.reject(
        new Error(
          `Highlight batch exceeds maximum of ${MAX_HIGHLIGHT_BATCH} items`,
        ),
      );
    }
    const dedup = new Map<string, Promise<HighlightResult>>();
    return Promise.all(
      items.map((item) => {
        const digest = createHash("sha256").update(item.code).digest("hex");
        const key = `${item.theme ?? "light"}:${item.language ?? item.lang ?? ""}:${digest}`;
        return singleFlight(dedup, key, () => this.highlight(item));
      }),
    );
  }
}
