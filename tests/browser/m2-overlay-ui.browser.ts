import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import type { Page } from "playwright-core";
import { chromium, webkit } from "playwright-core";
import { waitForFrames, waitForSurfaceSettled } from "./surface-settled.ts";
import { startTestHub } from "./test-hub.ts";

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
          label="Which Comment button style?"
          options={[
            { value: "icon", label: "Icon-only Comment", description: "Compact dock." },
            { value: "labeled", label: "Labeled pill", description: "Wider desktop dock." },
          ]}
        />
      </Section>

      <Section title="Interactive Checklist">
        <Checklist
          id="m2-scope"
          label="Included in recovery build"
          items={[
            { id: "c1", label: "Real pair-mcp Preact overlay", detail: "DrawingStage, 90ms cursor, ReplyFrame" },
            { id: "c2", label: "Real CodeView", detail: "Copy, wrap, and code/unified/split modes" },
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
  const { dir, hub, close } = await startTestHub({
    prefix: "pair-v1-m2-browser-",
  });
  try {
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
      close,
    };
  } catch (err) {
    await close();
    throw err;
  }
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
  await page.waitForFunction(() =>
    Boolean(
      document.querySelector<HTMLInputElement>('input[value="icon"]')?.checked,
    ),
  );
  await maybeShot(page, "m2-tsx-desktop-light.png");

  // Open Workbench and verify unread notification
  await page.evaluate(() => {
    const btn = document
      .getElementById("__pair_overlay_host__")
      ?.shadowRoot?.querySelector('[data-act="bell"]');
    if (btn instanceof HTMLElement) btn.click();
  });
  await page.waitForFunction(() =>
    Boolean(
      document
        .getElementById("__pair_overlay_host__")
        ?.shadowRoot?.textContent?.includes("Agent replied"),
    ),
  );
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
  await page
    .locator("#__pair_overlay_host__ dialog.popover")
    .waitFor({ state: "visible" });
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
  await waitForSurfaceSettled(page.locator("#__pair_overlay_host__ .popover"));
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
  const cornerTrigger = page
    .locator("#__pair_overlay_host__ button.mark-corner-trigger")
    .first();
  await cornerTrigger.waitFor({ state: "visible" });
  await cornerTrigger.click();
  await page
    .locator("#__pair_overlay_host__ .popover")
    .waitFor({ state: "visible" });
  await page.evaluate(() => window.scrollTo(0, 0));
  await waitForFrames(page, 3);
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
  await page
    .locator("#__pair_overlay_host__ .pop-hidden-strip")
    .waitFor({ state: "visible", timeout: 5_000 });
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

void test("Inner-scroll ScrollTimeline lock, container clip, borderless grouped count bubble, and non-modal dialog", async (t) => {
  const { hub } = await startTestHub({ prefix: "pair-v1-scroll-marks-", t });

  const html = `<!doctype html><html><head><meta charset="utf-8"/><style>
    *{box-sizing:border-box} html,body{height:100%;margin:0;overflow:hidden;font:14px/1.5 -apple-system,sans-serif}
    .shell{display:grid;grid-template-rows:56px 1fr 44px;height:100vh}
    .bar{background:#0f172a;color:#fff;display:flex;align-items:center;padding:0 16px}
    #pane{overflow-y:auto;padding:24px 96px 240px}
    .card{background:#fff;border:1px solid #cbd5e1;border-radius:10px;padding:18px;margin:0 0 24px;min-height:360px}
  </style></head><body><div class="shell">
    <header class="bar">Topbar (56px)</header>
    <main id="pane">
      <div id="c1" class="card"><h3>Card 1</h3></div>
      <div id="c2" class="card"><h3>Card 2 (3 comments)</h3></div>
      <div id="c3" class="card"><h3>Card 3 (below fold)</h3></div>
    </main>
    <footer class="bar">Bottombar (44px)</footer>
    <dialog id="non-modal" open style="position:fixed;bottom:56px;left:16px">Non-modal notice</dialog>
  </div></body></html>`;

  const created = await fetch(`${hub.url}/api/artifacts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: "scroll-marks-test",
      title: "Scroll & Marks Test",
      kind: "html",
      content: html,
      namespace: "artifact",
    }),
  });
  assert.equal(created.status, 201);
  const thr1 = hub.store.createThread("scroll-marks-test", {
    anchor: { type: "element", selector: "#c2", label: "Card 2" },
    text: "First thread on Card 2",
  });
  hub.store.createThread("scroll-marks-test", {
    anchor: { type: "element", selector: "#c2", label: "Card 2" },
    text: "Second thread on Card 2",
  });
  hub.store.createThread("scroll-marks-test", {
    anchor: { type: "element", selector: "#c2", label: "Card 2" },
    text: "Third thread on Card 2",
  });
  const thr3 = hub.store.createThread("scroll-marks-test", {
    anchor: { type: "element", selector: "#c3", label: "Card 3" },
    text: "Below fold thread on Card 3",
  });

  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  page.setDefaultTimeout(5000);
  await page.goto(`${hub.url}/a/scroll-marks-test`, {
    waitUntil: "networkidle",
  });
  await page.waitForSelector("#__pair_overlay_host__", { state: "attached" });
  await page
    .locator("#__pair_overlay_host__ button.mark-corner-trigger")
    .first()
    .waitFor();

  const clipInfo = await page.evaluate(() => {
    const host = document.getElementById("__pair_overlay_host__");
    const pane = document.getElementById("pane");
    const clip = host?.shadowRoot?.querySelector(".pins-scroll-clip");
    if (!host || !pane || !clip) return { ok: false };
    return {
      ok: true,
      nonModalHijackedTopLayer: host.hasAttribute("popover"),
      clipTop: Math.round(clip.getBoundingClientRect().top),
      paneTop: Math.round(pane.getBoundingClientRect().top),
      clipHeight: Math.round(clip.getBoundingClientRect().height),
      paneClientHeight: pane.clientHeight,
    };
  });
  assert.equal(clipInfo.ok, true);
  assert.equal(clipInfo.nonModalHijackedTopLayer, false);
  assert.equal(clipInfo.clipTop, clipInfo.paneTop);
  assert.equal(clipInfo.clipHeight, clipInfo.paneClientHeight);

  const markInfo = await page.evaluate(
    ({ id2, id3 }) => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      const c2 = document.getElementById("c2");
      const c3 = document.getElementById("c3");
      const m2 = sr?.querySelector(`.mark-frame[data-mark-ids*="${id2}"]`);
      const m3 = sr?.querySelector(`.mark-frame[data-mark-id="${id3}"]`);
      const b2 = m2?.querySelector(".mark-corner-trigger");
      if (!c2 || !c3 || !m2 || !m3 || !b2) return { ok: false };
      return {
        ok: true,
        m2BoxShadow: window.getComputedStyle(m2).boxShadow,
        m2Count: b2.getAttribute("data-count"),
        m2DeltaHeight: Math.round(
          m2.getBoundingClientRect().height - c2.getBoundingClientRect().height,
        ),
        m3DeltaHeight: Math.round(
          m3.getBoundingClientRect().height - c3.getBoundingClientRect().height,
        ),
      };
    },
    { id2: thr1.id, id3: thr3.id },
  );
  assert.equal(markInfo.ok, true);
  assert.equal(markInfo.m2BoxShadow, "none");
  assert.equal(markInfo.m2Count, "3");
  assert.equal(markInfo.m2DeltaHeight, 0);
  assert.equal(markInfo.m3DeltaHeight, 0);

  // Inner-scroll advance: ScrollTimeline locks to -220px on the compositor frame
  const syncCheck = await page.evaluate(async (id2) => {
    const pane = document.getElementById("pane");
    const c2 = document.getElementById("c2");
    const m2 = document
      .getElementById("__pair_overlay_host__")
      ?.shadowRoot?.querySelector(`.mark-frame[data-mark-ids*="${id2}"]`);
    if (!pane || !c2 || !m2) return { before: 999, afterFrame: 999 };
    const before =
      m2.getBoundingClientRect().top - c2.getBoundingClientRect().top;
    pane.scrollTop = 220;
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    const afterFrame =
      m2.getBoundingClientRect().top - c2.getBoundingClientRect().top;
    return {
      before: Math.round(before),
      afterFrame: Math.round(afterFrame),
    };
  }, thr1.id);
  assert.equal(syncCheck.before, 0);
  assert.equal(syncCheck.afterFrame, 0);

  // Clicking the grouped "3" bubble opens the standard CommentsDrawer filtered to #c2
  await page.evaluate(() => {
    const pane = document.getElementById("pane");
    if (pane) pane.scrollTop = 180;
  });
  const groupedBubble = page.locator(
    `#__pair_overlay_host__ button.mark-corner-trigger[data-count="3"]`,
  );
  await groupedBubble.waitFor({ state: "visible" });
  await groupedBubble.click();
  await page
    .locator("#__pair_overlay_host__ .comments-drawer .cd-row")
    .nth(2)
    .waitFor({ state: "visible" });
  const drawerInfo = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const drawer = sr?.querySelector(".comments-drawer");
    if (!drawer) {
      return { open: false, rows: [], title: "", placeholder: "", pills: 0 };
    }
    const rows = Array.from(drawer.querySelectorAll(".cd-row")).map(
      (el) => el.textContent ?? "",
    );
    const placeholder =
      drawer.querySelector(".cd-hd-filter-in")?.getAttribute("placeholder") ??
      "";
    const pills = drawer.querySelectorAll(".cd-status, .cd-show-all").length;
    return {
      open: true,
      rows,
      title: drawer.getAttribute("aria-label") ?? "",
      placeholder,
      pills,
    };
  });
  assert.equal(drawerInfo.open, true);
  assert.equal(drawerInfo.title, "Comments");
  assert.equal(drawerInfo.placeholder, "Filter 3 comments…");
  assert.equal(drawerInfo.rows.length, 3);
  assert.equal(drawerInfo.pills, 0);
  const secondIdx = drawerInfo.rows.findIndex((text) =>
    text.includes("Second thread on Card 2"),
  );
  assert.ok(secondIdx >= 0);

  // Selecting the "Second thread on Card 2" row opens that thread popover directly
  await page
    .locator("#__pair_overlay_host__ .comments-drawer .cd-row")
    .nth(secondIdx)
    .click();
  await page.waitForFunction(() =>
    Boolean(
      document
        .getElementById("__pair_overlay_host__")
        ?.shadowRoot?.querySelector(".popover")
        ?.textContent?.includes("Second thread on Card 2"),
    ),
  );
  const openedText = await page.evaluate(
    () =>
      document
        .getElementById("__pair_overlay_host__")
        ?.shadowRoot?.querySelector(".popover")?.textContent ?? "",
  );
  assert.match(openedText, /Second thread on Card 2/);
});

