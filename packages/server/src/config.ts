import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ThemeConfigSchema } from "@ryansaxe/pair-protocol";
import type { ThemeConfig } from "@ryansaxe/pair-protocol";
import {
  getErrorCode,
  resolveConfigDir as resolveWakeConfigDir,
  resolveStateDir as resolveWakeStateDir,
} from "@ryansaxe/pair-wake";
import { z } from "zod";
import { readJsonIfExists, writeJsonAtomic } from "./fs-utils.ts";

export type CdnMode = "esm.sh" | "off";

export const UserConfigSchema = z.object({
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
export type UserConfig = z.infer<typeof UserConfigSchema>;

export interface ConfigSnapshot {
  readonly config: UserConfig;
  readonly componentsDir: string;
}

interface CachedConfigEntry extends ConfigSnapshot {
  readonly exists: boolean;
  readonly mtimeMs: number;
  readonly size: number;
}

const configSnapshotCache = new Map<string, CachedConfigEntry>();

export function resolveConfigFilePath(configDir: string, spec: string): string {
  return spec.startsWith("~/")
    ? path.resolve(os.homedir(), spec.slice(2))
    : path.resolve(configDir, spec);
}

function resolveComponentsDirFromConfig(
  configDir: string,
  config: UserConfig,
): string {
  const custom = config.componentsDir?.trim();
  return custom
    ? resolveConfigFilePath(configDir, custom)
    : path.resolve(configDir, "components");
}

async function readUserConfigSafe(filePath: string): Promise<UserConfig> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (err: unknown) {
    if (getErrorCode(err) !== "ENOENT") {
      const reason = err instanceof Error ? err.message : String(err);
      console.error(
        `[pair-mcp] Failed to read config file ${filePath}: ${reason}`,
      );
    }
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    console.error(
      `[pair-mcp] Malformed JSON in config file ${filePath}: ${reason}`,
    );
    return {};
  }
  const result = UserConfigSchema.safeParse(parsed);
  if (!result.success) {
    console.error(
      `[pair-mcp] Invalid config in ${filePath}: ${result.error.message}`,
    );
    return {};
  }
  return result.data;
}

export async function getConfigSnapshot(
  configDir: string,
): Promise<ConfigSnapshot> {
  const key = path.resolve(configDir);
  const filePath = path.join(key, "config.json");
  const info = await stat(filePath).catch(() => null);
  const cached = configSnapshotCache.get(key);
  if (!info) {
    if (cached && !cached.exists) return cached;
    const entry: CachedConfigEntry = {
      exists: false,
      mtimeMs: 0,
      size: 0,
      config: {},
      componentsDir: path.resolve(key, "components"),
    };
    configSnapshotCache.set(key, entry);
    return entry;
  }
  if (
    cached?.exists &&
    cached.mtimeMs === info.mtimeMs &&
    cached.size === info.size
  ) {
    return cached;
  }
  const config = await readUserConfigSafe(filePath);
  const entry: CachedConfigEntry = {
    exists: true,
    mtimeMs: info.mtimeMs,
    size: info.size,
    config,
    componentsDir: resolveComponentsDirFromConfig(key, config),
  };
  configSnapshotCache.set(key, entry);
  return entry;
}

export const DEFAULT_HUB_PORT = 4747;
export const DEFAULT_HUB_HOST = "127.0.0.1";

export const WakeProviderCommandSchema = z.array(z.string().min(1)).min(1);

export const WakeConfigSchema = z.object({
  provider: WakeProviderCommandSchema.optional(),
});
export type WakeConfig = z.infer<typeof WakeConfigSchema>;

export const OverlayDockSlotSchema = z.enum([
  "tl",
  "tc",
  "tr",
  "lt",
  "lm",
  "lb",
  "rt",
  "rm",
  "rb",
  "bl",
  "bc",
  "br",
]);

export const OverlayStatusSlotSchema = z.enum([
  "tl",
  "tc",
  "tr",
  "bl",
  "bc",
  "br",
]);

export const OverlayCompactSlotSchema = z.enum(["tc", "bc"]);

export const OverlayActivityBarModeSchema = z.enum([
  "sweep",
  "pulse",
  "calm",
  "off",
]);

export const OverlayStatusVisibilitySchema = z.enum([
  "visible",
  "active",
  "tucked",
  "hidden",
]);

export const OverlayCommentModeSchema = z.enum(["note", "ask"]);

export const OverlayPreferencesSchema = z.object({
  desktop: z
    .object({
      dockSlot: OverlayDockSlotSchema.optional(),
      statusSlot: OverlayStatusSlotSchema.optional(),
      statusVisibility: OverlayStatusVisibilitySchema.optional(),
      attachToFrame: z.boolean().optional(),
    })
    .optional(),
  compact: z
    .object({
      dockSlot: OverlayCompactSlotSchema.optional(),
      statusSlot: OverlayCompactSlotSchema.optional(),
      statusVisibility: OverlayStatusVisibilitySchema.optional(),
    })
    .optional(),
  activityBar: OverlayActivityBarModeSchema.optional(),
  defaultCommentMode: OverlayCommentModeSchema.optional(),
  quickReactions: z.array(z.string().trim().min(1).max(16)).max(2).optional(),
  staleRunMinutes: z.number().int().min(0).max(120).optional(),
});

export type OverlayPreferencesConfig = z.infer<typeof OverlayPreferencesSchema>;

export const ServerConfigSchema = UserConfigSchema.extend({
  theme: ThemeConfigSchema.default({}),
  host: z.string().min(1).optional(),
  wake: WakeConfigSchema.optional(),
  overlay: OverlayPreferencesSchema.optional(),
}).passthrough();

export type ServerConfig = z.infer<typeof ServerConfigSchema>;

export const ThemePatchSchema = z.object({
  preset: ThemeConfigSchema.shape.preset.optional(),
  mode: ThemeConfigSchema.shape.mode.optional(),
  light: ThemeConfigSchema.shape.light,
  dark: ThemeConfigSchema.shape.dark,
  cssFile: ThemeConfigSchema.shape.cssFile,
});

export const WakePatchSchema = z.object({
  provider: WakeProviderCommandSchema.nullable().optional(),
});

const OverlayPreferencesPatchSchema = OverlayPreferencesSchema.extend({
  desktop: z
    .object({
      dockSlot: OverlayDockSlotSchema.nullable().optional(),
      statusSlot: OverlayStatusSlotSchema.optional(),
      statusVisibility: OverlayStatusVisibilitySchema.optional(),
      attachToFrame: z.boolean().optional(),
    })
    .optional(),
});

export const ServerConfigPatchSchema = z.object({
  theme: ThemePatchSchema.optional(),
  host: z.string().min(1).nullable().optional(),
  wake: WakePatchSchema.nullable().optional(),
  overlay: OverlayPreferencesPatchSchema.nullable().optional(),
});

export type ServerConfigPatch = z.infer<typeof ServerConfigPatchSchema>;

export function resolveStateDir(env: NodeJS.ProcessEnv = process.env): string {
  return resolveWakeStateDir({ env });
}

export function resolveConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return resolveWakeConfigDir({ env });
}

