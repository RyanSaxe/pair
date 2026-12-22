import assert from "node:assert/strict";
import test from "node:test";
import type {
  FeedbackState,
  LiveRun,
  Note,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  computeDockVisibleLimit,
  computeOverflowMenuPosition,
  computeSelectionBarPosition,
  CORE_DOCK_VISIBLE_ICONS,
  countSendItems,
  deriveCalmLiveStatus,
  DOCK_ICON_PRIORITIES,
  DONE_PILL_DRAIN_MS,
  evaluateEdgeCandidate,
  formatCalmElapsed,
  formatCalmMobileText,
  formatSendBadgeCount,
  groupRunsForDrawer,
  MAX_DOCK_VISIBLE_ICONS,
  MAX_DRAWER_STEPS,
  MAX_EDGE_INSET_PX,
  MOBILE_SELECTION_BELOW_GAP_PX,
  msUntilNextMinuteBoundary,
  nextRunsMinuteBoundaryMs,
  partitionByPriority,
  resolveEffectiveDockPlace,
  SELECTION_BAR_HEIGHT_PX,
} from "../src/index.ts";
import { computeDockSelectionPillPlacement } from "../src/selectionLayout.ts";
import { selectStatusPill } from "../src/state/status.ts";

function makeFeedback(overrides: Partial<FeedbackState> = {}): FeedbackState {
  return {
    artifactId: overrides.artifactId ?? "art-1",
    lastEventId: overrides.lastEventId ?? 1,
    notes: overrides.notes ?? [],
    threads: overrides.threads ?? [],
    submissions: overrides.submissions ?? [],
    inputs: overrides.inputs ?? {},
    status: overrides.status,
    runs: overrides.runs,
  };
}

function makeNote(id: string, overrides: Partial<Note> = {}): Note {
  return {
    id,
    anchor: overrides.anchor ?? { kind: "page" },
    text: overrides.text ?? `Note ${id}`,
    draft: overrides.draft ?? false,
    attachments: overrides.attachments ?? [],
    createdAt: overrides.createdAt ?? "2026-12-12T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-12T00:00:00.000Z",
    submittedIn: overrides.submittedIn,
  };
}

function makeThread(id: string, overrides: Partial<Thread> = {}): Thread {
  return {
    id,
    anchor: overrides.anchor ?? { kind: "page" },
    messages: overrides.messages ?? [
      {
        id: `m-${id}`,
        author: "reviewer",
        markdown: "Question?",
        attachments: [],
        createdAt: "2026-12-12T00:00:00.000Z",
      },
      {
        id: `m-${id}-reply`,
        author: "agent",
        markdown: "Answer.",
        attachments: [],
        createdAt: "2026-12-12T00:01:00.000Z",
      },
    ],
    includeInReview: overrides.includeInReview ?? true,
    resolved: overrides.resolved ?? false,
    unread: overrides.unread ?? true,
    createdAt: overrides.createdAt ?? "2026-12-12T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-12T00:01:00.000Z",
  };
}

function makeRun(runId: string, overrides: Partial<LiveRun> = {}): LiveRun {
  return {
    runId,
    label: overrides.label ?? `Agent ${runId}`,
    state: overrides.state ?? "running",
    startedAt: overrides.startedAt ?? "2026-12-12T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-12T00:01:00.000Z",
    steps: overrides.steps ?? [
      { text: "Reading files", at: "2026-12-12T00:00:10.000Z", status: "done" },
      {
        text: "Running tests",
        at: "2026-12-12T00:01:00.000Z",
        status: "running",
      },
    ],
  };
}

