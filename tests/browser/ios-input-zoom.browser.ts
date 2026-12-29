import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import type { Page } from "playwright-core";
import { chromium, webkit } from "playwright-core";
import { z } from "zod";
import { createToolHandlers } from "../../packages/mcp/src/index.ts";
import { makeLiveLease } from "../helpers/hub.ts";
import { waitForFrames, waitForSurfaceSettled } from "./surface-settled.ts";
import {
  launchBrowserOrSkip,
  openOverlayPage,
  overlay,
  startTestHub,
} from "./test-hub.ts";

interface FontCheckResult {
  readonly count: number;
  readonly violations: Array<{
    readonly tag: string;
    readonly cls: string;
    readonly fontSize: number;
  }>;
}

async function assertAllVisibleInputsAtLeast16px(
  page: Page,
  contextLabel: string,
): Promise<void> {
  const result = await page.evaluate((): FontCheckResult => {
    const ignoredTypes = new Set(["hidden", "radio", "checkbox", "file"]);
    const isVisibleTextControl = (el: Element): el is HTMLElement => {
      if (!(el instanceof HTMLElement)) return false;
      if (
        el instanceof HTMLInputElement &&
        ignoredTypes.has(el.type.toLowerCase())
      ) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      const cs = window.getComputedStyle(el);
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        cs.display !== "none" &&
        cs.visibility !== "hidden"
      );
    };

    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const roots: Array<ParentNode> = sr ? [sr, document] : [document];
    const violations: Array<{ tag: string; cls: string; fontSize: number }> =
      [];
    let count = 0;

    for (const root of roots) {
      for (const el of root.querySelectorAll("input, textarea, select")) {
        if (!isVisibleTextControl(el)) continue;
        count += 1;
        const fontSize = Number.parseFloat(
          window.getComputedStyle(el).fontSize,
        );
        if (!Number.isFinite(fontSize) || fontSize < 16) {
          violations.push({
            tag: el.tagName.toLowerCase(),
            cls: el.className,
            fontSize,
          });
        }
      }
    }
    return { count, violations };
  });

  assert.ok(
    result.count > 0,
    `${contextLabel}: expected at least 1 visible input/textarea/select`,
  );
  assert.deepEqual(
    result.violations,
    [],
    `${contextLabel}: inputs < 16px found: ${JSON.stringify(result.violations)}`,
  );
}

async function setupMobileAndNavHub(t: TestContext) {
  const { hub } = await startTestHub({
    prefix: "pair-v1-ios-nav-",
    withPairPlugin: true,
    t,
  });
  const tools = createToolHandlers({ hub });
  const sessionId = "pair-nav";
  await tools.create_collection({
    id: sessionId,
    title: "Navigation & Mobile Audit",
    providerId: "pair",
    namespace: "pair",
    lease: makeLiveLease("Claude Code", {
      holderId: "agent-qa",
      ttlMs: 3600_000,
    }),
    metadata: { phase: "iterate" },
    pages: [
      {
        id: "page-two",
        title: "Interactive Cards",
        kind: "html",
        content:
          '<section style="padding-top:900px"><div id="target-card"><h2>Target Card</h2><p>Deep linked content.</p></div></section>',
      },
    ],
  });

  const threadRes = await fetch(
    `${hub.url}/__pair/api/artifacts/${sessionId}/threads`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: hub.url },
      body: JSON.stringify({
        anchor: {
          kind: "element",
          selector: "#target-card",
          label: "Target Card",
          route: `/s/${sessionId}/p/page-two`,
        },
        markdown: "Confirm spacing on target card?",
      }),
    },
  );
  assert.equal(threadRes.status, 201);
  const createdThread = z
    .object({ thread: z.object({ id: z.string() }) })
    .parse(await threadRes.json());

  hub.store.createThread("ask-mobile", {
    revision: 1,
    anchor: {
      type: "external",
      source: "payments",
      label: "Webhook retry policy",
      href: `/s/${sessionId}/p/page-two`,
    },
    title: "Webhook ID retention",
    options: [
      {
        id: "opt-7d",
        label: "Keep IDs for 7 days",
        description: "Matches Stripe retry window with minimal storage",
      },
      { id: "opt-30d", label: "Keep IDs for 30 days" },
    ],
    author: "agent",
    text: "Keep claimed event IDs for 7 days?",
  });
  hub.indexDb.rebuild();

  return {
    hubUrl: hub.url,
    sessionId,
    tools,
    pageTwoThreadId: createdThread.thread.id,
  };
}

