import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import React from "react";
import { chromium, webkit } from "playwright-core";
import { buildOverlayBundle } from "../../packages/overlay/src/index.ts";
import { createPairServer } from "../../packages/server/src/index.ts";
import {
  AgreedCard,
  CodeView,
  ComparisonCard,
  DecisionCard,
  Formula,
  LiveProgressCard,
  Page,
  ProposalCard,
  QuestionCard,
  ScopeChecklistCard,
  WorkCard,
  renderUiHtml,
} from "../../packages/ui/src/index.ts";

const SHOT_DIR = process.env.PAIR_V1_M2_SHOT_DIR ?? "";

function buildShowcaseHtml(): string {
  const pageEl = React.createElement(
    Page,
    {
      title: "pair 1.0 Milestone 2 Showcase",
      subtitle: "Seven Fable v2 honest cards with floating Shadow DOM overlay.",
    },
    React.createElement(AgreedCard, {
      task: {
        title: "Ship pair 1.0 overlay and UI kit",
        summary: "One floating dock, five presets, zero redundant counts.",
      },
      items: [
        {
          id: "a1",
          title: "Single Bell in dock",
          detail: "No rail Bell; outgoing drafts count only on Send.",
          badge: "New",
        },
        {
          id: "a2",
          title: "Catppuccin default theme",
          detail: "Latte in light and Mocha in dark across 12 shared tokens.",
          badge: "Updated",
        },
      ],
    }),
    React.createElement(WorkCard, {
      title: "Build overlay and UI kit",
      subtitle: "Read-only status rows with no interactive checkboxes.",
      running: true,
      steps: [
        { id: "s1", label: "Theme engine and 5 presets", status: "done" },
        {
          id: "s2",
          label: "Shadow DOM dock and Bell modal",
          status: "running",
        },
        {
          id: "s3",
          label: "Chrome and WebKit browser checks",
          status: "queued",
        },
      ],
    }),
    React.createElement(ProposalCard, {
      id: "p1",
      title: "Add evals in Milestone 4",
      subtitle: "Run cross-harness prompt hillclimbing after M1-M3 land.",
      steps: ["Port inspect eval harness", "Hillclimb Build-round prompts"],
      planItFirst: true,
    }),
    React.createElement(DecisionCard, {
      id: "dock-style",
      title: "Which Comment button style?",
      options: [
        {
          value: "icon",
          label: "Icon-only Comment",
          description: "275px desktop dock.",
          recommended: true,
        },
        {
          value: "labeled",
          label: "Labeled pill",
          description: "344px desktop dock.",
        },
      ],
    }),
    React.createElement(ScopeChecklistCard, {
      id: "m2-scope",
      title: "Included in Milestone 2",
      items: [
        {
          value: "c1",
          label: "Shadow DOM dock",
          description: "Icon-only Comment + Bell",
          checked: true,
        },
        {
          value: "c2",
          label: "Native dialog reparenting",
          description: "Guarded fallback for dialog.showModal()",
          checked: true,
        },
      ],
    }),
    React.createElement(ComparisonCard, {
      id: "top-layer",
      title: "Top-layer strategies",
      rows: [{ key: "scope", label: "Scope" }],
      columns: [
        {
          value: "popover",
          title: "popover=manual",
          cells: { scope: "All non-modal overlays" },
        },
        {
          value: "reparent",
          title: "dialog:modal reparent",
          cells: { scope: "Native showModal() fallback" },
        },
      ],
    }),
    React.createElement(QuestionCard, {
      id: "q1",
      title: "Any visual tweak needed?",
    }),
    React.createElement(LiveProgressCard, {
      title: "Round 34",
      rows: [
        {
          id: "r1",
          name: "Milestone 1 backend",
          detail: "23/23 tests passing",
          status: "done",
        },
        {
          id: "r2",
          name: "Milestone 2 browser check",
          detail: "Verifying Chrome and WebKit",
          status: "running",
          elapsedSeconds: 42,
        },
      ],
    }),
    React.createElement(Formula, {
      tex: "\\nabla \\cdot \\mathbf{E} = \\frac{\\rho}{\\varepsilon_0}",
      display: true,
    }),
    React.createElement(CodeView, {
      title: "urls.ts",
      before: 'export const ok = href.startsWith("/");\n',
      after:
        'export const ok = href.startsWith("/") && !href.startsWith("//");\n',
    }),
  );

  return renderUiHtml({
    title: "pair 1.0 Milestone 2 Showcase",
    element: pageEl,
    headExtra:
      '<dialog id="demo-native-dialog"><h3>Native modal</h3><p>Annotatable content inside showModal().</p><button id="close-demo-dialog" type="button">Close</button></dialog>',
  });
}

