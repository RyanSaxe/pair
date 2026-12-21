import assert from "node:assert/strict";
import test from "node:test";
import type { SearchHit } from "@ryansaxe/pair-protocol";
import type {
  Attachment,
  FeedbackState,
} from "@ryansaxe/pair-protocol/overlay-types";
import { partitionReviewQueue } from "../src/actions.ts";
import { resolveRowDestination } from "../src/components/commandSheetHelpers.ts";
import { computeFreeDockAnchoredStyle } from "../src/dockAnchorLayout.ts";
import { computeDockSelectionPillPlacement } from "../src/selectionLayout.ts";
import { normalizeVisualViewportOffsets } from "../src/viewport.ts";
import {
  clampFreeDockCoord,
  computeDefaultFreeCoord,
} from "../src/hooks/useDockDrag.ts";
import { resolveDragRelease } from "../src/hooks/useSheetResize.ts";
import { selectStatusPill } from "../src/state/status.ts";
import {
  overlayReducer,
  SEND_SURFACE,
  type PopoverSurface,
} from "../src/state/surface.ts";
import type {
  WorkbenchItem,
  WorkbenchPageItem,
  WorkbenchThreadItem,
} from "../src/hooks/workbenchTypes.ts";
import {
  clearPendingDraft,
  consumePendingDraft,
  savePendingDraft,
  type PendingNewDraft,
} from "../src/route.ts";
import {
  collectAvailableRevisions,
  filterWorkbenchItems,
} from "../src/state/workbenchFilters.ts";

function makeHit(
  overrides: Partial<SearchHit["document"]> & {
    id: string;
    targetId: string;
    title: string;
    href: string;
  },
): SearchHit {
  return {
    document: {
      providerId: overrides.providerId ?? "artifact",
      namespace: overrides.namespace ?? "artifact",
      subtitle: overrides.subtitle,
      body: "",
      tier: "live",
      tags: overrides.tags ?? [],
      updatedAt: "2026-12-17T10:00:00Z",
      ...overrides,
    },
    snippet: "",
    score: 1,
  };
}

function makePage(
  overrides: Partial<WorkbenchPageItem> & {
    docId: string;
    targetId: string;
    title: string;
    href: string;
  },
): WorkbenchPageItem {
  return {
    kind: "page",
    typeLabel: "Page",
    key: `page:${overrides.docId}`,
    pinDocId: overrides.docId,
    subtitle: null,
    snippet: "",
    namespace: "pair",
    isCurrent: false,
    isPinned: false,
    revision: null,
    hubHit: null,
    unread: false,
    updatedAt: "2026-12-17T10:00:00Z",
    ...overrides,
  };
}

function makeThread(
  overrides: Partial<WorkbenchThreadItem> & {
    targetId: string;
    threadId: string;
    title: string;
  },
): WorkbenchThreadItem {
  const key = `thread:${overrides.targetId}:${overrides.threadId}`;
  return {
    kind: "thread",
    typeLabel: "Thread",
    key,
    pinDocId: key,
    isLocal: false,
    isExternal: false,
    isAsk: false,
    isOnCurrentRoute: false,
    anchorRoute: null,
    namespace: "pair",
    targetTitle: "Other session",
    sourceLabel: null,
    sourceHref: null,
    anchorQuote: null,
    canLocateOnPage: false,
    options: [],
    messages: [],
    unread: false,
    resolved: false,
    isPinned: false,
    revision: null,
    updatedAt: "2026-12-17T10:00:00Z",
    ...overrides,
  };
}

