import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import type { Page } from "playwright-core";
import { chromium, webkit } from "playwright-core";
import { createToolHandlers } from "../../packages/mcp/src/index.ts";
import { makeLiveLease } from "../helpers/hub.ts";
import { waitForFrames } from "./surface-settled.ts";
import {
  assertNoHorizontalOverflow,
  launchBrowserOrSkip,
  openOverlayPage,
  overlay,
  startTestHub,
} from "./test-hub.ts";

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

async function setupFullPairHub(t: TestContext) {
  const { hub } = await startTestHub({
    prefix: "pair-shell-",
    withPairPlugin: true,
    t,
  });
  const tools = createToolHandlers({ hub });

  await tools.create_collection({
    id: "pair-1-launch",
    title: "pair 1.0 launch",
    providerId: "pair",
    lease: makeLiveLease("Claude Code", {
      holderId: "agent-claude",
      ttlMs: 3600_000,
    }),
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
  };
}

void test("Chrome for Testing: quiet pair 1.0 shell (data-pair-ignore, dock sidebar toggle, no theme picker, hydrated TSX page)", async (t) => {
  const env = await setupFullPairHub(t);
  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: `${env.hubUrl}/s/${env.liveSessionId}/agreed`,
    contextOptions: {
      viewport: { width: 1280, height: 860 },
      colorScheme: "light",
    },
    collectConsoleErrors: true,
  });
  if (!opened) return;
  const { page, errors } = opened;

  assert.equal(
    await page.locator(".pair-rail").getAttribute("data-pair-ignore"),
    "1",
  );
  assert.equal(
    await overlay(page, '[data-act="action:pair-sidebar"]').count(),
    1,
  );
  await assertNoHorizontalOverflow(page, "pair-shell desktop light");

  // Page-goes-first hover outlines real cards and ignores data-pair-ignore rail
  assert.equal(
    await overlay(page, '[data-act="comment"]').getAttribute("aria-pressed"),
    "false",
  );
  const cardBox = await page.locator(".pair-agreed-list").boundingBox();
  assert.ok(cardBox);
  await page.mouse.move(cardBox.x + 12, cardBox.y + 12);
  const inspectBox = overlay(page, ".inspect-box");
  await inspectBox.waitFor({ state: "visible" });
  const br = await inspectBox.boundingBox();
  const docBox = await page.locator(".pair-doc").boundingBox();
  assert.ok(br && docBox);
  assert.ok(
    br.x + br.width > cardBox.x &&
      br.x < cardBox.x + cardBox.width &&
      br.y + br.height > cardBox.y &&
      br.y < cardBox.y + cardBox.height,
  );
  assert.ok(br.height < docBox.height);
  assert.equal(await page.locator("[data-pair-comment-target]").count(), 0);

  const railBox = await page.locator(".pair-rail").boundingBox();
  assert.ok(railBox);
  await page.mouse.move(
    railBox.x + railBox.width / 2,
    railBox.y + railBox.height / 2,
  );
  await inspectBox.waitFor({ state: "detached" });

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
  assert.equal(await overlay(page, "textarea").count(), 0);

  // Everyday click-to-comment opens composer once rail popovers are closed
  await page.locator(".pair-doc h1").click();
  await overlay(page, "textarea").waitFor();
  await page.keyboard.press("Escape");
  await overlay(page, "textarea").waitFor({ state: "detached" });

  // Escape in capture phase closes Round dropdown
  await page.locator('[data-open="round"]').click();
  assert.equal(
    await page
      .locator("#pairRoundPop")
      .evaluate((el) => el.hasAttribute("hidden")),
    false,
  );
  await page.keyboard.press("Escape");
  await page.waitForFunction(() =>
    Boolean(document.getElementById("pairRoundPop")?.hasAttribute("hidden")),
  );

  // Toggle sidebar from dock button and verify persistence across reload
  await overlay(page, '[data-act="action:pair-sidebar"]').click();
  await page.waitForFunction(() =>
    Boolean(
      document.getElementById("pairApp")?.classList.contains("collapsed"),
    ),
  );
  await page.reload({ waitUntil: "load" });
  assert.equal(
    await page
      .locator("#pairApp")
      .evaluate((el) => el.classList.contains("collapsed")),
    true,
  );

  // Hydrated TSX page + SPA navigation saves inputs under the new page key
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

  await overlay(page, '[data-act="action:pair-sidebar"]').click();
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
  await page.waitForFunction(
    () =>
      Boolean(
        document.querySelector<HTMLInputElement>('input[value="keep"]')
          ?.checked,
      ),
    { timeout: 4000 },
  );

  // Offline session: empty Agreed message + offline Top-Edge Console (no legacy pill)
  await page.goto(`${env.hubUrl}/s/${env.offlineSessionId}/agreed`, {
    waitUntil: "load",
  });
  await overlay(page, ".tec").waitFor();
  assert.match(
    (await page.locator("body").textContent()) ?? "",
    /No alignments recorded yet\./,
  );
  const consoleText = (await overlay(page, ".tec").textContent()) ?? "";
  assert.match(consoleText, /No live agent/);
  assert.match(consoleText, /Copy for agent/);
  assert.equal(await overlay(page, ".status-pill").count(), 0);
  assert.deepEqual(errors, [], `Console/page errors: ${errors.join("; ")}`);
});