void test("calm minute-step elapsed formatting, mobile short text, and minute-boundary scheduling", () => {
  const zero = formatCalmElapsed(0);
  assert.equal(zero.text, "just now");
  assert.equal(zero.isJustNow, true);
  assert.equal(zero.isHourScale, false);

  const subMinute = formatCalmElapsed(59_999);
  assert.equal(subMinute.text, "just now");
  assert.equal(subMinute.isJustNow, true);

  // Narrow mobile (<= 420px) never shows bare "just now"
  assert.equal(formatCalmMobileText("Working", subMinute), "Working");
  assert.equal(formatCalmMobileText("Waiting", subMinute), "Waiting");

  const threeMin = formatCalmElapsed(3 * 60_000 + 42_000);
  assert.equal(threeMin.text, "3 min");
  assert.equal(threeMin.isJustNow, false);
  assert.equal(threeMin.isHourScale, false);
  assert.equal(formatCalmMobileText("Working", threeMin), "Working · 3 min");

  const fiftyNineMin = formatCalmElapsed(59 * 60_000 + 1_000);
  assert.equal(fiftyNineMin.text, "59 min");
  assert.equal(fiftyNineMin.isHourScale, false);

  const exactHour = formatCalmElapsed(60 * 60_000);
  assert.equal(exactHour.text, "1 h");
  assert.equal(exactHour.isHourScale, true);

  const hourFive = formatCalmElapsed(65 * 60_000 + 15_000);
  assert.equal(hourFive.text, "1 h 5 min");
  assert.equal(hourFive.isHourScale, true);

  // Minute-boundary wakeup (zero per-second ticking)
  const t0 = Date.parse("2026-12-12T00:00:00.000Z");
  assert.equal(msUntilNextMinuteBoundary(t0, t0 + 12_000), 48_000);
  assert.equal(msUntilNextMinuteBoundary(t0, t0 + 60_000), 60_000);

  const multiFeedback = makeFeedback({
    runs: {
      a: makeRun("a", { startedAt: "2026-12-12T00:00:00.000Z" }),
      b: makeRun("b", { startedAt: "2026-12-12T00:00:25.000Z" }),
    },
  });
  assert.equal(nextRunsMinuteBoundaryMs(multiFeedback, t0 + 40_000), 20_000);
  assert.equal(nextRunsMinuteBoundaryMs(makeFeedback(), t0 + 40_000), null);
});

