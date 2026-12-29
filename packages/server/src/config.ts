import os from "node:os";
import path from "node:path";
import {
  OverlayPreferencesPatchSchema,
  OverlayPreferencesSchema,
  ThemeConfigSchema,
} from "@ryansaxe/pair-protocol";
import type {
  OverlayPreferences,
  OverlayPreferencesPatch,
  ThemeConfig,
} from "@ryansaxe/pair-protocol";
import {
  resolveConfigDir as resolveWakeConfigDir,
  resolveStateDir as resolveWakeStateDir,
} from "@ryansaxe/pair-wake";
import { z } from "zod";
import {
  JsonFileCache,
  readJsonIfExists,
  readTextIfExists,
  writeJsonAtomic,
} from "./fs-utils.ts";

export type CdnMode = "esm.sh" | "off";
const DEFAULT_HUB_PORT = 4747;
const DEFAULT_HUB_HOST = "127.0.0.1";

const UserConfigSchema = z.object({
  codeTheme: z
    .object({
      light: z.string().optional(),
      dark: z.string().optional(),
      diff: z.record(z.string()).optional(),
    })
    .optional(),
  cdn: z.enum(["esm.sh", "off"]).optional(),
  componentsDir: z.string().optional(),
});

const WakeProviderCommandSchema = z.array(z.string().min(1)).min(1);
const WakeConfigSchema = z.object({
  provider: WakeProviderCommandSchema.optional(),
});
type WakeConfig = z.infer<typeof WakeConfigSchema>;

const ServerConfigSchema = UserConfigSchema.extend({
  theme: ThemeConfigSchema.default({}),
  host: z.string().min(1).optional(),
  wake: WakeConfigSchema.optional(),
  overlay: OverlayPreferencesSchema.optional(),
}).passthrough();
export type ServerConfig = z.infer<typeof ServerConfigSchema>;

const ThemePatchSchema = z.object({
  preset: ThemeConfigSchema.shape.preset.optional(),
  mode: ThemeConfigSchema.shape.mode.optional(),
  light: ThemeConfigSchema.shape.light,
  dark: ThemeConfigSchema.shape.dark,
  cssFile: ThemeConfigSchema.shape.cssFile,
});

const WakePatchSchema = z.object({
  provider: WakeProviderCommandSchema.nullable().optional(),
});

export const ServerConfigPatchSchema = z.object({
  theme: ThemePatchSchema.optional(),
  host: z.string().min(1).nullable().optional(),
  wake: WakePatchSchema.nullable().optional(),
  overlay: OverlayPreferencesPatchSchema.nullable().optional(),
});
type ServerConfigPatch = z.infer<typeof ServerConfigPatchSchema>;

const McpSettingsSchema = z
  .object({ plugins: z.array(z.string().min(1)).default([]) })
  .passthrough();
type McpSettings = z.infer<typeof McpSettingsSchema>;

interface McpSettingsPathOptions {
  readonly configDir?: string;
  readonly env?: NodeJS.ProcessEnv;
}

interface ResolvedHubHost {
  readonly bindHost: string;
  readonly publicHost?: string;
}

export function resolveStateDir(env: NodeJS.ProcessEnv = process.env): string {
  return resolveWakeStateDir({ env });
}

export function resolveConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return resolveWakeConfigDir({ env });
}

export function resolveConfigFilePath(configDir: string, spec: string): string {
  return spec.startsWith("~/")
    ? path.resolve(os.homedir(), spec.slice(2))
    : path.resolve(configDir, spec);
}

export function resolveHubPort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.PAIR_HUB_PORT?.trim();
  if (!raw) return DEFAULT_HUB_PORT;
  const parsed = Number(raw);
  if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535) return parsed;
  throw new Error(`Invalid PAIR_HUB_PORT: "${raw}".`);
}

export function resolveHubHost(
  env: NodeJS.ProcessEnv = process.env,
): ResolvedHubHost {
  const bindHost = env.PAIR_HUB_HOST?.trim() || DEFAULT_HUB_HOST;
  const publicHost = env.PAIR_HOST?.trim() || undefined;
  return publicHost ? { bindHost, publicHost } : { bindHost };
}

