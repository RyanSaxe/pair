import { z } from "zod";
export { escapeInlineStyleCss, formatInlineStyleTag } from "./user-theme.ts";

export const THEME_TOKEN_KEYS = [
  "page",
  "card",
  "raise",
  "fg",
  "fg-2",
  "fg-3",
  "accent",
  "on-accent",
  "note",
  "warn",
  "ok",
  "red",
  "ink",
] as const;

export type ThemeTokenKey = (typeof THEME_TOKEN_KEYS)[number];
export type ThemeTokens = Readonly<Record<ThemeTokenKey, string>>;

export const THEME_PRESET_IDS = [
  "catppuccin",
  "warm",
  "neutral",
  "tokyo-night",
  "rose-pine",
] as const;

export type ThemePresetId = (typeof THEME_PRESET_IDS)[number];

export const ThemePresetIdSchema = z.enum(THEME_PRESET_IDS);
export const ThemeModeSchema = z.enum(["system", "light", "dark"]);
export type ThemeMode = z.infer<typeof ThemeModeSchema>;

export interface ThemePreset {
  readonly id: ThemePresetId;
  readonly label: string;
  readonly light: ThemeTokens;
  readonly dark: ThemeTokens;
}

// Space-separated palette order matches THEME_TOKEN_KEYS:
// page card raise fg fg-2 fg-3 accent on-accent note warn ok red ink
function parseTokens(palette: string): ThemeTokens {
  const v = palette.split(" ");
  const at = (i: number): string => v[i] ?? "";
  return {
    page: at(0),
    card: at(1),
    raise: at(2),
    fg: at(3),
    "fg-2": at(4),
    "fg-3": at(5),
    accent: at(6),
    "on-accent": at(7),
    note: at(8),
    warn: at(9),
    ok: at(10),
    red: at(11),
    ink: at(12),
  };
}

function makePreset(
  id: ThemePresetId,
  label: string,
  palettes: readonly [light: string, dark: string],
): ThemePreset {
  return {
    id,
    label,
    light: parseTokens(palettes[0]),
    dark: parseTokens(palettes[1]),
  };
}

export const THEME_PRESETS: Readonly<Record<ThemePresetId, ThemePreset>> = {
  catppuccin: makePreset("catppuccin", "Catppuccin", [
    "#eff1f5 #f8f9fb #fdfdfe #4c4f69 #5c5f77 #6c6f85 #1e66f5 #ffffff #8839ef #df8e1d #40a02b #d20f39 #fdfdfe",
    "#1a1a27 #1e1e2e #262637 #cdd6f4 #a6adc8 #8f95ad #89b4fa #1e1e2e #cba6f7 #f9e2af #a6e3a1 #f38ba8 #2b2c3d",
  ]),
  warm: makePreset("warm", "Warm", [
    "#f8f6f2 #fdfcf9 #ffffff #292524 #57534e #78716c #036ea8 #ffffff #7c3aed #b45309 #15803d #b91c1c #ffffff",
    "#171513 #1e1b18 #27231f #f5f5f4 #a8a29e #968f89 #38bdf8 #171513 #c4b5fd #fbbf24 #4ade80 #f87171 #292524",
  ]),
  neutral: makePreset("neutral", "Neutral", [
    "#f6f6f7 #ffffff #ffffff #18181b #52525b #71717a #2563eb #ffffff #7c3aed #d97706 #16a34a #dc2626 #ffffff",
    "#09090b #141417 #1c1c21 #f4f4f5 #a1a1aa #8a8a96 #60a5fa #09090b #a78bfa #fbbf24 #4ade80 #f87171 #1f1f25",
  ]),
  "tokyo-night": makePreset("tokyo-night", "Tokyo Night", [
    "#e1e2e7 #e9e9ed #f5f5f7 #24283b #414868 #565f89 #1c5cc4 #ffffff #7847bd #8c6c3e #587539 #c2184b #f5f5f7",
    "#1a1b26 #1f2335 #24283b #c0caf5 #a9b1d6 #8b94bf #7aa2f7 #1a1b26 #bb9af7 #e0af68 #9ece6a #f7768e #292e42",
  ]),
  "rose-pine": makePreset("rose-pine", "Rose Pine", [
    "#faf4ed #fffaf3 #ffffff #575279 #656180 #75708a #286983 #ffffff #907aa9 #ea9d34 #56949f #a54e68 #fffaf3",
    "#191724 #1f1d2e #26233a #e0def4 #9d99b8 #948fae #9ccfd8 #191724 #c4a7e7 #f6c177 #4e9eb9 #eb6f92 #26233a",
  ]),
};

const SAFE_CSS_VALUE_RE = /^[^;{}<>\\]+$/;
const SAFE_CSS_FILE_RE = /^[a-zA-Z0-9._/-]+$/;

function isSafeRelativeCssFile(value: string): boolean {
  return (
    SAFE_CSS_FILE_RE.test(value) &&
    !value.startsWith("/") &&
    !value.includes("\\") &&
    !value.split("/").some((segment) => segment === "..")
  );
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
  const decl = ([k, v]: [string, string]): string => `${indent}--${k}: ${v};`;
  return [
    ...Object.entries(DESIGN_RADIUS_TOKENS).map(decl),
    `${indent}--focus-ring: ${DESIGN_FOCUS_RING};`,
    ...Object.entries(DESIGN_HAIRLINE_TOKENS).map(decl),
  ].join("\n");
}