void test("Option C runs grouping and calm status pill states (working, multi-agent, waiting, done auto-drain, offline)", () => {
  const baseMs = Date.parse("2026-12-12T00:00:00.000Z");

  // Single agent working < 1 min: desktop "Working · just now", narrow mobile "Working"
  const freshFeedback = makeFeedback({
    status: {
      targetId: "art-1",
      text: "Scanning routes",
      startedAt: "2026-12-12T00:00:00.000Z",
      updatedAt: "2026-12-12T00:00:10.000Z",
      state: "running",
    },
  });
  const freshPill = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback: freshFeedback,
    nowMs: baseMs + 20_000,
  });
  assert.ok(freshPill);
  assert.equal(freshPill.tone, "accent");
  assert.equal(freshPill.busy, true);
  assert.equal(freshPill.text, "Working · just now");
  assert.equal(freshPill.shortText, "Working");
  assert.equal(freshPill.drawerEnabled, true);
  assert.equal(freshPill.runs?.length, 1);

  // Multiple agents working: 2 agents working · 3 min, each truncated to last 5 steps
  const sevenSteps = Array.from({ length: 7 }, (_, i) => {
    const status: "done" | "running" = i < 6 ? "done" : "running";
    return {
      text: `Step ${i + 1}`,
      at: new Date(baseMs + (i + 1) * 10_000).toISOString(),
      status,
    };
  });
  const multiFeedback = makeFeedback({
    runs: {
      rDone: makeRun("rDone", {
        label: "Reviewer",
        state: "done",
        startedAt: "2026-12-12T00:00:00.000Z",
        updatedAt: "2026-12-12T00:02:00.000Z",
      }),
      r1: makeRun("r1", {
        label: "Overlay Builder",
        state: "running",
        startedAt: "2026-12-12T00:00:00.000Z",
        updatedAt: "2026-12-12T00:03:00.000Z",
        steps: sevenSteps,
      }),
      r2: makeRun("r2", {
        label: "Server Builder",
        state: "running",
        startedAt: "2026-12-12T00:01:00.000Z",
        updatedAt: "2026-12-12T00:03:00.000Z",
      }),
    },
  });
  const grouped = groupRunsForDrawer(
    multiFeedback,
    baseMs + 3 * 60_000 + 5_000,
  );
  assert.deepEqual(
    grouped.map((r) => r.runId),
    ["r1", "r2", "rDone"],
  );
  assert.equal(grouped[0]?.recentSteps.length, MAX_DRAWER_STEPS);
  assert.equal(grouped[0]?.recentSteps[0]?.text, "Step 3");
  assert.equal(grouped[0]?.recentSteps[4]?.text, "Step 7");

  const multiPill = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback: multiFeedback,
    nowMs: baseMs + 3 * 60_000 + 5_000,
  });
  assert.ok(multiPill);
  assert.equal(multiPill.tone, "accent");
  assert.equal(multiPill.busy, true);
  assert.equal(multiPill.text, "2 agents working · 3 min");
  assert.equal(multiPill.calmLabel, "2 agents working");
  assert.equal(multiPill.elapsedText, "3 min");
  assert.equal(multiPill.drawerEnabled, true);
  assert.equal(multiPill.runs?.length, 3);

  // Waiting for you (--warn dot via warn tone)
  const waitingPill = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback: makeFeedback({
      status: {
        targetId: "art-1",
        text: "Waiting for you",
        updatedAt: "2026-12-12T00:04:00.000Z",
      },
    }),
    nowMs: baseMs + 4 * 60_000,
  });
  assert.ok(waitingPill);
  assert.equal(waitingPill.tone, "warn");
  assert.equal(waitingPill.busy, false);
  assert.equal(waitingPill.text, "Waiting for you");
  assert.equal(waitingPill.shortText, "Waiting");

  // Done · 12 min (--ok dot, auto-draining after 8 seconds)
  const doneFeedback = makeFeedback({
    runs: {
      r1: makeRun("r1", {
        label: "Builder",
        state: "done",
        startedAt: "2026-12-12T00:00:00.000Z",
        updatedAt: "2026-12-12T00:12:00.000Z",
      }),
    },
  });
  const doneAtMs = Date.parse("2026-12-12T00:12:00.000Z");
  const donePill = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback: doneFeedback,
    nowMs: doneAtMs + 2_000,
  });
  assert.ok(donePill);
  assert.equal(donePill.tone, "ok");
  assert.equal(donePill.busy, false);
  assert.equal(donePill.text, "Done · 12 min");
  assert.equal(donePill.drainDurationMs, DONE_PILL_DRAIN_MS);
  assert.equal(DONE_PILL_DRAIN_MS, 8_000);

  // After 8 seconds, Done auto-drains to null
  assert.equal(deriveCalmLiveStatus(doneFeedback, doneAtMs + 8_000), null);
  assert.equal(
    selectStatusPill({
      connectionState: "connected",
      sending: false,
      feedback: doneFeedback,
      nowMs: doneAtMs + 8_500,
    }),
    null,
  );

  // Offline state uses --red dot (danger tone) and exposes drawer Copy handoff
  const offlinePill = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback: makeFeedback(),
    liveness: "offline",
    handoffText: "# Handoff notes",
  });
  assert.ok(offlinePill);
  assert.equal(offlinePill.tone, "danger");
  assert.equal(offlinePill.shortText, "No live agent");
  assert.equal(offlinePill.drawerEnabled, true);
  assert.equal(offlinePill.drawerOfflineHandoff, true);
  assert.equal(offlinePill.copyLabel, "Copy for agent");
});