export function resolveMcpSettingsPath(
  options: McpSettingsPathOptions = {},
): string {
  if (options.configDir?.trim()) {
    return path.join(path.resolve(options.configDir.trim()), "settings.json");
  }
  const env = options.env ?? process.env;
  const explicit = env.PAIR_CONFIG_DIR?.trim();
  if (explicit) return path.join(path.resolve(explicit), "settings.json");
  const xdgConfig = env.XDG_CONFIG_HOME?.trim();
  if (xdgConfig) {
    return path.join(path.resolve(xdgConfig), "pair-mcp", "settings.json");
  }
  return path.join(os.homedir(), ".config", "pair-mcp", "settings.json");
}

export function loadMcpSettings(
  options: McpSettingsPathOptions = {},
): McpSettings {
  const filePath = resolveMcpSettingsPath(options);
  let raw: unknown;
  try {
    raw = readJsonIfExists(filePath);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse settings file "${filePath}": ${reason}`, {
      cause: error,
    });
  }
  if (raw === null) return McpSettingsSchema.parse({});
  const parsed = McpSettingsSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const issue = first
      ? `${first.path.join(".") || "root"}: ${first.message}`
      : "schema validation failed";
    throw new Error(`Invalid settings file "${filePath}": ${issue}`, {
      cause: parsed.error,
    });
  }
  return parsed.data;
}

export function saveMcpSettings(
  settings: McpSettings,
  options: McpSettingsPathOptions = {},
): McpSettings {
  const parsed = McpSettingsSchema.parse(settings);
  writeJsonAtomic(resolveMcpSettingsPath(options), parsed);
  return parsed;
}

export function addPluginToSettings(
  specifier: string,
  options: McpSettingsPathOptions = {},
): { readonly settings: McpSettings; readonly added: boolean } {
  const trimmed = specifier.trim();
  if (!trimmed) throw new Error("Plugin specifier must not be empty.");
  const current = loadMcpSettings(options);
  if (current.plugins.includes(trimmed)) {
    return { settings: current, added: false };
  }
  return {
    settings: saveMcpSettings(
      { ...current, plugins: [...current.plugins, trimmed] },
      options,
    ),
    added: true,
  };
}

export function removePluginFromSettings(
  specifier: string,
  options: McpSettingsPathOptions = {},
): { readonly settings: McpSettings; readonly removed: boolean } {
  const trimmed = specifier.trim();
  if (!trimmed) throw new Error("Plugin specifier must not be empty.");
  const current = loadMcpSettings(options);
  const nextPlugins = current.plugins.filter((entry) => entry !== trimmed);
  if (nextPlugins.length === current.plugins.length) {
    return { settings: current, removed: false };
  }
  return {
    settings: saveMcpSettings({ ...current, plugins: nextPlugins }, options),
    removed: true,
  };
}

/** Single JsonFileCache-backed config.json reader for the entire server package. */
const configCache = new JsonFileCache<ServerConfig>((raw) =>
  ServerConfigSchema.parse(raw),
);

function configFilePath(configDir?: string): string {
  return path.join(
    path.resolve(configDir ?? resolveConfigDir()),
    "config.json",
  );
}

export function loadConfig(configDir?: string): ServerConfig {
  return (
    configCache.read(configFilePath(configDir)) ?? ServerConfigSchema.parse({})
  );
}

interface ConfigSnapshot {
  readonly config: ServerConfig;
  readonly componentsDir: string;
}

export function getConfigSnapshot(configDir: string): Promise<ConfigSnapshot> {
  const key = path.resolve(configDir);
  const filePath = path.join(key, "config.json");
  let config: ServerConfig;
  try {
    config = configCache.read(filePath) ?? ServerConfigSchema.parse({});
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    console.error(
      `[pair-mcp] Failed to load config file ${filePath}: ${reason}`,
    );
    config = ServerConfigSchema.parse({});
  }
  const custom = config.componentsDir?.trim();
  return Promise.resolve({
    config,
    componentsDir: custom
      ? resolveConfigFilePath(key, custom)
      : path.resolve(key, "components"),
  });
}

function readOptionalCss(filePath: string): string | null {
  try {
    return readTextIfExists(filePath)?.trim() || null;
  } catch {
    return null;
  }
}

/** Reads optional user `<configDir>/theme.css` plus a safe relative `theme.cssFile`. */
export function loadUserThemeCss(
  configDir: string | undefined,
  theme: Partial<ThemeConfig> | undefined,
): string {
  if (!configDir) return "";
  const root = path.resolve(configDir);
  const files = new Set([path.join(root, "theme.css")]);
  const custom = theme?.cssFile?.trim();
  if (custom && !path.isAbsolute(custom)) {
    const resolved = path.resolve(root, custom);
    if (resolved.startsWith(`${root}${path.sep}`)) files.add(resolved);
  }
  return [...files]
    .map(readOptionalCss)
    .filter((css): css is string => css !== null)
    .join("\n\n");
}

function mergeDesktopSlots(
  current: OverlayPreferences["desktop"],
  patch: OverlayPreferencesPatch["desktop"],
): OverlayPreferences["desktop"] {
  if (!patch) return current;
  const merged: NonNullable<OverlayPreferences["desktop"]> = { ...current };
  if (patch.statusSlot) merged.statusSlot = patch.statusSlot;
  if (patch.statusVisibility) merged.statusVisibility = patch.statusVisibility;
  if (typeof patch.attachToFrame === "boolean") {
    merged.attachToFrame = patch.attachToFrame;
  }
  if (patch.dockSlot === null) delete merged.dockSlot;
  else if (patch.dockSlot) merged.dockSlot = patch.dockSlot;
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function mergeOverlayPreferences(
  current: OverlayPreferences | undefined,
  patch: OverlayPreferencesPatch | null | undefined,
): OverlayPreferences | undefined {
  if (patch === undefined) return current;
  if (patch === null) return undefined;
  const base = current ?? {};
  const parsed = OverlayPreferencesSchema.parse({
    ...base,
    ...patch,
    desktop: mergeDesktopSlots(base.desktop, patch.desktop),
    compact:
      base.compact || patch.compact
        ? { ...base.compact, ...patch.compact }
        : undefined,
  });
  return Object.values(parsed).some((v) => v !== undefined)
    ? parsed
    : undefined;
}

function mergeWakeConfig(
  current: WakeConfig | undefined,
  patch: z.infer<typeof WakePatchSchema> | null | undefined,
): WakeConfig | undefined {
  if (patch === undefined) return current;
  if (patch === null) return undefined;
  const nextProvider =
    patch.provider === null ? undefined : (patch.provider ?? current?.provider);
  return nextProvider ? { provider: nextProvider } : undefined;
}

function mergeThemeConfig(
  current: ThemeConfig,
  patch: z.infer<typeof ThemePatchSchema> | undefined,
): ThemeConfig {
  if (!patch) return current;
  return ThemeConfigSchema.parse({
    preset: patch.preset ?? current.preset,
    mode: patch.mode ?? current.mode,
    light: patch.light ?? current.light,
    dark: patch.dark ?? current.dark,
    cssFile: patch.cssFile ?? current.cssFile,
  });
}

export function saveConfig(
  patch: ServerConfigPatch,
  configDir?: string,
): ServerConfig {
  const parsedPatch = ServerConfigPatchSchema.parse(patch);
  const current = loadConfig(configDir);
  const nextHost =
    parsedPatch.host === null ? undefined : (parsedPatch.host ?? current.host);
  const nextWake = mergeWakeConfig(current.wake, parsedPatch.wake);
  const nextOverlay = mergeOverlayPreferences(
    current.overlay,
    parsedPatch.overlay,
  );
  const { host: _h, wake: _w, overlay: _o, ...preserved } = current;
  const nextConfig = ServerConfigSchema.parse({
    ...preserved,
    theme: mergeThemeConfig(current.theme, parsedPatch.theme),
    ...(nextHost ? { host: nextHost } : {}),
    ...(nextWake ? { wake: nextWake } : {}),
    ...(nextOverlay ? { overlay: nextOverlay } : {}),
  });
  return configCache.write(configFilePath(configDir), nextConfig);
}
