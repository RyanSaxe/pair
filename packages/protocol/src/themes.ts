import { z } from "zod";
import {
  THEME_PRESETS,
  THEME_TOKEN_KEYS,
  ThemeModeSchema,
  ThemePresetIdSchema,
} from "./theme-presets.ts";
import type {
  ThemeMode,
  ThemePresetId,
  ThemeTokenKey,
  ThemeTokens,
} from "./theme-presets.ts";

export {
  THEME_PRESETS,
  THEME_PRESET_IDS,
  THEME_TOKEN_KEYS,
  ThemeModeSchema,
  ThemePresetIdSchema,
} from "./theme-presets.ts";
export type {
  ThemeMode,
  ThemePreset,
  ThemePresetId,
  ThemeTokenKey,
  ThemeTokens,
} from "./theme-presets.ts";
export { escapeInlineStyleCss, formatInlineStyleTag } from "./user-theme.ts";

const SAFE_CSS_VALUE_RE = /^[^;{}<>\\]+$/;
const SAFE_CSS_FILE_RE = /^[a-zA-Z0-9._/-]+$/;

function isSafeRelativeCssFile(value: string): boolean {
  if (!SAFE_CSS_FILE_RE.test(value)) return false;
  if (value.startsWith("/") || value.includes("\\")) return false;
  return !value.split("/").some((segment) => segment === "..");
}

const TokenOverrideSchema = z.record(
  z.enum(THEME_TOKEN_KEYS),
  z.string().regex(SAFE_CSS_VALUE_RE, "Unsafe CSS token value."),
);

export const ThemeConfigSchema = z.object({
  preset: ThemePresetIdSchema.default("catppuccin"),
  mode: ThemeModeSchema.default("system"),
  light: TokenOverrideSchema.optional(),
  dark: TokenOverrideSchema.optional(),
  cssFile: z
    .string()
    .min(1)
    .refine(
      isSafeRelativeCssFile,
      "cssFile must be a relative path inside the config directory.",
    )
    .optional(),
});

export type ThemeConfig = z.infer<typeof ThemeConfigSchema>;

export interface ResolvedThemePalettes {
  readonly preset: ThemePresetId;
  readonly mode: ThemeMode;
  readonly light: ThemeTokens;
  readonly dark: ThemeTokens;
}

export function resolveThemePalettes(
  input?: Partial<ThemeConfig>,
): ResolvedThemePalettes {
  const config = ThemeConfigSchema.parse(input ?? {});
  const base = THEME_PRESETS[config.preset];
  return {
    preset: config.preset,
    mode: config.mode,
    light: { ...base.light, ...config.light },
    dark: { ...base.dark, ...config.dark },
  };
}

export const DESIGN_RADIUS_TOKENS = {
  "radius-xs": "4px",
  "radius-sm": "6px",
  "radius-md": "8px",
  "radius-lg": "12px",
  "radius-xl": "16px",
} as const;

export type DesignRadiusTokenKey = keyof typeof DESIGN_RADIUS_TOKENS;

export const DESIGN_FOCUS_RING =
  "0 0 0 2px color-mix(in srgb, var(--accent) 28%, transparent)" as const;

export const DESIGN_HAIRLINE_TOKENS = {
  line: "color-mix(in srgb, var(--fg) 13%, transparent)",
  "line-2": "color-mix(in srgb, var(--fg) 22%, transparent)",
  "line-subtle": "color-mix(in srgb, var(--fg) 8%, transparent)",
} as const;

export function formatDesignScaleCssDecls(indent = "  "): string {
  const radii = Object.entries(DESIGN_RADIUS_TOKENS).map(
    ([key, value]) => `${indent}--${key}: ${value};`,
  );
  const hairlines = Object.entries(DESIGN_HAIRLINE_TOKENS).map(
    ([key, value]) => `${indent}--${key}: ${value};`,
  );
  return [
    ...radii,
    `${indent}--focus-ring: ${DESIGN_FOCUS_RING};`,
    ...hairlines,
  ].join("\n");
}

export function formatKitAndShadcnAliasDecls(
  indent = "  ",
  options?: {
    readonly surfaceToken?: "card" | "raise";
    readonly tokens?: ThemeTokens;
  },
): string {
  const surfaceToken = options?.surfaceToken ?? "raise";
  const t = options?.tokens;
  const val = (key: ThemeTokenKey): string => (t ? t[key] : `var(--${key})`);
  return [
    `${indent}--pk-bg: ${val("page")};`,
    `${indent}--pk-surface: ${val(surfaceToken)};`,
    `${indent}--pk-surface-2: var(--wash);`,
    `${indent}--pk-fg: ${val("fg")};`,
    `${indent}--pk-muted: ${val("fg-2")};`,
    `${indent}--pk-border: var(--line);`,
    `${indent}--pk-border-strong: var(--line-2);`,
    `${indent}--pk-accent: ${val("accent")};`,
    `${indent}--pk-accent-fg: ${val("on-accent")};`,
    `${indent}--pk-accent-soft: var(--accent-soft);`,
    `${indent}--pk-ok: ${val("ok")};`,
    `${indent}--pk-warn: var(--warn, light-dark(#df8e1d, #f9e2af));`,
    `${indent}--pk-danger: ${val("red")};`,
    `${indent}--pk-radius: var(--radius-lg);`,
    `${indent}--pk-radius-sm: var(--radius-md);`,
    `${indent}--background: ${val("page")};`,
    `${indent}--foreground: ${val("fg")};`,
    `${indent}--card-foreground: ${val("fg")};`,
    `${indent}--popover: ${val("raise")};`,
    `${indent}--popover-foreground: ${val("fg")};`,
    `${indent}--primary: ${val("accent")};`,
    `${indent}--primary-foreground: ${val("on-accent")};`,
    `${indent}--secondary: var(--wash);`,
    `${indent}--secondary-foreground: ${val("fg")};`,
    `${indent}--muted: var(--wash);`,
    `${indent}--muted-foreground: ${val("fg-2")};`,
    `${indent}--border: var(--line);`,
    `${indent}--input: var(--line-2);`,
    `${indent}--ring: ${val("accent")};`,
    `${indent}--destructive: ${val("red")};`,
    `${indent}--destructive-foreground: ${val("on-accent")};`,
    `${indent}--radius: var(--radius-md);`,
  ].join("\n");
}