void test("Playwright WebKit (375px iPhone): quiet pair 1.0 shell + dock sidebar drawer toggle", async (t) => {
  const env = await setupFullPairHub(t);
  const opened = await openOverlayPage(t, {
    engine: webkit,
    url: `${env.hubUrl}/s/${env.liveSessionId}/agreed`,
    contextOptions: {
      viewport: { width: 375, height: 812 },
      colorScheme: "dark",
    },
  });
  if (!opened) return;
  const { page, errors } = opened;

  assert.equal(
    await overlay(page, '[data-act="action:pair-sidebar"]').count(),
    1,
  );
  await assertNoHorizontalOverflow(page, "pair-shell 375px webkit");

  // Mobile sidebar drawer hides floating dock and closing via scrim restores it
  const isDockHidden = () =>
    overlay(page, ".dock").evaluate(
      (dock) =>
        dock.getAttribute("data-dock-hidden") === "true" ||
        getComputedStyle(dock).display === "none",
    );
  assert.equal(await isDockHidden(), false);
  await overlay(page, '[data-act="action:pair-sidebar"]').click();
  await page.waitForTimeout(80);
  assert.equal(await isDockHidden(), true);
  await page.locator(".pair-scrim").evaluate((el) => {
    if (el instanceof HTMLElement) el.click();
  });
  await page.waitForTimeout(80);
  assert.equal(await isDockHidden(), false);

  // Escape closes mobile sidebar drawer
  await overlay(page, '[data-act="action:pair-sidebar"]').click();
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

  // Calm idle status clearance collapses when active-only or hidden
  await overlay(page, '.tec[data-idle="true"][data-phase="open"]').waitFor({
    state: "visible",
  });
  const waitPadTop = (expectedLabel: ">=54" | "===14") =>
    page.waitForFunction(
      (check) => {
        const doc = document.querySelector(".pair-doc");
        if (!doc) return false;
        const px = Math.round(parseFloat(getComputedStyle(doc).paddingTop));
        return check === ">=54" ? px >= 54 : px === 14;
      },
      expectedLabel,
      { timeout: 6_000 },
    );
  await waitPadTop(">=54");

  for (const statusVisibility of ["active", "hidden"] as const) {
    await fetch(`${env.hubUrl}/api/config`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        overlay: {
          compact: { dockSlot: "bc", statusSlot: "tc", statusVisibility },
        },
      }),
    });
    if (statusVisibility === "active") {
      await overlay(page, ".tec").waitFor({ state: "detached" });
    }
    await waitPadTop("===14");
  }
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
  const env = await setupFullPairHub(t);
  const browser = await launchBrowserOrSkip(t, chromium);
  if (!browser) return;
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });

  const pageUrl = `${env.hubUrl}/s/${env.liveSessionId}/p/interactive-cards`;
  const tabs: Page[] = [];
  const first = await context.newPage();
  tabs.push(first);
  await first.goto(pageUrl, { waitUntil: "load" });
  await first.waitForSelector("#__pair_overlay_host__", { state: "attached" });
  await waitForSseCount(env.sseClientCount, 1);

  env.broadcastCollectionUpdated();
  await first.waitForFunction(
    () =>
      document.querySelectorAll(".pair-nav-new-dot:not([hidden])").length === 0,
    { timeout: 3000 },
  );
  assert.equal(env.sseClientCount(), 1);

  for (let i = 0; i < 5; i += 1) {
    const prev = tabs.at(-1);
    if (prev) await setPageVisibility(prev, "hidden");
    const next = await context.newPage();
    tabs.push(next);
    await next.goto(pageUrl, { waitUntil: "load" });
    await next.waitForSelector("#__pair_overlay_host__", { state: "attached" });
  }
  await waitForSseCount(env.sseClientCount, 1, 6000);

  const activeTab = tabs.at(-1);
  assert.ok(activeTab);
  assert.equal(
    await activeTab.evaluate(
      async () => (await fetch("/health", { cache: "no-store" })).ok,
    ),
    true,
  );

  await setPageVisibility(activeTab, "hidden");
  await setPageVisibility(first, "visible");
  await waitForSseCount(env.sseClientCount, 1, 6000);
});

