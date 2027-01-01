import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import {
  gone,
  seedPairSession,
  settleFiniteOverlay,
  show,
} from "./motion-helpers.ts";
import { launchBrowserOrSkip, overlay, startTestHub } from "./test-hub.ts";

const HUMAN_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

void test("Desktop Chromium (1280x800): Action-Only Bell, Round Ready, Proposal dwell, and Scratch/Attached/Bulk Archive + Undo", async (t) => {
  const { hub, sessions } = await startTestHub({
    prefix: "pair-inbox-notify-",
    withPairPlugin: true,
    t,
  });
  assert.ok(sessions);
  const tools = await seedPairSession(hub, {
    id: "ws-parent",
    title: "Parent Session",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: "<h1>R1</h1>",
      },
    ],
  });
  t.after(() => tools.releaseLeases());

  sessions.createProposal("ws-parent", {
    title: "Keep proposal undecided",
    delivers: "Stays in Waiting on you after dwell.",
    recommend: "here",
  });
  const qThread = hub.store.createThread("ws-parent", {
    anchor: { type: "page", route: "/s/ws-parent/agreed" },
    text: "Should we enable caching?",
  });
  await tools.reply_thread({
    targetId: "ws-parent",
    threadId: qThread.id,
    text: "Yes, enable caching by default.",
  });
  const review = hub.store.createFeedback("ws-parent", {
    revision: 1,
    intent: "keep-iterating",
    items: [],
  });
  hub.store.replyFeedback("ws-parent", review.id, {
    outcome: "updated",
    summary: "Round 2 is ready",
  });
  await tools.update_collection({
    collectionId: "ws-parent",
    round: 2,
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: "<h1>Round 2 Ready</h1>",
      },
    ],
  });

  await tools.create_artifact({
    id: "ws-child",
    title: "Attached Child Probe",
    kind: "html",
    content: "<p>Child</p>",
    parentTargetId: "ws-parent",
  });
  await tools.create_artifact({
    id: "ws-scratch",
    title: "Scratchpad Probe",
    kind: "html",
    content: "<p>Scratch</p>",
    scratch: true,
  });
  for (const art of [
    { id: "ws-offline-clean", title: "Offline Clean Doc", archived: false },
    { id: "ws-offline-unread", title: "Offline Unread Doc", archived: false },
    { id: "ws-archived-old", title: "Archived Old Doc", archived: true },
  ]) {
    hub.store.createArtifact({
      id: art.id,
      title: art.title,
      kind: "html",
      content: `<p>${art.title}</p>`,
      archived: art.archived,
    });
  }
  const offThread = hub.store.createThread("ws-offline-unread", {
    anchor: { type: "page" },
    text: "Offline question",
  });
  hub.store.addThreadMessage("ws-offline-unread", offThread.id, {
    author: "agent",
    text: "Unread reply on offline hub",
  });
  hub.indexDb.rebuild();

  const browser = await launchBrowserOrSkip(t, chromium);
  if (!browser) return;
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    userAgent: HUMAN_UA,
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => false });
  });
  const page = await context.newPage();
  await page.goto(`${hub.url}/s/ws-parent/agreed`, { waitUntil: "load" });
  await show(overlay(page, ".dock"), 15_000);
  await settleFiniteOverlay(page);

  const bellBadge = overlay(page, '[data-act="bell"] .bell-cnt');
  await show(bellBadge);
  const initialBell = Number(await bellBadge.textContent());
  assert.ok(initialBell >= 3, `Expected bell >= 3, got ${initialBell}`);

  const waitBellBelow = (prev: number) =>
    page.waitForFunction(
      (n) =>
        Number(
          document
            .getElementById("__pair_overlay_host__")
            ?.shadowRoot?.querySelector('[data-act="bell"] .bell-cnt')
            ?.textContent ?? "0",
        ) < n,
      prev,
      { timeout: 10_000 },
    );

  await overlay(page, '[data-act="bell"]').click();
  await show(overlay(page, ".sheet.cw"));
  await settleFiniteOverlay(page);
  await show(overlay(page, ".cw-row").filter({ hasText: "Round 2 is ready" }));

  // Answered question clears after reading
  await overlay(page, ".cw-row")
    .filter({ hasText: "Should we enable caching?" })
    .click();
  await page.waitForTimeout(1050);
  await waitBellBelow(initialBell);

  // Undecided proposal stays in "Waiting on you" after 1s dwell
  const waitingSec = overlay(page, ".cw-sec").filter({
    hasText: "Waiting on you",
  });
  await show(waitingSec, 5_000);
  const proposalRow = overlay(page, ".cw-row").filter({
    hasText: "Keep proposal undecided",
  });
  await proposalRow.click();
  await page.waitForTimeout(1150);
  assert.equal(await proposalRow.isVisible(), true);
  assert.equal(await waitingSec.isVisible(), true);

  // Viewing Round 2 clears "Round 2 is ready"
  const beforeRoundView = Number(await bellBadge.textContent());
  await overlay(page, ".cw-row")
    .filter({ hasText: "Round 2 is ready" })
    .dblclick();
  await page.waitForURL(/\/s\/ws-parent\/p\/overview/, { timeout: 10_000 });
  await waitBellBelow(beforeRoundView);

  // Hubs tab: Scratch & Archived collapsed, Attached section, Bulk Archive + Undo
  await overlay(page, '[data-act="bell"]').click();
  await show(overlay(page, ".sheet.cw"));
  await overlay(page, '.cw-tab[data-tab="hubs"]').click();
  await show(overlay(page, '.sheet.cw[data-hubs="true"]'));
  await settleFiniteOverlay(page);

  for (const sec of ["scratch", "archived"]) {
    assert.equal(
      await overlay(
        page,
        `.cw-hub-sec[data-section="${sec}"] button[aria-expanded]`,
      ).getAttribute("aria-expanded"),
      "false",
    );
  }
  for (const hiddenId of ["ws-scratch", "ws-archived-old", "ws-child"]) {
    assert.equal(await overlay(page, `[data-hub-id="${hiddenId}"]`).count(), 0);
  }

  await overlay(page, '[data-hub-id="ws-parent"]').click();
  const attached = overlay(page, 'section[aria-label="Attached"]');
  await show(attached, 5_000);
  assert.ok((await attached.textContent())?.includes("Attached Child Probe"));

  const archiveBtn = overlay(
    page,
    '.cw-hub-sec[data-section="offline"] .cw-hub-sec-act',
  );
  assert.equal((await archiveBtn.textContent())?.trim(), "Archive 1");
  await archiveBtn.click();
  await gone(overlay(page, '[data-hub-id="ws-offline-clean"]'));
  assert.equal(
    await overlay(page, '[data-hub-id="ws-offline-unread"]').count(),
    1,
  );

  const undoBtn = overlay(page, ".cw-hub-toast button");
  await show(undoBtn, 5_000);
  await undoBtn.click();
  await show(overlay(page, '[data-hub-id="ws-offline-clean"]'), 5_000);
});
