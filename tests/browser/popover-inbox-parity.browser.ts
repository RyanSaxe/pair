import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { ThreadSchema } from "@ryansaxe/pair-protocol";
import { chromium } from "playwright-core";
import {
  updateOverlaySidecar,
  updateTargetStatus,
} from "../../packages/server/src/index.ts";
import {
  DESKTOP_CHROMIUM_OPTS,
  SHEET,
  settleFiniteOverlay,
  show,
} from "./motion-helpers.ts";
import { openOverlayPage, overlay, startTestHub } from "./test-hub.ts";

const PHONE_TOUCH_OPTS = {
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
} as const;

const ARTIFACT_ID = "parity-doc";

void test("Desktop Chromium (1280x800): Popover & Inbox parity for non-image drop, upload UX, stalled bar, offline notice, ack badge, draft sync, inline retry, and optimistic actions", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-parity-desktop-",
    withPairPlugin: false,
    t,
  });
  // Create an offline artifact (no active lease) with rich thread scenarios.
  hub.store.createArtifact({
    id: ARTIFACT_ID,
    title: "Parity Spec",
    kind: "html",
    content:
      "<article><h1>Parity Spec</h1><p>Anchor target text.</p></article>",
  });

  // 1) Acknowledged thread (for MessageAckBadge parity in Inbox + draft sync + inline retry + non-image drop)
  const ackThread = hub.store.createThread(ARTIFACT_ID, {
    anchor: { type: "page" },
    author: "reviewer",
    text: "Please confirm the schema.",
  });
  const ackMsgId = ackThread.messages[0]?.id ?? "";
  updateOverlaySidecar(hub.store, ARTIFACT_ID, (sidecar) => ({
    ...sidecar,
    threadExtras: {
      ...sidecar.threadExtras,
      [ackThread.id]: {
        ...sidecar.threadExtras[ackThread.id],
        acknowledgedMessageId: ackMsgId,
        acknowledgedAt: new Date().toISOString(),
      },
    },
  }));

  // 2) Stalled waiting thread (updated 15m ago + active run steps) for Popover stalled bar + steps parity
  const staleIso = new Date(Date.now() - 15 * 60_000).toISOString();
  const stalledThread = hub.store.createThread(ARTIFACT_ID, {
    anchor: { type: "page" },
    author: "reviewer",
    text: "Why is the job stalled?",
  });
  updateTargetStatus(hub, ARTIFACT_ID, {
    text: "Checking logs",
    state: "running",
    runId: `thread:${stalledThread.id}`,
    threadId: stalledThread.id,
  });
  // Backdate thread & run timestamps so stalled bar triggers immediately once settled.
  const threadFile = path.join(
    hub.store.stateDir,
    "targets",
    ARTIFACT_ID,
    "threads",
    `${stalledThread.id}.json`,
  );
  const rawThread = ThreadSchema.parse(
    JSON.parse(readFileSync(threadFile, "utf8")),
  );
  writeFileSync(
    threadFile,
    JSON.stringify(
      {
        ...rawThread,
        createdAt: staleIso,
        updatedAt: staleIso,
        messages: rawThread.messages.map((m) =>
          Object.assign({}, m, { createdAt: staleIso }),
        ),
      },
      null,
      2,
    ),
  );
  updateOverlaySidecar(hub.store, ARTIFACT_ID, (sidecar) => {
    const runKey = `thread:${stalledThread.id}`;
    const existingRun = sidecar.runs?.[runKey];
    return {
      ...sidecar,
      runs: existingRun
        ? {
            ...sidecar.runs,
            [runKey]: {
              ...existingRun,
              startedAt: staleIso,
              updatedAt: staleIso,
              steps: [
                { text: "Checking logs", at: staleIso, status: "running" },
              ],
            },
          }
        : sidecar.runs,
    };
  });
  hub.indexDb.rebuild();

  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: `${hub.url}/a/${ARTIFACT_ID}`,
    contextOptions: DESKTOP_CHROMIUM_OPTS,
  });
  if (!opened) return;
  const { page } = opened;

  const fourOhFours: string[] = [];
  page.on("response", (res) => {
    if (res.status() === 404 && res.url().includes("/__pair/api/")) {
      fourOhFours.push(`${res.request().method()} ${res.url()}`);
    }
  });

  // ── Check 5 & 7: Inbox shows offline notice + MessageAckBadge on reviewer message ──
  await overlay(page, '[data-act="bell"]').click();
  await show(overlay(page, SHEET));
  await settleFiniteOverlay(page);
  await overlay(page, '.cw-tab[data-tab="search"]').click();
  const ackRow = overlay(page, ".cw-row").filter({
    hasText: "Please confirm the schema.",
  });
  await show(ackRow);
  await ackRow.click();

  await show(
    overlay(page, ".cw-reply .pop-offline-note").filter({
      hasText: "No agent connected · Your question will be saved locally",
    }),
  );
  await show(
    overlay(page, ".cw-thread .cw-msg.is-you .msg-ack").filter({
      hasText: "Acknowledged",
    }),
  );

  // ── Check 6: Bidirectional draft sync (Inbox -> Popover -> Inbox) ──
  const inboxTextarea = overlay(page, ".cw-reply textarea");
  await inboxTextarea.fill("Draft started in Inbox");
  // Open in Popover via pane open button
  await overlay(page, ".cw-pane-open").click();
  await show(overlay(page, ".popover"));
  await settleFiniteOverlay(page);
  const popTextarea = overlay(page, ".popover textarea");
  assert.equal(await popTextarea.inputValue(), "Draft started in Inbox");

  // Edit in Popover and switch back to Inbox via Bell/Search without losing text
  await popTextarea.fill("Updated in Popover");
  await overlay(page, '[data-act="bell"]').click();
  await show(overlay(page, SHEET));
  await settleFiniteOverlay(page);
  await overlay(page, '.cw-tab[data-tab="search"]').click();
  await ackRow.click();
  assert.equal(
    await overlay(page, ".cw-reply textarea").inputValue(),
    "Updated in Popover",
  );

  // Reopen Popover for non-image drag-drop + inline failure retry tests
  await overlay(page, ".cw-pane-open").click();
  await show(overlay(page, ".popover"));
  await settleFiniteOverlay(page);

  // ── Check 1: Non-image file drag-and-drop + inline Uploading... / error UX in Popover ──
  let releaseUpload!: () => void;
  await page.route(
    `**/__pair/api/artifacts/${ARTIFACT_ID}/assets`,
    async (route) => {
      const filename = route.request().headers()["x-filename"] ?? "";
      if (filename.includes("bad.txt")) {
        await route.fulfill({ status: 500, body: "boom" });
        return;
      }
      await new Promise<void>((resolve) => {
        releaseUpload = resolve;
      });
      await route.continue();
    },
  );

  await page.evaluate(() => {
    const root = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const composer = root?.querySelector<HTMLElement>(".popover .composer");
    if (!composer) throw new Error("Missing popover composer");
    const dt = new DataTransfer();
    dt.items.add(
      new File(["hello world"], "notes.txt", { type: "text/plain" }),
    );
    composer.dispatchEvent(
      new DragEvent("drop", {
        dataTransfer: dt,
        bubbles: true,
        cancelable: true,
      }),
    );
  });

  // While upload is in flight: inline "Uploading…" is visible and submit is disabled
  await show(
    overlay(page, ".popover .cw-reply-status").filter({
      hasText: "Uploading…",
    }),
  );
  assert.equal(await overlay(page, ".popover button.enter").isDisabled(), true);
  releaseUpload();
  await show(
    overlay(page, ".popover .att-file-chip").filter({ hasText: "notes.txt" }),
  );
  assert.equal(
    await overlay(page, ".popover button.enter").isDisabled(),
    false,
  );

  // Failed upload surfaces inline error above Popover composer
  await page.evaluate(() => {
    const root = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const composer = root?.querySelector<HTMLElement>(".popover .composer");
    if (!composer) throw new Error("Missing popover composer");
    const dt = new DataTransfer();
    dt.items.add(new File(["fail"], "bad.txt", { type: "text/plain" }));
    composer.dispatchEvent(
      new DragEvent("drop", {
        dataTransfer: dt,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await show(
    overlay(page, ".popover .cw-reply-status.is-err").filter({
      hasText: "Could not upload bad.txt.",
    }),
  );
  await page.unroute(`**/__pair/api/artifacts/${ARTIFACT_ID}/assets`);

  // ── Check 8: Unified inline send-failure UX in Popover ("Not delivered · Retry") ──
  let failReplyOnce = true;
  await page.route(
    `**/__pair/api/artifacts/${ARTIFACT_ID}/threads/${ackThread.id}/messages`,
    async (route) => {
      if (failReplyOnce) {
        failReplyOnce = false;
        await route.fulfill({ status: 500, body: "server error" });
        return;
      }
      await route.continue();
    },
  );
  await overlay(page, ".popover textarea").fill("Reply that fails once");
  await overlay(page, ".popover button.enter").click();
  await show(
    overlay(page, ".popover .msg.you .cw-msg-err").filter({
      hasText: "Not delivered",
    }),
  );
  // Draft is NOT restored into composer; bubble stays inline with Retry button
  assert.equal(await overlay(page, ".popover textarea").inputValue(), "");
  await overlay(page, ".popover .cw-retry-btn").click();
  await page.waitForFunction(() => {
    const root = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    return !root?.querySelector(".popover .cw-msg-err");
  });
  await show(
    overlay(page, ".popover .msg.you").filter({
      hasText: "Reply that fails once",
    }),
  );
  await page.unroute(
    `**/__pair/api/artifacts/${ARTIFACT_ID}/threads/${ackThread.id}/messages`,
  );

  // ── Check 4: Stalled waiting bar & active run steps in Popover ──
  await overlay(page, ".popover .ov-close").click();
  await overlay(page, '[data-act="bell"]').click();
  await show(overlay(page, SHEET));
  await settleFiniteOverlay(page);
  await overlay(page, '.cw-tab[data-tab="search"]').click();
  await overlay(page, ".cw-row")
    .filter({ hasText: "Why is the job stalled?" })
    .click();
  await overlay(page, ".cw-pane-open").click();
  await show(overlay(page, ".popover"));
  await settleFiniteOverlay(page);
  await show(
    overlay(page, ".popover .msg-stalled-bar").filter({
      hasText: "No update yet",
    }),
  );
  await show(
    overlay(page, ".popover .msg-stalled-bar .msg-stage-ping").filter({
      hasText: "Ping",
    }),
  );
  // Active run steps expand cleanly in Popover
  await overlay(page, ".popover .msg-stage-toggle").click();
  await show(
    overlay(page, ".popover .msg-step-text").filter({
      hasText: "Checking logs",
    }),
  );

  // ── Check 2: Optimistic Ask thread Resolve/Include produces zero 404s ──
  await overlay(page, ".popover .ov-close").click();
  let releaseCreate!: () => void;
  await page.route(
    `**/__pair/api/artifacts/${ARTIFACT_ID}/threads`,
    async (route) => {
      if (route.request().method() === "POST") {
        await new Promise<void>((resolve) => {
          releaseCreate = resolve;
        });
      }
      await route.continue();
    },
  );
  await overlay(page, '[data-act="general"]').click();
  await show(overlay(page, ".popover"));
  await overlay(page, ".popover .mode-pill").filter({ hasText: "Ask" }).click();
  await overlay(page, ".popover textarea").fill("Optimistic browser ask");
  await overlay(page, ".popover button.enter").click();
  await show(
    overlay(page, ".popover .msg.you").filter({
      hasText: "Optimistic browser ask",
    }),
  );
  // Click Resolve while create_thread is still in flight -> zero 404!
  await overlay(page, ".popover .thread-resolve-btn").click();
  await show(
    overlay(page, '.popover .thread-resolve-btn[data-resolved="true"]').filter({
      hasText: "Resolved",
    }),
  );
  releaseCreate();
  await page.waitForTimeout(300);
  await page.unroute(`**/__pair/api/artifacts/${ARTIFACT_ID}/threads`);
  assert.deepEqual(fourOhFours, []);
});

void test("Phone Chromium (390x844 touch): mobile Popover <-> Inbox Return preserves bidirectional drafts and shows offline notice without overflow", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-parity-phone-",
    withPairPlugin: false,
    t,
  });
  hub.store.createArtifact({
    id: ARTIFACT_ID,
    title: "Mobile Parity",
    kind: "html",
    content: "<article><h1>Mobile Parity</h1><p>Content.</p></article>",
  });
  const thread = hub.store.createThread(ARTIFACT_ID, {
    anchor: { type: "page" },
    author: "reviewer",
    text: "Phone thread test",
  });
  hub.indexDb.rebuild();

  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: `${hub.url}/a/${ARTIFACT_ID}#thread=${encodeURIComponent(thread.id)}`,
    contextOptions: PHONE_TOUCH_OPTS,
  });
  if (!opened) return;
  const { page } = opened;

  await show(overlay(page, ".popover"));
  await settleFiniteOverlay(page);
  await overlay(page, ".popover textarea").fill("Mobile popover draft");

  // Tap mobile header "Inbox" button -> switches to Inbox sheet with Return bar
  await overlay(page, ".pop-inbox-btn").click();
  await show(overlay(page, SHEET));
  await settleFiniteOverlay(page);
  await overlay(page, '.cw-tab[data-tab="search"]').click();
  await overlay(page, ".cw-row")
    .filter({ hasText: "Phone thread test" })
    .click();
  await settleFiniteOverlay(page);

  // Draft carried from Popover to Inbox AND offline notice is visible with zero horizontal overflow
  const inboxTextarea = overlay(page, ".cw-reply textarea");
  assert.equal(await inboxTextarea.inputValue(), "Mobile popover draft");
  await show(
    overlay(page, ".cw-reply .pop-offline-note").filter({
      hasText: "No agent connected · Your question will be saved locally",
    }),
  );
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert.ok(
    overflow <= 1,
    `Unexpected horizontal overflow on phone: ${overflow}px`,
  );

  // Edit in Inbox, go back to list, tap Return bar -> Popover gets the updated Inbox draft!
  await inboxTextarea.fill("Edited on phone Inbox");
  await overlay(page, ".cw-back").click();
  await settleFiniteOverlay(page);
  await overlay(page, ".cw-return-bar").click();
  await show(overlay(page, ".popover"));
  await settleFiniteOverlay(page);
  assert.equal(
    await overlay(page, ".popover textarea").inputValue(),
    "Edited on phone Inbox",
  );
});
