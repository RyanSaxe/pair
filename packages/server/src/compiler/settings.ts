/**
 * Environment settings, user config.json resolution, CDN policy, user theme
 * loader, custom component directory resolution, and user instructions loading
 * for pair-mcp: ports, explicit host binding (refusing wildcards), XDG
 * state/config directories, theme/codeTheme overrides, CDN mode, and MCP
 * server instructions.
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import {
  discoverCustomComponents,
  formatCustomComponentsInstructions,
} from "./custom-components.ts";
import {
  resolveUserTheme,
  type ResolvedUserTheme,
  type UserThemeConfig,
} from "@ryansaxe/pair-protocol/user-theme";

export const DEFAULT_PORT = 4757;
const WILDCARD_HOSTS = new Set(["0.0.0.0", "::", "[::]", "*"]);
const CDN_OFF_VALUES = new Set(["off", "0", "false"]);
const CDN_ON_VALUES = new Set(["esm.sh", "on", "1", "true"]);

export type CdnMode = "esm.sh" | "off";

export interface ServerSettings {
  port: number;
  portExplicit: boolean;
  artifactHost?: string;
  stateDir: string;
  configDir: string;
  wakeEnabled: boolean;
  openBrowserDefault: boolean;
  cdn: CdnMode;
  cdnExplicit: boolean;
}

export interface UserConfig {
  theme?: UserThemeConfig;
  codeTheme?: {
    light?: string;
    dark?: string;
    diff?: Record<string, string>;
  };
  cdn?: CdnMode;
  instructions?: string;
  instructionsFile?: string;
  componentsDir?: string;
}

export function resolveStateDir(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_STATE_HOME?.trim();
  if (xdg) return join(xdg, "pair-mcp");
  return join(homedir(), ".local", "state", "pair-mcp");
}

export function resolveConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  if (xdg) return join(xdg, "pair-mcp");
  return join(homedir(), ".config", "pair-mcp");
}

function parsePort(raw: string | undefined): {
  port: number;
  portExplicit: boolean;
} {
  if (!raw || raw.trim() === "") {
    return { port: DEFAULT_PORT, portExplicit: false };
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(`Invalid PAIR_MCP_PORT: ${raw}`);
  }
  return { port: parsed, portExplicit: true };
}

function parseArtifactHost(raw: string | undefined): string | undefined {
  const host = raw?.trim();
  if (!host) return undefined;
  if (WILDCARD_HOSTS.has(host)) {
    throw new Error(
      `Refusing wildcard ARTIFACT_HOST "${host}". Bind a specific interface IP such as a Tailscale address.`,
    );
  }
  return host;
}

function parseCdnMode(raw: string | undefined): {
  cdn: CdnMode;
  cdnExplicit: boolean;
} {
  const normalized = raw?.trim().toLowerCase();
  if (!normalized) {
    return { cdn: "esm.sh", cdnExplicit: false };
  }
  if (CDN_OFF_VALUES.has(normalized)) {
    return { cdn: "off", cdnExplicit: true };
  }
  if (CDN_ON_VALUES.has(normalized)) {
    return { cdn: "esm.sh", cdnExplicit: true };
  }
  throw new Error(
    `Invalid PAIR_MCP_CDN: "${raw}". Expected "esm.sh" or "off".`,
  );
}

export function resolveServerSettings(
  env: NodeJS.ProcessEnv = process.env,
): ServerSettings {
  const { port, portExplicit } = parsePort(env.PAIR_MCP_PORT);
  const artifactHost = parseArtifactHost(env.ARTIFACT_HOST);
  const { cdn, cdnExplicit } = parseCdnMode(env.PAIR_MCP_CDN);
  const wakeOff = env.PAIR_MCP_WAKE?.trim().toLowerCase() === "off";
  const noOpen = env.PAIR_MCP_NO_OPEN?.trim() === "1";

  return {
    port,
    portExplicit,
    artifactHost,
    stateDir: resolveStateDir(env),
    configDir: resolveConfigDir(env),
    wakeEnabled: !wakeOff,
    openBrowserDefault: !noOpen,
    cdn,
    cdnExplicit,
  };
}

const UserConfigSchema = z.object({
  theme: z
    .object({
      preset: z.string().optional(),
      light: z.record(z.string()).optional(),
      dark: z.record(z.string()).optional(),
      cssFile: z.string().optional(),
    })
    .optional(),
  codeTheme: z
    .object({
      light: z.string().optional(),
      dark: z.string().optional(),
      diff: z.record(z.string()).optional(),
    })
    .optional(),
  cdn: z.enum(["esm.sh", "off"]).optional(),
  instructions: z.string().optional(),
  instructionsFile: z.string().optional(),
  componentsDir: z.string().optional(),
});

function isErrnoCode(err: unknown, code: string): boolean {
  return (
    typeof err === "object" && err !== null && Reflect.get(err, "code") === code
  );
}

export async function readUserConfig(configDir: string): Promise<UserConfig> {
  const filePath = join(configDir, "config.json");
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (err: unknown) {
    if (!isErrnoCode(err, "ENOENT")) {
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

export function resolveConfigFilePath(configDir: string, spec: string): string {
  if (spec.startsWith("~/")) {
    return resolve(homedir(), spec.slice(2));
  }
  return resolve(configDir, spec);
}

export async function resolveCustomComponentsDir(
  configDir: string,
  config?: UserConfig,
): Promise<string> {
  const effective = config ?? (await readUserConfig(configDir));
  const custom = effective.componentsDir?.trim();
  if (custom) {
    return resolveConfigFilePath(configDir, custom);
  }
  return resolve(configDir, "components");
}

async function readTrimmedTextFile(filePath: string): Promise<string | null> {
  try {
    const text = (await readFile(filePath, "utf8")).trim();
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

function addUniqueBlock(
  blocks: string[],
  seenBlocks: Set<string>,
  text: string | null | undefined,
): void {
  const trimmed = text?.trim();
  if (!trimmed || seenBlocks.has(trimmed)) return;
  seenBlocks.add(trimmed);
  blocks.push(trimmed);
}

export async function loadUserTheme(
  configDir: string,
): Promise<ResolvedUserTheme> {
  const config = await readUserConfig(configDir);
  return resolveUserTheme(configDir, config.theme, resolveConfigFilePath);
}

export async function loadUserInstructions(
  configDir: string,
): Promise<string | undefined> {
  const config = await readUserConfig(configDir);
  const blocks: string[] = [];
  const seenBlocks = new Set<string>();
  const seenPaths = new Set<string>();

  const defaultPath = resolve(configDir, "instructions.md");
  seenPaths.add(defaultPath);
  addUniqueBlock(blocks, seenBlocks, await readTrimmedTextFile(defaultPath));

  const customFile = config.instructionsFile?.trim();
  if (customFile) {
    const customPath = resolveConfigFilePath(configDir, customFile);
    if (!seenPaths.has(customPath)) {
      seenPaths.add(customPath);
      addUniqueBlock(blocks, seenBlocks, await readTrimmedTextFile(customPath));
    }
  }

  addUniqueBlock(blocks, seenBlocks, config.instructions);
  const componentsDir = await resolveCustomComponentsDir(configDir, config);
  const customComponents = await discoverCustomComponents(componentsDir);
  addUniqueBlock(
    blocks,
    seenBlocks,
    formatCustomComponentsInstructions(customComponents),
  );
  return blocks.length > 0 ? blocks.join("\n\n") : undefined;
}
