import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  addPluginToSettings,
  createPairServer,
  loadConfiguredPlugins,
  loadMcpSettings,
  removePluginFromSettings,
  resolveConfigDir,
  resolveStateDir,
} from "@ryansaxe/pair-server";

export interface PluginCliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
  readonly env: NodeJS.ProcessEnv;
  readonly configDir?: string;
  readonly stateDir?: string;
  readonly notifyRunningHub: () => Promise<boolean>;
}

async function validatePluginSetBeforeAdd(options: {
  readonly specifiers: readonly string[];
  readonly stateDir: string;
  readonly configDir: string;
  readonly env: NodeJS.ProcessEnv;
}): Promise<void> {
  const loaded = await loadConfiguredPlugins({
    specifiers: options.specifiers,
    ctx: {
      stateDir: options.stateDir,
      configDir: options.configDir,
      env: options.env,
    },
  });
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "pair-plugin-validate-"));
  const tempHub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: path.join(tmpDir, "state"),
    configDir: path.join(tmpDir, "config"),
    env: options.env,
    loadSettingsPlugins: false,
    heartbeatMs: 0,
  });
  try {
    await tempHub.prepare();
    for (const entry of loaded) {
      await tempHub.plugins.registerPlugin(entry.plugin, {
        specifier: entry.specifier,
      });
    }
  } finally {
    await tempHub.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function isRelativePluginPath(specifier: string): boolean {
  if (specifier.startsWith("file://") || path.isAbsolute(specifier)) {
    return false;
  }
  if (specifier.startsWith("@")) return false;
  return (
    specifier.startsWith(".") ||
    specifier.includes("/") ||
    specifier.includes("\\")
  );
}

function normalizePluginSpecifier(raw: string): string {
  const trimmed = raw.trim();
  return isRelativePluginPath(trimmed)
    ? path.resolve(process.cwd(), trimmed)
    : trimmed;
}

function formatPluginAddValidationError(
  error: unknown,
  specifier: string,
): Error {
  const raw = error instanceof Error ? error.message : String(error);
  const removeHint = `Run "pair-mcp plugin remove ${specifier}" to disable it.`;
  const cleaned = raw.replace(removeHint, "").trim();
  return new Error(
    `${cleaned} Plugin "${specifier}" failed validation and was not saved.`,
    { cause: error },
  );
}

async function loadPluginIdSafe(
  specifier: string,
  io: PluginCliIo,
): Promise<string | null> {
  try {
    const loaded = await loadConfiguredPlugins({
      specifiers: [specifier],
      ctx: {
        stateDir: io.stateDir ?? resolveStateDir(io.env),
        configDir: io.configDir ?? resolveConfigDir(io.env),
        env: io.env,
      },
    });
    return loaded[0]?.plugin.id ?? null;
  } catch {
    return null;
  }
}

async function resolveConfiguredPluginById(
  pluginId: string,
  io: PluginCliIo,
): Promise<string | null> {
  const settings = loadMcpSettings({ configDir: io.configDir, env: io.env });
  for (const configured of settings.plugins) {
    if ((await loadPluginIdSafe(configured, io)) === pluginId) {
      return configured;
    }
  }
  return null;
}

async function runPluginAdd(
  specifier: string | undefined,
  io: PluginCliIo,
): Promise<number> {
  if (!specifier?.trim()) {
    io.stderr("Usage: pair-mcp plugin add <specifier>");
    return 1;
  }
  const normalized = normalizePluginSpecifier(specifier);
  const current = loadMcpSettings({ configDir: io.configDir, env: io.env });
  const alreadyConfigured = current.plugins.includes(normalized);
  const candidateList = alreadyConfigured
    ? current.plugins
    : [...current.plugins, normalized];
  try {
    await validatePluginSetBeforeAdd({
      specifiers: candidateList,
      stateDir: io.stateDir ?? resolveStateDir(io.env),
      configDir: io.configDir ?? resolveConfigDir(io.env),
      env: io.env,
    });
  } catch (error) {
    throw alreadyConfigured
      ? error
      : formatPluginAddValidationError(error, normalized);
  }
  const { added } = addPluginToSettings(normalized, {
    configDir: io.configDir,
    env: io.env,
  });
  const signaled = await io.notifyRunningHub();
  const restartNote = signaled ? " (signaled running hub to restart)" : "";
  io.stdout(
    added
      ? `Added plugin "${normalized}"${restartNote}`
      : `Plugin "${normalized}" is already configured${restartNote}`,
  );
  return 0;
}

async function runPluginRemove(
  specifier: string | undefined,
  io: PluginCliIo,
): Promise<number> {
  if (!specifier?.trim()) {
    io.stderr("Usage: pair-mcp plugin remove <specifier-or-id>");
    return 1;
  }
  const trimmed = specifier.trim();
  const normalized = normalizePluginSpecifier(trimmed);
  let target = trimmed;
  let { removed } = removePluginFromSettings(trimmed, {
    configDir: io.configDir,
    env: io.env,
  });
  if (!removed && normalized !== trimmed) {
    target = normalized;
    ({ removed } = removePluginFromSettings(normalized, {
      configDir: io.configDir,
      env: io.env,
    }));
  }
  if (!removed) {
    const matchedById = await resolveConfiguredPluginById(trimmed, io);
    if (matchedById) {
      target = matchedById;
      ({ removed } = removePluginFromSettings(matchedById, {
        configDir: io.configDir,
        env: io.env,
      }));
    }
  }
  if (!removed) {
    io.stderr(`Plugin "${trimmed}" is not configured.`);
    return 1;
  }
  const signaled = await io.notifyRunningHub();
  const restartNote = signaled ? " (signaled running hub to restart)" : "";
  io.stdout(`Removed plugin "${target}"${restartNote}`);
  return 0;
}

export async function runPluginSubcommand(
  rest: readonly string[],
  io: PluginCliIo,
): Promise<number> {
  const [action, specifier] = rest;
  if (action === "list") {
    const settings = loadMcpSettings({ configDir: io.configDir, env: io.env });
    if (settings.plugins.length === 0) {
      io.stdout("No plugins configured.");
      return 0;
    }
    for (const entry of settings.plugins) {
      const id = await loadPluginIdSafe(entry, io);
      io.stdout(id ? `${id}  ${entry}` : entry);
    }
    return 0;
  }
  if (action === "add") {
    return runPluginAdd(specifier, io);
  }
  if (action === "remove") {
    return runPluginRemove(specifier, io);
  }
  io.stderr(
    "Usage: pair-mcp plugin <list | add <specifier> | remove <specifier>>",
  );
  return 1;
}
