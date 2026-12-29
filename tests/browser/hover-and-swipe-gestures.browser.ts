import assert from "node:assert/strict";
import test from "node:test";
import type { Locator, Page } from "playwright-core";
import { chromium, webkit } from "playwright-core";
import { openOverlayPage, overlay, startTestHub } from "./test-hub.ts";
import {
  DESKTOP_CHROMIUM_OPTS,
  MOBILE_WEBKIT_OPTS,
  SEARCH_INPUT,
  SHEET,
  countHeightSteps,
  gone,
  seedPairSession,
  settleFiniteOverlay,
  show,
} from "./motion-helpers.ts";

const CODEVIEW_TSX = `import { CodeView, Page, Section } from "@/ui";
export default function OverviewPage() {
  return (
    <Page title="Overview">
      <Section title="Snippet">
        <CodeView
          file="src/example.ts"
          language="ts"
          code={"export const answer = 42;\\nconsole.log(answer);\\n"}
        />
      </Section>
    </Page>
  );
}`;

async function measureBox(loc: Locator): Promise<{
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}> {
  const box = await loc.boundingBox();
  assert.ok(box, "Expected element bounding box");
  return box;
}

async function waitHoverActionsInteractive(
  page: Page,
  row: Locator,
): Promise<void> {
  await row.hover();
  const actions = row.locator(".ov-hover-actions");
  await actions.waitFor({ state: "attached", timeout: 5_000 });
  await page.waitForFunction(
    (el) => {
      if (!(el instanceof HTMLElement)) return false;
      const cs = getComputedStyle(el);
      return Number(cs.opacity) >= 0.95 && cs.pointerEvents !== "none";
    },
    await actions.elementHandle(),
    { timeout: 5_000 },
  );
}

async function isSearchInputFocused(page: Page): Promise<boolean> {
  return page.evaluate((sel) => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const input = sr?.querySelector(sel);
    return Boolean(input && sr?.activeElement === input);
  }, SEARCH_INPUT);
}