void test("resolveRowDestination formats human-friendly destinations and never leaks internal strings", () => {
  const ctx = {
    artifactId: "sess-1",
    currentRoute: "/s/sess-1/p/overview",
    revisionLabel: "round",
    currentRevision: 2,
  };

  const herePage = makePage({
    docId: "pair:sess-1:page:overview",
    targetId: "sess-1",
    title: "Overview",
    href: "/s/sess-1/p/overview",
    isCurrent: true,
    revision: 2,
  });
  assert.deepEqual(resolveRowDestination(herePage, ctx), {
    label: "Here",
    navigates: false,
  });

  const siblingPage = makePage({
    docId: "pair:sess-1:page:rollout-plan",
    targetId: "sess-1",
    title: "Rollout plan",
    href: "/s/sess-1/p/rollout-plan",
    revision: 2,
  });
  assert.deepEqual(resolveRowDestination(siblingPage, ctx), {
    label: "Rollout plan",
    navigates: true,
  });

  const olderRoundPage = makePage({
    docId: "pair:sess-1:r1:legacy-metrics",
    targetId: "sess-1",
    title: "Legacy metrics",
    href: "/s/sess-1/r/1/p/legacy-metrics",
    revision: 1,
  });
  assert.deepEqual(resolveRowDestination(olderRoundPage, ctx), {
    label: "Round 1 › Legacy metrics",
    navigates: true,
  });

  const otherSessionPage = makePage({
    docId: "pair:sess-2:page:retries",
    targetId: "sess-2",
    title: "Retries",
    subtitle: "Billing Queue · Round 2",
    href: "/s/sess-2/p/retries",
    namespace: "pair",
    revision: 2,
  });
  assert.deepEqual(resolveRowDestination(otherSessionPage, ctx), {
    label: "Billing Queue",
    navigates: true,
  });

  const otherSessionRoot = makePage({
    docId: "collection:sess-2",
    targetId: "sess-2",
    title: "Billing Queue",
    subtitle: "round 2",
    href: "/s/sess-2",
    namespace: "pair",
    revision: 2,
  });
  assert.deepEqual(resolveRowDestination(otherSessionRoot, ctx), {
    label: "Round 2 · Billing Queue",
    navigates: true,
  });

  const otherSessionAgreed = makePage({
    docId: "pair:sess-2:agreed",
    targetId: "sess-2",
    title: "Billing Queue: Agreed",
    subtitle: "Round 2",
    href: "/s/sess-2/agreed",
    namespace: "pair",
    revision: 2,
  });
  assert.deepEqual(resolveRowDestination(otherSessionAgreed, ctx), {
    label: "Billing Queue",
    navigates: true,
  });

  const standaloneHtml = makePage({
    docId: "artifact:html-1",
    targetId: "html-1",
    title: "Latency Report",
    subtitle: "html rev 1",
    href: "/a/html-1",
    namespace: "artifact",
    revision: 1,
    hubHit: makeHit({
      id: "artifact:html-1",
      targetId: "html-1",
      title: "Latency Report",
      subtitle: "html rev 1",
      href: "/a/html-1",
      tags: ["html", "artifact", "live"],
    }),
  });
  assert.deepEqual(resolveRowDestination(standaloneHtml, ctx), {
    label: "Standalone",
    navigates: true,
  });

  const attachedUrl = makePage({
    docId: "artifact:url-1",
    targetId: "url-1",
    title: "Local Dev App",
    subtitle: "url rev 1",
    href: "/a/url-1",
    namespace: "artifact",
    revision: 1,
    hubHit: makeHit({
      id: "artifact:url-1",
      targetId: "url-1",
      title: "Local Dev App",
      subtitle: "url rev 1",
      href: "/a/url-1",
      tags: ["url", "artifact", "live"],
    }),
  });
  assert.deepEqual(resolveRowDestination(attachedUrl, ctx), {
    label: "Attached page",
    navigates: true,
  });

  const hereThread = makeThread({
    targetId: "sess-1",
    threadId: "th-here",
    title: "Question here",
    isLocal: true,
    isOnCurrentRoute: true,
  });
  assert.deepEqual(resolveRowDestination(hereThread, ctx), {
    label: "Here",
    navigates: false,
  });
});

