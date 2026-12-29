import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import type {
  Browser,
  BrowserContext,
  BrowserContextOptions,
  BrowserType,
  Locator,
  Page,
} from "playwright-core";
import {
  PairSessionStore,
  createPairPlugin,
} from "../../packages/pair/src/index.ts";
import type { PairPluginHandle } from "../../packages/pair/src/index.ts";
import { createPairServer } from "../../packages/server/src/index.ts";
import type { PairServerHandle } from "../../packages/server/src/index.ts";
import { waitForFrames, waitForSurfaceSettled } from "./surface-settled.ts";

export const OVERLAY_HOST = "#__pair_overlay_host__";

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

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

export function overlay(page: Page, selector: string): Locator {
  return page.locator(`${OVERLAY_HOST} ${selector}`);
}

export async function settledBox(surface: Locator): Promise<Box> {
  await waitForSurfaceSettled(surface);
  const box = await surface.boundingBox();
  assert.ok(box);
  return box;
}

export function assertNear(
  actual: number,
  expected: number,
  label: string,
): void {
  assert.ok(
    Math.abs(actual - expected) <= 2,
    `${label}: expected about ${expected}, got ${actual}`,
  );
}

export async function dragBetween(
  handle: Locator,
  by: { readonly x: number; readonly y: number },
): Promise<void> {
  const box = await handle.boundingBox();
  assert.ok(box);
  const { mouse } = handle.page();
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await mouse.move(startX, startY);
  await mouse.down();
  await mouse.move(startX + by.x / 2, startY + by.y / 2);
  await mouse.move(startX + by.x, startY + by.y);
  await mouse.up();
}

export async function waitOverlaySettled(page: Page): Promise<void> {
  await waitForFrames(page, 3);
  await page.evaluate(async () => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    if (!sr) return;
    await Promise.allSettled(sr.getAnimations().map((a) => a.finished));
  });
}

export async function assertNoHorizontalOverflow(
  page: Page,
  label = "viewport",
): Promise<void> {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  assert.ok(
    scrollWidth <= innerWidth + 1,
    `${label}: horizontal overflow scrollWidth=${scrollWidth} > innerWidth=${innerWidth}`,
  );
}

export interface OpenOverlayPageOptions {
  readonly engine: BrowserType;
  readonly url: string;
  readonly contextOptions?: BrowserContextOptions;
  readonly waitUntil?: "load" | "domcontentloaded" | "networkidle";
  readonly waitForDock?: boolean;
  readonly collectConsoleErrors?: boolean;
}

export interface OpenedOverlayPage {
  readonly browser: Browser;
  readonly context: BrowserContext;
  readonly page: Page;
  readonly errors: string[];
}

export async function openOverlayPage(
  t: TestContext,
  options: OpenOverlayPageOptions,
): Promise<OpenedOverlayPage | null> {
  const browser = await launchBrowserOrSkip(t, options.engine);
  if (!browser) return null;
  const context = await browser.newContext(options.contextOptions);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  if (options.collectConsoleErrors) {
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
  }
  await page.goto(options.url, { waitUntil: options.waitUntil ?? "load" });
  if (options.waitForDock !== false) {
    await overlay(page, ".dock").waitFor({ state: "visible", timeout: 15_000 });
  }
  return { browser, context, page, errors };
}