void test("Send count strictly totals unsent notes + changed answers + attached files (never thread replies), capped at 99+", () => {
  const feedback = makeFeedback({
    notes: [
      makeNote("n-unsent-1"),
      makeNote("n-draft-2", { draft: true }),
      makeNote("n-already-sent", { submittedIn: "sub-1" }),
    ],
    threads: [
      makeThread("t-1", { includeInReview: true, unread: true }),
      makeThread("t-2", { includeInReview: true, unread: false }),
    ],
    submissions: [
      {
        id: "sub-1",
        eventId: "ev-1",
        summary: "Round 1",
        noteIds: ["n-already-sent"],
        threadIds: [],
        inputs: { q1: "unchanged", q2: "old" },
        createdAt: "2026-12-12T00:00:00.000Z",
      },
    ],
    inputs: {
      q1: "unchanged", // unchanged -> 0
      q2: "updated", // changed -> +1
      q3: "new answer", // new -> +1
      q4: "   ", // blank -> 0
    },
  });

  // 1 committed unsent note + 2 changed answers + 3 attached files = 6 (draft note & 2 threads excluded!)
  assert.equal(countSendItems(feedback, 3), 6);

  // Only thread replies present -> 0 send count
  const threadsOnly = makeFeedback({
    threads: [makeThread("t-only", { includeInReview: true, unread: true })],
  });
  assert.equal(countSendItems(threadsOnly, 0), 0);

  // Badge formatting capped at 99+
  assert.equal(formatSendBadgeCount(0), "");
  assert.equal(formatSendBadgeCount(7), "7");
  assert.equal(formatSendBadgeCount(99), "99");
  assert.equal(formatSendBadgeCount(100), "99+");
  assert.equal(formatSendBadgeCount(420), "99+");
});

void test("Option A SelectionBar positions 36px below text on mobile/coarse, flips above near bottom dock, and stays above on desktop", () => {
  // Mobile with room below selection -> 36px below bottom of selection rect
  const mobileBelow = computeSelectionBarPosition({
    rect: { left: 40, top: 200, width: 160, height: 24 },
    viewportWidth: 390,
    viewportHeight: 844,
    scrollX: 0,
    scrollY: 120,
    docWidth: 390,
    isMobileOrCoarse: true,
    dockTop: 780,
  });
  assert.equal(mobileBelow.placement, "below");
  assert.equal(mobileBelow.top, 120 + 200 + 24 + MOBILE_SELECTION_BELOW_GAP_PX);

  // Mobile near bottom dock (bottom + 36 + barHeight > dockTop - 8) -> flips above
  const mobileFlip = computeSelectionBarPosition({
    rect: { left: 40, top: 700, width: 160, height: 24 },
    viewportWidth: 390,
    viewportHeight: 844,
    scrollX: 0,
    scrollY: 0,
    docWidth: 390,
    isMobileOrCoarse: true,
    dockTop: 780,
  });
  assert.equal(mobileFlip.placement, "above");
  assert.equal(mobileFlip.top, 700 - SELECTION_BAR_HEIGHT_PX - 8);

  // Desktop keeps crisp above-selection positioning
  const desktopAbove = computeSelectionBarPosition({
    rect: { left: 300, top: 240, width: 180, height: 22 },
    viewportWidth: 1440,
    viewportHeight: 900,
    scrollX: 0,
    scrollY: 50,
    docWidth: 1440,
    isMobileOrCoarse: false,
  });
  assert.equal(desktopAbove.placement, "above");
  assert.equal(desktopAbove.top, 240 + 50 - 44);
});