export interface FormatFullThemeCssOptions {
  readonly lightSelector?: string;
  readonly systemDarkSelector?: string;
  readonly darkSelector?: string;
  readonly zeroSpecificity?: boolean;
  readonly surfaceToken?: "card" | "raise";
  readonly resolveKitTokens?: boolean;
  readonly includeLayerOrder?: boolean;
}

const DEFAULT_THEME_SELECTORS = {
  light: ':root, :root[data-theme="light"], [data-theme="light"]',
  systemDark: ':root:not([data-theme="light"])',
  dark: ':root[data-theme="dark"], [data-theme="dark"]',
} as const;

const ZERO_SPEC_THEME_SELECTORS = {
  light:
    ':where(:root), :where(:root[data-theme="light"]), :where([data-theme="light"])',
  systemDark: ':where(:root:not([data-theme="light"]))',
  dark: ':where(:root[data-theme="dark"]), :where([data-theme="dark"])',
} as const;

function formatFullTokenDecls(options: {
  readonly tokens: ThemeTokens;
  readonly mode: "light" | "dark";
  readonly surfaceToken: "card" | "raise";
  readonly resolveKitTokens: boolean;
  readonly indent?: string;
}): string {
  const { tokens, mode, surfaceToken, resolveKitTokens } = options;
  const indent = options.indent ?? "  ";
  const isDark = mode === "dark";
  return [
    ...THEME_TOKEN_KEYS.map((key) => `${indent}--${key}: ${tokens[key]};`),
    formatDesignScaleCssDecls(indent),
    `${indent}--sans: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui, sans-serif;`,
    `${indent}--mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;`,
    `${indent}--ease: cubic-bezier(0.22, 1, 0.36, 1);`,
    `${indent}--wash: color-mix(in srgb, var(--fg) 5%, transparent);`,
    `${indent}--wash-2: color-mix(in srgb, var(--fg) 9%, transparent);`,
    `${indent}--accent-soft: color-mix(in srgb, var(--accent) 12%, transparent);`,
    `${indent}--note-fg: ${isDark ? "var(--note)" : "color-mix(in srgb, var(--note) 70%, var(--fg))"};`,
    `${indent}--warn-fg: ${isDark ? "var(--warn)" : "color-mix(in srgb, var(--warn) 62%, #3d2200)"};`,
    `${indent}--shadow-pop: ${isDark ? "0 16px 38px rgba(0, 0, 0, 0.45)" : "0 12px 32px rgba(20, 22, 34, 0.14)"}, 0 0 0 1px var(--line);`,
    `${indent}--shadow-ink: ${isDark ? "0 8px 24px rgba(0, 0, 0, 0.45)" : "0 6px 20px rgba(20, 22, 34, 0.14)"}, 0 0 0 1px var(--line);`,
    formatKitAndShadcnAliasDecls(indent, {
      surfaceToken,
      tokens: resolveKitTokens ? tokens : undefined,
    }),
    `${indent}color-scheme: ${mode};`,
  ].join("\n");
}

function resolveFullThemeSelectors(options?: FormatFullThemeCssOptions): {
  readonly light: string;
  readonly systemDark: string;
  readonly dark: string;
} {
  const base = options?.zeroSpecificity
    ? ZERO_SPEC_THEME_SELECTORS
    : DEFAULT_THEME_SELECTORS;
  return {
    light: options?.lightSelector ?? base.light,
    systemDark: options?.systemDarkSelector ?? base.systemDark,
    dark: options?.darkSelector ?? base.dark,
  };
}

export function formatFullThemeCss(
  input?: Partial<ThemeConfig>,
  options?: FormatFullThemeCssOptions,
): string {
  const palettes = resolveThemePalettes(input);
  const selectors = resolveFullThemeSelectors(options);
  const surfaceToken = options?.surfaceToken ?? "raise";
  const resolveKitTokens = options?.resolveKitTokens ?? false;
  const lightDecls = formatFullTokenDecls({
    tokens: palettes.light,
    mode: "light",
    surfaceToken,
    resolveKitTokens,
  });
  const darkDecls = formatFullTokenDecls({
    tokens: palettes.dark,
    mode: "dark",
    surfaceToken,
    resolveKitTokens,
  });
  const blocks = [`${selectors.light} {\n${lightDecls}\n}`];
  if (palettes.mode === "system") {
    const sysDecls = formatFullTokenDecls({
      tokens: palettes.dark,
      mode: "dark",
      surfaceToken,
      resolveKitTokens,
      indent: "    ",
    });
    blocks.push(
      `@media (prefers-color-scheme: dark) {\n  ${selectors.systemDark} {\n${sysDecls}\n  }\n}`,
    );
  }
  blocks.push(`${selectors.dark} {\n${darkDecls}\n}`);
  const prefix = options?.includeLayerOrder
    ? "@layer theme, base, components, utilities;\n"
    : "";
  return `${prefix}${blocks.join("\n")}`;
}