void test("Round N filter isolates session rounds from standalone HTML and attached URL rev 1 artifacts", () => {
  const round2Page = makePage({
    docId: "pair:sess-1:page:overview",
    targetId: "sess-1",
    title: "Overview",
    subtitle: "Session · Round 2",
    href: "/s/sess-1/p/overview",
    revision: 2,
  });
  const round1Page = makePage({
    docId: "pair:sess-1:r1:legacy",
    targetId: "sess-1",
    title: "Legacy metrics",
    subtitle: "Session · Round 1",
    href: "/s/sess-1/r/1/p/legacy",
    revision: 1,
  });
  const standaloneHtml = makePage({
    docId: "artifact:html-1",
    targetId: "html-1",
    title: "Standalone HTML",
    subtitle: "html rev 1",
    href: "/a/html-1",
    namespace: "artifact",
    revision: 1,
    hubHit: makeHit({
      id: "artifact:html-1",
      targetId: "html-1",
      title: "Standalone HTML",
      subtitle: "html rev 1",
      href: "/a/html-1",
      tags: ["html", "artifact", "live"],
    }),
  });
  const attachedUrl = makePage({
    docId: "artifact:url-1",
    targetId: "url-1",
    title: "Attached URL",
    subtitle: "url rev 1",
    href: "/a/url-1",
    namespace: "artifact",
    revision: 1,
    hubHit: makeHit({
      id: "artifact:url-1",
      targetId: "url-1",
      title: "Attached URL",
      subtitle: "url rev 1",
      href: "/a/url-1",
      tags: ["url", "artifact", "live"],
    }),
  });
  const standaloneThread = makeThread({
    targetId: "html-1",
    threadId: "th-html",
    title: "Standalone thread",
    sourceHref: "/a/html-1#thread=th-html",
    revision: 1,
  });

  const items: WorkbenchItem[] = [
    round2Page,
    round1Page,
    standaloneHtml,
    attachedUrl,
    standaloneThread,
  ];

  // With only Round 2 session items + standalone rev 1 artifacts, rev 1 is NOT offered as a Round
  assert.deepEqual(
    collectAvailableRevisions([round2Page, standaloneHtml, attachedUrl], {
      artifactId: "sess-1",
      revisionLabel: "round",
    }),
    [2],
  );

  // Filtering by Round 1 only returns session Round 1 items, never standalone HTML/URL artifacts
  const round1Filtered = filterWorkbenchItems(
    items,
    {
      localOnly: false,
      selectedKinds: [],
      revisionFilter: 1,
      revisionLabel: "round",
    },
    "sess-1",
  );
  assert.deepEqual(
    round1Filtered.map((item) => item.key),
    [round1Page.key],
  );
});

function parsePx(value: string | number | undefined): number {
  return Number.parseFloat(String(value ?? "0"));
}

void test("computeFreeDockAnchoredStyle places popovers clear of free-placed vertical and horizontal docks and preserves default right-edge alignment", () => {
  const viewport = { w: 1440, h: 900 };
  const zeroSafe = { top: 0, right: 0, bottom: 0, left: 0 };

  // 1. Default right-edge vertical dock keeps right: 68px
  const rightEdge = computeFreeDockAnchoredStyle({
    dock: {
      rect: { left: 1384, top: 304, width: 42, height: 292 },
      isVertical: true,
    },
    width: 376,
    safe: zeroSafe,
    viewport,
  });
  assert.equal(rightEdge.left, "auto");
  assert.equal(rightEdge.right, "68px");
  assert.equal(rightEdge.bottom, "304px");

  // 2. Interior vertical dock at (200, 300) opens cleanly to the right with zero overlap
  const freeVert = computeFreeDockAnchoredStyle({
    dock: {
      rect: { left: 200, top: 300, width: 42, height: 292 },
      isVertical: true,
    },
    width: 376,
    safe: zeroSafe,
    viewport,
  });
  assert.equal(freeVert.right, "auto");
  assert.ok(
    parsePx(freeVert.left) >= 200 + 42 + 12,
    `Expected popover left (${String(freeVert.left)}) to clear vertical dock right edge (242)`,
  );

  // 3. Interior horizontal dock at (200, 80) opens cleanly below with zero overlap
  const freeHoriz = computeFreeDockAnchoredStyle({
    dock: {
      rect: { left: 200, top: 80, width: 324, height: 42 },
      isVertical: false,
    },
    width: 360,
    safe: zeroSafe,
    viewport,
  });
  assert.equal(freeHoriz.bottom, "auto");
  assert.ok(
    parsePx(freeHoriz.top) >= 80 + 42 + 12,
    `Expected popover top (${String(freeHoriz.top)}) to clear horizontal dock bottom edge (122)`,
  );

  // 4. Bottom-center horizontal dock opens cleanly above and respects safe insets
  const bottomHoriz = computeFreeDockAnchoredStyle({
    dock: {
      rect: { left: 558, top: 844, width: 324, height: 42 },
      isVertical: false,
    },
    width: 360,
    safe: { top: 48, right: 0, bottom: 0, left: 220 },
    viewport,
  });
  assert.equal(bottomHoriz.top, "auto");
  assert.ok(
    parsePx(bottomHoriz.bottom) >= 900 - 844 + 12,
    `Expected popover bottom (${String(bottomHoriz.bottom)}) to clear bottom dock`,
  );
  assert.ok(
    parsePx(bottomHoriz.left) >= 220 + 14,
    `Expected popover left (${String(bottomHoriz.left)}) to respect safeRect.left`,
  );
});

