import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import { chromium, webkit } from "playwright-core";
import { updateTargetStatus } from "../../packages/server/src/index.ts";
import { makeLiveLease } from "../helpers/hub.ts";
import { waitForFrames, waitForSurfaceSettled } from "./surface-settled.ts";
import {
  assertNoHorizontalOverflow,
  launchBrowserOrSkip,
  openOverlayPage,
  overlay,
  startTestHub,
} from "./test-hub.ts";

const TSX_SHOWCASE_SOURCE = `
import { Checklist, CodeView, Decision, Formula, Page, Section } from "@/ui";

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
          id="overlay-scope"
          label="Included in showcase"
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

async function setupLiveHub(
  t: TestContext,
): Promise<{ readonly url: string; readonly artifactId: string }> {
  const { hub } = await startTestHub({ prefix: "pair-overlay-ui-", t });
  const created = hub.store.createArtifact({
    title: "Real TSX Showcase",
    kind: "tsx",
    content: TSX_SHOWCASE_SOURCE,
    namespace: "artifact",
    lease: makeLiveLease("claude-code", {
      holderId: "agent-overlay",
      ttlMs: 3600_000,
    }),
  });
  const artifactId = created.id;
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
  return { url: `${hub.url}/a/${artifactId}`, artifactId };
}

void test("Chrome for Testing: real TSX @/ui kit (CodeView, Decision, Formula) + lifted Preact @ryansaxe/pair-overlay", async (t) => {
  const env = await setupLiveHub(t);
  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: env.url,
    contextOptions: {
      viewport: { width: 1280, height: 860 },
      colorScheme: "light",
    },
    collectConsoleErrors: true,
  });
  if (!opened) return;
  const { page, errors } = opened;
  await page.waitForSelector("math");

  const bodyText = (await page.locator("body").textContent()) ?? "";
  assert.ok((await page.locator("math").count()) >= 1);
  assert.match(bodyText, /Copy/);
  assert.match(bodyText, /Unified|Split/);
  await assertNoHorizontalOverflow(page, "overlay desktop light");

  await page.getByText("Icon-only Comment", { exact: true }).click();
  await page.waitForFunction(() =>
    Boolean(
      document.querySelector<HTMLInputElement>('input[value="icon"]')?.checked,
    ),
  );

  // Open Workbench and verify unread notification
  await overlay(page, '[data-act="bell"]').click();
  await overlay(page, ".sheet.cw")
    .filter({ hasText: "Agent replied" })
    .waitFor();
  await page.keyboard.press("Escape");

  // Native dialog.showModal() guarded reparenting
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
    return {
      insideOpen,
      restored: host?.parentElement === document.documentElement,
    };
  });
  assert.deepEqual(modalReparent, { insideOpen: true, restored: true });

  // Submitting a new Ask popover keeps the same <dialog> mounted without jumping
  await page
    .locator("#demo-anchored-block")
    .evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.keyboard.press("c");
  const targetBox = await page.locator("#demo-anchored-block").boundingBox();
  assert.ok(targetBox);
  await page.mouse.click(
    targetBox.x + targetBox.width / 2,
    targetBox.y + targetBox.height / 2,
  );
  await overlay(page, "dialog.popover").waitFor({ state: "visible" });
  await overlay(page, ".popover .mode-pill:nth-of-type(2)").click();
  const beforeAsk = await overlay(page, "dialog.popover").evaluate((pop) => {
    Reflect.set(window, "__pairAskDialogRef", pop);
    return {
      left: pop.style.left,
      top: pop.style.top,
      bottom: pop.style.bottom,
    };
  });
  const composer = overlay(page, ".popover textarea");
  await composer.fill("No flicker on Enter");
  await composer.press("Enter");
  await overlay(page, 'dialog.popover[data-has-thread="true"]')
    .filter({ hasText: "No flicker on Enter" })
    .waitFor();
  await waitForSurfaceSettled(overlay(page, ".popover"));
  const afterAsk = await overlay(page, "dialog.popover").evaluate((pop) => ({
    sameNode: pop === Reflect.get(window, "__pairAskDialogRef"),
    hasThread: pop.getAttribute("data-has-thread"),
    left: pop.style.left,
    top: pop.style.top,
    bottom: pop.style.bottom,
  }));
  assert.deepEqual(afterAsk, {
    sameNode: true,
    hasThread: "true",
    ...beforeAsk,
  });
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, [], `Console/page errors: ${errors.join("; ")}`);
});

void test("Playwright WebKit (375px iPhone): real TSX @/ui kit + Preact @ryansaxe/pair-overlay render cleanly", async (t) => {
  const env = await setupLiveHub(t);
  const opened = await openOverlayPage(t, {
    engine: webkit,
    url: env.url,
    contextOptions: {
      viewport: { width: 375, height: 812 },
      colorScheme: "dark",
    },
  });
  if (!opened) return;
  const { page, errors } = opened;
  await page.waitForSelector("math");
  await assertNoHorizontalOverflow(page, "overlay 375px webkit");

  await page
    .locator("#demo-anchored-block")
    .evaluate((el) => el.scrollIntoView({ block: "center" }));
  const cornerTrigger = overlay(page, "button.mark-corner-trigger").first();
  await cornerTrigger.waitFor({ state: "visible" });
  await cornerTrigger.click();
  await overlay(page, ".popover").waitFor({ state: "visible" });
  await page.evaluate(() => window.scrollTo(0, 0));
  await waitForFrames(page, 3);
  const scrolledText = (await overlay(page, ".popover").textContent()) ?? "";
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
  await overlay(page, ".pop-hidden-strip").waitFor({
    state: "visible",
    timeout: 5_000,
  });
  const hiddenInfo = await overlay(page, ".popover").evaluate((pop) => {
    const hd = pop.querySelector(".pop-whisper-hd");
    const strip = pop.querySelector(".pop-hidden-strip");
    const composer = pop.querySelector(".composer");
    if (!hd || !strip || !composer) {
      return { text: "", afterHeader: false, aboveComposer: false };
    }
    return {
      text: strip.textContent ?? "",
      afterHeader: hd.nextElementSibling === strip,
      aboveComposer:
        (strip.compareDocumentPosition(composer) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
        0,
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

  hub.store.createArtifact({
    id: "scroll-marks-test",
    title: "Scroll & Marks Test",
    kind: "html",
    content: html,
    namespace: "artifact",
  });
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

  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: `${hub.url}/a/scroll-marks-test`,
    contextOptions: { viewport: { width: 1280, height: 800 } },
    waitUntil: "networkidle",
    waitForDock: false,
  });
  if (!opened) return;
  const { page } = opened;
  page.setDefaultTimeout(5000);
  await overlay(page, "button.mark-corner-trigger").first().waitFor();

  const clipInfo = await page.evaluate(() => {
    const host = document.getElementById("__pair_overlay_host__");
    const pane = document.getElementById("pane");
    const clip = host?.shadowRoot?.querySelector(".pins-scroll-clip");
    if (!host || !pane || !clip) return null;
    return {
      nonModalHijackedTopLayer: host.hasAttribute("popover"),
      clipTop: Math.round(clip.getBoundingClientRect().top),
      paneTop: Math.round(pane.getBoundingClientRect().top),
      clipHeight: Math.round(clip.getBoundingClientRect().height),
      paneClientHeight: pane.clientHeight,
    };
  });
  assert.ok(clipInfo);
  assert.equal(clipInfo.nonModalHijackedTopLayer, false);
  assert.equal(clipInfo.clipTop, clipInfo.paneTop);
  assert.equal(clipInfo.clipHeight, clipInfo.paneClientHeight);

  const markInfo = await page.evaluate(
    ({ id2, id3 }) => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      const c2 = document.getElementById("c2");
      const c3 = document.getElementById("c3");
      const mark2 = sr?.querySelector(`.mark-frame[data-mark-ids*="${id2}"]`);
      const mark3 = sr?.querySelector(`.mark-frame[data-mark-id="${id3}"]`);
      const badge2 = mark2?.querySelector(".mark-corner-trigger");
      if (!c2 || !c3 || !mark2 || !mark3 || !badge2) return null;
      return {
        mark2BoxShadow: window.getComputedStyle(mark2).boxShadow,
        mark2Count: badge2.getAttribute("data-count"),
        mark2DeltaHeight: Math.round(
          mark2.getBoundingClientRect().height -
            c2.getBoundingClientRect().height,
        ),
        mark3DeltaHeight: Math.round(
          mark3.getBoundingClientRect().height -
            c3.getBoundingClientRect().height,
        ),
      };
    },
    { id2: thr1.id, id3: thr3.id },
  );
  assert.deepEqual(markInfo, {
    mark2BoxShadow: "none",
    mark2Count: "3",
    mark2DeltaHeight: 0,
    mark3DeltaHeight: 0,
  });

  // Inner-scroll advance locks to -220px on the compositor frame
  const syncCheck = await page.evaluate(async (id2) => {
    const pane = document.getElementById("pane");
    const c2 = document.getElementById("c2");
    const mark2 = document
      .getElementById("__pair_overlay_host__")
      ?.shadowRoot?.querySelector(`.mark-frame[data-mark-ids*="${id2}"]`);
    if (!pane || !c2 || !mark2) return { before: 999, afterFrame: 999 };
    const delta = () =>
      Math.round(
        mark2.getBoundingClientRect().top - c2.getBoundingClientRect().top,
      );
    const before = delta();
    pane.scrollTop = 220;
    await new Promise((r) =>
      requestAnimationFrame(() => requestAnimationFrame(r)),
    );
    return { before, afterFrame: delta() };
  }, thr1.id);
  assert.deepEqual(syncCheck, { before: 0, afterFrame: 0 });

  // Clicking grouped "3" bubble opens CommentsDrawer filtered to #c2
  await page.locator("#pane").evaluate((el) => {
    el.scrollTop = 180;
  });
  await overlay(page, 'button.mark-corner-trigger[data-count="3"]').click();
  const rows = overlay(page, ".comments-drawer .cd-row");
  await rows.nth(2).waitFor({ state: "visible" });
  const drawer = overlay(page, ".comments-drawer");
  assert.equal(await drawer.getAttribute("aria-label"), "Comments");
  assert.equal(
    await drawer.locator(".cd-hd-filter-in").getAttribute("placeholder"),
    "Filter 3 comments…",
  );
  assert.equal(await rows.count(), 3);
  assert.equal(await drawer.locator(".cd-status, .cd-show-all").count(), 0);

  await rows.filter({ hasText: "Second thread on Card 2" }).click();
  await overlay(page, ".popover")
    .filter({ hasText: "Second thread on Card 2" })
    .waitFor();
});

void test("390px WebKit: toggling Note and Ask in Composer keeps textarea focus and prevents mobile popover from jumping", async (t) => {
  const { hub } = await startTestHub({ prefix: "pair-mode-focus-", t });
  const artifact = hub.store.createArtifact({
    title: "Mobile composer focus",
    kind: "html",
    content: "<!doctype html><html><body><p>Sample content</p></body></html>",
    namespace: "artifact",
  });
  const opened = await openOverlayPage(t, {
    engine: webkit,
    url: `${hub.url}/a/${artifact.id}`,
    contextOptions: {
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    },
    waitUntil: "networkidle",
    waitForDock: false,
  });
  if (!opened) return;
  const { page } = opened;

  await overlay(page, "[data-act='general']").click();
  const popover = overlay(page, ".popover");
  const textarea = overlay(page, ".popover textarea");
  await textarea.waitFor();
  await waitForSurfaceSettled(popover);
  await textarea.fill("Drafting a comment");

  const readState = () =>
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
  assert.ok(before.top >= 0 && before.top <= 2 && before.bottom < 320);

  await overlay(page, ".popover .mode-pill:nth-of-type(2)").tap();
  await overlay(page, '.popover[data-mode="ask"]').waitFor();
  const afterAsk = await readState();
  assert.equal(afterAsk.mode, "ask");
  assert.equal(afterAsk.focused, true);
  assert.equal(afterAsk.top, before.top);

  await overlay(page, ".popover .mode-pill:nth-of-type(1)").tap();
  await overlay(page, '.popover[data-mode="note"]').waitFor();
  const afterNote = await readState();
  assert.deepEqual(afterNote, {
    mode: "note",
    focused: true,
    top: before.top,
    bottom: before.bottom,
  });
});

void test("Cross-hub Inbox shows live working status + unified Composer, and Hubs tab shows Working alongside unread replies", async (t) => {
  const { hub } = await startTestHub({ prefix: "pair-v1-inbox-parity-", t });
  const lease = makeLiveLease("Claude Code", {
    holderId: "agent-parity",
    ttlMs: 3600_000,
  });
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
  for (const [q, a] of [
    ["Waiting for cross-hub update", "Initial agent reply"],
    ["Second cross-hub thread", "Second agent reply"],
  ] as const) {
    const th = hub.store.createThread(otherArt.id, {
      anchor: { type: "page" },
      text: q,
    });
    hub.store.addThreadMessage(otherArt.id, th.id, {
      author: "agent",
      text: a,
    });
  }
  const activeThread = hub.store.createThread(otherArt.id, {
    anchor: { type: "page" },
    text: "Please check cross-hub working row",
  });

  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: `${hub.url}/a/${currentArt.id}`,
    contextOptions: { viewport: { width: 1280, height: 800 } },
  });
  if (!opened) return;
  const { page } = opened;

  updateTargetStatus(hub, otherArt.id, {
    threadId: activeThread.id,
    state: "running",
    text: "Running cross-hub check",
  });

  await overlay(page, '[data-act="bell"]').click();
  await overlay(page, ".sheet.cw").waitFor();
  await overlay(page, '.cw-tab[data-tab="waiting"]').click();
  await overlay(
    page,
    `.cw-row[data-flip-key="thread:${otherArt.id}:${activeThread.id}"]`,
  ).click();
  const workingRow = overlay(page, '.cw-pane .msg-stage[data-phase="working"]');
  await workingRow.waitFor({ state: "visible" });
  assert.match(await workingRow.innerText(), /Running cross-hub check/);
  assert.equal(await workingRow.locator(".msg-stage-chev").count(), 1);

  const composer = overlay(page, ".cw-reply .composer");
  assert.equal(await composer.getAttribute("data-compact"), null);
  const taBox = await overlay(
    page,
    ".cw-reply .composer-scroll textarea",
  ).boundingBox();
  const footerBox = await overlay(
    page,
    ".cw-reply .composer-footer .composer-bar",
  ).boundingBox();
  assert.ok(taBox && footerBox && footerBox.y >= taBox.y + taBox.height - 2);

  await overlay(page, '.cw-tab[data-tab="hubs"]').click();
  const otherHubRow = overlay(
    page,
    `.cw-hub-row[data-hub-id="${otherArt.id}"]`,
  );
  await otherHubRow.waitFor({ state: "visible" });
  await otherHubRow.click();
  assert.equal(await otherHubRow.locator(".cw-hub-working-tag").count(), 1);
  assert.match(await otherHubRow.innerText(), /Running cross-hub check/);
  assert.match(
    (await otherHubRow.locator(".cw-hub-trail").textContent()) ?? "",
    /^[12] repl(?:y|ies)$/,
  );
  const statusStrip = overlay(page, ".cw-pane .cw-hub-status-strip.is-working");
  await statusStrip.waitFor({ state: "visible" });
  assert.match(await statusStrip.innerText(), /Working/);
  assert.match(await statusStrip.innerText(), /Running cross-hub check/);
});

void test("rapid typing in @/ui Input with 200ms delayed /inputs echoes preserves 100% of characters", async (t) => {
  const { hub } = await startTestHub({ prefix: "pair-rapid-typing-", t });
  const browser = await launchBrowserOrSkip(t, chromium);
  if (!browser) return;

  const art = hub.store.createArtifact({
    title: "Rapid Typing Harness",
    kind: "tsx",
    content: `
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
`,
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  await page.route("**/__pair/api/artifacts/*/inputs", async (route) => {
    await new Promise((r) => setTimeout(r, 200));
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
      return (
        (raw && typeof raw === "object" && "value" in raw ? raw.value : raw) ===
        expected
      );
    },
    { baseUrl: hub.url, id: art.id, expected: phrase },
    { timeout: 10_000 },
  );
  assert.equal(await input.inputValue(), phrase);
});
