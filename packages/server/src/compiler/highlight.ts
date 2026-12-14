/**
 * Lazy-loaded server-side syntax highlighting powered by Shiki with a bounded
 * 256-entry LRU cache, in-flight language/theme load deduplication, mtime-
 * validated config.json caching, and batched highlight support.
 */
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type {
  BundledLanguage,
  BundledTheme,
  Highlighter,
  ThemeRegistrationRaw,
} from "shiki";
import { z } from "zod";
import { resolveConfigDir } from "../config.ts";
import {
  readUserConfig,
  resolveConfigFilePath,
  type UserConfig,
} from "./settings.ts";
import { LruCache } from "./lru.ts";

export const DEFAULT_LIGHT_THEME = "catppuccin-latte";
export const DEFAULT_DARK_THEME = "catppuccin-mocha";
export const MAX_HIGHLIGHT_BATCH = 64;
const RESULT_CACHE_MAX = 256;

type ShikiModule = typeof import("shiki");

interface ShikiRuntime {
  shiki: ShikiModule;
  highlighter: Highlighter;
}

interface CachedUserConfig {
  exists: boolean;
  mtimeMs: number;
  size: number;
  config: UserConfig;
}

export interface HighlightToken {
  content: string;
  color?: string;
  fontStyle?: number;
}

export interface HighlightResult {
  lines: HighlightToken[][];
  bg?: string;
  fg?: string;
  themeName: string;
  diffOverrides?: Record<string, string>;
}

export const HighlightRequestSchema = z.object({
  code: z.string().max(400_000),
  language: z.string().max(64).optional(),
  lang: z.string().max(64).optional(),
  theme: z.enum(["light", "dark"]).optional(),
});

export type HighlightRequest = z.infer<typeof HighlightRequestSchema>;

export const HighlightBatchRequestSchema = z.object({
  items: z.array(HighlightRequestSchema).max(MAX_HIGHLIGHT_BATCH),
});

export const HighlightDiffRequestSchema = z
  .object({
    before: z.string().max(400_000).optional(),
    after: z.string().max(400_000).optional(),
    code: z.string().max(400_000).optional(),
    language: z.string().max(64).optional(),
    lang: z.string().max(64).optional(),
    theme: z.enum(["light", "dark"]).optional(),
  })
  .refine(
    (val) =>
      val.code !== undefined ||
      val.before !== undefined ||
      val.after !== undefined,
    { message: "Expected either code or before/after strings." },
  );

export type HighlightDiffRequest = z.infer<typeof HighlightDiffRequestSchema>;

export interface HighlightDiffResult {
  readonly before?: HighlightResult;
  readonly after?: HighlightResult;
  readonly diff?: HighlightResult;
  readonly theme: "light" | "dark";
}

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

function normalizeLanguageName(language: string | undefined): string {
  const raw = (language ?? "text").trim().toLowerCase();
  return LANG_ALIASES[raw] ?? raw;
}

export class ShikiHighlightService {
  private readonly configDir: string;
  private runtimePromise: Promise<ShikiRuntime> | null = null;
  private configCache: CachedUserConfig | null = null;
  private readonly resultCache = new LruCache<string, HighlightResult>(
    RESULT_CACHE_MAX,
  );
  private readonly inFlightLanguages = new Map<string, Promise<void>>();
  private readonly inFlightThemes = new Map<string, Promise<void>>();
  private readonly customThemeNames = new Map<string, string>();

  constructor(configDir: string = resolveConfigDir()) {
    this.configDir = configDir;
  }

  private getRuntime(): Promise<ShikiRuntime> {
    if (!this.runtimePromise) {
      this.runtimePromise = this.initRuntime().catch((err: unknown) => {
        this.runtimePromise = null;
        throw err;
      });
    }
    return this.runtimePromise;
  }

  private async initRuntime(): Promise<ShikiRuntime> {
    const shiki = await import("shiki");
    const highlighter = await shiki.createHighlighter({
      themes: [DEFAULT_LIGHT_THEME, DEFAULT_DARK_THEME],
      langs: ["typescript", "tsx", "javascript", "json", "css", "html", "bash"],
    });
    return { shiki, highlighter };
  }

  private async getUserConfig(): Promise<UserConfig> {
    const configPath = join(this.configDir, "config.json");
    const info = await stat(configPath).catch(() => null);
    if (!info) {
      if (this.configCache && !this.configCache.exists) {
        return this.configCache.config;
      }
      const empty: UserConfig = {};
      this.configCache = { exists: false, mtimeMs: 0, size: 0, config: empty };
      return empty;
    }
    if (
      this.configCache?.exists &&
      this.configCache.mtimeMs === info.mtimeMs &&
      this.configCache.size === info.size
    ) {
      return this.configCache.config;
    }
    const config = await readUserConfig(this.configDir);
    this.configCache = {
      exists: true,
      mtimeMs: info.mtimeMs,
      size: info.size,
      config,
    };
    return config;
  }