void test("savePendingDraft, consumePendingDraft, and clearPendingDraft preserve unsaved drafts across navigation", () => {
  const store = new Map<string, string>();
  const mockWindow = {
    sessionStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, val: string) => {
        store.set(key, val);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    },
  };
  const prevWindow: unknown = Reflect.get(globalThis, "window");
  Reflect.set(globalThis, "window", mockWindow);
  try {
    const attachment: Attachment = {
      id: "att-1",
      kind: "image",
      mimeType: "image/png",
      fileName: "shot.png",
      filePath: "/uploads/shot.png",
      width: 200,
      height: 120,
    };
    const draft: PendingNewDraft = {
      mode: "note",
      anchor: {
        kind: "text",
        selector: "p:nth-of-type(1)",
        quote: "p99 latency",
        prefix: "check ",
        suffix: " budget",
        occurrence: 0,
        route: "/s/sess-1/p/overview",
      },
      rect: { left: 40, top: 100, width: 120, height: 20 },
      draft: { text: "Verify p99 latency budget", attachments: [attachment] },
      route: "/s/sess-1/p/overview",
    };

    savePendingDraft("sess-1", draft);
    const restored = consumePendingDraft("sess-1");
    assert.deepEqual(restored, draft);
    assert.equal(consumePendingDraft("sess-1"), null);

    savePendingDraft("sess-1", draft);
    clearPendingDraft("sess-1");
    assert.equal(consumePendingDraft("sess-1"), null);
  } finally {
    if (prevWindow === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      Reflect.set(globalThis, "window", prevWindow);
    }
  }
});

void test("phone dock defaults 18px clear of iOS home-indicator safe area, allows dragging down to 8px, and still clears host fixed bottom bars", () => {
  const viewport = { w: 390, h: 844 };
  const dockSize = { w: 344, h: 48 };

  // Face ID iPhone with viewport-fit=cover (env bottom = 34px, no host bottom bar)
  const iosSafe = { top: 59, right: 0, bottom: 34, left: 0, domBottom: 0 };
  const defaultCoord = computeDefaultFreeCoord("horizontal", dockSize, {
    safe: iosSafe,
    viewport,
  });
  assert.equal(viewport.h - (defaultCoord.y + dockSize.h), 18);

  const draggedBottom = clampFreeDockCoord({ x: 20, y: 9999 }, dockSize, {
    safe: iosSafe,
    viewport,
  });
  assert.equal(viewport.h - (draggedBottom.y + dockSize.h), 8);

  // Host page with a 56px fixed bottom bar still pushes both default and drag above the bar
  const hostBarSafe = { top: 0, right: 0, bottom: 56, left: 0, domBottom: 56 };
  const aboveBarDefault = computeDefaultFreeCoord("horizontal", dockSize, {
    safe: hostBarSafe,
    viewport,
  });
  const aboveBarDragged = clampFreeDockCoord({ x: 20, y: 9999 }, dockSize, {
    safe: hostBarSafe,
    viewport,
  });
  assert.equal(viewport.h - (aboveBarDefault.y + dockSize.h), 64);
  assert.equal(viewport.h - (aboveBarDragged.y + dockSize.h), 64);
});

