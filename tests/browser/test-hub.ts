import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import type { Browser, BrowserType } from "playwright-core";
import {
  PairSessionStore,
  createPairPlugin,
} from "../../packages/pair/src/index.ts";
import type { PairPluginHandle } from "../../packages/pair/src/index.ts";
import { createPairServer } from "../../packages/server/src/index.ts";
import type { PairServerHandle } from "../../packages/server/src/index.ts";

export interface StartTestHubOptions {
  readonly prefix?: string;
  readonly withPairPlugin?: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly heartbeatMs?: number;
  readonly loadSettingsPlugins?: boolean;
  readonly t?: TestContext;
}

export interface StartedTestHub {
  readonly dir: string;
  readonly stateDir: string;
  readonly configDir: string;
  readonly hub: PairServerHandle;
  readonly url: string;
  readonly sessions?: PairSessionStore;
  readonly plugin?: PairPluginHandle;
  readonly close: () => Promise<void>;
}

function maybeCreatePairPlugin(options: {
  readonly enabled?: boolean;
  readonly stateDir: string;
  readonly configDir: string;
  readonly env: NodeJS.ProcessEnv;
}): { sessions?: PairSessionStore; plugin?: PairPluginHandle } {
  if (!options.enabled) return {};
  const sessions = new PairSessionStore({ stateDir: options.stateDir });
  const plugin = createPairPlugin({
    sessions,
    configDir: options.configDir,
    env: options.env,
  });
  return { sessions, plugin };
}

export async function startTestHub(
  options: StartTestHubOptions = {},
): Promise<StartedTestHub> {
  const dir = mkdtempSync(
    path.join(os.tmpdir(), options.prefix ?? "pair-browser-"),
  );
  const stateDir = path.join(dir, "state");
  const configDir = path.join(dir, "config");
  const env = options.env ?? { PAIR_WAKE: "off" };
  const pairBundle = maybeCreatePairPlugin({
    enabled: options.withPairPlugin,
    stateDir,
    configDir,
    env,
  });
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    heartbeatMs: options.heartbeatMs ?? 0,
    env,
    plugins: pairBundle.plugin ? [pairBundle.plugin] : undefined,
    loadSettingsPlugins: options.loadSettingsPlugins ?? false,
  });
  pairBundle.plugin?.attachServer(hub);
  await hub.listen();

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  };
  options.t?.after(close);

  return {
    dir,
    stateDir,
    configDir,
    hub,
    url: hub.url,
    ...pairBundle,
    close,
  };
}

export async function launchBrowserOrSkip(
  t: TestContext,
  engine: BrowserType,
  label?: string,
): Promise<Browser | null> {
  try {
    const browser = await engine.launch({ headless: true });
    t.after(async () => {
      await browser.close();
    });
    return browser;
  } catch (err) {
    if (process.env.CI) throw err;
    t.skip(`${label ?? engine.name()} is not installed locally`);
    return null;
  }
}
