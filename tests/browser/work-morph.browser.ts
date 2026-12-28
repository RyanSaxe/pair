import assert from "node:assert/strict";
import test from "node:test";
import { createToolHandlers } from "@ryansaxe/pair-mcp";
import { chromium } from "playwright-core";
import { openOverlayPage, startTestHub } from "./test-hub.ts";
import { makeLiveLease } from "../helpers/hub.ts";

const WAIT = { timeout: 15_000 };

const proposal = (id: string, state: string) => ({
  id,
  title: `Work ${id}`,
  delivers: `Delivers ${id}`,
  state,
  steps: [{ id: "s1", label: "First step", status: "queued" }],
});

void test("live hub updates patch Work and the sidebar in place, keeping focus, tab, disclosures, and nodes", async (t) => {
  const { hub } = await startTestHub({ withPairPlugin: true, t });
  const tools = createToolHandlers({ hub });
  const id = "morph";
  await tools.create_collection({
    id,
    title: "Morph session",
    providerId: "pair",
    lease: makeLiveLease("Claude Code"),
    metadata: {
      proposals: [proposal("run", "here"), proposal("idea", "open")],
    },
    pages: [{ id: "intro", title: "Intro", content: "<h1>Intro</h1>" }],
  });
  const setStatus = (text: string, state: "running" | "done" = "running") =>
    tools.set_status({ targetId: id, runId: "work:run", text, state });
  await setStatus("Scanning files");

  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: `${hub.url}/s/${id}/work`,
    contextOptions: { viewport: { width: 1280, height: 860 } },
    collectConsoleErrors: true,
  });
  if (!opened) return;
  const { page, errors } = opened;
  const card = page.locator('[data-proposal="run"]');

  // The reader picks a tab, opens the log, and leaves focus on its summary
  await page.locator('[data-work-tab-btn="running"]').click();
  await card.locator(".pair-work-activity-head").click();
  await card.locator(".pair-work-activity-head").focus();
  await card.evaluate((el) => Reflect.set(el, "__sameNode", true));
  await setStatus("Editing module");
  await card.getByText("Editing module").first().waitFor(WAIT);
  await card.locator(".pair-work-activity-row").nth(1).waitFor(WAIT);
  assert.deepEqual(
    await card.evaluate((el) => ({
      sameNode: Reflect.get(el, "__sameNode"),
      logOpen: el.querySelector("details")?.open,
      focused: document.activeElement?.className,
      tab: document
        .querySelector("[data-work-tabs-wrap]")
        ?.getAttribute("data-work-active-tab"),
      visible: el.getBoundingClientRect().height > 0,
    })),
    {
      sameNode: true,
      logOpen: true,
      focused: "pair-work-activity-head",
      tab: "running",
      visible: true,
    },
  );

  // A new page opens in the sidebar without taking focus off a neighbour
  const workLink = page.locator('.pair-nav a[href$="/work"]');
  await workLink.focus();
  await tools.update_collection({
    collectionId: id,
    pages: [{ id: "next", title: "Next", status: "pending", content: "" }],
  });
  await page.locator('.pair-nav [data-page-id="next"]').waitFor(WAIT);
  assert.equal(
    await workLink.evaluate((el) => el === document.activeElement),
    true,
  );

  // An open menu holds updates back, and closing it lets them through
  await page.locator('[data-work-tab-btn="proposed"]').click();
  await page.locator("[data-proposal-menu-toggle]").click();
  const menu = page.locator('[data-proposal="idea"] .pair-prop-menu');
  await tools.update_collection({
    collectionId: id,
    metadata: { proposals: [proposal("later", "open")] },
  });
  await page.waitForTimeout(700);
  assert.equal(await menu.isVisible(), true);
  assert.equal(await page.locator('[data-proposal="later"]').count(), 0);
  await page.keyboard.press("Escape");
  await page.locator('[data-proposal="later"]').waitFor(WAIT);
  await menu.waitFor({ state: "hidden", ...WAIT });

  // A declined card changes in place and stays on the tab it was acted on from
  const idea = page.locator('[data-proposal="idea"]');
  await idea.evaluate((el) => Reflect.set(el, "__sameNode", true));
  await idea.locator('[data-proposal-action="decline"]').click();
  await idea.locator('[data-proposal-action="undo"]').waitFor(WAIT);
  assert.equal(await idea.isVisible(), true);
  assert.equal(
    await idea.evaluate((el) => Reflect.get(el, "__sameNode")),
    true,
  );

  // Switching view and back swaps content, and nothing is left mid-exit
  await page.locator('.pair-nav a[href$="/p/intro"]').click();
  await page.locator(".pair-doc h1", { hasText: "Intro" }).waitFor(WAIT);
  assert.equal(new URL(page.url()).pathname, `/s/${id}/p/intro`);
  await page.goBack();
  await page.locator("[data-work-tabs-wrap]").waitFor(WAIT);
  await page.waitForFunction(
    () => document.querySelector("[data-morph-exit]") === null,
    undefined,
    WAIT,
  );

  // Submitting feedback switches cleanly to the Activity tab via #tab=activity
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("pair-overlay:feedback-sent"));
  });
  await page.waitForFunction(
    () =>
      document
        .querySelector("[data-work-tabs-wrap]")
        ?.getAttribute("data-work-active-tab") === "activity" &&
      !document
        .querySelector<HTMLElement>("[data-work-activity-panel]")
        ?.hasAttribute("hidden"),
    undefined,
    WAIT,
  );

  // Switching to Proposed clears #tab=activity and live hub SSE updates stay on Proposed
  await page.locator('[data-work-tab-btn="proposed"]').click();
  await page.waitForFunction(
    () =>
      document
        .querySelector("[data-work-tabs-wrap]")
        ?.getAttribute("data-work-active-tab") === "proposed" &&
      window.location.hash === "",
    undefined,
    WAIT,
  );
  await tools.set_status({
    targetId: id,
    runId: "subagent-check",
    state: "running",
    text: "Background worker update must not yank tab",
  });
  await page.waitForFunction(
    () =>
      (
        document.querySelector("[data-work-activity-panel]")?.textContent ?? ""
      ).includes("Background worker update must not yank tab"),
    undefined,
    WAIT,
  );
  assert.equal(
    await page
      .locator("[data-work-tabs-wrap]")
      .getAttribute("data-work-active-tab"),
    "proposed",
    "Live SSE run updates must not yank Work away from the user's chosen tab",
  );
  assert.deepEqual(errors, []);
});