async function verifyViewportInputs(options: {
  readonly page: Page;
  readonly label: string;
  readonly viewport: { width: number; height: number };
  readonly url: string;
}): Promise<void> {
  const { page, label, viewport, url } = options;
  await page.setViewportSize(viewport);
  await page.goto(url, { waitUntil: "load" });
  await overlay(page, ".dock").waitFor({ state: "visible" });

  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("pair-overlay:register-settings-section", {
        detail: {
          id: "select-sec",
          label: "Custom Select",
          eventName: "custom:setting-changed",
          fields: [
            {
              id: "density",
              kind: "select",
              label: "Density",
              value: "comfortable",
              options: [
                { value: "comfortable", label: "Comfortable" },
                { value: "compact", label: "Compact" },
              ],
            },
          ],
        },
      }),
    );
  });

  // 1. Split Command Workbench (search input + mirror sync + reply textarea)
  await overlay(page, '[data-act="bell"]').click();
  await waitForSurfaceSettled(overlay(page, ".sheet.cw"));

  const inputPx = await overlay(page, ".cw-q > input").evaluate((el) =>
    Number.parseFloat(getComputedStyle(el).fontSize),
  );
  const mirrorPx = await overlay(page, ".cw-q-mirror").evaluate((el) =>
    Number.parseFloat(getComputedStyle(el).fontSize),
  );
  assert.ok(inputPx >= 16, `${label}: .cw-q > input fontSize=${inputPx}`);
  assert.equal(mirrorPx, inputPx, `${label}: .cw-q-mirror must match input`);
  await assertAllVisibleInputsAtLeast16px(page, `${label} workbench list`);

  await overlay(page, ".cw-row").first().click();
  await overlay(page, ".cw-reply textarea").waitFor({ state: "visible" });
  await assertAllVisibleInputsAtLeast16px(page, `${label} workbench detail`);
  await page.keyboard.press("Escape");
  if (viewport.width <= 640) await page.keyboard.press("Escape");
  await overlay(page, ".sheet.cw").waitFor({ state: "detached" });

  // 2. Note/Thread Popover (.composer textarea)
  await page.keyboard.press("g");
  await overlay(page, ".composer textarea").waitFor({ state: "visible" });
  await assertAllVisibleInputsAtLeast16px(page, `${label} popover`);
  await page.keyboard.press("Escape");
  await overlay(page, ".popover").waitFor({ state: "detached" });

  // 3. Send Popover (.summary-field textarea)
  await overlay(page, '[data-act="send"]').click();
  await overlay(page, ".send-popover").waitFor({ state: "visible" });
  await overlay(page, ".send-msg-toggle").click();
  await overlay(page, ".summary-field textarea").waitFor({ state: "visible" });
  await assertAllVisibleInputsAtLeast16px(page, `${label} send popover`);
  await page.keyboard.press("Escape");
  await overlay(page, ".send-popover").waitFor({ state: "detached" });

  // 4. Settings Modal (<select class="settings-select">)
  await page.keyboard.press(",");
  await overlay(page, ".settings-modal").waitFor({ state: "visible" });
  await overlay(page, ".settings-tab")
    .filter({ hasText: "Custom Select" })
    .click();
  await overlay(page, ".settings-select").waitFor({ state: "visible" });
  await assertAllVisibleInputsAtLeast16px(page, `${label} settings modal`);
  await page.keyboard.press("Escape");
}

void test("Playwright WebKit (portrait 390x844 & landscape 844x390, hasTouch): zero iOS input zoom (< 16px)", async (t) => {
  const env = await setupMobileAndNavHub(t);
  const browser = await launchBrowserOrSkip(t, webkit, "Playwright WebKit");
  if (!browser) return;
  const page = await (
    await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      colorScheme: "dark",
    })
  ).newPage();
  const pageUrl = `${env.hubUrl}/s/${env.sessionId}/p/page-two`;

  await verifyViewportInputs({
    page,
    label: "iPhone portrait 390x844",
    viewport: { width: 390, height: 844 },
    url: pageUrl,
  });
  await verifyViewportInputs({
    page,
    label: "iPhone landscape 844x390",
    viewport: { width: 844, height: 390 },
    url: pageUrl,
  });
});

