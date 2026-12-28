import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import { chromium, webkit } from "playwright-core";
import {
  updateTargetStatus,
  type PairServerHandle,
} from "../../packages/server/src/index.ts";
import {
  DESKTOP_CHROMIUM_OPTS,
  MOBILE_WEBKIT_OPTS,
  SHEET,
  seedPairSession,
} from "./motion-helpers.ts";
import { openOverlayPage, overlay, startTestHub } from "./test-hub.ts";

const SESSION_ID = "thread-scroll";

async function setupThreadHub(t: TestContext): Promise<{
  readonly hub: PairServerHandle;
  readonly pageUrl: string;
}> {
  const { hub } = await startTestHub({
    prefix: "pair-thread-scroll-",
    withPairPlugin: true,
    t,
  });
  const tools = await seedPairSession(hub, {
    id: SESSION_ID,
    title: "Thread Scroll & Delivery",
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: "<article><h1>Thread scroll</h1><p>Body.</p></article>",
      },
    ],
  });
  t.after(() => tools.releaseLeases());
  return { hub, pageUrl: `${hub.url}/s/${SESSION_ID}/p/overview` };
}

function seedLongScrollThread(hub: PairServerHandle): string {
  const thread = hub.store.createThread(SESSION_ID, {
    anchor: { type: "page" },
    text: "Initial long-thread scrollback prompt",
  });
  for (let i = 1; i <= 54; i += 1) {
    hub.store.addThreadMessage(SESSION_ID, thread.id, {
      author: i % 2 === 0 ? "reviewer" : "agent",
      text: `Scrollback turn ${i}\n\n${"Steady paragraph content for layout height. ".repeat(6)}`,
    });
  }
  return thread.id;
}

