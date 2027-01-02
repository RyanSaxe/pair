import type { TestContext } from "node:test";
import type { Page } from "playwright-core";
import { createToolHandlers } from "../../packages/mcp/src/index.ts";
import { makeLiveLease } from "../helpers/hub.ts";
import { overlay, startTestHub, waitOverlaySettled } from "./test-hub.ts";

const OVERVIEW_HTML = `
<article>
  <h1>Multi-Geometry Surface Audit</h1>
  <p id="geo-para">
    Paragraph anchored by an element thread to verify pin visibility, modal isolation,
    and zero horizontal overflow across desktop, phone, foldable, and tablet viewports.
  </p>
  <section id="geo-region" style="padding: 16px; border: 1px solid rgba(128,128,128,0.25); border-radius: 10px;">
    <h2>Region Anchor Block</h2>
    <p>Wide desktop region mark stays clamped inside the viewport.</p>
  </section>
  <dialog id="geo-native-modal" style="padding: 20px; border-radius: 10px;">
    <h3>Host Native Modal</h3>
    <p>Background overlay pins must stay hidden while this modal is open.</p>
  </dialog>
</article>
`;

export async function setupGeometryHub(t: TestContext) {
  const { hub } = await startTestHub({
    prefix: "pair-multi-geo-",
    withPairPlugin: true,
    t,
  });
  const tools = createToolHandlers({ hub });
  const sessionId = "geo-audit";
  const lease = makeLiveLease("Claude Code", {
    holderId: "agent-geo",
    ttlMs: 3600_000,
  });

  await tools.create_artifact({
    id: "embedded-proto",
    title: "Embedded Prototype Frame",
    kind: "html",
    content:
      '<!doctype html><html><body><p id="inner-proto">Nested prototype</p></body></html>',
    namespace: "artifact",
  });
  const overviewWithIframe = `${OVERVIEW_HTML}\n<iframe id="geo-embedded-frame" src="/a/embedded-proto" style="width:100%;height:120px;border:0"></iframe>`;

  await tools.create_collection({
    id: sessionId,
    title: "Multi-Geometry Audit",
    providerId: "pair",
    namespace: "pair",
    lease,
    metadata: {
      phase: "iterate",
      proposals: [
        {
          id: "prop-viewport",
          title: "Unify visualViewport surface bounds",
          delivers: "Drive every modal, popover, and dock from one source.",
          state: "open",
        },
        {
          id: "prop-dock",
          title: "Publish dock clearance CSS variables",
          delivers:
            "Keep host cards clear of the floating dock at every width.",
          state: "here",
        },
      ],
    },
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: overviewWithIframe,
      },
      {
        id: "details",
        title: "Details",
        kind: "html",
        content: "<article><h1>Details</h1><p>Second page.</p></article>",
      },
    ],
  });

  const review = hub.store.createFeedback(sessionId, {
    revision: 1,
    intent: "keep-iterating",
    items: [],
  });
  hub.store.replyFeedback(sessionId, review.id, {
    outcome: "updated",
    summary: "Round 2 is ready",
  });
  await tools.update_collection({
    collectionId: sessionId,
    round: 2,
    pages: [
      {
        id: "overview",
        title: "Overview",
        kind: "html",
        content: `${overviewWithIframe}\n<!-- round 2 -->`,
      },
      {
        id: "details",
        title: "Details",
        kind: "html",
        content:
          "<article><h1>Details v2</h1><p>Second page updated.</p></article>",
      },
    ],
  });

  hub.store.createThread(sessionId, {
    anchor: {
      type: "element",
      selector: "#geo-para",
      route: `/s/${sessionId}/p/overview`,
      pageId: "overview",
    },
    text: "Verify mark clamping and modal pin isolation.",
  });
  hub.store.createThread(sessionId, {
    anchor: {
      type: "region",
      selector: "#geo-region",
      rect: { x: 0.02, y: 0.1, width: 1.35, height: 4.5 },
      route: `/s/${sessionId}/p/overview`,
      pageId: "overview",
      label: "Wide desktop region",
    },
    text: "Oversized desktop region mark must not cause horizontal overflow.",
  });
  hub.store.createThread(sessionId, {
    anchor: {
      type: "element",
      selector: ".pair-work-head",
      route: `/s/${sessionId}/work`,
    },
    text: "Work header pin for menu-isolation check.",
  });

  await fetch(`${hub.url}/__pair/api/artifacts/${sessionId}/notes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      anchor: {
        kind: "element",
        selector: "#geo-para",
        label: "Overview paragraph",
        route: `/s/${sessionId}/p/overview`,
        pageId: "overview",
      },
      text: "Draft note to populate SendPopover.",
    }),
  });
  hub.indexDb.rebuild();
  return { hub, hubUrl: hub.url, sessionId };
}

export async function gotoOverlayPage(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: "load" });
  await overlay(page, ".dock").waitFor({ state: "visible", timeout: 10_000 });
  await waitOverlaySettled(page);
}
