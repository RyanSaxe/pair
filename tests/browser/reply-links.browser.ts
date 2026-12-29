import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import { chromium, webkit } from "playwright-core";
import { waitForSurfaceSettled } from "./surface-settled.ts";
import { openOverlayPage, overlay, startTestHub } from "./test-hub.ts";

async function setupThreadWithLinks(
  t: TestContext,
): Promise<{ origin: string; url: string }> {
  const { hub } = await startTestHub({ prefix: "pair-reply-links-", t });
  hub.store.createArtifact({
    id: "reply-links",
    title: "Reply Links",
    kind: "html",
    content: "<h1>Reply links</h1><p>Target page.</p>",
  });
  const thread = hub.store.createThread("reply-links", {
    revision: 1,
    anchor: { type: "page" },
    author: "reviewer",
    text: "How do I open the new page?",
  });
  hub.store.addThreadMessage("reply-links", thread.id, {
    author: "agent",
    text: "Open [the new page](/a/reply-links).",
  });
  hub.store.addThreadMessage("reply-links", thread.id, {
    author: "agent",
    html: '<a id="inline-hub-link" href="/a/reply-links">Open inline link</a>',
  });
  hub.store.addThreadMessage("reply-links", thread.id, {
    author: "agent",
    html: '<style>.l{color:inherit}</style><a id="hub-link" class="l" href="/a/reply-links">Open in a new tab</a>',
  });
  return {
    origin: new URL(hub.url).origin,
    url: `${hub.url}/a/reply-links#thread=${encodeURIComponent(thread.id)}`,
  };
}

for (const [engineName, engine] of [
  ["Chrome for Testing", chromium],
  ["WebKit", webkit],
] as const) {
  void test(`${engineName}: hub links in agent replies open usable hub pages`, async (t) => {
    const { origin, url } = await setupThreadWithLinks(t);
    const opened = await openOverlayPage(t, {
      engine,
      url,
      contextOptions: { viewport: { width: 1280, height: 860 } },
      waitUntil: "domcontentloaded",
      waitForDock: false,
    });
    if (!opened) return;
    const { page } = opened;

    const markdownLink = page.locator(".popover a", {
      hasText: "the new page",
    });
    await markdownLink.waitFor({ timeout: 10_000 });
    await waitForSurfaceSettled(overlay(page, ".popover"));
    assert.equal(await markdownLink.getAttribute("href"), "/a/reply-links");

    const inlineLink = page.locator(".popover .reply-inline #inline-hub-link");
    await inlineLink.waitFor({ state: "visible", timeout: 10_000 });
    const [inlinePopup] = await Promise.all([
      page.waitForEvent("popup"),
      inlineLink.click(),
    ]);
    await inlinePopup.waitForLoadState("domcontentloaded");
    assert.equal(await inlinePopup.evaluate(() => window.origin), origin);
    await inlinePopup.close();

    const frameLink = page
      .frameLocator("iframe.reply-frame")
      .locator("#hub-link");
    await frameLink.waitFor({ state: "visible", timeout: 10_000 });
    const [popup] = await Promise.all([
      page.waitForEvent("popup"),
      frameLink.click(),
    ]);
    await popup.waitForLoadState("domcontentloaded");
    // A popup that inherits the reply frame's sandbox has an opaque origin,
    // and the hub rejects its thread and feedback posts.
    assert.equal(await popup.evaluate(() => window.origin), origin);
  });
}