void test("Desktop hover quick-actions, Resolve Undo toast, CodeView Copy width lock, and persistent nav indicator", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-hover-desktop-",
    withPairPlugin: true,
    t,
  });
  const tools = await seedPairSession(hub, {
    id: "hover-desktop",
    title: "Desktop Interactions",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "tsx",
        content: CODEVIEW_TSX,
      },
      {
        id: "details",
        title: "Details",
        kind: "html",
        content:
          "<article><h1>Details</h1><p>Second page content.</p></article>",
      },
    ],
  });
  t.after(() => tools.releaseLeases());

  const route = "/s/hover-desktop/p/overview";
  const thread = hub.store.createThread("hover-desktop", {
    anchor: { type: "page", route, pageId: "overview" },
    text: "Desktop hover action thread",
  });
  await tools.reply_thread({
    targetId: "hover-desktop",
    threadId: thread.id,
    text: "Agent reply making this thread unread.",
  });
  // Seed a newer first thread so Desktop Inbox auto-selects row 0 while
  // "Desktop hover action thread" stays unselected and unread until hovered.
  const newerThread = hub.store.createThread("hover-desktop", {
    anchor: { type: "page", route, pageId: "overview" },
    text: "Top selected thread row",
  });
  await tools.reply_thread({
    targetId: "hover-desktop",
    threadId: newerThread.id,
    text: "Most recent thread occupies row 0.",
  });
  const noteRes = await fetch(
    `${hub.url}/__pair/api/artifacts/hover-desktop/notes`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        anchor: { kind: "page", route, pageId: "overview" },
        text: "Draft note for send hover actions",
        draft: false,
      }),
    },
  );
  assert.equal(noteRes.ok, true, "Expected draft note creation to succeed");
  hub.store.createArtifact({
    id: "offline-hover",
    title: "Offline Hover Hub",
    kind: "html",
    content: "<p>Offline hub</p>",
    archived: false,
  });
  hub.indexDb.rebuild();

  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: `${hub.url}${route}`,
    contextOptions: DESKTOP_CHROMIUM_OPTS,
  });
  if (!opened) return;
  const { page, context } = opened;
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await settleFiniteOverlay(page);

  // 1. Inbox row hover quick-actions + Mark read Spotlight focus + Resolve Undo toast
  await overlay(page, '[data-act="bell"]').click();
  await show(overlay(page, SHEET));
  await settleFiniteOverlay(page);
  assert.equal(await isSearchInputFocused(page), true);

  const inboxRow = overlay(page, ".ov-swipe-row").filter({
    hasText: "Desktop hover action thread",
  });
  await show(inboxRow);
  const inboxTitle = inboxRow.locator(".cw-row-t");
  const titleBeforeHover = await measureBox(inboxTitle);

  await waitHoverActionsInteractive(page, inboxRow);
  const markReadBtn = inboxRow.locator('.ov-hover-btn[data-tip="Mark read"]');
  const resolveBtn = inboxRow.locator('.ov-hover-btn[data-tip="Resolve"]');
  const openBtn = inboxRow.locator('.ov-hover-btn[data-tip="Open"]');
  assert.equal(await markReadBtn.isVisible(), true);
  assert.equal(await resolveBtn.isVisible(), true);
  assert.equal(await openBtn.isVisible(), true);

  const titleDuringHover = await measureBox(inboxTitle);
  assert.ok(
    Math.abs(titleDuringHover.x - titleBeforeHover.x) <= 0.5 &&
      Math.abs(titleDuringHover.width - titleBeforeHover.width) <= 0.5,
    `Inbox title shifted on hover: ${JSON.stringify(titleBeforeHover)} -> ${JSON.stringify(titleDuringHover)}`,
  );

  await markReadBtn.click();
  await page.waitForFunction(
    () => {
      const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
      const rows = Array.from(sr?.querySelectorAll(".cw-row") ?? []);
      const row = rows.find((el) =>
        el.textContent?.includes("Desktop hover action thread"),
      );
      return Boolean(row && !row.hasAttribute("data-unread"));
    },
    undefined,
    { timeout: 5_000 },
  );
  assert.equal(
    await isSearchInputFocused(page),
    true,
    "Clicking Mark read hover action must keep focus on search input",
  );

  await waitHoverActionsInteractive(page, inboxRow);
  await resolveBtn.click();
  const resolveToast = overlay(page, '.cw-resolve-toast[data-open="true"]');
  await show(resolveToast, 5_000);
  await resolveToast.locator("button", { hasText: "Undo" }).click();
  await gone(overlay(page, ".cw-resolve-toast"));
  await show(inboxRow, 5_000);
  assert.equal(
    await inboxRow.locator(".cw-row").getAttribute("data-resolved"),
    null,
    "Undo must reopen the resolved thread",
  );

  // 2. Hubs tab hover quick-actions on offline non-current hub
  await overlay(page, '.cw-tab[data-tab="hubs"]').click();
  await show(overlay(page, `${SHEET}[data-hubs="true"]`));
  await settleFiniteOverlay(page);

  const hubRow = overlay(page, ".ov-swipe-row").filter({
    has: page.locator('[data-hub-id="offline-hover"]'),
  });
  await show(hubRow);
  const hubTitle = hubRow.locator(".cw-row-t");
  const hubBefore = await measureBox(hubTitle);
  await waitHoverActionsInteractive(page, hubRow);
  assert.equal(
    await hubRow.locator('.ov-hover-btn[data-tip="Archive"]').isVisible(),
    true,
  );
  assert.equal(
    await hubRow.locator('.ov-hover-btn[data-tip="Open"]').isVisible(),
    true,
  );
  const hubAfter = await measureBox(hubTitle);
  assert.ok(
    Math.abs(hubAfter.x - hubBefore.x) <= 0.5 &&
      Math.abs(hubAfter.width - hubBefore.width) <= 0.5,
    `Hub row title shifted on hover: ${JSON.stringify(hubBefore)} -> ${JSON.stringify(hubAfter)}`,
  );

  await page.keyboard.press("Escape");
  await gone(overlay(page, SHEET));

  // 3. SendPopover draft note hover quick-actions
  await overlay(page, '.dock [data-act="send"]').click();
  await show(overlay(page, ".send-popover"));
  await settleFiniteOverlay(page);

  const notesToggle = overlay(
    page,
    '.send-popover .send-sec[data-section="notes"] .send-sec-toggle',
  );
  if ((await notesToggle.getAttribute("aria-expanded")) !== "true") {
    await notesToggle.click();
    await settleFiniteOverlay(page);
  }
  const sendNoteRow = overlay(
    page,
    ".send-popover .ov-swipe-row[data-send-note-id]",
  ).first();
  await show(sendNoteRow);
  const sendNoteText = sendNoteRow.locator(".send-row-text");
  const sendBefore = await measureBox(sendNoteText);
  await waitHoverActionsInteractive(page, sendNoteRow);
  assert.equal(
    await sendNoteRow.locator('.ov-hover-btn[data-tip="Edit"]').isVisible(),
    true,
  );
  assert.equal(
    await sendNoteRow.locator('.ov-hover-btn[data-tip="Delete"]').isVisible(),
    true,
  );
  const sendAfter = await measureBox(sendNoteText);
  assert.ok(
    Math.abs(sendAfter.x - sendBefore.x) <= 0.5 &&
      Math.abs(sendAfter.width - sendBefore.width) <= 0.5,
    `Send note text shifted on hover: ${JSON.stringify(sendBefore)} -> ${JSON.stringify(sendAfter)}`,
  );

  await page.keyboard.press("Escape");
  await gone(overlay(page, ".send-popover"));

  // 4. CodeView Copy button keeps 0px width shift
  const copyBtn = page.locator(".pk-code-copy").first();
  await show(copyBtn, 15_000);
  const beforeCopyW = (await measureBox(copyBtn)).width;
  await copyBtn.click();
  await page.waitForFunction(
    () =>
      document.querySelector(".pk-code-copy")?.getAttribute("data-copied") ===
      "true",
    undefined,
    { timeout: 5_000 },
  );
  const afterCopyW = (await measureBox(copyBtn)).width;
  assert.ok(
    Math.abs(afterCopyW - beforeCopyW) <= 0.5,
    `CodeView Copy button width shifted: ${beforeCopyW} -> ${afterCopyW}`,
  );

  // 5. Sidebar persistent .pair-nav-indicator transitions to new active item Y
  const indicator = page.locator("#pairNav .pair-nav-indicator");
  await show(indicator);
  const detailsLink = page.locator('#pairNav a[data-page-id="details"]');
  await show(detailsLink);
  const beforeIndY = (await measureBox(indicator)).y;

  const navMotion = page.evaluate(
    () =>
      new Promise<{
        sameNode: boolean;
        hadTransition: boolean;
        ys: number[];
      }>((resolve) => {
        const nav = document.getElementById("pairNav");
        const orig = nav?.querySelector(".pair-nav-indicator") ?? null;
        let sameNode = Boolean(orig);
        let hadTransition = false;
        const ys: number[] = [];
        let done = false;

        const capture = (): void => {
          const cur = nav?.querySelector(".pair-nav-indicator") ?? null;
          if (!cur || cur !== orig) sameNode = false;
          if (cur) {
            ys.push(cur.getBoundingClientRect().top);
            if (cur.getAnimations().length > 0) hadTransition = true;
          }
        };
        const onTr = (ev: Event): void => {
          if (ev.target === orig) hadTransition = true;
          capture();
        };
        nav?.addEventListener("transitionrun", onTr, true);
        nav?.addEventListener("transitionend", onTr, true);
        capture();
        const tick = (): void => {
          if (done) return;
          capture();
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        setTimeout(() => {
          done = true;
          nav?.removeEventListener("transitionrun", onTr, true);
          nav?.removeEventListener("transitionend", onTr, true);
          resolve({ sameNode, hadTransition, ys });
        }, 550);
      }),
  );
  await detailsLink.click();
  await page.waitForURL(/\/s\/hover-desktop\/p\/details/, { timeout: 10_000 });
  const navRes = await navMotion;
  assert.equal(
    navRes.sameNode,
    true,
    ".pair-nav-indicator must persist across nav",
  );
  const detailsRowY = (await measureBox(detailsLink)).y;
  const afterIndY = (await measureBox(indicator)).y;
  assert.ok(
    Math.abs(afterIndY - beforeIndY) > 10,
    `Indicator Y did not move: ${beforeIndY} -> ${afterIndY}`,
  );
  assert.ok(
    Math.abs(afterIndY - detailsRowY) <= 2,
    `Indicator did not settle on Details row: indicator=${afterIndY}, row=${detailsRowY}`,
  );
  const indSteps = countHeightSteps(navRes.ys);
  assert.ok(
    navRes.hadTransition || indSteps >= 2,
    `Indicator jumped without transitioning (steps=${indSteps}, transition=${navRes.hadTransition})`,
  );
});