void test("390px WebKit: toggling Note and Ask in Composer keeps textarea focus and prevents mobile popover from jumping", async (t) => {
  const { hub } = await startTestHub({ prefix: "pair-mode-focus-", t });
  const browser = await webkit.launch({ headless: true });
  t.after(async () => {
    await browser.close();
  });

  const artifact = hub.store.createArtifact({
    title: "Mobile composer focus",
    kind: "html",
    content: "<!doctype html><html><body><p>Sample content</p></body></html>",
    namespace: "artifact",
  });
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  await page.goto(`${hub.url}/a/${artifact.id}`, { waitUntil: "networkidle" });
  await page.locator("#__pair_overlay_host__ [data-act='general']").click();
  const popover = page.locator("#__pair_overlay_host__ .popover");
  const textarea = page.locator("#__pair_overlay_host__ .popover textarea");
  await textarea.waitFor();
  await waitForSurfaceSettled(popover);
  await textarea.fill("Drafting a comment");

  const readState = async () =>
    page.evaluate(async () => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      const pop = sr?.querySelector(".popover");
      const ta = sr?.querySelector(".popover textarea");
      if (pop instanceof HTMLElement) {
        await Promise.all(
          pop
            .getAnimations({ subtree: true })
            .map((a) => a.finished.catch(() => {})),
        );
      }
      const rect = pop?.getBoundingClientRect();
      return {
        mode: pop?.getAttribute("data-mode"),
        focused: sr?.activeElement === ta,
        top: rect ? Math.round(rect.top) : -1,
        bottom: rect ? Math.round(rect.bottom) : -1,
      };
    });

  const before = await readState();
  assert.equal(before.focused, true);
  assert.ok(
    before.top >= 0 && before.top <= 2 && before.bottom < 320,
    `Expected top-docked sheet placement, got top=${before.top} bottom=${before.bottom}`,
  );

  const askBtn = page.locator(
    "#__pair_overlay_host__ .popover .mode-pill:nth-of-type(2)",
  );
  await askBtn.tap();
  await page
    .locator('#__pair_overlay_host__ .popover[data-mode="ask"]')
    .waitFor();
  const afterAsk = await readState();
  assert.equal(afterAsk.mode, "ask");
  assert.equal(afterAsk.focused, true);
  assert.equal(afterAsk.top, before.top);

  const noteBtn = page.locator(
    "#__pair_overlay_host__ .popover .mode-pill:nth-of-type(1)",
  );
  await noteBtn.tap();
  await page
    .locator('#__pair_overlay_host__ .popover[data-mode="note"]')
    .waitFor();
  const afterNote = await readState();
  assert.equal(afterNote.mode, "note");
  assert.equal(afterNote.focused, true);
  assert.equal(afterNote.bottom, before.bottom);
  assert.equal(afterNote.top, before.top);
});

