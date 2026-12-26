import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { chromium } from "playwright-core";
import { createToolHandlers } from "../../packages/mcp/src/index.ts";
import {
  launchBrowserOrSkip,
  openOverlayPage,
  overlay,
  startTestHub,
} from "./test-hub.ts";

void test("Chrome for Testing: live useArtifactData updates in place, kind: url collection page proxies with Outline, and marked renders links", async (t) => {
  const browser = await launchBrowserOrSkip(t, chromium);
  if (!browser) return;

  const { hub } = await startTestHub({
    prefix: "pair-v1-primitives-e2e-",
    t,
  });
  const handlers = createToolHandlers({ hub, baseUrl: hub.url });

  // 1. Live useArtifactData({ live: true }) updates in place without remounting state
  const liveDash = await handlers.create_artifact({
    id: "live-eval",
    title: "Live Eval Dashboard",
    kind: "tsx",
    data: { epoch: 1, accuracy: 82.4 },
    content: [
      'import { useState } from "react";',
      'import { Button, Metric, Page, useArtifactData } from "@/ui";',
      "export default function LiveEval() {",
      "  const [clicks, setClicks] = useState(0);",
      "  const data = useArtifactData({ live: true });",
      "  return (",
      '    <Page title="Live Eval">',
      '      <div data-testid="epoch">Epoch {String(data.epoch ?? 0)}</div>',
      '      <Metric label="Accuracy" value={`${String(data.accuracy ?? 0)}%`} />',
      "      <Button onClick={() => setClicks((c) => c + 1)}>Clicks: {clicks}</Button>",
      "    </Page>",
      "  );",
      "}",
    ].join("\n"),
  });

  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: liveDash.url,
    contextOptions: { viewport: { width: 1280, height: 800 } },
  });
  if (!opened) return;
  const { page } = opened;

  await page.locator('[data-testid="epoch"]').waitFor({ state: "visible" });
  assert.equal(
    await page.locator('[data-testid="epoch"]').textContent(),
    "Epoch 1",
  );
  await page.locator("button", { hasText: "Clicks: 0" }).click();
  await page.locator("button", { hasText: "Clicks: 1" }).waitFor();

  // Trigger data-only update_artifact (no content!)
  const updated = await handlers.update_artifact({
    id: "live-eval",
    data: { epoch: 7, accuracy: 96.8 },
  });
  assert.equal(updated.revision, 1);

  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="epoch"]')?.textContent ===
      "Epoch 7",
    { timeout: 10000 },
  );
  // Local React state survived -> zero full-page reload or remount!
  assert.equal(
    await page.locator("button", { hasText: "Clicks: 1" }).count(),
    1,
  );

  // Verify marked-backed markdown renders bare URL, bold nested link, task list, table, and strips unsafe links/HTML
  const th = hub.store.createThread("live-eval", {
    anchor: { type: "page" },
    text: "Check docs",
  });
  await handlers.reply_thread({
    targetId: "live-eval",
    threadId: th.id,
    text: [
      "See https://example.com/report and **read [guide](https://example.com/guide)**.",
      "",
      "- [x] Done item",
      "  - Nested child",
      "",
      "| Col A | Col B |",
      "| :--- | ---: |",
      "| 1 | 2 |",
      "",
      "Unsafe [bad](javascript:alert(1)) and <script>window.__xss=1</script>",
    ].join("\n"),
  });
  await overlay(page, '[data-act="bell"]').click();
  await overlay(page, ".sheet.cw").waitFor({ state: "visible" });
  const row = overlay(
    page,
    `.cw-row[data-flip-key="thread:live-eval:${th.id}"]`,
  );
  await row.waitFor({ state: "visible", timeout: 10000 });
  await row.click();
  const bareLink = overlay(
    page,
    '.cw-pane a[href="https://example.com/report"]',
  );
  await bareLink.waitFor({ state: "visible", timeout: 10000 });
  const boldLink = overlay(
    page,
    '.cw-pane strong a[href="https://example.com/guide"]',
  );
  await boldLink.waitFor({ state: "visible" });
  assert.equal(
    await overlay(page, '.cw-pane li[data-checked="true"]').count(),
    1,
  );
  assert.equal(await overlay(page, ".cw-pane table.md-table").count(), 1);
  assert.equal(
    await overlay(page, '.cw-pane a[href^="javascript:"]').count(),
    0,
  );
  assert.equal(await overlay(page, ".cw-pane script").count(), 0);

  // 2. kind: "url" proxied page inside a multi-page collection alongside TSX page
  const upstream = http.createServer((req, res) => {
    if (req.url === "/status") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      '<!doctype html><html><body><h1 data-testid="upstream-h1">Live Local App</h1><a id="sub" href="/status">Status</a></body></html>',
    );
  });
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  t.after(
    () => new Promise<void>((resolve) => upstream.close(() => resolve())),
  );
  const addr = upstream.address();
  const upstreamPort = addr && typeof addr === "object" ? addr.port : 0;

  await handlers.create_collection({
    id: "mixed-col",
    title: "Mixed Docs & Live App",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "tsx",
        content:
          'import { Page } from "@/ui"; export default function Overview() { return <Page title="Overview">Docs</Page>; }',
      },
      {
        id: "live-app",
        title: "Live App",
        kind: "url",
        url: `http://127.0.0.1:${upstreamPort}`,
      },
    ],
  });

  await page.goto(`${hub.url}/s/mixed-col/p/live-app`, {
    waitUntil: "domcontentloaded",
  });
  await page
    .locator('[data-testid="upstream-h1"]')
    .waitFor({ state: "visible" });
  assert.equal(
    await page.locator("#sub").getAttribute("href"),
    "/s/mixed-col/p/live-app/status",
  );
  // Overlay Outline popover lists both pages!
  await overlay(page, '[data-act="outline"]').click();
  await overlay(page, ".outline-page-item")
    .first()
    .waitFor({ state: "visible" });
  const outlineTitles = await overlay(
    page,
    ".outline-page-item",
  ).allInnerTexts();
  assert.match(outlineTitles.join("\n"), /Overview/);
  assert.match(outlineTitles.join("\n"), /Live App/);
});