  private async ensureLanguageLoaded(
    highlighter: Highlighter,
    lang: BundledLanguage,
  ): Promise<void> {
    if (highlighter.getLoadedLanguages().includes(lang)) return;
    let pending = this.inFlightLanguages.get(lang);
    if (!pending) {
      pending = highlighter.loadLanguage(lang).finally(() => {
        this.inFlightLanguages.delete(lang);
      });
      this.inFlightLanguages.set(lang, pending);
    }
    await pending;
  }

  private async ensureBundledThemeLoaded(
    highlighter: Highlighter,
    theme: BundledTheme,
  ): Promise<void> {
    if (highlighter.getLoadedThemes().includes(theme)) return;
    let pending = this.inFlightThemes.get(theme);
    if (!pending) {
      pending = highlighter.loadTheme(theme).finally(() => {
        this.inFlightThemes.delete(theme);
      });
      this.inFlightThemes.set(theme, pending);
    }
    await pending;
  }

  private async loadCustomThemeFile(
    highlighter: Highlighter,
    spec: string,
  ): Promise<string | null> {
    const cachedName = this.customThemeNames.get(spec);
    if (cachedName && highlighter.getLoadedThemes().includes(cachedName)) {
      return cachedName;
    }
    const loadKey = `custom:${spec}`;
    let pending = this.inFlightThemes.get(loadKey);
    if (!pending) {
      pending = this.readAndRegisterCustomTheme(highlighter, spec).finally(
        () => {
          this.inFlightThemes.delete(loadKey);
        },
      );
      this.inFlightThemes.set(loadKey, pending);
    }
    await pending;
    return this.customThemeNames.get(spec) ?? null;
  }

  private async readAndRegisterCustomTheme(
    highlighter: Highlighter,
    spec: string,
  ): Promise<void> {
    const filePath = resolveConfigFilePath(this.configDir, spec);
    try {
      const raw = await readFile(filePath, "utf8");
      const parsed: unknown = JSON.parse(raw);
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
      return (
        (await this.loadCustomThemeFile(runtime.highlighter, spec)) ?? fallback
      );
    }

    if (isKnownTheme(runtime.shiki, spec)) {
      await this.ensureBundledThemeLoaded(runtime.highlighter, spec);
      return spec;
    }
    return fallback;
  }

  private async resolveLanguage(
    runtime: ShikiRuntime,
    language: string | undefined,
  ): Promise<BundledLanguage | "text"> {
    const normalized = normalizeLanguageName(language);
    if (!normalized || normalized === "text" || normalized === "plaintext") {
      return "text";
    }
    if (!isKnownLanguage(runtime.shiki, normalized)) return "text";
    await this.ensureLanguageLoaded(runtime.highlighter, normalized);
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
    const { codeTheme } = await this.getUserConfig();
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
    const result = this.tokenizeCached(runtime.highlighter, req.code, {
      lang,
      themeName,
    });
    return { ...result, diffOverrides };
  }

  async highlightBatch(
    items: ReadonlyArray<HighlightRequest>,
  ): Promise<HighlightResult[]> {
    if (items.length > MAX_HIGHLIGHT_BATCH) {
      throw new Error(
        `Highlight batch exceeds maximum of ${MAX_HIGHLIGHT_BATCH} items`,
      );
    }
    const dedup = new Map<string, Promise<HighlightResult>>();
    return Promise.all(
      items.map((item) => {
        const digest = createHash("sha256").update(item.code).digest("hex");
        const key = `${item.theme ?? "light"}:${item.language ?? item.lang ?? ""}:${digest}`;
        let pending = dedup.get(key);
        if (!pending) {
          pending = this.highlight(item);
          dedup.set(key, pending);
        }
        return pending;
      }),
    );
  }

  async highlightDiff(req: HighlightDiffRequest): Promise<HighlightDiffResult> {
    const theme = req.theme ?? "light";
    const language = req.language ?? req.lang;
    if (
      req.code !== undefined &&
      req.before === undefined &&
      req.after === undefined
    ) {
      const diff = await this.highlight({
        code: req.code,
        language: language ?? "diff",
        theme,
      });
      return { diff, theme };
    }
    const [before, after] = await Promise.all([
      this.highlight({ code: req.before ?? "", language, theme }),
      this.highlight({ code: req.after ?? "", language, theme }),
    ]);
    return { before, after, theme };
  }
}