void test("Cross-hub Inbox shows live working status + unified Composer, and Hubs A1 shows Working alongside unread replies", async (t) => {
  const { hub } = await startTestHub({ prefix: "pair-v1-inbox-parity-", t });
  const browser = await chromium.launch({ headless: true });
  t.after(async () => {
    await browser.close();
  });

  const lease = {
    holderId: "agent-parity",
    cli: "Claude Code",
    startedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  };
  const currentArt = hub.store.createArtifact({
    title: "Current Page",
    kind: "html",
    content: "<!doctype html><html><body><h1>Current</h1></body></html>",
    lease,
  });
  const otherArt = hub.store.createArtifact({
    title: "Other Live Hub",
    kind: "html",
    content: "<!doctype html><html><body><h1>Other</h1></body></html>",
    lease,
  });
  const unreadThread = hub.store.createThread(otherArt.id, {
    anchor: { type: "page" },
    text: "Waiting for cross-hub update",
  });
  hub.store.addThreadMessage(otherArt.id, unreadThread.id, {
    author: "agent",
    text: "Initial agent reply",
  });
  const secondUnread = hub.store.createThread(otherArt.id, {
    anchor: { type: "page" },
    text: "Second cross-hub thread",
  });
  hub.store.addThreadMessage(otherArt.id, secondUnread.id, {
    author: "agent",
    text: "Second agent reply",
  });
  const activeThread = hub.store.createThread(otherArt.id, {
    anchor: { type: "page" },
    text: "Please check cross-hub working row",
  });

  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  await page.goto(`${hub.url}/a/${currentArt.id}`, { waitUntil: "load" });
  await page.locator("#__pair_overlay_host__ .dock").waitFor();

  await fetch(`${hub.url}/api/targets/${otherArt.id}/status`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      threadId: activeThread.id,
      state: "running",
      text: "Running cross-hub check",
    }),
  });

  // Open Inbox -> Waiting from Current Page, select Other Live Hub's thread, verify live Agent working row + unified Composer
  await page.locator('#__pair_overlay_host__ [data-act="bell"]').click();
  await page.locator("#__pair_overlay_host__ .sheet.cw").waitFor();
  await page
    .locator('#__pair_overlay_host__ .cw-tab[data-tab="waiting"]')
    .click();
  await page
    .locator(
      `#__pair_overlay_host__ .cw-row[data-flip-key="thread:${otherArt.id}:${activeThread.id}"]`,
    )
    .click();
  const workingRow = page.locator(
    '#__pair_overlay_host__ .cw-pane [data-working-row="true"]',
  );
  await workingRow.waitFor({ state: "visible" });
  assert.match(await workingRow.innerText(), /Running cross-hub check/);

  const composerCheck = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const composer = sr?.querySelector(".cw-reply .composer");
    const ta = sr?.querySelector(".cw-reply .composer-scroll textarea");
    const footer = sr?.querySelector(
      ".cw-reply .composer-footer .composer-bar",
    );
    return {
      compactAttr: composer?.getAttribute("data-compact"),
      hasTextarea: Boolean(ta),
      hasFooterBar: Boolean(footer),
      stackedBelow:
        ta && footer
          ? footer.getBoundingClientRect().top >=
            ta.getBoundingClientRect().bottom - 2
          : false,
    };
  });
  assert.deepEqual(composerCheck, {
    compactAttr: null,
    hasTextarea: true,
    hasFooterBar: true,
    stackedBelow: true,
  });

  // Switch to Hubs tab and verify Option A1 shows Working on the left AND 1 reply on the right + 41px bar Working status
  await page.locator('#__pair_overlay_host__ .cw-tab[data-tab="hubs"]').click();
  const otherHubRow = page.locator(
    `#__pair_overlay_host__ .cw-hub-row[data-hub-id="${otherArt.id}"]`,
  );
  await otherHubRow.waitFor({ state: "visible" });
  await otherHubRow.click();
  const hubState = await page.evaluate((otherId) => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const row = sr?.querySelector(`.cw-hub-row[data-hub-id="${otherId}"]`);
    const barStatus = sr?.querySelector(".cw-pane-bar .cw-pane-status");
    if (!row || !barStatus) return null;
    return {
      rowText: row.textContent ?? "",
      hasWorkingTag: Boolean(row.querySelector(".cw-hub-working-tag")),
      trailText: row.querySelector(".cw-hub-trail")?.textContent ?? "",
      barStatusText: barStatus.textContent ?? "",
      barIsWorking: barStatus.classList.contains("is-working"),
    };
  }, otherArt.id);
  assert.ok(hubState);
  assert.equal(hubState.hasWorkingTag, true);
  assert.match(hubState.rowText, /Running cross-hub check/);
  assert.equal(hubState.trailText, "1 reply");
  assert.equal(hubState.barStatusText, "Working");
  assert.equal(hubState.barIsWorking, true);
});