async function setupLiveHub(): Promise<{
  dir: string;
  url: string;
  artifactId: string;
  close: () => Promise<void>;
}> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-v1-m2-browser-"));
  const stateDir = path.join(dir, "state");
  const configDir = path.join(dir, "config");
  const overlayBundle = await buildOverlayBundle();
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    overlayBundle,
  });
  await hub.listen();

  const html = buildShowcaseHtml();
  const createRes = await fetch(`${hub.url}/api/artifacts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: "Milestone 2 Showcase",
      kind: "html",
      content: html,
      namespace: "pair",
      lease: {
        holderId: "agent-m2",
        cli: "claude-code",
        startedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      },
    }),
  });
  assert.equal(createRes.status, 201);
  const created: unknown = await createRes.json();
  assert.ok(
    typeof created === "object" &&
      created !== null &&
      "artifact" in created &&
      typeof created.artifact === "object" &&
      created.artifact !== null &&
      "id" in created.artifact &&
      typeof created.artifact.id === "string",
  );
  const artifactId = created.artifact.id;

  hub.store.saveNotification({
    id: "notif-here-1",
    providerId: "pair",
    namespace: "pair",
    targetId: artifactId,
    title: "Claude Code replied",
    summary: "Verified Catppuccin Mocha dark tokens.",
    category: "reply",
    href: `/a/${artifactId}`,
    fallbackHref: `/a/${artifactId}`,
    unread: true,
    createdAt: new Date().toISOString(),
  });
  hub.store.saveNotification({
    id: "notif-elsewhere-1",
    providerId: "artifact",
    namespace: "pair",
    targetId: "other-session",
    title: "dotfiles nix cleanup",
    summary: "Codex waits on your decision.",
    category: "round",
    href: "/",
    fallbackHref: "/",
    unread: true,
    createdAt: new Date().toISOString(),
  });
  hub.indexDb.rebuild();

  return {
    dir,
    url: `${hub.url}/a/${artifactId}`,
    artifactId,
    close: async () => {
      await hub.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

void test("Chrome for Testing: @pair/ui + @pair/overlay dock, Bell, Search, Send, dialog reparenting, light/dark, desktop/mobile", async (t) => {
  const env = await setupLiveHub();
  t.after(async () => {
    await env.close();
  });

  if (SHOT_DIR.length > 0) {
    mkdirSync(SHOT_DIR, { recursive: true });
  }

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

  await page.goto(env.url, { waitUntil: "networkidle" });
  await page.waitForSelector("#__pair_overlay_host__");

  const initialMetrics = await page.evaluate(() => {
    const host = document.getElementById("__pair_overlay_host__");
    const shadow = host?.shadowRoot;
    const dock = shadow?.querySelector('[data-pair-dock="1"]');
    const dockRect = dock?.getBoundingClientRect();
    const mathCount = document.querySelectorAll("math").length;
    const workInputs = document.querySelectorAll(".pk-steps input").length;
    const scopeChecks = document.querySelectorAll(
      '.pk-checks input[type="checkbox"]',
    ).length;
    const overflow =
      document.documentElement.scrollWidth > window.innerWidth + 1;
    return {
      hasShadow: Boolean(shadow),
      dockWidth: dockRect ? Math.round(dockRect.width) : 0,
      mathCount,
      workInputs,
      scopeChecks,
      overflow,
    };
  });

  assert.equal(initialMetrics.hasShadow, true);
  assert.ok(
    initialMetrics.dockWidth >= 240 && initialMetrics.dockWidth <= 300,
    `Expected compact icon-only dock width near 275px, got ${initialMetrics.dockWidth}`,
  );
  assert.ok(initialMetrics.mathCount >= 1, "Expected offline MathML formula");
  assert.equal(initialMetrics.workInputs, 0, "WorkCard must have zero inputs");
  assert.equal(initialMetrics.scopeChecks, 2, "ScopeChecklist needs 2 checks");
  assert.equal(initialMetrics.overflow, false, "No horizontal overflow");

  if (SHOT_DIR.length > 0) {
    await page.screenshot({
      path: path.join(SHOT_DIR, "m2-desktop-light.png"),
      fullPage: false,
    });
  }

  await page.evaluate(() => {
    const host = document.getElementById("__pair_overlay_host__");
    const btn = host?.shadowRoot?.querySelector('[data-pair-btn="bell"]');
    if (btn instanceof HTMLElement) btn.click();
  });
  await page.waitForTimeout(250);
  const bellText = await page.evaluate(() => {
    const host = document.getElementById("__pair_overlay_host__");
    return host?.shadowRoot?.textContent ?? "";
  });
  assert.match(bellText, /Claude Code replied/);
  assert.match(bellText, /dotfiles nix cleanup/);
  if (SHOT_DIR.length > 0) {
    await page.screenshot({
      path: path.join(SHOT_DIR, "m2-desktop-light-bell.png"),
      fullPage: false,
    });
  }

  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    const host = document.getElementById("__pair_overlay_host__");
    const btn = host?.shadowRoot?.querySelector('[data-pair-btn="search"]');
    if (btn instanceof HTMLElement) btn.click();
  });
  await page.waitForTimeout(250);
  const searchModalText = await page.evaluate(() => {
    const host = document.getElementById("__pair_overlay_host__");
    return host?.shadowRoot?.textContent ?? "";
  });
  assert.match(searchModalText, /Milestone 2 Showcase/);

  await page.keyboard.press("Escape");
  const modalReparent = await page.evaluate(async () => {
    const dlg = document.getElementById("demo-native-dialog");
    if (!(dlg instanceof HTMLDialogElement)) {
      return { insideBefore: false, insideOpen: false, restored: false };
    }
    const host = document.getElementById("__pair_overlay_host__");
    const insideBefore = host?.parentElement === dlg;
    dlg.showModal();
    await new Promise((r) => setTimeout(r, 80));
    const insideOpen = host?.parentElement === dlg;
    dlg.close();
    await new Promise((r) => setTimeout(r, 80));
    const restored = host?.parentElement === document.documentElement;
    return { insideBefore, insideOpen, restored };
  });
  assert.equal(modalReparent.insideBefore, false);
  assert.equal(modalReparent.insideOpen, true);
  assert.equal(modalReparent.restored, true);

  // Add a draft via General Note composer (Enter submits) and verify Send badge increments
  await page.evaluate(() => {
    const host = document.getElementById("__pair_overlay_host__");
    const btn = host?.shadowRoot?.querySelector('[data-pair-btn="note"]');
    if (btn instanceof HTMLElement) btn.click();
  });
  await page.waitForTimeout(150);
  await page.evaluate(() => {
    const host = document.getElementById("__pair_overlay_host__");
    const area = host?.shadowRoot?.querySelector(
      '[data-pair-composer-input="1"]',
    );
    if (area instanceof HTMLTextAreaElement) {
      area.value = "Looks crisp in Catppuccin Latte.";
      area.dispatchEvent(new Event("input", { bubbles: true }));
      area.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    }
  });
  await page.waitForTimeout(150);
  const sendCount = await page.evaluate(() => {
    const host = document.getElementById("__pair_overlay_host__");
    const badge = host?.shadowRoot?.querySelector("[data-pair-send-count]");
    return badge?.textContent ?? "0";
  });
  assert.equal(sendCount, "1");

  // Open Send drawer to verify Phase-aware 3 intents
  await page.evaluate(() => {
    const host = document.getElementById("__pair_overlay_host__");
    const btn = host?.shadowRoot?.querySelector('[data-pair-btn="send"]');
    if (btn instanceof HTMLElement) btn.click();
  });
  await page.waitForTimeout(200);
  const sendText = await page.evaluate(() => {
    const host = document.getElementById("__pair_overlay_host__");
    return host?.shadowRoot?.textContent ?? "";
  });
  assert.match(sendText, /Keep iterating/);
  assert.match(sendText, /Write a plan/);
  assert.match(sendText, /Build/);
  if (SHOT_DIR.length > 0) {
    await page.screenshot({
      path: path.join(SHOT_DIR, "m2-desktop-light-send.png"),
      fullPage: false,
    });
  }
  await page.keyboard.press("Escape");

  // Dark mode + mobile 375px viewport
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(180);
  if (SHOT_DIR.length > 0) {
    await page.screenshot({
      path: path.join(SHOT_DIR, "m2-desktop-dark.png"),
      fullPage: false,
    });
  }

  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(180);
  const mobileOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  assert.equal(mobileOverflow, false, "No horizontal overflow at 375px");
  if (SHOT_DIR.length > 0) {
    await page.screenshot({
      path: path.join(SHOT_DIR, "m2-mobile-dark.png"),
      fullPage: false,
    });
  }

  assert.deepEqual(errors, [], `Console/page errors: ${errors.join("; ")}`);
});

void test("Playwright WebKit (375px iPhone viewport): renders @pair/ui and @pair/overlay with zero errors", async (t) => {
  const env = await setupLiveHub();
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

  await page.goto(env.url, { waitUntil: "networkidle" });
  await page.waitForSelector("#__pair_overlay_host__");

  const check = await page.evaluate(() => {
    const host = document.getElementById("__pair_overlay_host__");
    const dock = host?.shadowRoot?.querySelector('[data-pair-dock="1"]');
    return {
      dockVisible: Boolean(dock),
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  });
  assert.equal(check.dockVisible, true);
  assert.equal(check.overflow, false);
  assert.deepEqual(errors, []);
});
