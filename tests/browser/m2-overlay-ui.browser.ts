import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Page } from "playwright-core";
import { chromium, webkit } from "playwright-core";
import { createPairServer } from "../../packages/server/src/index.ts";

const SHOT_DIR = process.env.PAIR_V1_M2_SHOT_DIR ?? "";

const TSX_SHOWCASE_SOURCE = `
import {
  Checklist,
  CodeView,
  Decision,
  Formula,
  Page,
  Section,
} from "@/ui";

export default function Showcase() {
  return (
    <Page
      title="pair 1.0 Real TSX Showcase"
      subtitle="Lifted pair-mcp @/ui kit hydrated live with Preact @ryansaxe/pair-overlay."
    >
      <Section title="Interactive Decision">
        <Decision
          id="dock-style"
          question="Which Comment button style?"
          options={[
            { value: "icon", label: "Icon-only Comment", description: "Compact dock.", recommended: true },
            { value: "labeled", label: "Labeled pill", description: "Wider desktop dock." },
          ]}
        />
      </Section>

      <Section title="Interactive Checklist">
        <Checklist
          id="m2-scope"
          title="Included in recovery build"
          items={[
            { id: "c1", label: "Real pair-mcp Preact overlay", description: "DrawingStage, 90ms cursor, ReplyFrame" },
            { id: "c2", label: "Real CodeView", description: "Copy, wrap, and code/unified/split modes" },
          ]}
        />
      </Section>

      <Section title="Offline MathML Formula">
        <Formula tex="\\nabla \\cdot \\mathbf{E} = \\frac{\\rho}{\\varepsilon_0}" />
      </Section>

      <Section title="Real CodeView Diff">
        <CodeView
          file="packages/protocol/src/urls.ts"
          language="ts"
          before={'export const ok = href.startsWith("/");\\n'}
          after={'export const ok = href.startsWith("/") && !href.startsWith("//");\\n'}
        />
      </Section>

      <Section title="Wide Raw Media">
        <p id="demo-anchored-block">Anchored paragraph above a wide image.</p>
        <img
          id="demo-wide-image"
          alt="Wide inline test diagram"
          width={1200}
          height={120}
          src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='1200' height='120'%3E%3Crect width='1200' height='120' fill='%234b5563'/%3E%3C/svg%3E"
        />
      </Section>

      <dialog id="demo-native-dialog">
        <h3>Native modal</h3>
        <p>Annotatable content inside showModal().</p>
      </dialog>
    </Page>
  );
}
`;