void test("partitionReviewQueue scopes Send to active threads with new activity or opt-in and surfaces newly resolved threads once", () => {
  const feedback = {
    artifactId: "art-send",
    lastEventId: 5,
    notes: [],
    submissions: [],
    inputs: {},
    threads: [
      {
        id: "t-old-sent",
        anchor: { kind: "page" as const },
        messages: [
          {
            id: "m1",
            author: "reviewer" as const,
            markdown: "Old sent thread",
            attachments: [],
            createdAt: "2026-12-20T00:00:00Z",
          },
        ],
        includeInReview: false,
        lastSentAt: "2026-12-20T01:00:00Z",
        resolved: false,
        unread: false,
        createdAt: "2026-12-20T00:00:00Z",
        updatedAt: "2026-12-20T00:30:00Z",
      },
      {
        id: "t-new-activity",
        anchor: { kind: "page" as const },
        messages: [
          {
            id: "m2",
            author: "reviewer" as const,
            markdown: "Fresh reply",
            attachments: [],
            createdAt: "2026-12-20T02:00:00Z",
          },
        ],
        includeInReview: true,
        lastSentAt: "2026-12-20T01:00:00Z",
        resolved: false,
        unread: false,
        createdAt: "2026-12-20T00:00:00Z",
        updatedAt: "2026-12-20T02:00:00Z",
      },
      {
        id: "t-newly-resolved",
        anchor: { kind: "page" as const },
        messages: [
          {
            id: "m3",
            author: "reviewer" as const,
            markdown: "Resolved since last send",
            attachments: [],
            createdAt: "2026-12-20T00:10:00Z",
          },
        ],
        includeInReview: false,
        lastSentAt: "2026-12-20T01:00:00Z",
        resolvedAt: "2026-12-20T02:30:00Z",
        resolved: true,
        unread: false,
        createdAt: "2026-12-20T00:10:00Z",
        updatedAt: "2026-12-20T02:30:00Z",
      },
      {
        id: "t-already-sent-resolved",
        anchor: { kind: "page" as const },
        messages: [
          {
            id: "m4",
            author: "reviewer" as const,
            markdown: "Resolved before last send",
            attachments: [],
            createdAt: "2026-12-20T00:05:00Z",
          },
        ],
        includeInReview: false,
        lastSentAt: "2026-12-20T03:00:00Z",
        resolvedAt: "2026-12-20T02:00:00Z",
        resolved: true,
        unread: false,
        createdAt: "2026-12-20T00:05:00Z",
        updatedAt: "2026-12-20T02:00:00Z",
      },
    ],
  };

  const q = partitionReviewQueue(feedback, "");
  assert.deepEqual(
    q.threads.map((t) => t.thread.id),
    ["t-new-activity"],
  );
  assert.deepEqual(
    q.resolvedThreads.map((t) => t.thread.id),
    ["t-newly-resolved"],
  );
  assert.equal(q.canSend, true);
});

void test("overlayReducer clears returnToMinimized on minimize and preserves non-empty popover drafts on same-selection reopen", () => {
  const firstMinimized: PopoverSurface = {
    kind: "popover",
    selection: { kind: "thread", threadId: "th-1" },
    draft: { text: "Unsent reply on th-1", attachments: [] },
    minimized: true,
  };
  const secondOpen = overlayReducer(firstMinimized, {
    type: "set_surface",
    next: {
      kind: "popover",
      selection: { kind: "thread", threadId: "th-2" },
      draft: { text: "Draft on th-2", attachments: [] },
      minimized: false,
    },
  });
  assert.equal(secondOpen.kind, "popover");
  assert.deepEqual(secondOpen.returnToMinimized, firstMinimized);

  // Minimizing the second popover clears stale returnToMinimized
  const secondMinimized = overlayReducer(secondOpen, {
    type: "popover_edit",
    edit: { kind: "set_minimized", minimized: true },
  });
  assert.equal(secondMinimized.kind, "popover");
  assert.equal(secondMinimized.minimized, true);
  assert.equal(secondMinimized.returnToMinimized, undefined);

  // Reopening the same thread preserves its unsaved draft and expands
  const reopenedDirect = overlayReducer(secondMinimized, {
    type: "set_surface",
    next: {
      kind: "popover",
      selection: { kind: "thread", threadId: "th-2" },
      draft: { text: "", attachments: [] },
      minimized: false,
    },
  });
  assert.equal(reopenedDirect.kind, "popover");
  assert.equal(reopenedDirect.minimized, false);
  assert.equal(reopenedDirect.draft.text, "Draft on th-2");

  // Reopening the same thread from SendPopover (carrying returnToMinimized) also preserves its draft
  const viaSend = overlayReducer(secondMinimized, {
    type: "set_surface",
    next: SEND_SURFACE,
  });
  const reopenedFromSend = overlayReducer(viaSend, {
    type: "set_surface",
    next: {
      kind: "popover",
      selection: { kind: "thread", threadId: "th-2" },
      draft: { text: "", attachments: [] },
      minimized: false,
    },
  });
  assert.equal(reopenedFromSend.kind, "popover");
  assert.equal(reopenedFromSend.minimized, false);
  assert.equal(reopenedFromSend.draft.text, "Draft on th-2");
});

