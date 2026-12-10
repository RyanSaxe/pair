/**
 * User theme presets, config.json token overrides, and optional theme.css
 * loader for the pair-mcp Shadow DOM overlay, @/ui kit, reply frames, and
 * GET / index. Never injects styles into raw HTML or attach_url host pages.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export interface UserThemeConfig {
  preset?: string;
  light?: Record<string, string>;
  dark?: Record<string, string>;
  cssFile?: string;
}

export interface HighlightColorTokens {
  lightAccent?: string;
  darkAccent?: string;
  lightNote?: string;
  darkNote?: string;
}

export interface ResolvedUserTheme {
  overlayCss?: string;
  kitCss?: string;
  highlightColors?: HighlightColorTokens;
}

interface ThemePalette {
  light: Record<string, string>;
  dark: Record<string, string>;
}

const THEME_PRESETS: Readonly<Record<string, ThemePalette>> = {
  neutral: {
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
  warm: {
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
  "tokyo-night": {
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

const SAFE_CSS_KEY_RE = /^[a-z0-9-]+$/i;
const SAFE_CSS_VALUE_RE = /^[^;{}<>\\]+$/;

const KIT_VAR_MAP: Readonly<Record<string, string>> = {
  page: "--pk-bg",
  card: "--pk-surface",
  fg: "--pk-fg",
  "fg-2": "--pk-muted",
  accent: "--pk-accent",
  "on-accent": "--pk-accent-fg",
  note: "--pk-warn",
  ok: "--pk-ok",
  red: "--pk-danger",
};

function sanitizeTokenMap(
  raw: Record<string, string> | undefined,
): Record<string, string> {
  if (!raw) return {};
  const out: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(raw)) {
    const key = rawKey.replace(/^--/, "").trim();
    const val = rawVal.trim();
    if (!SAFE_CSS_KEY_RE.test(key) || !SAFE_CSS_VALUE_RE.test(val)) continue;
    out[key] = val;
  }
  return out;
}

function formatOverlayDeclarations(tokens: Record<string, string>): string {
  return Object.entries(tokens)
    .map(([k, v]) => `  --${k}: ${v};`)
    .join("\n");
}

function formatKitDeclarations(tokens: Record<string, string>): string {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(tokens)) {
    const mapped = KIT_VAR_MAP[k];
    if (mapped) lines.push(`  ${mapped}: ${v};`);
    if (k.startsWith("pk-")) lines.push(`  --${k}: ${v};`);
  }
  return lines.join("\n");
}

function buildOverlayThemeCss(
  light: Record<string, string>,
  dark: Record<string, string>,
  rawCss: string | null,
): string | undefined {
  const parts: string[] = [];
  const lightDecls = formatOverlayDeclarations(light);
  if (lightDecls) {
    parts.push(`.ov-root[data-theme="light"] {\n${lightDecls}\n}`);
  }
  const darkDecls = formatOverlayDeclarations(dark);
  if (darkDecls) {
    parts.push(`.ov-root[data-theme="dark"] {\n${darkDecls}\n}`);
  }
  if (rawCss) parts.push(rawCss);
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}

function buildKitThemeCss(
  light: Record<string, string>,
  dark: Record<string, string>,
  rawCss: string | null,
): string | undefined {
  const parts: string[] = [];
  const lightDecls = formatKitDeclarations(light);
  if (lightDecls) {
    parts.push(
      `:root, :root[data-theme="light"], :root.light {\n${lightDecls}\n}`,
    );
  }
  const darkDecls = formatKitDeclarations(dark);
  if (darkDecls) {
    parts.push(
      `@media (prefers-color-scheme: dark) {\n  :root:not([data-theme="light"]):not(.light) {\n${darkDecls}\n  }\n}`,
    );
    parts.push(`:root[data-theme="dark"], :root.dark {\n${darkDecls}\n}`);
  }
  if (rawCss) parts.push(rawCss);
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}

function resolveHighlightTokens(
  light: Record<string, string>,
  dark: Record<string, string>,
): HighlightColorTokens | undefined {
  const out: HighlightColorTokens = {};
  if (light.accent) out.lightAccent = light.accent;
  if (dark.accent) out.darkAccent = dark.accent;
  if (light.note) out.lightNote = light.note;
  if (dark.note) out.darkNote = dark.note;
  return Object.keys(out).length > 0 ? out : undefined;
}

async function readOptionalCss(filePath: string): Promise<string | null> {
  try {
    const raw = (await readFile(filePath, "utf8")).trim();
    return raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

async function readCustomThemeCss(
  configDir: string,
  cssFile: string | undefined,
  resolvePath: (dir: string, spec: string) => string,
): Promise<string | null> {
  const defaultPath = resolve(configDir, "theme.css");
  const parts: string[] = [];
  const defaultCss = await readOptionalCss(defaultPath);
  if (defaultCss) parts.push(defaultCss);
  const trimmed = cssFile?.trim();
  if (trimmed) {
    const customPath = resolvePath(configDir, trimmed);
    if (customPath !== defaultPath) {
      const customCss = await readOptionalCss(customPath);
      if (customCss) parts.push(customCss);
    }
  }
  return parts.length > 0 ? parts.join("\n\n") : null;
}

export function formatInlineStyleTag(
  css: string | undefined,
  id?: string,
): string {
  if (!css) return "";
  const idAttr = id ? ` id="${id}"` : "";
  const safeCss = css.replaceAll(/<\/style/gi, "<\\/style");
  return `\n  <style${idAttr}>${safeCss}</style>`;
}

export async function resolveUserTheme(
  configDir: string,
  theme: UserThemeConfig | undefined,
  resolvePath: (dir: string, spec: string) => string,
): Promise<ResolvedUserTheme> {
  const presetKey = theme?.preset?.trim().toLowerCase();
  const preset = presetKey ? THEME_PRESETS[presetKey] : undefined;
  const light = { ...preset?.light, ...sanitizeTokenMap(theme?.light) };
  const dark = { ...preset?.dark, ...sanitizeTokenMap(theme?.dark) };
  const rawCss = await readCustomThemeCss(
    configDir,
    theme?.cssFile,
    resolvePath,
  );
  return {
    overlayCss: buildOverlayThemeCss(light, dark, rawCss),
    kitCss: buildKitThemeCss(light, dark, rawCss),
    highlightColors: resolveHighlightTokens(light, dark),
  };
}
