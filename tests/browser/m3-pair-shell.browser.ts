import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Page } from "playwright-core";
import { chromium, webkit } from "playwright-core";
import { buildOverlayBundle } from "../../packages/overlay/src/index.ts";
import {
  PairSessionStore,
  createPairPlugin,
} from "../../packages/pair/src/index.ts";
import { createPairServer } from "../../packages/server/src/index.ts";

const SHOT_DIR = process.env.PAIR_V1_M3_SHOT_DIR ?? "";

async function maybeShot(page: Page, name: string): Promise<void> {
  if (SHOT_DIR.length > 0) {
    await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: false });
  }
}

async function setupFullPairHub(): Promise<{
  dir: string;
  hubUrl: string;
  liveSessionId: string;
  offlineSessionId: string;
  close: () => Promise<void>;
}> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-v1-m3-shell-"));
  const stateDir = path.join(dir, "state");
  const configDir = path.join(dir, "config");
  const overlayBundle = await buildOverlayBundle();
  const sessions = new PairSessionStore({ stateDir });
  const plugin = createPairPlugin({ sessions });

  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    heartbeatMs: 0,
    overlayBundle,
    plugins: [plugin],
  });
  plugin.attachServer(hub);
  await hub.listen();

  const liveRes = await fetch(`${hub.url}/api/pair/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "pair-1-launch",
      title: "pair 1.0 launch",
      phase: "iterate",
      lease: {
        holderId: "agent-claude",
        cli: "Claude Code",
        startedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      },
      agreed: {
        task: {
          title: "Ship pair 1.0 Quiet Left Rail shell",
          summary:
            "Seven decoupled packages running together on one local hub.",
        },
        items: [
          {
            title: "Single dock Bell, zero rail Bell",
            detail: "Outgoing drafts stay on Send only.",
            badge: "New",
          },
          {
            title: "Unified Catppuccin theme engine",
            detail: "Five presets switchable live from the rail footer.",
            badge: "Updated",
          },
        ],
      },
      pages: [
        {
          id: "architecture",
          title: "Architecture",
          status: "published",
          content:
            "<h1>Architecture</h1><p>The Quiet Left Rail navigates sessions, rounds, pages, Work, progress, and theme while the floating Shadow DOM dock handles review.</p>",
        },
        {
          id: "evals-draft",
          title: "Evals (building)",
          status: "started",
          content: "",
          progressNote: "Drafting Milestone 4 eval rubric",
        },
      ],
    }),
  });
  assert.equal(liveRes.status, 201);

  const propRes = await fetch(
    `${hub.url}/api/pair/sessions/pair-1-launch/proposals`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "m4-evals",
        title: "Milestone 4: dogfood and hillclimb evals",
        delivers: "Run real multi-CLI dogfooding and eval hillclimbing.",
        steps: [
          "Dogfood over Tailscale iPhone",
          "Hillclimb Build-round prompts",
        ],
        recommend: "here",
        planItFirst: true,
      }),
    },
  );
  assert.equal(propRes.status, 201);

  const offlineRes = await fetch(`${hub.url}/api/pair/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "offline-research",
      title: "Offline research",
      pages: [
        {
          id: "notes",
          title: "Notes",
          status: "published",
          content:
            "<h1>Offline research</h1><p>Readable and annotatable even when no agent is attached.</p>",
        },
      ],
    }),
  });
  assert.equal(offlineRes.status, 201);
  hub.indexDb.rebuild();

  return {
    dir,
    hubUrl: hub.url,
    liveSessionId: "pair-1-launch",
    offlineSessionId: "offline-research",
    close: async () => {
      await hub.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function verifyThemeSwitcherPersistence(
  page: Page,
  hubUrl: string,
): Promise<void> {
  await page.click("#pairPresetName");
  await page.click('[data-theme-preset-opt="tokyo-night"]');
  await page.click('[data-theme-mode-opt="dark"]');
  await page.waitForTimeout(260);

  const cfgRes = await fetch(`${hubUrl}/api/config`);
  assert.equal(cfgRes.status, 200);
  const themeText = await cfgRes.text();
  assert.match(themeText, /"preset":"tokyo-night"/);
  assert.match(themeText, /"mode":"dark"/);
  await maybeShot(page, "m3-shell-tokyo-dark.png");

  await page.click("#pairPresetName");
  await page.click('[data-theme-preset-opt="catppuccin"]');
  await page.click('[data-theme-mode-opt="light"]');
  await page.waitForTimeout(200);
}

void test("Chrome for Testing: full pair 1.0 Quiet Left Rail shell, 5-preset theme sync, Work, Offline pill, and 375px drawer", async (t) => {
  const env = await setupFullPairHub();
  t.after(async () => {
    await env.close();
  });
  if (SHOT_DIR.length > 0) mkdirSync(SHOT_DIR, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  t.after(async () => {
    await browser.close();
  });

  const context = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    colorScheme: "light",
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });

  await page.goto(`${env.hubUrl}/s/${env.liveSessionId}/agreed`, {
    waitUntil: "networkidle",
  });
  await page.waitForSelector("#__pair_overlay_host__");

  const shellCheck = await page.evaluate(() => {
    const rail = document.querySelector(".pair-rail");
    const dock = document
      .getElementById("__pair_overlay_host__")
      ?.shadowRoot?.querySelector('[data-pair-dock="1"]');
    return {
      hasRail: Boolean(rail),
      hasRailBell: Boolean(rail?.querySelector('[data-rail-bell="1"]')),
      hasDock: Boolean(dock),
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  });
  assert.equal(shellCheck.hasRail, true);
  assert.equal(shellCheck.hasRailBell, false, "Rail must have zero Bell");
  assert.equal(shellCheck.hasDock, true);
  assert.equal(shellCheck.overflow, false);
  await maybeShot(page, "m3-shell-agreed-light.png");

  await verifyThemeSwitcherPersistence(page, env.hubUrl);

  await page.goto(`${env.hubUrl}/s/${env.liveSessionId}/work`, {
    waitUntil: "networkidle",
  });
  await page.waitForSelector("#__pair_overlay_host__");
  await maybeShot(page, "m3-shell-work-light.png");

  await page.goto(`${env.hubUrl}/s/${env.offlineSessionId}/p/notes`, {
    waitUntil: "networkidle",
  });
  await page.waitForSelector("#__pair_overlay_host__");
  const hasOfflinePill = await page.evaluate(() =>
    Boolean(
      document
        .getElementById("__pair_overlay_host__")
        ?.shadowRoot?.querySelector('[data-pair-offline-pill="1"]'),
    ),
  );
  assert.equal(
    hasOfflinePill,
    true,
    "Offline session must show Copy handoff pill",
  );
  await maybeShot(page, "m3-shell-offline-light.png");

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`${env.hubUrl}/s/${env.liveSessionId}/agreed`, {
    waitUntil: "networkidle",
  });
  await page.waitForSelector("#__pair_overlay_host__");
  const mobileOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  assert.equal(mobileOverflow, false, "No horizontal overflow at 375px");
  await maybeShot(page, "m3-shell-mobile-light.png");

  assert.deepEqual(errors, [], `Console/page errors: ${errors.join("; ")}`);
});

void test("Playwright WebKit (375px iPhone viewport): pair 1.0 Quiet Left Rail shell renders cleanly", async (t) => {
  const env = await setupFullPairHub();
  t.after(async () => {
    await env.close();
  });

  let browser;
  try {
    browser = await webkit.launch({ headless: true });
  } catch (err) {
    if (process.env.CI) throw err;
    t.skip("Playwright WebKit is not installed locally");
    return;
  }
  t.after(async () => {
    await browser.close();
  });

  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    colorScheme: "light",
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await page.goto(`${env.hubUrl}/s/${env.liveSessionId}/agreed`, {
    waitUntil: "networkidle",
  });
  await page.waitForSelector("#__pair_overlay_host__");

  const ok = await page.evaluate(() => ({
    hasRail: Boolean(document.querySelector(".pair-rail")),
    hasDock: Boolean(
      document
        .getElementById("__pair_overlay_host__")
        ?.shadowRoot?.querySelector('[data-pair-dock="1"]'),
    ),
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
  }));
  assert.equal(ok.hasRail, true);
  assert.equal(ok.hasDock, true);
  assert.equal(ok.overflow, false);
  assert.deepEqual(errors, []);
});