void test("resolveDragRelease never collapses when dragging a short sheet up and ignores compact micro-jitter", () => {
  const detentHeights = { compact: 220, medium: 420, expanded: 640 };

  // Short sheet (120px) dragged UP by 30px to 150px (< 160px collapse threshold) must NOT collapse
  assert.equal(
    resolveDragRelease({
      detent: "compact",
      finalHeight: 150,
      collapseTravel: -30,
      collapseVelocity: -0.4,
      detentHeights,
    }),
    "compact",
  );

  // Dragging DOWN below 160px collapses cleanly
  assert.equal(
    resolveDragRelease({
      detent: "compact",
      finalHeight: 135,
      collapseTravel: 25,
      collapseVelocity: 0.2,
      detentHeights,
    }),
    "collapse",
  );

  // Fast downward micro-jitter (< 24px) on compact detent must NOT collapse
  assert.equal(
    resolveDragRelease({
      detent: "compact",
      finalHeight: 210,
      collapseTravel: 10,
      collapseVelocity: 1.2,
      detentHeights,
    }),
    "compact",
  );

  // Real downward fling (>= 24px) on compact detent collapses
  assert.equal(
    resolveDragRelease({
      detent: "compact",
      finalHeight: 190,
      collapseTravel: 30,
      collapseVelocity: 1.2,
      detentHeights,
    }),
    "collapse",
  );
});

void test("selectStatusPill keeps reply shelf on done status and surfaces dismissible idle unread reply cue", () => {
  const ts = "2026-12-20T10:00:00Z";
  const replyTs = "2026-12-20T10:00:05Z";
  const feedback: FeedbackState = {
    artifactId: "art-1",
    lastEventId: 2,
    notes: [],
    submissions: [],
    inputs: {},
    status: {
      targetId: "th-1",
      text: "Replied to thread",
      state: "done",
      startedAt: ts,
      updatedAt: replyTs,
    },
    threads: [
      {
        id: "th-1",
        seq: 1,
        anchor: { kind: "page" },
        messages: [
          {
            id: "m1",
            author: "reviewer",
            markdown: "Question?",
            attachments: [],
            createdAt: ts,
          },
          {
            id: "m2",
            author: "agent",
            markdown: "Answer.",
            attachments: [],
            createdAt: replyTs,
          },
        ],
        includeInReview: true,
        resolved: false,
        unread: true,
        createdAt: ts,
        updatedAt: replyTs,
      },
    ],
  };

  // Done status on the same thread alongside a finished artifact run must NOT suppress its #1 replied shelf
  const doneWithShelf = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback: {
      ...feedback,
      runs: {
        main: {
          runId: "main",
          label: "Agent",
          state: "done",
          startedAt: ts,
          updatedAt: replyTs,
          steps: [{ text: "Updated artifact", at: replyTs, status: "done" }],
        },
      },
    },
    nowMs: Date.parse(replyTs) + 1_000,
  });
  assert.ok(doneWithShelf);
  assert.equal(doneWithShelf.secondaryLabel, "#1 replied ↗");
  assert.deepEqual(doneWithShelf.secondaryAction, {
    kind: "open_thread",
    threadId: "th-1",
  });

  // Running status on the same thread still suppresses redundant shelf
  const runningSameThread = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback: {
      ...feedback,
      status: {
        targetId: "th-1",
        text: "Thinking…",
        state: "running",
        startedAt: ts,
        updatedAt: replyTs,
      },
    },
    nowMs: Date.parse(replyTs) + 1_000,
  });
  assert.ok(runningSameThread);
  assert.equal(runningSameThread.secondaryLabel, undefined);

  // After Done drains, idle state surfaces a dismissible Thread #1 replied cue
  const idleCue = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback,
    nowMs: Date.parse(replyTs) + 15_000,
  });
  assert.ok(idleCue);
  assert.equal(idleCue.text, "Thread #1 replied");
  assert.equal(idleCue.actionLabel, "Open ↗");
  assert.deepEqual(idleCue.action, { kind: "open_thread", threadId: "th-1" });
  assert.equal(idleCue.dismissKey, `unread:th-1:1:m2:${replyTs}`);

  // Dismissing the cue hides it until a newer reply arrives
  assert.equal(
    selectStatusPill({
      connectionState: "connected",
      sending: false,
      feedback,
      dismissedStates: new Set([idleCue.dismissKey]),
      nowMs: Date.parse(replyTs) + 15_000,
    }),
    null,
  );
});

