import { z } from "zod";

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

export const THEME_PRESETS: Readonly<Record<ThemePresetId, ThemePreset>> = {
  catppuccin: {
    id: "catppuccin",
    label: "Catppuccin",
    light: {
      page: "#eff1f5",
      card: "#f8f9fb",
      raise: "#fdfdfe",
      fg: "#4c4f69",
      "fg-2": "#5c5f77",
      "fg-3": "#6c6f85",
      accent: "#1e66f5",
      "on-accent": "#ffffff",
      note: "#8839ef",
      warn: "#df8e1d",
      ok: "#40a02b",
      red: "#d20f39",
      ink: "#fdfdfe",
    },
    dark: {
      page: "#1a1a27",
      card: "#1e1e2e",
      raise: "#262637",
      fg: "#cdd6f4",
      "fg-2": "#a6adc8",
      "fg-3": "#868ba3",
      accent: "#89b4fa",
      "on-accent": "#1e1e2e",
      note: "#cba6f7",
      warn: "#f9e2af",
      ok: "#a6e3a1",
      red: "#f38ba8",
      ink: "#2b2c3d",
    },
  },
  warm: {
    id: "warm",
    label: "Warm",
    light: {
      page: "#f8f6f2",
      card: "#fdfcf9",
      raise: "#ffffff",
      fg: "#292524",
      "fg-2": "#57534e",
      "fg-3": "#78716c",
      accent: "#0284c7",
      "on-accent": "#ffffff",
      note: "#7c3aed",
      warn: "#b45309",
      ok: "#15803d",
      red: "#b91c1c",
      ink: "#ffffff",
    },
    dark: {
      page: "#171513",
      card: "#1e1b18",
      raise: "#27231f",
      fg: "#f5f5f4",
      "fg-2": "#a8a29e",
      "fg-3": "#918a84",
      accent: "#38bdf8",
      "on-accent": "#171513",
      note: "#c4b5fd",
      warn: "#fbbf24",
      ok: "#4ade80",
      red: "#f87171",
      ink: "#292524",
    },
  },
  neutral: {
    id: "neutral",
    label: "Neutral",
    light: {
      page: "#f6f6f7",
      card: "#ffffff",
      raise: "#ffffff",
      fg: "#18181b",
      "fg-2": "#52525b",
      "fg-3": "#71717a",
      accent: "#2563eb",
      "on-accent": "#ffffff",
      note: "#7c3aed",
      warn: "#d97706",
      ok: "#16a34a",
      red: "#dc2626",
      ink: "#ffffff",
    },
    dark: {
      page: "#09090b",
      card: "#141417",
      raise: "#1c1c21",
      fg: "#f4f4f5",
      "fg-2": "#a1a1aa",
      "fg-3": "#858590",
      accent: "#60a5fa",
      "on-accent": "#09090b",
      note: "#a78bfa",
      warn: "#fbbf24",
      ok: "#4ade80",
      red: "#f87171",
      ink: "#1f1f25",
    },
  },
  "tokyo-night": {
    id: "tokyo-night",
    label: "Tokyo Night",
    light: {
      page: "#e1e2e7",
      card: "#e9e9ed",
      raise: "#f5f5f7",
      fg: "#2c50a3",
      "fg-2": "#4c5b9b",
      "fg-3": "#5c6794",
      accent: "#1c5cc4",
      "on-accent": "#ffffff",
      note: "#7847bd",
      warn: "#8c6c3e",
      ok: "#587539",
      red: "#c2184b",
      ink: "#f5f5f7",
    },
    dark: {
      page: "#1a1b26",
      card: "#1f2335",
      raise: "#24283b",
      fg: "#c0caf5",
      "fg-2": "#a9b1d6",
      "fg-3": "#828ab5",
      accent: "#7aa2f7",
      "on-accent": "#1a1b26",
      note: "#bb9af7",
      warn: "#e0af68",
      ok: "#9ece6a",
      red: "#f7768e",
      ink: "#292e42",
    },
  },
  "rose-pine": {
    id: "rose-pine",
    label: "Rose Pine",
    light: {
      page: "#faf4ed",
      card: "#fffaf3",
      raise: "#ffffff",
      fg: "#575279",
      "fg-2": "#656180",
      "fg-3": "#75708a",
      accent: "#286983",
      "on-accent": "#ffffff",
      note: "#907aa9",
      warn: "#ea9d34",
      ok: "#56949f",
      red: "#b4637a",
      ink: "#fffaf3",
    },
    dark: {
      page: "#191724",
      card: "#1f1d2e",
      raise: "#26233a",
      fg: "#e0def4",
      "fg-2": "#9d99b8",
      "fg-3": "#8782a0",
      accent: "#9ccfd8",
      "on-accent": "#191724",
      note: "#c4a7e7",
      warn: "#f6c177",
      ok: "#4e9eb9",
      red: "#eb6f92",
      ink: "#26233a",
    },
  },
};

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

function tokenDecls(tokens: ThemeTokens, prefix: string): string {
  return THEME_TOKEN_KEYS.map(
    (key) => `  --${prefix}${key}: ${tokens[key]};`,
  ).join("\n");
}

export function formatThemeCss(
  input?: Partial<ThemeConfig>,
  options?: { lightSelector?: string; darkSelector?: string; prefix?: string },
): string {
  const palettes = resolveThemePalettes(input);
  const prefix = options?.prefix ?? "";
  const lightSel = options?.lightSelector ?? ':root, [data-theme="light"]';
  const darkSel = options?.darkSelector ?? '[data-theme="dark"]';
  return [
    `${lightSel} {\n${tokenDecls(palettes.light, prefix)}\n  color-scheme: light;\n}`,
    `${darkSel} {\n${tokenDecls(palettes.dark, prefix)}\n  color-scheme: dark;\n}`,
  ].join("\n");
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

export function escapeInlineStyleCss(css: string): string {
  return css.replace(/<\/(style)/gi, "<\\/$1");
}

export function formatInlineStyleTag(css: string): string {
  return `<style>${escapeInlineStyleCss(css)}</style>`;
}