void test("evaluateEdgeCandidate detects fixed, sticky, and viewport-locked grid edge bars while ignoring scrollable panes and small elements", () => {
  const desktop = { width: 1440, height: 900 };
  const mobile = { width: 390, height: 844 };

  // Fixed top header spanning 100% width -> 56px
  assert.equal(
    evaluateEdgeCandidate({
      edge: "top",
      rect: {
        top: 0,
        right: 1440,
        bottom: 56,
        left: 0,
        width: 1440,
        height: 56,
      },
      viewport: desktop,
      position: "fixed",
      display: "flex",
      visibility: "visible",
    }),
    56,
  );

  // Fixed mobile bottom tab bar -> 64px
  assert.equal(
    evaluateEdgeCandidate({
      edge: "bottom",
      rect: {
        top: 780,
        right: 390,
        bottom: 844,
        left: 0,
        width: 390,
        height: 64,
      },
      viewport: mobile,
      position: "fixed",
      display: "flex",
      visibility: "visible",
    }),
    64,
  );

  // Sticky top header not inside a scrollable pane -> 48px
  assert.equal(
    evaluateEdgeCandidate({
      edge: "top",
      rect: {
        top: 0,
        right: 1440,
        bottom: 48,
        left: 0,
        width: 1440,
        height: 48,
      },
      viewport: desktop,
      position: "sticky",
      display: "block",
      visibility: "visible",
      insideScrollablePane: false,
    }),
    48,
  );

  // Viewport-locked CSS-grid edge bar (static position inside locked grid shell) -> 52px
  assert.equal(
    evaluateEdgeCandidate({
      edge: "top",
      rect: {
        top: 0,
        right: 1440,
        bottom: 52,
        left: 0,
        width: 1440,
        height: 52,
      },
      viewport: desktop,
      position: "static",
      display: "flex",
      visibility: "visible",
      inViewportLockedGrid: true,
    }),
    52,
  );

  // Tall fixed bar (> 96px) is capped at MAX_EDGE_INSET_PX (96px)
  assert.equal(
    evaluateEdgeCandidate({
      edge: "top",
      rect: {
        top: 0,
        right: 1440,
        bottom: 120,
        left: 0,
        width: 1440,
        height: 120,
      },
      viewport: desktop,
      position: "fixed",
      display: "block",
      visibility: "visible",
    }),
    MAX_EDGE_INSET_PX,
  );

  // Element spanning < 60% of edge width -> 0px
  assert.equal(
    evaluateEdgeCandidate({
      edge: "top",
      rect: { top: 0, right: 500, bottom: 56, left: 0, width: 500, height: 56 },
      viewport: desktop,
      position: "fixed",
      display: "block",
      visibility: "visible",
    }),
    0,
  );

  // Normal scrollable pane (e.g. .pair-scroll) -> 0px phantom inset
  assert.equal(
    evaluateEdgeCandidate({
      edge: "bottom",
      rect: {
        top: 52,
        right: 1440,
        bottom: 900,
        left: 0,
        width: 1440,
        height: 848,
      },
      viewport: desktop,
      position: "static",
      display: "block",
      visibility: "visible",
      isScrollable: true,
    }),
    0,
  );

  // Content element inside scrollable pane (e.g. .pair-doc footer/heading) -> 0px phantom inset
  assert.equal(
    evaluateEdgeCandidate({
      edge: "bottom",
      rect: {
        top: 840,
        right: 1200,
        bottom: 900,
        left: 200,
        width: 1000,
        height: 60,
      },
      viewport: desktop,
      position: "sticky",
      display: "block",
      visibility: "visible",
      insideScrollablePane: true,
    }),
    0,
  );

  // Wide sidebar (> MAX_EDGE_INSET_PX, e.g. 240px .pair-rail) -> 0px so dock snaps to viewport edge instead of mid-sidebar
  assert.equal(
    evaluateEdgeCandidate({
      edge: "left",
      rect: {
        top: 0,
        right: 240,
        bottom: 900,
        left: 0,
        width: 240,
        height: 900,
      },
      viewport: desktop,
      position: "static",
      display: "flex",
      visibility: "visible",
      inViewportLockedGrid: true,
    }),
    0,
  );

  // Narrow icon rail (<= MAX_EDGE_INSET_PX) -> exact rail width
  assert.equal(
    evaluateEdgeCandidate({
      edge: "left",
      rect: {
        top: 0,
        right: 64,
        bottom: 900,
        left: 0,
        width: 64,
        height: 900,
      },
      viewport: desktop,
      position: "fixed",
      display: "flex",
      visibility: "visible",
    }),
    64,
  );

  // Overlay shadow host or hidden element -> 0px
  assert.equal(
    evaluateEdgeCandidate({
      edge: "top",
      rect: {
        top: 0,
        right: 1440,
        bottom: 56,
        left: 0,
        width: 1440,
        height: 56,
      },
      viewport: desktop,
      position: "fixed",
      display: "block",
      visibility: "visible",
      isIgnored: true,
    }),
    0,
  );
});

