import assert from "node:assert/strict";
import path from "node:path";
import type { TestContext } from "node:test";
import { createToolHandlers } from "@ryansaxe/pair-mcp";
import type { PairToolHandlers } from "@ryansaxe/pair-mcp";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import {
  createTempDir,
  extractOverlayConfig,
  makeLiveLease,
  startHub,
} from "../../../tests/helpers/hub.ts";
import { connectMcpClient } from "../../../tests/helpers/mcp.ts";
import type { ConnectedMcpClient } from "../../../tests/helpers/mcp.ts";
import {
  PairSessionStore,
  createPairAppPlugin,
  createPairPlugin,
} from "../src/index.ts";

export { createTempDir, extractOverlayConfig, makeLiveLease };

export interface PairTestHarness {
  readonly sessions: PairSessionStore;
  readonly server: PairServerHandle;
  readonly tools: PairToolHandlers;
  readonly url: string;
}

export async function startPairHarness(
  t: TestContext,
  prefix = "pair-pkg-test-",
): Promise<PairTestHarness> {
  const rootDir = createTempDir(t, prefix);
  const stateDir = path.join(rootDir, "state");
  const configDir = path.join(rootDir, "config");
  const env = { ...process.env, PAIR_WAKE: "off" };
  const sessions = new PairSessionStore({ stateDir });
  const plugin = createPairPlugin({ sessions, configDir, env });
  const hub = await startHub(t, {
    stateDir,
    configDir,
    env,
    overlayBundle: "window.__pairOverlayLoaded = true;",
    plugins: [plugin],
  });
  const tools = createToolHandlers({
    hub: hub.server,
    env,
    allowDefaultAgentsFallback: false,
  });
  return { sessions, server: hub.server, tools, url: hub.url };
}

/** Files the review that Send files, which lets the agent open the next round. */
export function pressSend(h: PairTestHarness, sessionId: string): void {
  h.server.store.createFeedback(sessionId, {
    revision: h.server.store.getCollection(sessionId)?.round ?? 1,
    intent: "keep-iterating",
    items: [],
  });
}

export async function connectPairMcp(
  t: TestContext,
  opts: {
    readonly prefix?: string;
    readonly prepareConfig?: (configDir: string) => void;
  } = {},
): Promise<ConnectedMcpClient> {
  const rootDir = createTempDir(t, opts.prefix ?? "pair-mcp-int-");
  const stateDir = path.join(rootDir, "state");
  const configDir = path.join(rootDir, "config");
  opts.prepareConfig?.(configDir);
  const env: NodeJS.ProcessEnv = { ...process.env, PAIR_WAKE: "off" };
  const plugin = createPairAppPlugin({ stateDir, configDir, env });
  const hub = await startHub(t, {
    stateDir,
    configDir,
    env,
    overlayBundle: "window.__pairOverlayLoaded = true;",
    plugins: [plugin],
  });
  return connectMcpClient(t, { hub, baseUrl: hub.url, env });
}

export function extractRailMarkup(html: string): string {
  const match = /<aside class="pair-rail"[\s\S]*?<\/aside>/.exec(html);
  assert.ok(match, 'Expected Quiet Left Rail <aside class="pair-rail">');
  return match[0];
}

export async function fetchText(url: string): Promise<string> {
  return (await fetch(url)).text();
}

export function postJson(
  url: string,
  body: unknown,
  origin?: string,
): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(origin ? { Origin: origin } : {}),
    },
    body: JSON.stringify(body),
  });
}