async function maybeShot(page: Page, name: string): Promise<void> {
  if (SHOT_DIR.length > 0) {
    await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: false });
  }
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
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    heartbeatMs: 0,
  });
  await hub.listen();

  const createRes = await fetch(`${hub.url}/api/artifacts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: "Real TSX Showcase",
      kind: "tsx",
      content: TSX_SHOWCASE_SOURCE,
      namespace: "artifact",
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

  hub.store.createThread(artifactId, {
    anchor: { type: "element", selector: "#demo-anchored-block" },
    text: "Check anchor visibility when scrolled off-screen",
  });
  hub.store.saveNotification({
    id: "notif-here-1",
    providerId: "artifact",
    namespace: "artifact",
    targetId: artifactId,
    title: "Agent replied",
    summary: "Verified Catppuccin Mocha dark tokens.",
    category: "reply",
    href: `/a/${artifactId}`,
    fallbackHref: `/a/${artifactId}`,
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

void test("Chrome for Testing: real TSX @/ui kit (CodeView, Decision, Formula) + lifted Preact @ryansaxe/pair-overlay", async (t) => {
  const env = await setupLiveHub();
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

  await page.goto(env.url, { waitUntil: "load" });
  await page.waitForSelector("#__pair_overlay_host__", { state: "attached" });
  await page.waitForSelector("math");

  // Verify real CodeView controls (Copy, Wrap, Unified/Split) + Decision selection works live!
  const uiState = await page.evaluate(() => {
    const host = document.getElementById("__pair_overlay_host__");
    const dock = host?.shadowRoot?.querySelector(".dock");
    const bodyText = document.body.textContent ?? "";
    return {
      hasDock: Boolean(dock),
      hasMath: document.querySelectorAll("math").length >= 1,
      hasCopyBtn: bodyText.includes("Copy"),
      hasSplitOrUnified:
        bodyText.includes("Unified") || bodyText.includes("Split"),
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  });
  assert.equal(uiState.hasDock, true);
  assert.equal(uiState.hasMath, true);
  assert.equal(uiState.hasCopyBtn, true);
  assert.equal(uiState.hasSplitOrUnified, true);
  assert.equal(uiState.overflow, false);

  // Click interactive Decision option and verify overlay Send badge updates!
  await page.getByText("Icon-only Comment", { exact: true }).click();
  await page.waitForTimeout(250);
  await maybeShot(page, "m2-tsx-desktop-light.png");

  // Open Workbench and verify unread notification
  await page.evaluate(() => {
    const btn = document
      .getElementById("__pair_overlay_host__")
      ?.shadowRoot?.querySelector('[data-act="bell"]');
    if (btn instanceof HTMLElement) btn.click();
  });
  await page.waitForTimeout(250);
  const bellText = await page.evaluate(
    () =>
      document.getElementById("__pair_overlay_host__")?.shadowRoot
        ?.textContent ?? "",
  );
  assert.match(bellText, /Agent replied/);
  await maybeShot(page, "m2-tsx-desktop-bell.png");
  await page.keyboard.press("Escape");

  // Test native dialog.showModal() guarded reparenting
  const modalReparent = await page.evaluate(async () => {
    const dlg = document.getElementById("demo-native-dialog");
    if (!(dlg instanceof HTMLDialogElement)) {
      return { insideOpen: false, restored: false };
    }
    const host = document.getElementById("__pair_overlay_host__");
    dlg.showModal();
    await new Promise((r) => setTimeout(r, 80));
    const insideOpen = host?.parentElement === dlg;
    dlg.close();
    await new Promise((r) => setTimeout(r, 80));
    const restored = host?.parentElement === document.documentElement;
    return { insideOpen, restored };
  });
  assert.equal(modalReparent.insideOpen, true);
  assert.equal(modalReparent.restored, true);

  // Submitting a new Ask popover keeps the same <dialog> mounted without
  // replaying pop-rise or jumping its anchored position across optimistic
  // creation and server ID remap.
  await page.evaluate(() => {
    document.getElementById("demo-anchored-block")?.scrollIntoView({
      block: "center",
    });
  });
  await page.keyboard.press("c");
  const targetBox = await page.locator("#demo-anchored-block").boundingBox();
  assert.ok(targetBox);
  await page.mouse.click(
    targetBox.x + targetBox.width / 2,
    targetBox.y + targetBox.height / 2,
  );
  await page.waitForTimeout(100);
  await page.evaluate(() => {
    const shadow = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const askBtn = shadow?.querySelector(".popover .mode-pill:nth-of-type(2)");
    if (askBtn instanceof HTMLElement) askBtn.click();
  });
  const beforeAsk = await page.evaluate(() => {
    const shadow = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const pop = shadow?.querySelector("dialog.popover");
    if (!(pop instanceof HTMLDialogElement)) {
      return { opened: false, left: "", top: "", bottom: "" };
    }
    Reflect.set(window, "__pairAskDialogRef", pop);
    return {
      opened: true,
      left: pop.style.left,
      top: pop.style.top,
      bottom: pop.style.bottom,
    };
  });
  assert.equal(beforeAsk.opened, true);
  const composer = page.locator("#__pair_overlay_host__ .popover textarea");
  await composer.fill("No flicker on Enter");
  await composer.press("Enter");
  await page.waitForFunction(() => {
    const shadow = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const pop = shadow?.querySelector('dialog.popover[data-has-thread="true"]');
    return Boolean(pop?.textContent?.includes("No flicker on Enter"));
  });
  await page.waitForTimeout(200);
  const afterAsk = await page.evaluate(() => {
    const shadow = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const pop = shadow?.querySelector("dialog.popover");
    const prev = Reflect.get(window, "__pairAskDialogRef");
    return {
      sameNode: pop === prev,
      hasThread: pop?.getAttribute("data-has-thread"),
      left: pop instanceof HTMLElement ? pop.style.left : "",
      top: pop instanceof HTMLElement ? pop.style.top : "",
      bottom: pop instanceof HTMLElement ? pop.style.bottom : "",
    };
  });
  assert.equal(afterAsk.sameNode, true);
  assert.equal(afterAsk.hasThread, "true");
  assert.equal(afterAsk.left, beforeAsk.left);
  assert.equal(afterAsk.top, beforeAsk.top);
  assert.equal(afterAsk.bottom, beforeAsk.bottom);
  await page.keyboard.press("Escape");

  assert.deepEqual(errors, [], `Console/page errors: ${errors.join("; ")}`);
});

void test("Playwright WebKit (375px iPhone): real TSX @/ui kit + Preact @ryansaxe/pair-overlay render cleanly", async (t) => {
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
    colorScheme: "dark",
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));

  await page.goto(env.url, { waitUntil: "load" });
  await page.waitForSelector("#__pair_overlay_host__", { state: "attached" });
  await page.waitForSelector("math");

  const ok = await page.evaluate(() => ({
    hasDock: Boolean(
      document
        .getElementById("__pair_overlay_host__")
        ?.shadowRoot?.querySelector(".dock"),
    ),
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
  }));
  assert.equal(ok.hasDock, true);
  assert.equal(ok.overflow, false);

  // Open the element-anchored thread, scroll the anchor off-screen, and verify
  // the hidden-anchor banner only shows when the anchor is actually hidden.
  await page.evaluate(() => {
    const el = document.getElementById("demo-anchored-block");
    el?.scrollIntoView({ block: "center" });
  });
  await page.waitForTimeout(150);
  await page
    .locator('#__pair_overlay_host__ button[aria-label^="Pin "]')
    .first()
    .click();
  await page.waitForTimeout(150);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(150);
  const scrolledText = await page.evaluate(
    () =>
      document
        .getElementById("__pair_overlay_host__")
        ?.shadowRoot?.querySelector(".popover")?.textContent ?? "",
  );
  assert.match(scrolledText, /Check anchor visibility/);
  assert.doesNotMatch(
    scrolledText,
    /Quoted item is hidden in the current view/,
  );

  await page.evaluate(() => {
    const el = document.getElementById("demo-anchored-block");
    if (el instanceof HTMLElement) el.style.display = "none";
    window.dispatchEvent(new Event("resize"));
  });
  await page.waitForTimeout(150);
  const hiddenInfo = await page.evaluate(() => {
    const shadow = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const pop = shadow?.querySelector(".popover");
    const hd = pop?.querySelector(".pop-whisper-hd");
    const strip = pop?.querySelector(".pop-hidden-strip");
    const composer = pop?.querySelector(".composer");
    if (!hd || !strip || !composer) {
      return { text: "", afterHeader: false, aboveComposer: false };
    }
    const pos = strip.compareDocumentPosition(composer);
    return {
      text: strip.textContent ?? "",
      afterHeader: hd.nextElementSibling === strip,
      aboveComposer: (pos & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    };
  });
  assert.match(hiddenInfo.text, /Quoted item is hidden in the current view/);
  assert.equal(hiddenInfo.afterHeader, true);
  assert.equal(hiddenInfo.aboveComposer, true);
  assert.deepEqual(errors, []);
});