void test("long thread wheel scrollback in Inbox loads all history without blocking wheel input or teleporting the viewport", async (t) => {
  const { hub, pageUrl } = await setupThreadHub(t);
  const threadId = seedLongScrollThread(hub);
  const opened = await openOverlayPage(t, {
    engine: chromium,
    url: pageUrl,
    contextOptions: DESKTOP_CHROMIUM_OPTS,
  });
  if (!opened) return;
  const { page } = opened;

  await overlay(page, '.dock button[aria-label^="Inbox"]').click();
  await overlay(page, SHEET).waitFor({ state: "visible" });
  const row = overlay(
    page,
    `.cw-row[data-flip-key="thread:${SESSION_ID}:${threadId}"]`,
  );
  await row.waitFor({ state: "visible" });
  await row.click();

  const scroller = overlay(page, ".cw-scroll.is-thread");
  await scroller.waitFor({ state: "visible" });
  await page.waitForFunction(() => {
    const root = document.getElementById("__pair_overlay_host__")?.shadowRoot;
    const el = root?.querySelector<HTMLElement>(".cw-scroll.is-thread");
    return Boolean(el && el.scrollTop > 100);
  });
  await page.waitForTimeout(300);

  const box = await scroller.boundingBox();
  assert.ok(box, "expected Inbox thread scroll container box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

  const audit = page.evaluate(
    () =>
      new Promise<{
        readonly wheelBlocked: number;
        readonly maxPrependJump: number;
        readonly prepends: number;
        readonly count: number;
        readonly scrollTop: number;
      }>((resolve) => {
        const root = document.getElementById(
          "__pair_overlay_host__",
        )?.shadowRoot;
        const el = root?.querySelector<HTMLElement>(".cw-scroll.is-thread");
        if (!el) {
          resolve({
            wheelBlocked: -1,
            maxPrependJump: -1,
            prepends: 0,
            count: 0,
            scrollTop: -1,
          });
          return;
        }
        let wheelBlocked = 0;
        let maxPrependJump = 0;
        let prepends = 0;
        let done = false;
        const onWheel = (ev: WheelEvent): void => {
          if (ev.defaultPrevented && el.scrollTop > 1) wheelBlocked += 1;
        };
        el.addEventListener("wheel", onWheel);
        const readVis = () => {
          const sr = el.getBoundingClientRect();
          return Array.from(el.querySelectorAll<HTMLElement>("[data-msg-id]"))
            .map((n) => ({
              id: n.getAttribute("data-msg-id") ?? "",
              top: n.getBoundingClientRect().top - sr.top,
            }))
            .filter((m) => m.top >= -80 && m.top <= sr.height + 80);
        };
        let prev = { sh: el.scrollHeight, vis: readVis() };
        const sample = (): void => {
          if (done) return;
          const cur = { sh: el.scrollHeight, vis: readVis() };
          if (cur.sh - prev.sh > 200) {
            prepends += 1;
            const shared = cur.vis.find((m) =>
              prev.vis.some((p) => p.id === m.id),
            );
            const prevM = shared
              ? prev.vis.find((p) => p.id === shared.id)
              : undefined;
            const shift =
              shared && prevM ? Math.abs(shared.top - prevM.top) : 9999;
            maxPrependJump = Math.max(maxPrependJump, shift);
          }
          prev = cur;
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
        const finish = (): void => {
          if (done) return;
          done = true;
          el.removeEventListener("wheel", onWheel);
          resolve({
            wheelBlocked,
            maxPrependJump,
            prepends,
            count: el.querySelectorAll("[data-msg-id]").length,
            scrollTop: el.scrollTop,
          });
        };
        Reflect.set(window, "__finishScrollAudit", finish);
        window.setTimeout(finish, 10_000);
      }),
  );

  for (let i = 0; i < 90; i += 1) {
    await page.mouse.wheel(0, -180);
    await page.waitForTimeout(20);
    if (i >= 20 && i % 5 === 0) {
      const loaded = await overlay(
        page,
        ".cw-scroll.is-thread [data-msg-id]",
      ).count();
      if (loaded >= 50) break;
    }
  }
  await page.waitForTimeout(150);
  await page.evaluate(() => {
    const finish: unknown = Reflect.get(window, "__finishScrollAudit");
    if (typeof finish === "function") Reflect.apply(finish, undefined, []);
  });

  const summary = await audit;

  assert.equal(summary.wheelBlocked, 0, "wheel events must not be blocked");
  assert.ok(
    summary.count >= 50,
    `expected full thread loaded, got ${summary.count}`,
  );
  assert.ok(summary.prepends >= 1, "expected at least one paginated prepend");
  assert.ok(
    summary.maxPrependJump <= 240,
    `expected no prepend viewport teleport, saw ${summary.maxPrependJump}px`,
  );
});

void test("phone delivery stage stays on the same row from Sending to Waiting for agent and suppresses stale flash during post-wake resync", async (t) => {
  const { hub, pageUrl } = await setupThreadHub(t);
  const thread = hub.store.createThread(SESSION_ID, {
    anchor: { type: "page" },
    text: "Check delivery stage alignment",
  });
  hub.store.addThreadMessage(SESSION_ID, thread.id, {
    author: "agent",
    text: "Ready for your follow-up.",
  });

  const opened = await openOverlayPage(t, {
    engine: webkit,
    url: pageUrl,
    contextOptions: MOBILE_WEBKIT_OPTS,
  });
  if (!opened) return;
  const { page } = opened;

  await page.route(
    (url) => url.pathname.includes("/threads/"),
    async (r) => {
      if (r.request().method() === "POST") {
        await new Promise((res) => setTimeout(res, 350));
      }
      await r.continue();
    },
  );

  await overlay(page, '.dock button[aria-label^="Inbox"]').click();
  await overlay(page, SHEET).waitFor({ state: "visible" });
  const row = overlay(
    page,
    `.cw-row[data-flip-key="thread:${SESSION_ID}:${thread.id}"]`,
  );
  await row.click();
  await overlay(page, ".cw-reply textarea").fill("Testing row stability");
  await overlay(page, '.cw-reply button[aria-label="Send reply"]').click();

  const sendingRow = overlay(
    page,
    '.msg-stage[data-phase="waking"] .msg-stage-row',
  );
  await sendingRow.waitFor({ state: "visible" });
  const sendingBox = await sendingRow.boundingBox();
  assert.ok(sendingBox, "expected Sending stage row box");

  const waitingRow = overlay(
    page,
    '.msg-stage[data-phase="sent"] .msg-stage-row',
  );
  await waitingRow.waitFor({ state: "visible" });
  const waitingBox = await waitingRow.boundingBox();
  assert.ok(waitingBox, "expected Waiting for agent stage row box");
  assert.ok(
    Math.abs(waitingBox.y - sendingBox.y) <= 1.5,
    `delivery stage hopped vertically: ${sendingBox.y} -> ${waitingBox.y}`,
  );

  updateTargetStatus(hub, SESSION_ID, {
    runId: `thread:${thread.id}`,
    label: "Agent",
    state: "running",
    text: "Waiting for agent…",
  });

  let feedbackWakeAttempts = 0;
  let threadsWakeAttempts = 0;
  let repliedOnServer = false;
  const completeAgentReply = (): void => {
    if (repliedOnServer) return;
    repliedOnServer = true;
    hub.store.addThreadMessage(SESSION_ID, thread.id, {
      author: "agent",
      text: "Completed while asleep.",
    });
    updateTargetStatus(hub, SESSION_ID, {
      runId: `thread:${thread.id}`,
      label: "Agent",
      state: "done",
      text: "Done",
    });
  };

  await page.route(
    (url) => url.pathname.endsWith("/feedback"),
    async (r) => {
      feedbackWakeAttempts += 1;
      if (feedbackWakeAttempts === 1) {
        await r.abort("failed");
        return;
      }
      if (feedbackWakeAttempts === 2) {
        await r.fulfill({ status: 503, body: "Temporarily unavailable" });
        return;
      }
      completeAgentReply();
      await r.continue();
    },
  );
  await page.route(
    (url) => url.pathname.endsWith("/__pair/api/threads"),
    async (r) => {
      threadsWakeAttempts += 1;
      if (threadsWakeAttempts === 1) {
        await r.abort("failed");
        return;
      }
      if (threadsWakeAttempts === 2) {
        await r.fulfill({ status: 503, body: "Temporarily unavailable" });
        return;
      }
      completeAgentReply();
      await r.continue();
    },
  );

  const wakeAudit = await page.evaluate(
    () =>
      new Promise<{
        readonly violations: readonly string[];
        readonly sawReply: boolean;
        readonly framesChecked: number;
      }>((resolve) => {
        const realNow = Date.now.bind(Date);
        let offsetMs = 0;
        Date.now = () => realNow() + offsetMs;
        let hidden = false;
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => (hidden ? "hidden" : "visible"),
        });
        Object.defineProperty(document, "hidden", {
          configurable: true,
          get: () => hidden,
        });

        const sr = document.getElementById("__pair_overlay_host__")?.shadowRoot;
        const violations: string[] = [];
        let framesChecked = 0;
        let sawReply = false;
        let postReplyFrames = 0;
        let finished = false;

        const FORBIDDEN_SELECTORS = [
          ".msg-stage-ping",
          ".tec-ping-bar",
          ".tec-ping-btn",
          ".msg-stalled-bar",
          ".cw-row-warn",
          ".msg-delivery-warn",
        ];

        const checkButton = (btn: HTMLButtonElement): void => {
          const label =
            `${btn.textContent ?? ""} ${btn.getAttribute("aria-label") ?? ""}`.trim();
          if (/\bping(?:ing|ed)?\b/i.test(label)) {
            violations.push(`button-ping:${label}`);
          }
          if (/\bretry(?:ing)?\b/i.test(label)) {
            violations.push(`button-retry:${label}`);
          }
        };

        const scanShadow = (): void => {
          if (!sr) return;
          for (const sel of FORBIDDEN_SELECTORS) {
            if (sr.querySelector(sel)) violations.push(`selector:${sel}`);
          }
          for (const btn of sr.querySelectorAll("button")) checkButton(btn);
          if (sr.textContent?.includes("Completed while asleep.")) {
            sawReply = true;
          }
        };

        const observer = new MutationObserver(scanShadow);
        if (sr) {
          observer.observe(sr, {
            childList: true,
            subtree: true,
            attributes: true,
            characterData: true,
          });
        }

        const finish = (): void => {
          if (finished) return;
          finished = true;
          observer.disconnect();
          Date.now = realNow;
          resolve({
            violations: Array.from(new Set(violations)),
            sawReply,
            framesChecked,
          });
        };

        const timeout = window.setTimeout(finish, 6000);
        const tick = (): void => {
          if (finished) return;
          framesChecked += 1;
          scanShadow();
          if (sawReply) {
            postReplyFrames += 1;
            if (postReplyFrames >= 4) {
              window.clearTimeout(timeout);
              finish();
              return;
            }
          }
          window.requestAnimationFrame(tick);
        };

        hidden = true;
        document.dispatchEvent(new Event("visibilitychange"));
        offsetMs = 10 * 60_000;
        hidden = false;
        document.dispatchEvent(new Event("visibilitychange"));
        scanShadow();
        window.requestAnimationFrame(tick);
      }),
  );

  assert.ok(
    feedbackWakeAttempts >= 3,
    `expected at least 3 /feedback wake attempts, saw ${feedbackWakeAttempts}`,
  );
  assert.ok(
    threadsWakeAttempts >= 3,
    `expected at least 3 /__pair/api/threads wake attempts, saw ${threadsWakeAttempts}`,
  );
  assert.equal(
    wakeAudit.sawReply,
    true,
    "expected completed agent reply to render after 3rd wake sync attempt",
  );
  assert.ok(
    wakeAudit.framesChecked >= 4,
    `expected animation-frame audit during wake, saw ${wakeAudit.framesChecked} frames`,
  );
  assert.deepEqual(
    wakeAudit.violations,
    [],
    `forbidden Ping/Retry/stalled elements appeared during hostile wake: ${wakeAudit.violations.join(", ")}`,
  );
});