void test("Chrome for Testing: unified Dock (no Search icon, no mute bell), Workbench sections/types, and end-to-end #thread navigation", async (t) => {
  const env = await setupMobileAndNavHub(t);
  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: `${env.hubUrl}/s/${env.sessionId}/agreed`,
    contextOptions: { viewport: { width: 1280, height: 860 } },
  });
  if (!opened) return;
  const { page } = opened;

  assert.equal(
    await overlay(page, '[data-act="bell"]').getAttribute("data-tip"),
    "Inbox, hubs & search · ⌘K",
  );
  assert.equal(await overlay(page, '[data-act="review"]').count(), 0);

  await page.keyboard.press("/");
  const list = overlay(page, ".cw-list");
  await list
    .filter({ hasText: "Webhook ID retention" })
    .filter({ hasText: "Confirm spacing on target card?" })
    .waitFor();
  assert.equal(await overlay(page, '.cw-hd [aria-label*="mute"]').count(), 0);
  const listText = (await list.textContent()) ?? "";
  assert.doesNotMatch(listText, /This session/);
  assert.doesNotMatch(listText, /Elsewhere/);
  assert.match(listText, /Webhook retry policy/);

  await overlay(page, ".cw-row")
    .filter({ hasText: "Confirm spacing on target card?" })
    .click();
  const openBtn = overlay(page, ".cw-pane-bar .cw-pane-open");
  await openBtn.waitFor({ state: "visible" });
  assert.equal(await overlay(page, ".cw-open .cw-open-solid").count(), 0);
  await Promise.all([
    page.waitForURL(
      new RegExp(
        `/s/${env.sessionId}/p/page-two#thread=${env.pageTwoThreadId}`,
      ),
    ),
    openBtn.click(),
  ]);

  await overlay(page, ".popover")
    .filter({ hasText: "Confirm spacing on target card?" })
    .waitFor();

  // Closing the Popover must NOT reopen it even though #thread=... stays in URL
  await page.keyboard.press("Escape");
  await overlay(page, ".popover").waitFor({ state: "detached" });
  await waitForFrames(page, 2);
  assert.equal(await overlay(page, ".popover").count(), 0);
});

void test("Playwright WebKit (landscape 844x340, hasTouch): dock fits as bottom bar and Send popover scrolls with header + submit visible", async (t) => {
  const env = await setupMobileAndNavHub(t);
  const opened = await openOverlayPage(t, {
    engine: webkit,
    url: `${env.hubUrl}/s/${env.sessionId}/p/page-two`,
    contextOptions: {
      viewport: { width: 844, height: 340 },
      hasTouch: true,
      isMobile: true,
    },
  });
  if (!opened) return;
  const { page, errors } = opened;

  const dock = overlay(page, ".dock");
  const dockBox = await dock.boundingBox();
  assert.ok(dockBox);
  assert.equal(
    await dock.evaluate((el) => el.classList.contains("rail")),
    false,
  );
  assert.equal(await dock.getAttribute("data-slot"), "bc");
  assert.ok(dockBox.y >= 0 && dockBox.y + dockBox.height <= 340);
  assert.ok(dockBox.x >= 0 && dockBox.x + dockBox.width <= 844);

  await overlay(page, '[data-act="send"]').click();
  const sendPop = overlay(page, ".send-popover");
  await waitForSurfaceSettled(sendPop);
  for (const sel of [".send-popover", ".send-hd", ".send-ft"]) {
    const box = await overlay(page, sel).boundingBox();
    assert.ok(
      box && box.y >= 0 && box.y + box.height <= 340,
      `${sel} fits 340px`,
    );
  }
  assert.equal(
    await overlay(page, ".send-scroll").evaluate(
      (el) => getComputedStyle(el).overflowY,
    ),
    "auto",
  );
  assert.deepEqual(errors, []);
});