export function resolveHubPort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.PAIR_HUB_PORT?.trim();
  if (!raw) return DEFAULT_HUB_PORT;
  const parsed = Number(raw);
  if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535) {
    return parsed;
  }
  throw new Error(`Invalid PAIR_HUB_PORT: "${raw}".`);
}

export interface ResolvedHubHost {
  readonly bindHost: string;
  readonly publicHost?: string;
}

export function resolveHubHost(
  env: NodeJS.ProcessEnv = process.env,
): ResolvedHubHost {
  const rawBind = env.PAIR_HUB_HOST?.trim();
  const bindHost = rawBind || DEFAULT_HUB_HOST;
  const publicHost = env.PAIR_HOST?.trim() || undefined;
  return publicHost ? { bindHost, publicHost } : { bindHost };
}

function configFilePath(configDir?: string): string {
  const dir = configDir ?? resolveConfigDir();
  return path.join(dir, "config.json");
}

export function loadConfig(configDir?: string): ServerConfig {
  const raw = readJsonIfExists(configFilePath(configDir));
  if (raw === null) {
    return ServerConfigSchema.parse({});
  }
  return ServerConfigSchema.parse(raw);
}

function mergeTheme(
  current: ThemeConfig,
  patch: z.infer<typeof ThemePatchSchema>,
): ThemeConfig {
  return ThemeConfigSchema.parse({
    preset: patch.preset ?? current.preset,
    mode: patch.mode ?? current.mode,
    light: patch.light ?? current.light,
    dark: patch.dark ?? current.dark,
    cssFile: patch.cssFile ?? current.cssFile,
  });
}

function mergeWakeConfig(
  current: WakeConfig | undefined,
  patch: z.infer<typeof WakePatchSchema> | null | undefined,
): WakeConfig | undefined {
  if (patch === undefined) return current;
  if (patch === null) return undefined;
  let nextProvider = current?.provider;
  if (patch.provider === null) {
    nextProvider = undefined;
  } else if (patch.provider !== undefined) {
    nextProvider = patch.provider;
  }
  return nextProvider ? { provider: nextProvider } : undefined;
}

type OverlayDesktopPatch = NonNullable<
  z.infer<typeof OverlayPreferencesPatchSchema>["desktop"]
>;

function resolveMergedDesktopDockSlot(
  current: OverlayPreferencesConfig["desktop"],
  patch: OverlayDesktopPatch | undefined,
): z.infer<typeof OverlayDockSlotSchema> | undefined {
  if (patch?.dockSlot === null) return undefined;
  return patch?.dockSlot ?? current?.dockSlot;
}

