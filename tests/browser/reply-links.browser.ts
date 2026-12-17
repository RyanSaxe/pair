import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { chromium, webkit } from "playwright-core";
import { createPairServer } from "../../packages/server/src/index.ts";

async function setupThreadWithLinks(
  t: TestContext,
): Promise<{ origin: string; url: string }> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-reply-links-"));
  const server = createPairServer({
    host: "127.0.0.1",
    port: 0,
    stateDir: path.join(dir, "state"),
    configDir: path.join(dir, "config"),
    heartbeatMs: 0,
  });
  await server.listen();
  t.after(async () => {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const res = await fetch(`${server.url}/api/artifacts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: "reply-links",
      title: "Reply Links",
      kind: "html",
      content: "<h1>Reply links</h1><p>Target page.</p>",
    }),
  });
  assert.equal(res.status, 201);

  const thread = server.store.createThread("reply-links", {
    revision: 1,
    anchor: { type: "page" },
    author: "reviewer",
    text: "How do I open the new page?",
  });
  server.store.addThreadMessage("reply-links", thread.id, {
    author: "agent",
    text: "Open [the new page](/a/reply-links).",
  });
  server.store.addThreadMessage("reply-links", thread.id, {
    author: "agent",
    html: '<a id="hub-link" href="/a/reply-links">Open in a new tab</a>',
  });

  return {
    origin: new URL(server.url).origin,
    url: `${server.url}/a/reply-links#thread=${encodeURIComponent(thread.id)}`,
  };
}

for (const [engineName, engine] of [
  ["Chrome for Testing", chromium],
  ["WebKit", webkit],
] as const) {
  void test(`${engineName}: hub links in agent replies open usable hub pages`, async (t) => {
    const { origin, url } = await setupThreadWithLinks(t);
    const browser = await engine.launch({ headless: true });
    t.after(async () => {
      await browser.close();
    });
    const page = await browser.newPage({
      viewport: { width: 1280, height: 860 },
    });
    await page.goto(url, { waitUntil: "domcontentloaded" });

    const markdownLink = page.locator(".popover a", {
      hasText: "the new page",
    });
    await markdownLink.waitFor({ timeout: 10_000 });
    assert.equal(await markdownLink.getAttribute("href"), "/a/reply-links");

    const frameLink = page
      .frameLocator("iframe.reply-frame")
      .locator("#hub-link");
    await frameLink.waitFor({ timeout: 10_000 });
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