void test("computeDockSelectionPillPlacement lifts above the software keyboard", () => {
  const lifted = computeDockSelectionPillPlacement({
    place: "bc",
    folded: false,
    coord: { x: 32, y: 780 },
    size: { w: 326, h: 48 },
    safe: { top: 0, right: 0, bottom: 0, left: 0 },
    viewportWidth: 390,
    viewportHeight: 540,
    keyboardOpen: true,
    kb: 304,
  });
  assert.equal(lifted.direction, "above");
  assert.equal(lifted.style.bottom, "316px");
  assert.equal(lifted.style.marginInline, "auto");
});

void test("selectStatusPill waiting bar names the exact thread with Open action or Review for submissions", () => {
  const ts = "2026-12-20T12:00:00.000Z";
  const threadFeedback: FeedbackState = {
    artifactId: "art-1",
    lastEventId: 1,
    notes: [],
    submissions: [],
    inputs: {},
    threads: [
      {
        id: "th-1",
        seq: 1,
        anchor: { kind: "page" },
        messages: [
          {
            id: "m1",
            author: "reviewer",
            markdown: "Any update?",
            attachments: [],
            createdAt: ts,
            delivery: {
              state: "delivered",
              harness: "antigravity",
              updatedAt: ts,
            },
          },
        ],
        includeInReview: true,
        unread: false,
        resolved: false,
        createdAt: ts,
        updatedAt: ts,
      },
    ],
  };

  const pill = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback: threadFeedback,
  });
  assert.ok(pill);
  assert.equal(pill.shortText, "Waiting on agent · #1");
  assert.equal(pill.actionLabel, "Open ↗");
  assert.deepEqual(pill.action, { kind: "open_thread", threadId: "th-1" });

  // Already viewing that thread omits the redundant Open button
  const openPill = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback: threadFeedback,
    openThreadId: "th-1",
  });
  assert.ok(openPill);
  assert.equal(openPill.shortText, "Waiting on agent · #1");
  assert.equal(openPill.actionLabel, undefined);

  // Pending feedback submission names Review
  const subPill = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback: {
      artifactId: "art-1",
      lastEventId: 2,
      notes: [],
      threads: [],
      inputs: {},
      submissions: [
        {
          id: "sub-1",
          eventId: "ev-2",
          summary: "Check this",
          noteIds: [],
          threadIds: [],
          inputs: {},
          createdAt: ts,
          delivery: {
            state: "delivered",
            harness: "antigravity",
            updatedAt: ts,
          },
        },
      ],
    },
  });
  assert.ok(subPill);
  assert.equal(subPill.shortText, "Waiting on agent · Review");
  assert.equal(subPill.action, undefined);
});

void test("normalizeVisualViewportOffsets zeroes idle stale offsetTop but preserves iOS Chrome focused keyboard pan", () => {
  const base = { layoutWidth: 390, width: 390, offsetLeft: 0, scale: 1 };
  assert.deepEqual(
    normalizeVisualViewportOffsets({
      ...base,
      layoutHeight: 706,
      height: 670,
      offsetTop: 36,
    }),
    { top: 0, left: 0, keyboardOpen: false },
  );
  // iOS Chrome: window.innerHeight shrinks alongside vv.height while offsetTop shifts down
  assert.deepEqual(
    normalizeVisualViewportOffsets({
      ...base,
      layoutHeight: 430,
      height: 430,
      offsetTop: 350,
      editableFocused: true,
      coarse: true,
    }),
    { top: 350, left: 0, keyboardOpen: true },
  );
  assert.deepEqual(
    normalizeVisualViewportOffsets({
      ...base,
      layoutHeight: 844,
      height: 500,
      offsetTop: 420,
    }),
    { top: 420, left: 0, keyboardOpen: true },
  );
});