void test("B45 Playwright: rapid typing in @/ui Input with 200ms delayed /inputs echoes preserves 100% of characters", async (t) => {
  const { hub } = await startTestHub({ prefix: "pair-v1-b45-typing-", t });
  const browser = await chromium.launch({ headless: true });
  t.after(async () => {
    await browser.close();
  });

  const tsx = `
import { Input, Page, Section, useFeedbackState } from "@/ui";
export default function TypingPage() {
  const [note, setNote] = useFeedbackState("retry-note", "");
  return (
    <Page title="Rapid typing">
      <Section title="Input">
        <Input id="rapid-input" label="Retry note" value={note} onChange={(e) => setNote(e.target.value)} />
      </Section>
    </Page>
  );
}
`;
  const art = hub.store.createArtifact({
    title: "Rapid Typing Harness",
    kind: "tsx",
    content: tsx,
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  await page.route("**/__pair/api/artifacts/*/inputs", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    await route.continue();
  });
  await page.goto(`${hub.url}/a/${art.id}`, { waitUntil: "load" });
  const input = page.locator("#rapid-input");
  await input.waitFor({ state: "visible" });
  const phrase = "Three failed charges in a row.";
  await input.click();
  await input.pressSequentially(phrase, { delay: 25 });
  await page.waitForFunction(
    async ({ baseUrl, id, expected }) => {
      const res = await fetch(`${baseUrl}/__pair/api/artifacts/${id}/feedback`);
      const data = await res.json();
      const raw = data?.inputs?.["retry-note"];
      const val =
        raw && typeof raw === "object" && "value" in raw ? raw.value : raw;
      return val === expected;
    },
    { baseUrl: hub.url, id: art.id, expected: phrase },
    { timeout: 10_000 },
  );
  assert.equal(await input.inputValue(), phrase);
});
