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
      "fg-2": "#6c6f85",
      "fg-3": "#7c7f93",
      accent: "#1e66f5",
      "on-accent": "#ffffff",
      note: "#df8e1d",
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
      "fg-3": "#7f849c",
      accent: "#89b4fa",
      "on-accent": "#1e1e2e",
      note: "#f9e2af",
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
      note: "#d97706",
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
      "fg-3": "#78716c",
      accent: "#38bdf8",
      "on-accent": "#171513",
      note: "#fbbf24",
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
      note: "#d97706",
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
      "fg-3": "#71717a",
      accent: "#60a5fa",
      "on-accent": "#09090b",
      note: "#fbbf24",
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
      fg: "#3760bf",
      "fg-2": "#6172b0",
      "fg-3": "#848cb5",
      accent: "#2e7de9",
      "on-accent": "#ffffff",
      note: "#8c6c3e",
      ok: "#587539",
      red: "#f52a65",
      ink: "#f5f5f7",
    },
    dark: {
      page: "#1a1b26",
      card: "#1f2335",
      raise: "#24283b",
      fg: "#c0caf5",
      "fg-2": "#a9b1d6",
      "fg-3": "#737aa2",
      accent: "#7aa2f7",
      "on-accent": "#1a1b26",
      note: "#e0af68",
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
      "fg-2": "#797593",
      "fg-3": "#9893a5",
      accent: "#286983",
      "on-accent": "#ffffff",
      note: "#ea9d34",
      ok: "#56949f",
      red: "#b4637a",
      ink: "#fffaf3",
    },
    dark: {
      page: "#191724",
      card: "#1f1d2e",
      raise: "#26233a",
      fg: "#e0def4",
      "fg-2": "#908caa",
      "fg-3": "#6e6a86",
      accent: "#9ccfd8",
      "on-accent": "#191724",
      note: "#f6c177",
      ok: "#31748f",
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

export function escapeInlineStyleCss(css: string): string {
  return css.replace(/<\/(style)/gi, "<\\/$1");
}

export function formatInlineStyleTag(css: string): string {
  return `<style>${escapeInlineStyleCss(css)}</style>`;
}