void test("viewport-aware dock fits all icons on desktop/tablet rails and bars and overflows only lowest-priority items on narrow phones", () => {
  const coreIcons = [
    {
      id: "comment",
      slot: "core" as const,
      priority: DOCK_ICON_PRIORITIES.comment,
    },
    {
      id: "capture",
      slot: "core" as const,
      priority: DOCK_ICON_PRIORITIES.capture,
    },
    {
      id: "general",
      slot: "core" as const,
      priority: DOCK_ICON_PRIORITIES.general,
    },
    { id: "bell", slot: "core" as const, priority: DOCK_ICON_PRIORITIES.bell },
    {
      id: "settings",
      slot: "core" as const,
      priority: DOCK_ICON_PRIORITIES.settings,
    },
  ];
  const sixHostedIcons = [
    { id: "sidebar", slot: "start" as const, priority: 90 },
    ...coreIcons,
  ];
  const fullHostedIcons = [
    { id: "sidebar", slot: "start" as const, priority: 90 },
    {
      id: "outline",
      slot: "start" as const,
      priority: DOCK_ICON_PRIORITIES.outline,
    },
    ...coreIcons,
  ];

  // Landscape 844x390 desktop vertical rail: 6 and 7 icons fit with ZERO overflow
  const landscapeRailLimit = computeDockVisibleLimit(sixHostedIcons, {
    place: "mr",
    viewport: { w: 844, h: 390 },
    compact: false,
  });
  assert.equal(landscapeRailLimit, 7);
  assert.equal(
    partitionByPriority(sixHostedIcons, landscapeRailLimit).overflow.length,
    0,
  );
  assert.equal(
    partitionByPriority(fullHostedIcons, landscapeRailLimit).overflow.length,
    0,
  );

  // Desktop and touch vertical rail (vh = 500): >= 8 slots -> ALL icons fit, zero overflow
  const laptopRailLimit = computeDockVisibleLimit(fullHostedIcons, {
    place: "mr",
    viewport: { w: 1280, h: 500 },
    compact: false,
  });
  assert.ok(laptopRailLimit >= 8);
  assert.equal(
    partitionByPriority(fullHostedIcons, laptopRailLimit).overflow.length,
    0,
  );
  const touchRailLimit = computeDockVisibleLimit(fullHostedIcons, {
    place: "ml",
    viewport: { w: 1024, h: 500 },
    compact: true,
  });
  assert.ok(touchRailLimit >= 8);
  assert.equal(
    partitionByPriority(fullHostedIcons, touchRailLimit).overflow.length,
    0,
  );

  // Default desktop limit fits all standard icons with zero needless overflow
  assert.ok(MAX_DOCK_VISIBLE_ICONS >= 8);
  assert.equal(partitionByPriority(fullHostedIcons).overflow.length, 0);

  // Desktop and tablet horizontal bars (vw >= 520): ALL icons fit directly, zero overflow
  const desktopBarLimit = computeDockVisibleLimit(fullHostedIcons, {
    place: "bc",
    viewport: { w: 1280, h: 800 },
    compact: false,
  });
  assert.equal(
    partitionByPriority(fullHostedIcons, desktopBarLimit).overflow.length,
    0,
  );

  const tabletBarLimit = computeDockVisibleLimit(fullHostedIcons, {
    place: "bc",
    viewport: { w: 520, h: 800 },
    compact: true,
  });
  assert.ok(tabletBarLimit >= fullHostedIcons.length);
  assert.equal(
    partitionByPriority(fullHostedIcons, tabletBarLimit).overflow.length,
    0,
  );

  // 390px phone horizontal bar: 6 and 7 icons fit directly with ZERO `...` overflow
  const phoneSixLimit = computeDockVisibleLimit(sixHostedIcons, {
    place: "bc",
    viewport: { w: 390, h: 844 },
    compact: true,
    edge: 8,
  });
  assert.equal(phoneSixLimit, 7);
  assert.equal(
    partitionByPriority(sixHostedIcons, phoneSixLimit).overflow.length,
    0,
  );
  assert.equal(
    partitionByPriority(fullHostedIcons, phoneSixLimit).overflow.length,
    0,
  );

  // 390px phone with 8 real session icons reserves 1 slot for `...` -> 6 visible, 2 overflow:
  // Settings overflows first, then Pick element (C), keeping Sidebar, Page comments (M),
  // Screenshot (S), Bell, Page note (G), and Switch hub (J) on the bar.
  const pairSessionKeys = [
    "switcher",
    "comment",
    "comments",
    "capture",
    "general",
    "bell",
    "settings",
  ] as const;
  const pairSessionIcons = [
    { id: "sidebar", slot: "start" as const, priority: 90 },
    ...pairSessionKeys.map((id) => ({
      id,
      slot: "core" as const,
      priority: DOCK_ICON_PRIORITIES[id],
    })),
  ];
  const phoneEightLimit = computeDockVisibleLimit(pairSessionIcons, {
    place: "bc",
    viewport: { w: 390, h: 844 },
    compact: true,
    edge: 8,
  });
  assert.equal(phoneEightLimit, 6);
  assert.deepEqual(
    partitionByPriority(pairSessionIcons, 7).overflow.map((i) => i.id),
    ["settings"],
  );
  const phoneEightPartition = partitionByPriority(
    pairSessionIcons,
    phoneEightLimit,
  );
  assert.deepEqual(
    phoneEightPartition.visible.map((i) => i.id),
    ["sidebar", "switcher", "comments", "capture", "general", "bell"],
  );
  assert.deepEqual(
    phoneEightPartition.overflow.map((i) => i.id),
    ["comment", "settings"],
  );

  // 320px ultra-narrow phone keeps Sidebar, Page comments (M), Screenshot (S), and Bell
  const narrowLimit = computeDockVisibleLimit(pairSessionIcons, {
    place: "bc",
    viewport: { w: 320, h: 568 },
    compact: true,
    edge: 6,
  });
  assert.equal(narrowLimit, 4);
  const narrowPartition = partitionByPriority(pairSessionIcons, narrowLimit);
  assert.deepEqual(
    narrowPartition.visible.map((i) => i.id),
    ["sidebar", "comments", "capture", "bell"],
  );
  assert.deepEqual(
    narrowPartition.overflow.map((i) => i.id),
    ["general", "switcher", "comment", "settings"],
  );

  // Ultra-tiny 260px viewport still preserves CORE_DOCK_VISIBLE_ICONS floor
  const tinyLimit = computeDockVisibleLimit(fullHostedIcons, {
    place: "bc",
    viewport: { w: 260, h: 568 },
    compact: true,
    edge: 6,
  });
  assert.equal(tinyLimit, CORE_DOCK_VISIBLE_ICONS);

  // Live window resize (<= 640px) coerces side rails onto bottom-center bar
  assert.equal(resolveEffectiveDockPlace("mr", 844, 390), "bc");
  assert.equal(resolveEffectiveDockPlace("ml", 844, 640), "bc");
  assert.equal(resolveEffectiveDockPlace("mr", 800, 1280), "mr");
  assert.equal(resolveEffectiveDockPlace("tc", 844, 390), "tc");

  // Explicit maxVisible keeps priority partitioning with Capture/General/Bell over Comment/Settings
  const explicit = partitionByPriority(coreIcons, 3);
  assert.deepEqual(
    explicit.visible.map((i) => i.id),
    ["capture", "general", "bell"],
  );
  assert.deepEqual(
    explicit.overflow.map((i) => i.id),
    ["comment", "settings"],
  );
});