void test("Chrome for Testing: Bell opens Inbox, option descriptions render, reading pane actions work, Pick mode cancels cleanly, and U cycles unread", async (t) => {
  const env = await setupMobileAndNavHub(t);
  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: `${env.hubUrl}/s/${env.sessionId}/p/page-two`,
    contextOptions: { viewport: { width: 1280, height: 860 } },
    waitForDock: false,
  });
  if (!opened) return;
  const { page } = opened;
  page.setDefaultTimeout(5000);

  const bellBadge = overlay(page, '[data-act="bell"] .bell-cnt');
  await bellBadge.waitFor();
  assert.equal(await bellBadge.textContent(), "1");
  await overlay(page, '[data-act="bell"]').click();
  await overlay(page, ".sheet.cw .cw-pick-desc").waitFor();

  assert.equal(
    await overlay(page, ".sheet.cw").getAttribute("aria-label"),
    "Inbox, hubs and search",
  );
  assert.equal(
    (
      await overlay(page, '.cw-tab[data-tab="inbox"]').textContent()
    )?.replaceAll(/\s+/g, ""),
    "Inbox(1)",
  );
  assert.equal(
    await overlay(page, ".cw-pick-desc").textContent(),
    "Matches Stripe retry window with minimal storage",
  );

  const pane = page.getByLabel("Reading pane", { exact: true });
  const header = pane.locator(".cw-pane-bar");
  await header.getByRole("button", { name: "Pin", exact: true }).waitFor();
  assert.equal(
    await header.getByRole("button", { name: "More actions" }).count(),
    0,
  );
  assert.equal(
    await header.getByRole("button", { name: "Resolve" }).count(),
    0,
  );
  const footer = pane.locator(".thread-footer");
  await footer.getByRole("button", { name: "Resolve" }).waitFor();

  const trigger = pane.getByRole("button", { name: "Add reaction" });
  const search = pane.getByPlaceholder("Search emoji...");
  assert.equal(await search.count(), 0);
  await trigger.click();
  await search.focus();
  await page.keyboard.press("Escape");
  await search.waitFor({ state: "hidden" });
  await trigger.click();
  await search.fill("rocket");
  assert.equal(await pane.getByRole("button", { name: "🐛" }).count(), 0);
  await pane.getByRole("button", { name: "🚀" }).click();
  const chip = pane.getByRole("button", { name: "Remove 🚀 reaction" });
  await chip.waitFor();
  assert.equal(
    JSON.parse(
      (await page.evaluate(() =>
        localStorage.getItem("pair-overlay:recent-emojis"),
      )) ?? "[]",
    )[0],
    "🚀",
  );
  await trigger.click();
  const recent = pane.getByLabel("Recent");
  assert.equal(await recent.getByRole("button").first().textContent(), "🚀");
  await recent.getByRole("button", { name: "🚀" }).click();
  await chip.waitFor({ state: "hidden" });

  await page.getByRole("tab", { name: "Search", exact: true }).click();
  await page
    .locator(".cw-row")
    .filter({ hasText: "Confirm spacing on target card" })
    .click();
  await header.getByRole("button", { name: /^Open / }).waitFor();
  assert.equal(await header.locator('[aria-haspopup="menu"]').count(), 0);
  await footer.getByRole("button", { name: "Resolve" }).click();
  await footer
    .getByRole("button", { name: "Resolved", pressed: true })
    .waitFor();
  await pane.locator("textarea").waitFor({ state: "detached" });
  await footer.getByRole("button", { name: "Resolved", pressed: true }).click();
  await pane.locator("textarea").waitFor();

  // Filter dropdowns dismiss on empty filter-bar click and Escape without closing modal
  await overlay(page, '[data-filter-menu="scope"]').click();
  await overlay(page, ".cw-fmenu").waitFor({ state: "visible" });
  const barBox = await overlay(page, ".cw-filters").boundingBox();
  assert.ok(barBox);
  await page.mouse.click(
    barBox.x + barBox.width - 16,
    barBox.y + barBox.height / 2,
  );
  await overlay(page, ".cw-fmenu").waitFor({ state: "detached" });
  assert.equal(await overlay(page, ".sheet.cw").count(), 1);

  await overlay(page, '[data-filter-menu="kind"]').click();
  await overlay(page, ".cw-fmenu").waitFor({ state: "visible" });
  await page.keyboard.press("Escape");
  await overlay(page, ".cw-fmenu").waitFor({ state: "detached" });
  assert.equal(await overlay(page, ".sheet.cw").count(), 1);

  // Ctrl+J / Ctrl+K navigate without closing modal or teleporting rows
  await overlay(page, ".cw-q input").focus();
  const selectedTitle = () =>
    overlay(page, '.cw-row[aria-selected="true"] .cw-row-t').textContent();
  const beforeCtrlJ = await selectedTitle();
  await page.keyboard.press("Control+j");
  await page.waitForFunction(
    (prev) =>
      (document
        .getElementById("__pair_overlay_host__")
        ?.shadowRoot?.querySelector('.cw-row[aria-selected="true"] .cw-row-t')
        ?.textContent ?? "") !== prev,
    beforeCtrlJ,
  );
  const afterCtrlJ = await selectedTitle();
  await page.keyboard.press("Control+k");
  await overlay(page, '.cw-row[aria-selected="true"] .cw-row-t')
    .filter({ hasText: beforeCtrlJ ?? "" })
    .waitFor();
  assert.notEqual(afterCtrlJ, beforeCtrlJ);

  await page.keyboard.press("Escape");
  await overlay(page, ".sheet.cw").waitFor({ state: "detached" });

  // Pick mode (`C`) cancelled cleanly by `G`
  await page.keyboard.press("c");
  await page.locator('[data-act="comment"][aria-pressed="true"]').waitFor();
  await page.keyboard.press("g");
  await page.locator(".popover").waitFor();
  await page.locator('[data-act="comment"][aria-pressed="false"]').waitFor();
  await page.keyboard.press("Escape");
  await overlay(page, ".popover").waitFor({ state: "detached" });

  // Agent replies -> Shift+U opens thread popover without trapping focus in textarea
  await env.tools.reply_thread({
    targetId: env.sessionId,
    threadId: env.pageTwoThreadId,
    text: "Spacing looks clean.",
  });
  await page.locator('[data-act="bell"] .bell-cnt').waitFor();
  await page.keyboard.press("Shift+U");
  await page.locator(".popover").waitFor();
  const activeTag = await page.evaluate(
    () =>
      document
        .getElementById("__pair_overlay_host__")
        ?.shadowRoot?.activeElement?.tagName.toLowerCase() ?? "",
  );
  assert.notEqual(activeTag, "textarea");
});