async function dispatchTouchPointerDrag(
  page: Page,
  opts: {
    readonly targetSelector: string;
    readonly matchText?: string;
    readonly startX: number;
    readonly startY: number;
    readonly endX: number;
    readonly endY: number;
    readonly steps?: number;
    readonly stepDelayMs?: number;
    readonly trackBackSwipeAttr?: boolean;
  },
): Promise<{ readonly sawBackSwiping: boolean }> {
  const baseLoc = overlay(page, opts.targetSelector);
  const loc = opts.matchText
    ? baseLoc.filter({ hasText: opts.matchText }).first()
    : baseLoc.first();
  const payload = {
    startX: opts.startX,
    startY: opts.startY,
    endX: opts.endX,
    endY: opts.endY,
    steps: opts.steps ?? 10,
    stepDelayMs: opts.stepDelayMs ?? 16,
    trackBackSwipeAttr: opts.trackBackSwipeAttr ?? false,
  };
  return loc.evaluate(async (target, p) => {
    const base: PointerEventInit = {
      bubbles: true,
      composed: true,
      cancelable: true,
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
    };
    let sawBackSwiping = false;
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const pane = p.trackBackSwipeAttr ? sr?.querySelector(".cw-pane") : null;
    target.dispatchEvent(
      new PointerEvent("pointerdown", {
        ...base,
        clientX: p.startX,
        clientY: p.startY,
      }),
    );
    for (let i = 1; i <= p.steps; i += 1) {
      const frac = i / p.steps;
      const clientX = p.startX + (p.endX - p.startX) * frac;
      const clientY = p.startY + (p.endY - p.startY) * frac;
      window.dispatchEvent(
        new PointerEvent("pointermove", { ...base, clientX, clientY }),
      );
      if (pane?.getAttribute("data-back-swiping") === "true") {
        sawBackSwiping = true;
      }
      await new Promise((r) => setTimeout(r, p.stepDelayMs));
    }
    window.dispatchEvent(
      new PointerEvent("pointerup", {
        ...base,
        clientX: p.endX,
        clientY: p.endY,
      }),
    );
    return { sawBackSwiping };
  }, payload);
}