void test("computeOverflowMenuPosition anchors beside mr/ml side rails and aligns/clamps horizontal bars inside viewport", () => {
  const safe = { top: 0, right: 0, bottom: 0, left: 0 };
  const menuSize = { w: 210, h: 124 };

  // Desktop mr rail: opens to the left with 8px gap, aligned to More trigger
  assert.deepEqual(
    computeOverflowMenuPosition({
      place: "mr",
      coord: { x: 1384, y: 337 },
      dockSize: { w: 42, h: 226 },
      menuSize,
      viewport: { w: 1440, h: 900 },
      safe,
      edge: 14,
      triggerTop: 450,
    }),
    { right: 64, top: 444 },
  );

  // Desktop mr rail near bottom clamps vertically inside viewport
  assert.deepEqual(
    computeOverflowMenuPosition({
      place: "mr",
      coord: { x: 1384, y: 660 },
      dockSize: { w: 42, h: 226 },
      menuSize,
      viewport: { w: 1440, h: 900 },
      safe,
      edge: 14,
      triggerTop: 840,
    }),
    { right: 64, top: 762 },
  );

  // Desktop ml rail: opens to the right with 8px gap
  assert.deepEqual(
    computeOverflowMenuPosition({
      place: "ml",
      coord: { x: 14, y: 337 },
      dockSize: { w: 42, h: 226 },
      menuSize,
      viewport: { w: 1440, h: 900 },
      safe,
      edge: 14,
      triggerTop: 450,
    }),
    { left: 64, top: 444 },
  );

  // Mobile bc bar: opens 8px above bar, right-aligned to dock
  assert.deepEqual(
    computeOverflowMenuPosition({
      place: "bc",
      coord: { x: 64, y: 752 },
      dockSize: { w: 248, h: 48 },
      menuSize,
      viewport: { w: 375, h: 812 },
      safe,
      edge: 8,
    }),
    { right: 63, bottom: 68 },
  );

  // Narrow bl bar: right-aligned menu clamps inside left viewport edge
  assert.deepEqual(
    computeOverflowMenuPosition({
      place: "bl",
      coord: { x: 8, y: 752 },
      dockSize: { w: 180, h: 48 },
      menuSize: { w: 220, h: 124 },
      viewport: { w: 375, h: 812 },
      safe,
      edge: 8,
    }),
    { right: 147, bottom: 68 },
  );

  // Top bar (tc): opens 8px below bar, right-aligned to dock
  assert.deepEqual(
    computeOverflowMenuPosition({
      place: "tc",
      coord: { x: 598, y: 14 },
      dockSize: { w: 245, h: 42 },
      menuSize,
      viewport: { w: 1440, h: 900 },
      safe,
      edge: 14,
    }),
    { right: 597, top: 64 },
  );
});

