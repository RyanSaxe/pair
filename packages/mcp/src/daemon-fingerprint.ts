import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PairPlugin } from "@ryansaxe/pair-protocol";
import {
  computeHubFingerprint,
  getHubPackageVersion,
  loadConfiguredPlugins,
  loadMcpSettings,
  resolveConfigDir,
  resolveEffectiveBuildHash,
} from "@ryansaxe/pair-server";
import type {
  PairPluginFactory,
  PluginDescriptor,
} from "@ryansaxe/pair-server";
import { instantiatePlugins } from "./daemon-health.ts";

export interface DaemonFingerprintContext {
  readonly expectedFingerprint: string;
  readonly initialBuildHash: string;
  readonly computeForBuildHash: (nextHash: string) => string;
}

function collectPluginDescriptors(
  plugins: readonly PairPlugin[],
  defaults: readonly PairPlugin[],
): PluginDescriptor[] {
  const byId = new Map<string, PluginDescriptor>();
  for (const plugin of plugins) {
    if (byId.has(plugin.id)) {
      throw new Error(`Duplicate plugin ID "${plugin.id}".`);
    }
    byId.set(plugin.id, {
      id: plugin.id,
      version: plugin.version ?? "0.0.0",
    });
  }
  for (const plugin of defaults) {
    if (!byId.has(plugin.id)) {
      byId.set(plugin.id, {
        id: plugin.id,
        version: plugin.version ?? "0.0.0",
      });
    }
  }
  return [...byId.values()].toSorted((a, b) => a.id.localeCompare(b.id));
}

async function loadFingerprintPluginDescriptors(options: {
  readonly configDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly specifiers: readonly string[];
  readonly plugins?: readonly PairPlugin[];
  readonly defaultPlugins?: readonly PairPlugin[];
  readonly defaultPluginFactories?: readonly PairPluginFactory[];
}): Promise<PluginDescriptor[]> {
  const needsTempState =
    options.specifiers.length > 0 ||
    (options.defaultPluginFactories?.length ?? 0) > 0;
  const tmpDir = needsTempState
    ? mkdtempSync(path.join(os.tmpdir(), "pair-daemon-fp-"))
    : null;
  try {
    const tempStateDir = tmpDir
      ? path.join(tmpDir, "state")
      : options.configDir;
    const loaded =
      options.specifiers.length > 0
        ? await loadConfiguredPlugins({
            specifiers: options.specifiers,
            ctx: {
              stateDir: tempStateDir,
              configDir: options.configDir,
              env: options.env,
            },
          })
        : [];
    const defaultPlugins = await instantiatePlugins({
      defaultPlugins: options.defaultPlugins,
      defaultPluginFactories: options.defaultPluginFactories,
      stateDir: tempStateDir,
      configDir: options.configDir,
      env: options.env,
    });
    return collectPluginDescriptors(
      [...(options.plugins ?? []), ...loaded.map((entry) => entry.plugin)],
      defaultPlugins,
    );
  } finally {
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function computeDaemonFingerprintContext(options: {
  readonly configDir?: string;
  readonly env: NodeJS.ProcessEnv;
  readonly entrypoint: string;
  readonly buildHash?: string;
  readonly plugins?: readonly PairPlugin[];
  readonly defaultPlugins?: readonly PairPlugin[];
  readonly defaultPluginFactories?: readonly PairPluginFactory[];
  readonly loadSettingsPlugins?: boolean;
}): Promise<DaemonFingerprintContext> {
  const configDir = options.configDir ?? resolveConfigDir(options.env);
  const initialBuildHash = resolveEffectiveBuildHash({
    buildHash: options.buildHash,
    env: options.env,
    entrypointPath: options.entrypoint,
  });
  const specifiers =
    options.loadSettingsPlugins === false
      ? []
      : loadMcpSettings({ configDir: options.configDir, env: options.env })
          .plugins;
  const version = getHubPackageVersion();
  const descriptors = await loadFingerprintPluginDescriptors({
    configDir,
    env: options.env,
    specifiers,
    plugins: options.plugins,
    defaultPlugins: options.defaultPlugins,
    defaultPluginFactories: options.defaultPluginFactories,
  });
  return {
    expectedFingerprint: computeHubFingerprint(
      version,
      descriptors,
      initialBuildHash,
    ),
    initialBuildHash,
    computeForBuildHash: (nextHash) =>
      computeHubFingerprint(version, descriptors, nextHash),
  };
}
