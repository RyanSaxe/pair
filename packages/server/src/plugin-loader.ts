import path from "node:path";
import { pathToFileURL } from "node:url";
import type { PairPlugin } from "@ryansaxe/pair-protocol";

export interface PairPluginFactoryContext {
  readonly stateDir: string;
  readonly configDir: string;
  readonly env: NodeJS.ProcessEnv;
}

export type PairPluginFactory = (
  ctx: PairPluginFactoryContext,
) => PairPlugin | Promise<PairPlugin>;

export interface LoadedPluginEntry {
  readonly specifier: string;
  readonly plugin: PairPlugin;
}

function formatRemovalHint(specifier: string): string {
  return `Run "pair-mcp plugin remove ${specifier}" to disable it.`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isPairPlugin(value: unknown): value is PairPlugin {
  if (!isRecord(value)) return false;
  const id = Reflect.get(value, "id");
  const register = Reflect.get(value, "register");
  return (
    typeof id === "string" &&
    id.trim().length > 0 &&
    typeof register === "function"
  );
}

function resolveImportTarget(specifier: string, baseDir?: string): string {
  if (specifier.startsWith("file://")) {
    return specifier;
  }
  if (
    path.isAbsolute(specifier) ||
    specifier.startsWith("./") ||
    specifier.startsWith("../") ||
    specifier.startsWith(".\\") ||
    specifier.startsWith("..\\")
  ) {
    const resolved = path.isAbsolute(specifier)
      ? specifier
      : path.resolve(baseDir ?? process.cwd(), specifier);
    return pathToFileURL(resolved).href;
  }
  return specifier;
}

async function invokeFactoryOrPlugin(
  candidate: unknown,
  ctx: PairPluginFactoryContext,
): Promise<unknown> {
  if (typeof candidate === "function") {
    return await candidate(ctx);
  }
  return candidate;
}

function pickModuleExport(mod: Record<string, unknown>): unknown {
  const appFactory = Reflect.get(mod, "createPairAppPlugin");
  if (typeof appFactory === "function") return appFactory;
  const pairFactory = Reflect.get(mod, "createPairPlugin");
  if (typeof pairFactory === "function") return pairFactory;
  const def = Reflect.get(mod, "default");
  if (def !== undefined) return def;
  const pluginExport = Reflect.get(mod, "plugin");
  if (pluginExport !== undefined) return pluginExport;
  return undefined;
}

export async function loadPluginFromSpecifier(
  specifier: string,
  ctx: PairPluginFactoryContext,
  baseDir?: string,
): Promise<PairPlugin> {
  const trimmed = specifier.trim();
  if (trimmed.length === 0) {
    throw new Error("Configured plugin specifier must not be empty.");
  }

  let mod: unknown;
  try {
    const target = resolveImportTarget(trimmed, baseDir);
    mod = await import(target);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Failed to load plugin "${trimmed}": ${reason}. ${formatRemovalHint(trimmed)}`,
      { cause: error },
    );
  }

  if (!isRecord(mod)) {
    throw new Error(
      `Plugin "${trimmed}" did not export an object or module namespace. ${formatRemovalHint(trimmed)}`,
    );
  }

  const candidate = pickModuleExport(mod);
  if (candidate === undefined) {
    throw new Error(
      `Plugin "${trimmed}" must export createPairAppPlugin, createPairPlugin, or a default plugin/factory. ${formatRemovalHint(trimmed)}`,
    );
  }

  let resolved: unknown;
  try {
    resolved = await invokeFactoryOrPlugin(candidate, ctx);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Plugin "${trimmed}" failed during initialization: ${reason}. ${formatRemovalHint(trimmed)}`,
      { cause: error },
    );
  }

  if (!isPairPlugin(resolved)) {
    throw new Error(
      `Plugin "${trimmed}" did not return a valid PairPlugin (expected non-empty "id" and "register" function). ${formatRemovalHint(trimmed)}`,
    );
  }
  return resolved;
}

export interface LoadConfiguredPluginsOptions {
  readonly specifiers: readonly string[];
  readonly ctx: PairPluginFactoryContext;
  readonly baseDir?: string;
}

export async function loadConfiguredPlugins(
  options: LoadConfiguredPluginsOptions,
): Promise<LoadedPluginEntry[]> {
  const entries: LoadedPluginEntry[] = [];
  const seenIds = new Map<string, string>();
  for (const rawSpecifier of options.specifiers) {
    const specifier = rawSpecifier.trim();
    const plugin = await loadPluginFromSpecifier(
      specifier,
      options.ctx,
      options.baseDir,
    );
    const prev = seenIds.get(plugin.id);
    if (prev !== undefined) {
      throw new Error(
        `Duplicate plugin id "${plugin.id}" from "${specifier}" (already loaded from "${prev}"). ${formatRemovalHint(specifier)}`,
      );
    }
    seenIds.set(plugin.id, specifier);
    entries.push({ specifier, plugin });
  }
  return entries;
}