void test("Search and inline reactions keep the reply editable, and deleting a note offers Undo", async (t) => {
  const env = await setupMobileAndNavHub(t);
  const browser = await launchBrowserOrSkip(t, chromium);
  if (!browser) return;
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);

  const note = await fetch(
    `${env.hubUrl}/__pair/api/artifacts/${env.sessionId}/notes`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: env.hubUrl },
      body: JSON.stringify({
        anchor: { kind: "page" },
        text: "Check baseline grid",
      }),
    },
  );
  assert.equal(note.status, 201);
  await env.tools.reply_thread({
    targetId: env.sessionId,
    threadId: env.pageTwoThreadId,
    text: "Spacing looks clean.",
  });

  await page.goto(`${env.hubUrl}/s/${env.sessionId}/p/page-two`);
  await page.locator('[data-act="bell"]').click();
  await page.getByRole("tab", { name: "Search", exact: true }).click();
  const row = page
    .locator(".cw-row")
    .filter({ hasText: "Check baseline grid" });
  await row.click();
  const pane = page.locator(".cw-pane");
  await pane.getByRole("button", { name: "Delete", exact: true }).click();
  await row.waitFor({ state: "hidden" });
  await page.locator(".sheet.cw").getByRole("button", { name: "Undo" }).click();
  await row.waitFor();

  await page
    .locator(".cw-row")
    .filter({ hasText: "Confirm spacing on target card" })
    .click();
  assert.equal(await pane.locator(".cw-msg.is-you .msg-reactions").count(), 0);
  await pane.locator("textarea").fill("draft");
  await pane.getByRole("button", { name: "React with 👍" }).click();
  await pane.getByLabel("Remove 👍 reaction").waitFor();
  await pane.getByRole("button", { name: "Add reaction" }).click();
  await pane.getByLabel("Recent").getByText("👀").click();
  await pane.getByLabel("Remove 👀 reaction").waitFor();
  assert.equal(await pane.locator("textarea").inputValue(), "draft");

  await pane.getByRole("button", { name: /^Open / }).click();
  const inline = page.locator(".thread");
  const thumbsUp = inline.getByRole("button", { name: "Remove 👍 reaction" });
  await thumbsUp.click();
  await thumbsUp.waitFor({ state: "hidden" });
  await inline.getByRole("button", { name: "Remove 👀 reaction" }).waitFor();
  await inline.getByRole("button", { name: "Add reaction" }).click();
  await inline.getByLabel("Recent").getByText("👍").click();
  await thumbsUp.waitFor();
  assert.ok(await page.locator(".popover textarea").isEditable());

  await page
    .locator(".popover")
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await page.locator('[data-act="send"]').click();
  const submission = page.waitForResponse(
    (r) => r.url().endsWith("/submissions") && r.status() === 201,
  );
  await page.locator(".send-submit-btn").click();
  await submission;
  const feedback = await env.tools.read_feedback({ targetId: env.sessionId });
  const thread = feedback.batches[0]?.threads?.[0];
  assert.equal(thread?.id, env.pageTwoThreadId);
  assert.deepEqual(thread.messages[0]?.reactions, ["👀", "👍"]);
});