void test("computeDockSelectionPillPlacement anchors above bottom docks, below top docks, and bottom-center for side-rail or folded docks", () => {
  const safe = { top: 0, right: 0, bottom: 0, left: 0 };

  // Bottom center dock: 8px above dock
  const bc = computeDockSelectionPillPlacement({
    place: "bc",
    folded: false,
    coord: { x: 32, y: 752 },
    size: { w: 312, h: 48 },
    safe,
    viewportWidth: 375,
    viewportHeight: 812,
  });
  assert.equal(bc.direction, "above");
  assert.equal(bc.style.bottom, "68px");
  assert.equal(bc.style.marginInline, "auto");

  // Top center dock: 8px below dock
  const tc = computeDockSelectionPillPlacement({
    place: "tc",
    folded: false,
    coord: { x: 32, y: 12 },
    size: { w: 312, h: 48 },
    safe,
    viewportWidth: 375,
    viewportHeight: 812,
  });
  assert.equal(tc.direction, "below");
  assert.equal(tc.style.top, "68px");

  // Side rail (mr): bottom-center safe edge
  const mr = computeDockSelectionPillPlacement({
    place: "mr",
    folded: false,
    coord: { x: 319, y: 260 },
    size: { w: 48, h: 240 },
    safe,
    viewportWidth: 375,
    viewportHeight: 812,
  });
  assert.equal(mr.direction, "above");
  assert.equal(mr.style.bottom, "8px");
  assert.equal(mr.style.marginInline, "auto");

  // Folded bottom-right corner dock: bottom-center safe edge (clear of corner circle)
  const brFolded = computeDockSelectionPillPlacement({
    place: "br",
    folded: true,
    coord: { x: 319, y: 756 },
    size: { w: 48, h: 48 },
    safe,
    viewportWidth: 375,
    viewportHeight: 812,
  });
  assert.equal(brFolded.direction, "above");
  assert.equal(brFolded.style.bottom, "8px");
  assert.equal(brFolded.style.marginInline, "auto");

  // Folded bottom-center dock: 8px above the centered folded circle
  const bcFolded = computeDockSelectionPillPlacement({
    place: "bc",
    folded: true,
    coord: { x: 164, y: 756 },
    size: { w: 48, h: 48 },
    safe,
    viewportWidth: 375,
    viewportHeight: 812,
  });
  assert.equal(bcFolded.direction, "above");
  assert.equal(bcFolded.style.bottom, "64px");
});
