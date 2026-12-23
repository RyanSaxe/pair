import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import type { Page } from "playwright-core";
import { chromium, webkit } from "playwright-core";
import { createToolHandlers } from "../../packages/mcp/src/index.ts";
import { waitForFrames } from "./surface-settled.ts";
import { startTestHub } from "./test-hub.ts";

const SHOT_DIR = process.env.PAIR_V1_M3_SHOT_DIR ?? "";

const TSX_CARDS_PAGE = `
import { Checklist, CodeView, Decision, Formula, Page, Section } from "@/ui";

export default function CardsPage() {
  return (
    <Page
      title="Interactive cards"
      subtitle="Real hydrated @/ui kit running inside a pair 1.0 session."
    >
      <Section title="Decision">
        <Decision
          id="preview-decision"
          label="Try clicking a decision option"
          options={[
            { value: "clean", label: "Feels fast and clean", description: "Real hydrated @/ui Decision." },
            { value: "tweak", label: "Spot a tweak", description: "Leave a note or drawing." },
          ]}
        />
      </Section>
      <Section title="Scope">
        <Checklist
          id="preview-scope"
          label="Verification checklist"
          items={[
            { id: "desktop", label: "Desktop Chrome", detail: "Quiet rail + sidebar toggle in dock" },
            { id: "phone", label: "iPhone WebKit", detail: "Zero zoom and clean touch scroll" },
          ]}
        />
      </Section>
      <Section title="Code diff">
        <CodeView
          file="packages/protocol/src/urls.ts"
          language="ts"
          before={'export const ok = href.startsWith("/");\\n'}
          after={'export const ok = href.startsWith("/") && !href.startsWith("//");\\n'}
        />
      </Section>
      <Section title="Formula">
        <Formula tex="E = mc^2" />
      </Section>
    </Page>
  );
}
`;

async function maybeShot(page: Page, name: string): Promise<void> {
  if (SHOT_DIR.length > 0) {
    await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: false });
  }
}

async function setupFullPairHub(): Promise<{
  dir: string;
  hubUrl: string;
  liveSessionId: string;
  offlineSessionId: string;
  sseClientCount: () => number;
  broadcastCollectionUpdated: () => void;
  close: () => Promise<void>;
}> {
  const { dir, hub, close } = await startTestHub({
    prefix: "pair-v1-m3-shell-",
    withPairPlugin: true,
  });

  const tools = createToolHandlers({ hub });

  await tools.create_collection({
    id: "pair-1-launch",
    title: "pair 1.0 launch",
    providerId: "pair",
    lease: {
      holderId: "agent-claude",
      cli: "Claude Code",
      startedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    },
    metadata: {
      phase: "iterate",
      agreed: {
        task: {
          title: "Ship pair 1.0 Quiet Left Rail shell",
          summary:
            "Built cleanly on decoupled @ryansaxe/pair-overlay and @ryansaxe/pair-ui.",
        },
        items: [
          {
            title: "Sidebar toggle inside extensible dock",
            detail:
              "Zero floating top-left pill; sidebar marked data-pair-ignore.",
            badge: "New",
          },
          {
            title: "Config-only theming",
            detail: "No UI theme picker; clean system light/dark sync.",
            badge: "Updated",
          },
        ],
      },
    },
    pages: [
      {
        id: "interactive-cards",
        title: "Interactive cards",
        kind: "tsx",
        status: "published",
        content: TSX_CARDS_PAGE,
      },
      {
        id: "second-tsx",
        title: "Second TSX",
        kind: "tsx",
        status: "published",
        content: `
import { Decision, Page } from "@/ui";
export default function SecondTsx() {
  return (
    <Page title="Second TSX">
      <Decision
        id="second-decision"
        label="Second page choice"
        options={[
          { value: "keep", label: "Keep selection" },
          { value: "drop", label: "Drop selection" },
        ]}
      />
    </Page>
  );
}
`,
      },
    ],
  });

  await tools.create_collection({
    id: "offline-research",
    title: "Offline research",
    providerId: "pair",
    lease: null,
    pages: [
      {
        id: "notes",
        title: "Notes",
        status: "published",
        content:
          "<h1>Offline research</h1><p>Readable and annotatable even when no agent is attached.</p>",
      },
    ],
  });
  hub.indexDb.rebuild();

  return {
    dir,
    hubUrl: hub.url,
    liveSessionId: "pair-1-launch",
    offlineSessionId: "offline-research",
    sseClientCount: () => hub.sse.clientCount(),
    broadcastCollectionUpdated: () => {
      hub.sse.broadcast("collection:updated", {
        collectionId: "pair-1-launch",
        sessionId: "pair-1-launch",
        round: 1,
        kind: "pages:seen",
        seenPages: ["interactive-cards", "second-tsx"],
      });
    },
    close,
  };
}