void test("Mobile 390x844 WebKit swipe-left actions (with Resolve Undo) and safe-zone detail back-swipe", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-swipe-mobile-",
    withPairPlugin: true,
    t,
  });
  const tools = await seedPairSession(hub, {
    id: "swipe-mobile",
    title: "Mobile Gestures",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content:
          "<article><h1>Mobile Gestures</h1><p>Touch surface.</p></article>",
      },
    ],
  });
  t.after(() => tools.releaseLeases());

  const route = "/s/swipe-mobile/p/overview";
  const thread = hub.store.createThread("swipe-mobile", {
    anchor: { type: "page", route, pageId: "overview" },
    text: "Mobile swipe thread item",
  });
  await tools.reply_thread({
    targetId: "swipe-mobile",
    threadId: thread.id,
    text: "Agent reply for mobile swipe test.",
  });
  hub.store.createArtifact({
    id: "swipe-mobile-offline",
    title: "Mobile Offline Hub",
    kind: "html",
    content: "<p>Offline mobile hub</p>",
    archived: false,
  });
  hub.indexDb.rebuild();

  const opened = await openOverlayPage(t, {
    engine: webkit,
    url: `${hub.url}${route}`,
    contextOptions: MOBILE_WEBKIT_OPTS,
  });
  if (!opened) return;
  const { page } = opened;
  await settleFiniteOverlay(page);

  // 1. Inbox swipe-left reveals Mark read & Resolve without auto-commit; Resolve -> Undo
  await overlay(page, '[data-act="bell"]').click();
  await show(overlay(page, SHEET));
  await settleFiniteOverlay(page);

  const inboxRow = overlay(
    page,
    '.ov-swipe-row[data-swipe-enabled="true"]',
  ).filter({
    hasText: "Mobile swipe thread item",
  });
  await show(inboxRow);
  const inboxBox = await measureBox(inboxRow);
  await dispatchTouchPointerDrag(page, {
    targetSelector: '.ov-swipe-row[data-swipe-enabled="true"] .ov-swipe-fg',
    matchText: "Mobile swipe thread item",
    startX: inboxBox.x + inboxBox.width - 24,
    startY: inboxBox.y + inboxBox.height / 2,
    endX: inboxBox.x + 30,
    endY: inboxBox.y + inboxBox.height / 2,
  });
  await settleFiniteOverlay(page);

  assert.equal(
    await inboxRow.getAttribute("data-swipe-open"),
    "true",
    "Swipe-left must open tray without auto-committing full-swipe resolve",
  );
  assert.equal(
    await overlay(page, ".cw-resolve-toast").count(),
    0,
    "Full-swipe must not auto-commit resolve on Inbox row",
  );
  const trayMarkRead = inboxRow.locator(".ov-swipe-tray .ov-swipe-act", {
    hasText: "Mark read",
  });
  const trayResolve = inboxRow.locator(".ov-swipe-tray .ov-swipe-act", {
    hasText: "Resolve",
  });
  await show(trayMarkRead);
  await show(trayResolve);

  await trayResolve.tap();
  const resolveToast = overlay(page, '.cw-resolve-toast[data-open="true"]');
  await show(resolveToast, 5_000);
  await resolveToast.locator("button", { hasText: "Undo" }).tap();
  await gone(overlay(page, ".cw-resolve-toast"));
  await show(inboxRow, 5_000);

  // 2. Hubs swipe-left on offline hub -> tap Archive -> moves to Archived with Undo toast
  await overlay(page, '.cw-tab[data-tab="hubs"]').tap();
  await show(overlay(page, `${SHEET}[data-hubs="true"]`));
  await settleFiniteOverlay(page);

  const hubRow = overlay(
    page,
    '.ov-swipe-row[data-swipe-enabled="true"]',
  ).filter({
    has: page.locator('[data-hub-id="swipe-mobile-offline"]'),
  });
  await show(hubRow);
  const hubBox = await measureBox(hubRow);
  await dispatchTouchPointerDrag(page, {
    targetSelector: '.ov-swipe-row[data-swipe-enabled="true"] .ov-swipe-fg',
    matchText: "Mobile Offline Hub",
    startX: hubBox.x + hubBox.width - 24,
    startY: hubBox.y + hubBox.height / 2,
    endX: hubBox.x + hubBox.width - 134,
    endY: hubBox.y + hubBox.height / 2,
  });
  await settleFiniteOverlay(page);

  assert.equal(await hubRow.getAttribute("data-swipe-open"), "true");
  const trayArchive = hubRow.locator(".ov-swipe-tray .ov-swipe-act", {
    hasText: "Archive",
  });
  await show(trayArchive);
  await trayArchive.tap();

  const hubToast = overlay(page, '.cw-hub-toast[data-open="true"]');
  await show(hubToast, 5_000);
  assert.ok((await hubToast.textContent())?.includes("Hub archived"));
  await gone(overlay(page, '[data-hub-id="swipe-mobile-offline"]'));
  const archivedToggle = overlay(
    page,
    '.cw-hub-sec[data-section="archived"] button[aria-expanded]',
  );
  await show(archivedToggle);
  await archivedToggle.tap();
  await show(overlay(page, '[data-hub-id="swipe-mobile-offline"]'), 5_000);

  // 3. Safe-zone detail back-swipe in Inbox
  await overlay(page, '.cw-tab[data-tab="inbox"]').tap();
  await show(inboxRow, 5_000);
  await settleFiniteOverlay(page);
  await inboxRow.locator(".cw-row").tap();
  await show(overlay(page, `${SHEET}[data-view="detail"]`));
  await settleFiniteOverlay(page);

  const pane = overlay(page, ".cw-pane");
  const paneBox = await measureBox(pane);
  const bodyY = paneBox.y + Math.min(200, paneBox.height / 2);

  // 3a. Short < 20% right drag springs back (stays on detail pane)
  const shortDrag = await dispatchTouchPointerDrag(page, {
    targetSelector: ".cw-pane",
    startX: 30,
    startY: bodyY,
    endX: 85,
    endY: bodyY,
    steps: 12,
    stepDelayMs: 25,
    trackBackSwipeAttr: true,
  });
  await settleFiniteOverlay(page);
  assert.equal(shortDrag.sawBackSwiping, true, "Inset drag should track");
  assert.equal(
    await overlay(page, SHEET).getAttribute("data-view"),
    "detail",
    "Short <20% right drag must spring back to detail pane",
  );

  // 3b. Right drag starting inside 0..12px left edge must NOT trigger back-swipe
  const edgeDrag = await dispatchTouchPointerDrag(page, {
    targetSelector: ".cw-pane",
    startX: 8,
    startY: bodyY,
    endX: 240,
    endY: bodyY,
    steps: 10,
    stepDelayMs: 16,
    trackBackSwipeAttr: true,
  });
  await settleFiniteOverlay(page);
  assert.equal(
    edgeDrag.sawBackSwiping,
    false,
    "0..12px system left edge must not activate back-swipe",
  );
  assert.equal(
    await overlay(page, SHEET).getAttribute("data-view"),
    "detail",
    "0..12px left edge drag must keep detail pane open",
  );

  // 3c. Horizontal right drag across header bar (.cw-pane-bar) returns to Inbox list
  const paneBar = overlay(page, ".cw-pane-bar");
  const barBox = await measureBox(paneBar);
  await dispatchTouchPointerDrag(page, {
    targetSelector: ".cw-pane-bar",
    startX: barBox.x + 110,
    startY: barBox.y + barBox.height / 2,
    endX: barBox.x + 300,
    endY: barBox.y + barBox.height / 2,
  });
  await show(overlay(page, `${SHEET}[data-view="list"]`), 5_000);
  await settleFiniteOverlay(page);

  // 3d. Re-open detail and verify inset band 20..56px (>= 35% width) returns to Inbox list
  await inboxRow.locator(".cw-row").tap();
  await show(overlay(page, `${SHEET}[data-view="detail"]`));
  await settleFiniteOverlay(page);

  await dispatchTouchPointerDrag(page, {
    targetSelector: ".cw-pane",
    startX: 32,
    startY: bodyY,
    endX: 220,
    endY: bodyY,
  });
  await show(overlay(page, `${SHEET}[data-view="list"]`), 5_000);
});