const KIT_TOKEN_ALIASES: ReadonlyArray<
  readonly [string, ThemeTokenKey | "surface"]
> = [
  ["pk-bg", "page"],
  ["pk-surface", "surface"],
  ["pk-fg", "fg"],
  ["pk-muted", "fg-2"],
  ["pk-accent", "accent"],
  ["pk-accent-fg", "on-accent"],
  ["pk-ok", "ok"],
  ["pk-danger", "red"],
  ["background", "page"],
  ["foreground", "fg"],
  ["card-foreground", "fg"],
  ["popover", "raise"],
  ["popover-foreground", "fg"],
  ["primary", "accent"],
  ["primary-foreground", "on-accent"],
  ["secondary-foreground", "fg"],
  ["muted-foreground", "fg-2"],
  ["ring", "accent"],
  ["destructive", "red"],
  ["destructive-foreground", "on-accent"],
];

const KIT_RAW_ALIASES: ReadonlyArray<readonly [string, string]> = [
  ["pk-surface-2", "var(--wash)"],
  ["pk-border", "var(--line)"],
  ["pk-border-strong", "var(--line-2)"],
  ["pk-accent-soft", "var(--accent-soft)"],
  ["pk-warn", "var(--warn, light-dark(#df8e1d, #f9e2af))"],
  ["pk-radius", "var(--radius-lg)"],
  ["pk-radius-sm", "var(--radius-md)"],
  ["secondary", "var(--wash)"],
  ["muted", "var(--wash)"],
  ["border", "var(--line)"],
  ["input", "var(--line-2)"],
  ["radius", "var(--radius-md)"],
];

export function formatKitAndShadcnAliasDecls(
  indent = "  ",
  options?: {
    readonly surfaceToken?: "card" | "raise";
    readonly tokens?: ThemeTokens;
  },
): string {
  const surface = options?.surfaceToken ?? "raise";
  const tokens = options?.tokens;
  return [
    ...KIT_TOKEN_ALIASES.map(([cssVar, ref]) => {
      const key: ThemeTokenKey = ref === "surface" ? surface : ref;
      return `${indent}--${cssVar}: ${tokens ? tokens[key] : `var(--${key})`};`;
    }),
    ...KIT_RAW_ALIASES.map(([cssVar, raw]) => `${indent}--${cssVar}: ${raw};`),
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

const THEME_SELECTORS = {
  default: {
    light: ':root, :root[data-theme="light"], [data-theme="light"]',
    systemDark: ':root:not([data-theme="light"])',
    dark: ':root[data-theme="dark"], [data-theme="dark"]',
  },
  zero: {
    light:
      ':where(:root), :where(:root[data-theme="light"]), :where([data-theme="light"])',
    systemDark: ':where(:root:not([data-theme="light"]))',
    dark: ':where(:root[data-theme="dark"]), :where([data-theme="dark"])',
  },
} as const;

export function formatSemanticFgCssDecls(
  mode: "light" | "dark",
  indent = "  ",
): string {
  const isDark = mode === "dark";
  return [
    `${indent}--note-fg: ${isDark ? "var(--note)" : "color-mix(in srgb, var(--note) 70%, var(--fg))"};`,
    `${indent}--warn-fg: ${isDark ? "var(--warn)" : "color-mix(in srgb, var(--warn) 50%, #3d2200)"};`,
    `${indent}--ok-fg: ${isDark ? "var(--ok)" : "color-mix(in srgb, var(--ok) 62%, #0b2e13)"};`,
    `${indent}--accent-fg: ${isDark ? "var(--accent)" : "color-mix(in srgb, var(--accent) 78%, var(--fg))"};`,
  ].join("\n");
}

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
    formatSemanticFgCssDecls(mode, indent),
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
    ? THEME_SELECTORS.zero
    : THEME_SELECTORS.default;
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
  const decls = (mode: "light" | "dark", indent?: string): string =>
    formatFullTokenDecls({
      tokens: palettes[mode],
      mode,
      surfaceToken,
      resolveKitTokens,
      indent,
    });
  const blocks = [`${selectors.light} {\n${decls("light")}\n}`];
  if (palettes.mode === "system") {
    blocks.push(
      `@media (prefers-color-scheme: dark) {\n  ${selectors.systemDark} {\n${decls("dark", "    ")}\n  }\n}`,
    );
  }
  blocks.push(`${selectors.dark} {\n${decls("dark")}\n}`);
  const prefix = options?.includeLayerOrder
    ? "@layer theme, base, components, utilities;\n"
    : "";
  return `${prefix}${blocks.join("\n")}`;
}

export function formatOverlayThemeCss(input?: Partial<ThemeConfig>): string {
  const palettes = resolveThemePalettes(input);
  const scaleDecls = formatDesignScaleCssDecls("  ");
  const block = (mode: "light" | "dark"): string => {
    const tokens = palettes[mode];
    const decls = [
      ...THEME_TOKEN_KEYS.map((key) => `  --${key}: ${tokens[key]};`),
      scaleDecls,
      formatSemanticFgCssDecls(mode, "  "),
      `  --blue: ${tokens.accent};`,
      `  color-scheme: ${mode};`,
    ].join("\n");
    return `.ov-root[data-theme="${mode}"] {\n${decls}\n}`;
  };
  return `${block("light")}\n${block("dark")}`;
}