void test("Chrome for Testing: quiet pair 1.0 shell (data-pair-ignore, dock sidebar toggle, no theme picker, hydrated TSX page)", async (t) => {
  const env = await setupFullPairHub();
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

  await page.goto(`${env.hubUrl}/s/${env.liveSessionId}/agreed`, {
    waitUntil: "load",
  });
  await page.waitForSelector("#__pair_overlay_host__", { state: "attached" });

  const shellCheck = await page.evaluate(() => {
    const rail = document.querySelector(".pair-rail");
    const shadow = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    return {
      hasRail: Boolean(rail),
      railIgnored: rail?.getAttribute("data-pair-ignore") === "1",
      hasDockSidebarBtn: Boolean(
        shadow?.querySelector('[data-act="action:pair-sidebar"]'),
      ),
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  });
  assert.equal(shellCheck.hasRail, true);
  assert.equal(shellCheck.railIgnored, true);
  assert.equal(shellCheck.hasDockSidebarBtn, true);
  assert.equal(shellCheck.overflow, false);
  await maybeShot(page, "m3-quiet-agreed-light.png");

  // Page-goes-first commenting works without toggling Pick mode: hover outlines real content cards/blocks and ignores data-pair-ignore rail
  const pickPressedInitially = await page.evaluate(() => {
    const pickBtn = document
      .getElementById("__pair_overlay_host__")
      ?.shadowRoot?.querySelector('[data-act="comment"]');
    return pickBtn?.getAttribute("aria-pressed");
  });
  assert.equal(pickPressedInitially, "false");
  const cardBox = await page.locator(".pair-agreed-list").boundingBox();
  assert.ok(cardBox, "Expected .pair-agreed-list card to be visible");
  await page.mouse.move(cardBox.x + 12, cardBox.y + 12);
  await page.waitForFunction(() => {
    const box = document
      .getElementById("__pair_overlay_host__")
      ?.shadowRoot?.querySelector(".inspect-box");
    return box instanceof HTMLElement && box.getBoundingClientRect().width > 0;
  });
  const hoveredCard = await page.evaluate(() => {
    const box = document
      .getElementById("__pair_overlay_host__")
      ?.shadowRoot?.querySelector(".inspect-box");
    const list = document.querySelector(".pair-agreed-list");
    const doc = document.querySelector(".pair-doc");
    if (!(box instanceof HTMLElement) || !list || !doc) {
      return {
        overlapsCard: false,
        narrowerThanPageShell: false,
        mutatedHost: true,
      };
    }
    const br = box.getBoundingClientRect();
    const lr = list.getBoundingClientRect();
    const dr = doc.getBoundingClientRect();
    return {
      overlapsCard:
        br.right > lr.left &&
        br.left < lr.right &&
        br.bottom > lr.top &&
        br.top < lr.bottom,
      narrowerThanPageShell: br.height < dr.height,
      mutatedHost: Boolean(
        document.querySelector("[data-pair-comment-target]"),
      ),
    };
  });
  assert.deepEqual(hoveredCard, {
    overlapsCard: true,
    narrowerThanPageShell: true,
    mutatedHost: false,
  });

  const railBox = await page.locator(".pair-rail").boundingBox();
  assert.ok(railBox, "Expected .pair-rail to be visible");
  await page.mouse.move(
    railBox.x + railBox.width / 2,
    railBox.y + railBox.height / 2,
  );
  await page.waitForFunction(() => {
    const shadow = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    return !shadow?.querySelector(".inspect-box");
  });

  // Session dropdown outside-click closes popover without opening a Note composer
  await page.locator('[data-open="session"]').click();
  assert.equal(
    await page
      .locator("#pairSessionPop")
      .evaluate((el) => el.hasAttribute("hidden")),
    false,
  );
  await page.locator(".pair-doc h1").click();
  await page.waitForFunction(() =>
    Boolean(document.getElementById("pairSessionPop")?.hasAttribute("hidden")),
  );
  await waitForFrames(page, 2);
  const afterOutsideClick = await page.evaluate(() => {
    const pop = document.getElementById("pairSessionPop");
    const shadow = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    return {
      popHidden: Boolean(pop?.hasAttribute("hidden")),
      hasComposer: Boolean(shadow?.querySelector("textarea")),
    };
  });
  assert.equal(afterOutsideClick.popHidden, true);
  assert.equal(afterOutsideClick.hasComposer, false);

  // Once rail popovers are closed, everyday click-to-comment opens the composer
  await page.locator(".pair-doc h1").click();
  await page.waitForFunction(() => {
    const shadow = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    return Boolean(shadow?.querySelector("textarea"));
  });
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => {
    const shadow = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    return !shadow?.querySelector("textarea");
  });

  // Escape in capture phase closes Round dropdown
  await page.locator('[data-open="round"]').click();
  assert.equal(
    await page
      .locator("#pairRoundPop")
      .evaluate((el) => el.hasAttribute("hidden")),
    false,
  );
  await page.keyboard.press("Escape");
  assert.equal(
    await page
      .locator("#pairRoundPop")
      .evaluate((el) => el.hasAttribute("hidden")),
    true,
  );

  // Toggle sidebar from the extensible dock button and verify persistence across reload
  await page.evaluate(() => {
    const btn = document
      .getElementById("__pair_overlay_host__")
      ?.shadowRoot?.querySelector('[data-act="action:pair-sidebar"]');
    if (btn instanceof HTMLElement) btn.click();
  });
  await page.waitForFunction(() =>
    Boolean(
      document.getElementById("pairApp")?.classList.contains("collapsed"),
    ),
  );
  const collapsedAfterClick = await page.evaluate(() =>
    Boolean(
      document.getElementById("pairApp")?.classList.contains("collapsed"),
    ),
  );
  assert.equal(collapsedAfterClick, true);
  await page.reload({ waitUntil: "load" });
  const collapsedAfterReload = await page.evaluate(() =>
    Boolean(
      document.getElementById("pairApp")?.classList.contains("collapsed"),
    ),
  );
  assert.equal(collapsedAfterReload, true);

  // Open hydrated TSX page inside pair session and click Decision
  await page.goto(`${env.hubUrl}/s/${env.liveSessionId}/p/interactive-cards`, {
    waitUntil: "load",
  });
  await page.waitForSelector("math");
  await page.getByText("Feels fast and clean", { exact: true }).click();
  await page.waitForFunction(() =>
    Boolean(
      document.querySelector<HTMLInputElement>('input[value="clean"]')?.checked,
    ),
  );
  await maybeShot(page, "m3-quiet-tsx-cards-light.png");

  // Reopen sidebar, SPA-navigate from interactive-cards -> second-tsx, select a Decision,
  // and verify it saves under second-tsx (not previous page interactive-cards) and survives reload.
  await page.evaluate(() => {
    const btn = document
      .getElementById("__pair_overlay_host__")
      ?.shadowRoot?.querySelector('[data-act="action:pair-sidebar"]');
    if (btn instanceof HTMLElement) btn.click();
  });
  await page.locator('.pair-nav a[href$="/p/second-tsx"]').click();
  await page.waitForSelector('input[value="keep"]');
  await page.getByText("Keep selection", { exact: true }).click();
  await page.waitForFunction(() => {
    const bridge: unknown = Reflect.get(window, "__artifact");
    const getInput: unknown =
      typeof bridge === "object" && bridge !== null
        ? Reflect.get(bridge, "getInput")
        : null;
    return Boolean(
      typeof getInput === "function" &&
      Reflect.apply(getInput, bridge, ["second-tsx::second-decision"]),
    );
  });
  const spaSaved = await page.evaluate(() => {
    const bridge: unknown = Reflect.get(window, "__artifact");
    const getInput: unknown =
      typeof bridge === "object" && bridge !== null
        ? Reflect.get(bridge, "getInput")
        : null;
    const read = (k: string): unknown =>
      typeof getInput === "function"
        ? Reflect.apply(getInput, bridge, [k])
        : undefined;
    return {
      rightKey: Boolean(read("second-tsx::second-decision")),
      wrongKey: Boolean(read("interactive-cards::second-decision")),
      checked: Boolean(
        document.querySelector<HTMLInputElement>('input[value="keep"]')
          ?.checked,
      ),
    };
  });
  assert.deepEqual(spaSaved, {
    rightKey: true,
    wrongKey: false,
    checked: true,
  });

  await page.reload({ waitUntil: "load" });
  await page.waitForSelector('input[value="keep"]');
  await page.waitForFunction(
    () =>
      Boolean(
        document.querySelector<HTMLInputElement>('input[value="keep"]')
          ?.checked,
      ),
    { timeout: 4000 },
  );

  // Offline session: verify empty Agreed shows clean message (no hollow box) + Copy handoff pill
  await page.goto(`${env.hubUrl}/s/${env.offlineSessionId}/agreed`, {
    waitUntil: "load",
  });
  await page.waitForSelector("#__pair_overlay_host__", { state: "attached" });
  const offlineCheck = await page.evaluate(() => {
    const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const consoleText = sr?.querySelector(".tec")?.textContent ?? "";
    return {
      emptyText:
        document.body.textContent?.includes("No alignments recorded yet.") ??
        false,
      hasOfflineConsole:
        consoleText.includes("No live agent") &&
        consoleText.includes("Copy for agent"),
      hasLegacyPill: Boolean(sr?.querySelector(".status-pill")),
    };
  });
  assert.equal(offlineCheck.emptyText, true);
  assert.equal(offlineCheck.hasOfflineConsole, true);
  assert.equal(offlineCheck.hasLegacyPill, false);

  assert.deepEqual(errors, [], `Console/page errors: ${errors.join("; ")}`);
});