void test("direct and in-app navigation to a removed Pair page redirects to Agreed and opens #thread cleanly in Chromium and WebKit", async (t) => {
  const { hub } = await startTestHub({
    prefix: "pair-missing-page-thread-",
    withPairPlugin: true,
    t,
  });
  const tools = createToolHandlers({ hub });
  const sessionId = "interactive-artifacts-v1";
  await tools.create_collection({
    id: sessionId,
    title: "Interactive Artifacts",
    providerId: "pair",
    lease: makeLiveLease("Claude Code"),
    metadata: {
      phase: "iterate",
      agreed: {
        task: { title: "Keep stale page links usable" },
        items: [{ title: "Redirect removed page slugs to Agreed" }],
      },
    },
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: "<main><h1>Overview</h1><p>Current page.</p></main>",
      },
      {
        id: "p6-studio-audio",
        title: "Studio Audio",
        kind: "html",
        content: "<main><h1>Studio Audio</h1><p>Original slug.</p></main>",
      },
    ],
  });

  const thread = hub.store.createThread(sessionId, {
    revision: 1,
    anchor: {
      type: "element",
      selector: "#waveform-card",
      route: `/s/${sessionId}/p/p6-studio-audio`,
      label: "Studio Audio Waveform",
    },
    author: "agent",
    text: "Audio waveform scrubbing feedback from before the rename.",
  });
  hub.indexDb.rebuild();

  // Rename/remove p6-studio-audio in place so the slug no longer exists in any round
  await tools.update_collection({
    collectionId: sessionId,
    replacePages: true,
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: "<main><h1>Overview</h1><p>Current page.</p></main>",
      },
      {
        id: "studio-audio-v2",
        title: "Studio Audio v2",
        kind: "html",
        content: "<main><h1>Studio Audio v2</h1><p>Renamed slug.</p></main>",
      },
    ],
  });

  const staleThreadUrl = `${hub.url}/s/${sessionId}/p/p6-studio-audio#thread=${encodeURIComponent(thread.id)}`;

  for (const engine of [chromium, webkit] as const) {
    const opened = await openOverlayPage(t, {
      engine,
      url: staleThreadUrl,
      contextOptions: { viewport: { width: 1280, height: 800 } },
    });
    if (!opened) continue;
    const { page, errors } = opened;

    // Redirected to /s/:id/agreed (never raw JSON) and opened the thread popover
    assert.equal(new URL(page.url()).pathname, `/s/${sessionId}/agreed`);
    await overlay(page, 'dialog.popover[data-has-thread="true"]').waitFor({
      state: "visible",
      timeout: 10_000,
    });
    const threadText = await overlay(
      page,
      'dialog.popover[data-has-thread="true"]',
    ).textContent();
    assert.match(
      threadText ?? "",
      /Audio waveform scrubbing feedback from before the rename\./,
    );

    // Stay settled without looping back to the deleted slug
    await waitForFrames(page, 6);
    assert.equal(new URL(page.url()).pathname, `/s/${sessionId}/agreed`);

    // In-app jump from another page to the stale page+thread falls back to Agreed in place
    await page.goto(`${hub.url}/s/${sessionId}/p/overview`, {
      waitUntil: "load",
    });
    await overlay(page, ".dock").waitFor({ state: "visible", timeout: 10_000 });
    await page.evaluate(
      (href) => {
        window.dispatchEvent(
          new CustomEvent("pair-overlay:navigate", {
            detail: { href },
            cancelable: true,
          }),
        );
      },
      `/s/${sessionId}/p/p6-studio-audio#thread=${encodeURIComponent(thread.id)}`,
    );
    await page.waitForFunction(
      (expected) => window.location.pathname === expected,
      `/s/${sessionId}/agreed`,
      { timeout: 10_000 },
    );
    await overlay(page, 'dialog.popover[data-has-thread="true"]').waitFor({
      state: "visible",
      timeout: 10_000,
    });
    assert.deepEqual(errors, []);
  }
});