function applyDesktopPatchFields(
  target: NonNullable<OverlayPreferencesConfig["desktop"]>,
  patch: OverlayDesktopPatch | undefined,
): void {
  if (!patch) return;
  if (patch.statusSlot) target.statusSlot = patch.statusSlot;
  if (patch.statusVisibility) target.statusVisibility = patch.statusVisibility;
  if (typeof patch.attachToFrame === "boolean") {
    target.attachToFrame = patch.attachToFrame;
  }
}

function mergeDesktopSlots(
  current: OverlayPreferencesConfig["desktop"],
  patch: OverlayDesktopPatch | undefined,
): OverlayPreferencesConfig["desktop"] {
  if (!current && !patch) return undefined;
  const merged: NonNullable<OverlayPreferencesConfig["desktop"]> = {
    ...current,
  };
  applyDesktopPatchFields(merged, patch);
  const dockSlot = resolveMergedDesktopDockSlot(current, patch);
  if (dockSlot) merged.dockSlot = dockSlot;
  else delete merged.dockSlot;
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function mergeCompactSlots(
  current: OverlayPreferencesConfig["compact"],
  patch: OverlayPreferencesConfig["compact"],
): OverlayPreferencesConfig["compact"] {
  if (!current && !patch) return undefined;
  return { ...current, ...patch };
}

function mergeOverlayPreferences(
  current: OverlayPreferencesConfig | undefined,
  patch: z.infer<typeof OverlayPreferencesPatchSchema> | null | undefined,
): OverlayPreferencesConfig | undefined {
  if (patch === undefined) return current;
  if (patch === null) return undefined;
  const base = current ?? {};
  const parsed = OverlayPreferencesSchema.parse({
    ...base,
    ...patch,
    desktop: mergeDesktopSlots(base.desktop, patch.desktop),
    compact: mergeCompactSlots(base.compact, patch.compact),
  });
  return Object.values(parsed).some((v) => v !== undefined)
    ? parsed
    : undefined;
}

export function saveConfig(
  patch: ServerConfigPatch,
  configDir?: string,
): ServerConfig {
  const parsedPatch = ServerConfigPatchSchema.parse(patch);
  const current = loadConfig(configDir);
  const nextTheme = parsedPatch.theme
    ? mergeTheme(current.theme, parsedPatch.theme)
    : current.theme;
  let nextHost = current.host;
  if (parsedPatch.host === null) {
    nextHost = undefined;
  } else if (parsedPatch.host !== undefined) {
    nextHost = parsedPatch.host;
  }
  const nextWake = mergeWakeConfig(current.wake, parsedPatch.wake);
  const nextOverlay = mergeOverlayPreferences(
    current.overlay,
    parsedPatch.overlay,
  );
  const {
    host: _prevHost,
    wake: _prevWake,
    overlay: _prevOverlay,
    ...preserved
  } = current;
  const nextConfig = ServerConfigSchema.parse({
    ...preserved,
    theme: nextTheme,
    ...(nextHost ? { host: nextHost } : {}),
    ...(nextWake ? { wake: nextWake } : {}),
    ...(nextOverlay ? { overlay: nextOverlay } : {}),
  });
  writeJsonAtomic(configFilePath(configDir), nextConfig);
  return nextConfig;
}

export const McpSettingsSchema = z
  .object({
    plugins: z.array(z.string().min(1)).default([]),
  })
  .passthrough();
export type McpSettings = z.infer<typeof McpSettingsSchema>;

export interface McpSettingsPathOptions {
  readonly configDir?: string;
  readonly env?: NodeJS.ProcessEnv;
}

export function resolveMcpSettingsPath(
  options: McpSettingsPathOptions = {},
): string {
  if (options.configDir?.trim()) {
    return path.join(path.resolve(options.configDir.trim()), "settings.json");
  }
  const env = options.env ?? process.env;
  const explicit = env.PAIR_CONFIG_DIR?.trim();
  if (explicit) {
    return path.join(path.resolve(explicit), "settings.json");
  }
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
  if (raw === null) {
    return McpSettingsSchema.parse({});
  }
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
  if (trimmed.length === 0) {
    throw new Error("Plugin specifier must not be empty.");
  }
  const current = loadMcpSettings(options);
  if (current.plugins.includes(trimmed)) {
    return { settings: current, added: false };
  }
  const next = saveMcpSettings(
    { ...current, plugins: [...current.plugins, trimmed] },
    options,
  );
  return { settings: next, added: true };
}

export function removePluginFromSettings(
  specifier: string,
  options: McpSettingsPathOptions = {},
): { readonly settings: McpSettings; readonly removed: boolean } {
  const trimmed = specifier.trim();
  if (trimmed.length === 0) {
    throw new Error("Plugin specifier must not be empty.");
  }
  const current = loadMcpSettings(options);
  const nextPlugins = current.plugins.filter((entry) => entry !== trimmed);
  if (nextPlugins.length === current.plugins.length) {
    return { settings: current, removed: false };
  }
  const next = saveMcpSettings({ ...current, plugins: nextPlugins }, options);
  return { settings: next, removed: true };
}