void test("Playwright WebKit (375px iPhone): quiet pair 1.0 shell + dock sidebar drawer toggle", async (t) => {
  const env = await setupFullPairHub();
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

  await page.goto(`${env.hubUrl}/s/${env.liveSessionId}/agreed`, {
    waitUntil: "load",
  });
  await page.waitForSelector("#__pair_overlay_host__", { state: "attached" });

  const ok = await page.evaluate(() => ({
    hasDockSidebarBtn: Boolean(
      document
        .getElementById("__pair_overlay_host__")
        ?.shadowRoot?.querySelector('[data-act="action:pair-sidebar"]'),
    ),
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
  }));
  assert.equal(ok.hasDockSidebarBtn, true);
  assert.equal(ok.overflow, false);

  // Opening mobile sidebar drawer hides the floating dock and closing via scrim restores it
  const dockVisibility = await page.evaluate(async () => {
    const host = document.getElementById("__pair_overlay_host__");
    const isDockHidden = () => {
      const dock = host?.shadowRoot?.querySelector(".dock");
      return (
        !dock ||
        dock.getAttribute("data-dock-hidden") === "true" ||
        getComputedStyle(dock).display === "none"
      );
    };
    const btn = host?.shadowRoot?.querySelector(
      '[data-act="action:pair-sidebar"]',
    );
    const before = isDockHidden();
    if (btn instanceof HTMLElement) btn.click();
    await new Promise((r) => setTimeout(r, 80));
    const whileOpen = isDockHidden();
    const scrim = document.querySelector(".pair-scrim");
    if (scrim instanceof HTMLElement) scrim.click();
    await new Promise((r) => setTimeout(r, 80));
    const afterClose = isDockHidden();
    return { before, whileOpen, afterClose };
  });
  assert.deepEqual(dockVisibility, {
    before: false,
    whileOpen: true,
    afterClose: false,
  });

  // Escape closes an open mobile sidebar drawer in the real browser shell
  await page
    .locator('#__pair_overlay_host__ [data-act="action:pair-sidebar"]')
    .click();
  await page.waitForFunction(
    () => document.documentElement.dataset.sidebar === "open",
    undefined,
    { timeout: 5_000 },
  );
  await page.keyboard.press("Escape");
  await page.waitForFunction(
    () => document.documentElement.dataset.sidebar !== "open",
    undefined,
    { timeout: 5_000 },
  );

  // Live Pair sessions show calm idle status and collapse edge padding when Hidden on mobile
  await page
    .locator('#__pair_overlay_host__ .tec[data-idle="true"][data-phase="open"]')
    .waitFor({ state: "visible" });
  await page.waitForFunction(
    () => {
      const doc = document.querySelector(".pair-doc");
      return doc
        ? Math.round(parseFloat(getComputedStyle(doc).paddingTop)) >= 54
        : false;
    },
    undefined,
    { timeout: 6_000 },
  );
  const visiblePadTop = await page.evaluate(() => {
    const doc = document.querySelector(".pair-doc");
    return doc ? Math.round(parseFloat(getComputedStyle(doc).paddingTop)) : 0;
  });
  assert.ok(
    visiblePadTop >= 54,
    `Expected top clearance >= 54px, got ${visiblePadTop}`,
  );

  await fetch(`${env.hubUrl}/api/config`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      overlay: {
        compact: {
          dockSlot: "bc",
          statusSlot: "tc",
          statusVisibility: "active",
        },
      },
    }),
  });
  await page
    .locator("#__pair_overlay_host__ .tec")
    .waitFor({ state: "detached" });
  await page.waitForFunction(() => {
    const doc = document.querySelector(".pair-doc");
    return doc
      ? Math.round(parseFloat(getComputedStyle(doc).paddingTop)) === 14
      : false;
  });
  const activeIdlePadTop = await page.evaluate(() => {
    const doc = document.querySelector(".pair-doc");
    return doc ? Math.round(parseFloat(getComputedStyle(doc).paddingTop)) : 0;
  });
  assert.equal(
    activeIdlePadTop,
    14,
    "When active mode must collapse idle top padding to 14px",
  );

  await fetch(`${env.hubUrl}/api/config`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      overlay: {
        compact: {
          dockSlot: "bc",
          statusSlot: "tc",
          statusVisibility: "hidden",
        },
      },
    }),
  });
  await page.waitForFunction(() => {
    const doc = document.querySelector(".pair-doc");
    return doc
      ? Math.round(parseFloat(getComputedStyle(doc).paddingTop)) === 14
      : false;
  });
  const hiddenPadTop = await page.evaluate(() => {
    const doc = document.querySelector(".pair-doc");
    return doc ? Math.round(parseFloat(getComputedStyle(doc).paddingTop)) : 0;
  });
  assert.equal(
    hiddenPadTop,
    14,
    "Hiding mobile top Working status must collapse top padding to 14px",
  );

  assert.deepEqual(errors, []);
});

