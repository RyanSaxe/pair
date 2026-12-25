import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getErrorCode } from "@ryansaxe/pair-wake";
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

function resolveMcpSettingsPath(options: McpSettingsPathOptions = {}): string {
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