async function setPageVisibility(
  page: Page,
  state: "visible" | "hidden",
): Promise<void> {
  await page.evaluate((nextState) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => nextState,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
}

async function waitForSseCount(
  getCount: () => number,
  expected: number,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (getCount() === expected) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(getCount(), expected);
}

void test("pair session tab holds one shared SSE stream, pauses when hidden, and keeps multi-tab fetches responsive", async (t) => {
  const env = await setupFullPairHub();
  t.after(async () => {
    await env.close();
  });

  const browser = await chromium.launch({ headless: true });
  t.after(async () => {
    await browser.close();
  });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });

  const tabs: Page[] = [];
  const first = await context.newPage();
  tabs.push(first);
  await first.goto(`${env.hubUrl}/s/${env.liveSessionId}/p/interactive-cards`, {
    waitUntil: "load",
  });
  await first.waitForSelector("#__pair_overlay_host__", { state: "attached" });
  await waitForSseCount(env.sseClientCount, 1);

  // Shared overlay SSE forwards collection:updated (pages:seen) to the shell without a second EventSource
  env.broadcastCollectionUpdated();
  await first.waitForFunction(
    () =>
      document.querySelectorAll(".pair-nav-new-dot:not([hidden])").length === 0,
    { timeout: 3000 },
  );
  assert.equal(env.sseClientCount(), 1);

  // Opening 6 tabs in one browser context where 5 background tabs become hidden frees their SSE sockets
  for (let i = 0; i < 5; i += 1) {
    const prev = tabs.at(-1);
    if (prev) await setPageVisibility(prev, "hidden");
    const next = await context.newPage();
    tabs.push(next);
    await next.goto(
      `${env.hubUrl}/s/${env.liveSessionId}/p/interactive-cards`,
      {
        waitUntil: "load",
      },
    );
    await next.waitForSelector("#__pair_overlay_host__", { state: "attached" });
  }
  await waitForSseCount(env.sseClientCount, 1, 6000);

  // Active 6th tab fetches immediately without hitting the HTTP/1.1 6-connection cap
  const activeTab = tabs.at(-1);
  assert.ok(activeTab);
  const healthOk = await activeTab.evaluate(async () => {
    const res = await fetch("/health", { cache: "no-store" });
    return res.ok;
  });
  assert.equal(healthOk, true);

  // Returning to a paused background tab reconnects cleanly
  await setPageVisibility(activeTab, "hidden");
  await setPageVisibility(first, "visible");
  await waitForSseCount(env.sseClientCount, 1, 6000);
});
