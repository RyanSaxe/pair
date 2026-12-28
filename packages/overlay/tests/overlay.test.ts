import assert from "node:assert/strict";
import test from "node:test";
import type { SearchHit } from "@ryansaxe/pair-protocol";
import type { FeedbackState } from "@ryansaxe/pair-protocol/overlay-types";
import {
  activeThreadStatus,
  formatSubmissionError,
  resolveVisibleStatusText,
  SAVE_ERROR_TEXT,
  STALE_SUBMISSION_ERROR_TEXT,
} from "../src/state/runStatus.ts";
import {
  countSendItems,
  formatInputEntry,
  listChangedFilledInputs,
  partitionReviewQueue,
} from "../src/store/presentation.ts";
import { readOverlayDistFile } from "../src/index.ts";
import {
  createInitialConsoleState,
  deriveConsoleModel,
  reduceConsoleState,
  resolveUnsuppressedStatus,
} from "../src/console/consoleMachine.ts";
import {
  INITIAL_KEYBOARD_STATE,
  KEYBOARD_INSET_ANIM_MS,
  reduceKeyboardState,
} from "../src/viewport.ts";
import { selectStatusPill } from "../src/console/statusModel.ts";
import {
  DOCK_ICON_PRIORITIES,
  partitionByPriority,
} from "../src/dock/dockGeometry.ts";
import {
  createInitialDockState,
  reduceDockState,
} from "../src/dock/dockMachine.ts";
import {
  createBlankScene,
  EMPTY_SCENE_HISTORY,
  pushSceneHistory,
  redoSceneHistory,
  undoSceneHistory,
} from "../src/drawing/scene.ts";
import {
  createPointerStore,
  IDLE_POINTER_PHASE,
  reducePointerPhase,
} from "../src/targeting/domTarget.ts";
import { closePopoverDraft } from "../src/state/threadActions.ts";
import type { PopoverSurface } from "../src/store/overlayStore.ts";
import {
  createHttpTransport,
  HttpTransportError,
  type OverlayAction,
  type OverlayTransport,
} from "../src/transport.ts";
import { collectNamespaces } from "../src/workbench/workbenchModel.ts";
import { parseSnippetHighlights } from "../src/workbench/workbenchSnippets.ts";
import { createCoalescedTask as createCoalescedPoll } from "../src/hub/hubConnection.ts";

function makeSearchHit(id: string, namespace: string): SearchHit {
  return {
    document: {
      id,
      providerId: "hub",
      namespace,
      targetId: id,
      title: `Doc ${id}`,
      body: "Body text",
      href: `/a/${id}`,
      tier: "live",
      tags: [],
      updatedAt: "2026-12-09T20:00:00.000Z",
    },
    snippet: "Context [matched] text",
    score: 100,
  };
}

void test("readOverlayDistFile rejects path traversal and reads built overlay bundle", () => {
  assert.equal(readOverlayDistFile(""), null);
  assert.equal(readOverlayDistFile("../package.json"), null);
  assert.equal(readOverlayDistFile("nonexistent-file.js"), null);

  const bundle = readOverlayDistFile("overlay.js");
  assert.ok(bundle && bundle.length > 1000, "Expected built overlay.js bundle");
});

void test("parseSnippetHighlights uses FTS sentinels without corrupting literal brackets and collectNamespaces keeps active filter visible", () => {
  const segments = parseSnippetHighlights(
    "Found \uE000OAuth\uE001 token in items[0] and \uE000PKCE\uE001 flow...",
  );
  assert.deepEqual(segments, [
    { text: "Found ", match: false },
    { text: "OAuth", match: true },
    { text: " token in items[0] and ", match: false },
    { text: "PKCE", match: true },
    { text: " flow...", match: false },
  ]);

  // Plain text with literal brackets preserves every character verbatim
  const literalBrackets = parseSnippetHighlights(
    "Check [TODO] and arr[idx] in config",
    "config",
  );
  assert.deepEqual(literalBrackets, [
    { text: "Check [TODO] and arr[idx] in ", match: false },
    { text: "config", match: true },
  ]);

  // Stray unmatched sentinel characters are stripped on both matched and fallback paths
  const strayFallback = parseSnippetHighlights(
    "Stray \uE000mark in config",
    "config",
  );
  assert.deepEqual(strayFallback, [
    { text: "Stray mark in ", match: false },
    { text: "config", match: true },
  ]);

  const namespaces = collectNamespaces({
    hits: [makeSearchHit("d1", "docs")],
    activeNamespace: "empty-ns",
    knownNamespaces: ["alpha"],
  });
  assert.deepEqual(namespaces, ["alpha", "docs", "empty-ns"]);

  // Plain server snippets without sentinels highlight query terms cleanly
  const querySegs = parseSnippetHighlights(
    "Live Preview of components in preview mode",
    "preview",
  );
  assert.deepEqual(querySegs, [
    { text: "Live ", match: false },
    { text: "Preview", match: true },
    { text: " of components in ", match: false },
    { text: "preview", match: true },
    { text: " mode", match: false },
  ]);
});

void test("structured input envelopes unwrap cleanly for Send display, diff counting, and draft note exclusion", () => {
  assert.deepEqual(
    formatInputEntry("overview::mobile-stack", {
      value: "expo",
      label: "Mobile stack",
      valueLabel: "Expo (Managed)",
      kind: "decision",
      pageId: "overview",
    }),
    { label: "Mobile stack", display: "Expo (Managed)" },
  );

  assert.deepEqual(
    formatInputEntry(
      "overview::checks",
      { value: ["a", "b"], kind: "checklist", pageId: "overview" },
      { label: "Checks", options: { a: "Tests", b: "Lint" } },
    ),
    { label: "Checks", display: "Tests · Lint" },
  );

  assert.deepEqual(
    formatInputEntry("overview::notes", { value: "Ship Friday", kind: "text" }),
    { label: "notes", display: "Ship Friday" },
  );

  const feedback: FeedbackState = {
    artifactId: "art-1",
    lastEventId: 2,
    notes: [],
    threads: [],
    submissions: [
      {
        id: "sub-1",
        eventId: "ev-1",
        summary: "",
        noteIds: [],
        threadIds: [],
        inputs: {
          "overview::stack": {
            value: "expo",
            label: "Stack",
            kind: "decision",
          },
        },
        createdAt: "2026-12-15T10:00:00Z",
      },
    ],
    inputs: {
      "overview::stack": {
        value: "expo",
        label: "Stack",
        valueLabel: "Expo",
        kind: "decision",
      },
      "overview::checks": {
        value: ["tests"],
        label: "Checks",
        valueLabel: "Tests",
        kind: "checklist",
      },
      "overview::empty": { value: [], label: "Empty", kind: "checklist" },
      "overview::blank": { value: "", label: "Blank", kind: "text" },
    },
  };
  assert.deepEqual(
    listChangedFilledInputs(feedback).map(([k]) => k),
    ["overview::checks"],
  );
  assert.equal(countSendItems(feedback), 1);

  const draftOnlyFeedback: FeedbackState = {
    artifactId: "art-1",
    lastEventId: 1,
    notes: [
      {
        id: "n-draft",
        anchor: { kind: "page" },
        text: "Aborted draft",
        draft: true,
        attachments: [],
        createdAt: "2026-12-09T20:00:00.000Z",
        updatedAt: "2026-12-09T20:00:00.000Z",
      },
    ],
    threads: [],
    submissions: [],
    inputs: {},
  };
  assert.equal(countSendItems(draftOnlyFeedback), 0);
  assert.equal(partitionReviewQueue(draftOnlyFeedback, "").canSend, false);
});

void test("closePopoverDraft persists edits to reopened draft notes without touching saved notes", () => {
  const sent: OverlayAction[] = [];
  const transport: OverlayTransport = {
    send: async (action) => {
      sent.push(action);
      return {};
    },
    subscribe: () => () => undefined,
    fetchFeedback: async () => feedback,
    retryWake: async () => ({ state: "delivered", updatedAt: "" }),
  };
  const feedback: FeedbackState = {
    artifactId: "art-1",
    lastEventId: 1,
    notes: [
      {
        id: "n-draft",
        anchor: { kind: "page" },
        text: "Initial draft",
        draft: true,
        attachments: [],
        createdAt: "2026-12-15T10:00:00Z",
        updatedAt: "2026-12-15T10:00:00Z",
      },
      {
        id: "n-saved",
        anchor: { kind: "page" },
        text: "Saved note",
        draft: false,
        attachments: [],
        createdAt: "2026-12-15T10:00:00Z",
        updatedAt: "2026-12-15T10:00:00Z",
      },
    ],
    threads: [],
    submissions: [],
    inputs: {},
  };
  const env = {
    artifactId: "art-1",
    apiBase: "/api/artifacts/art-1",
    theme: "light" as const,
    feedback,
    transport,
    dispatch: () => undefined,
    readOnlyNotes: false,
  };

  const reopenedDraft: PopoverSurface = {
    kind: "popover",
    selection: { kind: "note", noteId: "n-draft" },
    draft: { text: "Updated draft text", attachments: [] },
  };
  closePopoverDraft(reopenedDraft, env);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], {
    type: "update_note",
    noteId: "n-draft",
    text: "Updated draft text",
    draft: true,
    attachments: [],
  });

  const reopenedSaved: PopoverSurface = {
    kind: "popover",
    selection: { kind: "note", noteId: "n-saved" },
    draft: { text: "Cancelled edit", attachments: [] },
  };
  closePopoverDraft(reopenedSaved, env);
  assert.equal(sent.length, 1);
});

void test("createCoalescedPoll transitions idle -> in_flight -> rerun_queued -> idle and coalesces overlapping schedules", async () => {
  const runs: number[] = [];
  const resolvers: Array<() => void> = [];

  const poll = createCoalescedPoll({
    coalesceMs: 0,
    run: () => {
      runs.push(runs.length + 1);
      return new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });
    },
  });

  assert.equal(poll.getPhase(), "idle");
  poll.schedule(true);
  assert.equal(poll.getPhase(), "in_flight");
  assert.deepEqual(runs, [1]);

  poll.schedule(true);
  poll.schedule(true);
  assert.equal(poll.getPhase(), "rerun_queued");
  assert.deepEqual(runs, [1]);

  resolvers.shift()?.();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(poll.getPhase(), "in_flight");
  assert.deepEqual(runs, [1, 2]);

  resolvers.shift()?.();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(poll.getPhase(), "idle");
  poll.dispose();
});

void test("createHttpTransport.retryWake routes cross-target Inbox retries to thread.targetId", async () => {
  const calls: Array<{ url: string; body: string }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    let url: string;
    if (typeof input === "string") {
      url = input;
    } else if (input instanceof URL) {
      url = input.href;
    } else {
      url = input.url;
    }
    calls.push({
      url,
      body: typeof init?.body === "string" ? init.body : "",
    });
    return new Response(
      JSON.stringify({
        receipt: { state: "delivered", updatedAt: "2026-12-23T12:00:00.000Z" },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  try {
    const transport = createHttpTransport({
      artifactId: "art-host",
      title: "Host",
      apiBase: "http://127.0.0.1:4886/__pair/api/artifacts/art-host",
      revision: 1,
      hasPrevious: false,
    });
    await transport.retryWake({
      targetKind: "thread",
      targetId: "thr-standalone",
      messageId: "m-2",
      artifactId: "ask-remote",
    });
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0]?.url,
      "http://127.0.0.1:4886/__pair/api/artifacts/ask-remote/wake-retry",
    );
    assert.deepEqual(JSON.parse(calls[0]?.body ?? "{}"), {
      targetKind: "thread",
      targetId: "thr-standalone",
      messageId: "m-2",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

void test("partitionByPriority always pins neverOverflow dock items outside overflow while preserving dock slot order", () => {
  const items = [
    {
      id: "outline",
      priority: DOCK_ICON_PRIORITIES.outline,
      neverOverflow: true,
    },
    { id: "switcher", priority: DOCK_ICON_PRIORITIES.switcher },
    { id: "comment", priority: DOCK_ICON_PRIORITIES.comment },
    { id: "comments", priority: DOCK_ICON_PRIORITIES.comments },
    { id: "capture", priority: DOCK_ICON_PRIORITIES.capture },
    { id: "general", priority: DOCK_ICON_PRIORITIES.general },
    { id: "bell", priority: DOCK_ICON_PRIORITIES.bell, neverOverflow: true },
    { id: "settings", priority: DOCK_ICON_PRIORITIES.settings },
  ];

  // Tight phone capacity (4 slots): 2 pinned items + highest remaining tools (general, switcher)
  const tight = partitionByPriority(items, 4);
  assert.deepEqual(
    tight.visible.map((it) => it.id),
    ["outline", "switcher", "general", "bell"],
  );
  assert.deepEqual(
    tight.overflow.map((it) => it.id),
    ["capture", "comments", "comment", "settings"],
  );

  // Extreme capacity smaller than pinned count still keeps every neverOverflow item visible
  const extreme = partitionByPriority(items, 1);
  assert.deepEqual(
    extreme.visible.map((it) => it.id),
    ["outline", "bell"],
  );
  assert.ok(
    extreme.overflow.every((it) => !it.neverOverflow),
    "No neverOverflow item should appear in overflow",
  );
});

void test("reduceDockState keeps overflow closed while folded or dragging and settles expanded sizes cleanly", () => {
  let state = createInitialDockState({ folded: false, compact: false });
  assert.equal(state.still, true);
  assert.equal(state.overflowOpen, false);

  state = reduceDockState(state, { type: "mount_settled" });
  assert.equal(state.still, false);

  // Overflow opens when expanded and idle, then closes atomically on drag_move
  state = reduceDockState(state, { type: "toggle_overflow" });
  assert.equal(state.overflowOpen, true);
  state = reduceDockState(state, {
    type: "drag_move",
    offset: { x: 120, y: 240 },
    previewSlot: "rm",
    previewSeamEdge: null,
  });
  assert.equal(state.drag.active, true);
  assert.equal(state.overflowOpen, false);
  // Overflow cannot reopen while dragging
  state = reduceDockState(state, { type: "toggle_overflow" });
  assert.equal(state.overflowOpen, false);
  state = reduceDockState(state, { type: "drag_end" });
  assert.equal(state.drag.active, false);

  // Toggling fold increments foldSeq, starts animation, suppresses tips, and blocks overflow
  state = reduceDockState(state, { type: "toggle_overflow" });
  assert.equal(state.overflowOpen, true);
  state = reduceDockState(state, { type: "toggle_folded" });
  assert.equal(state.folded, true);
  assert.equal(state.animatingFold, true);
  assert.equal(state.suppressTips, true);
  assert.equal(state.overflowOpen, false);
  assert.equal(state.foldSeq, 1);
  state = reduceDockState(state, { type: "toggle_overflow" });
  assert.equal(state.overflowOpen, false);

  // Unfolding + measuring + finishing fold animation records settled expanded bar size
  state = reduceDockState(state, { type: "toggle_folded" });
  assert.equal(state.folded, false);
  state = reduceDockState(state, {
    type: "dock_measured",
    size: { w: 360, h: 42 },
    orientation: "horizontal",
    compact: false,
  });
  assert.equal(state.settledSizes.bar, null);
  // Stale foldSeq from an interrupted fold is ignored
  state = reduceDockState(state, {
    type: "finish_fold_anim",
    foldSeq: 1,
    orientation: "horizontal",
    compact: false,
  });
  assert.equal(state.animatingFold, true);
  assert.equal(state.settledSizes.bar, null);
  state = reduceDockState(state, {
    type: "finish_fold_anim",
    foldSeq: state.foldSeq,
    orientation: "horizontal",
    compact: false,
  });
  assert.equal(state.animatingFold, false);
  assert.deepEqual(state.settledSizes.bar, { w: 360, h: 42 });
});

void test("reduceConsoleState owns drawer, run selection, ceiling tuck, and reply dismissal cleanly", () => {
  let state = createInitialConsoleState();
  assert.equal(state.drawerOpen, false);

  // Opening drawer requires hasDrawer: true; run/earlier toggles update drawer state
  state = reduceConsoleState(state, {
    type: "toggle_drawer",
    hasDrawer: false,
  });
  assert.equal(state.drawerOpen, false);
  state = reduceConsoleState(state, { type: "toggle_drawer", hasDrawer: true });
  assert.equal(state.drawerOpen, true);
  state = reduceConsoleState(state, {
    type: "toggle_run",
    runId: "run-2",
    activeRunId: "run-1",
  });
  assert.equal(state.expandedRunId, "run-2");
  state = reduceConsoleState(state, { type: "toggle_earlier" });
  assert.equal(state.showEarlier, true);

  // Tucking collapses open drawer + copy fallback and resets run/earlier selection
  state = reduceConsoleState(state, {
    type: "set_copy_fallback",
    key: "calm##",
    text: "handoff",
  });
  state = reduceConsoleState(state, { type: "tuck", attentionKey: "calm##" });
  assert.equal(state.drawerOpen, false);
  assert.equal(state.copyFallback, null);
  assert.equal(state.expandedRunId, undefined);
  assert.equal(state.showEarlier, false);
  assert.equal(state.tuckedForKey, "calm##");

  // Untuck-and-open restores expanded state and opens drawer atomically
  state = reduceConsoleState(state, {
    type: "untuck_and_open",
    attentionKey: "calm##",
    hasDrawer: true,
  });
  assert.equal(state.tuckedForKey, null);
  assert.equal(state.expandedForKey, "calm##");
  assert.equal(state.drawerOpen, true);

  // deriveConsoleModel reflects reply dismissal, suppresses tuck with shelves,
  // and keeps morphKey steady while expanded so folds own height transitions.
  const model = deriveConsoleModel({
    status: {
      tone: "accent",
      text: "Working · just now",
      busy: true,
      drawerEnabled: true,
      runs: [
        {
          runId: "run-1",
          label: "Agent",
          state: "running",
          startedAt: "2026-12-24T12:00:00Z",
          updatedAt: "2026-12-24T12:00:00Z",
          currentStep: "Working",
          elapsed: { text: "just now", isJustNow: true },
          recentSteps: [],
        },
      ],
      secondaryLabel: "#1 replied ↗",
      secondaryAction: { kind: "open_thread", threadId: "thr-1" },
    },
    pastRevision: null,
    statusVisibility: "tucked",
    state,
  });
  assert.equal(model.showDrawer, true);
  assert.equal(model.tucked, false);
  assert.equal(model.morphKey, "expanded");
  assert.ok(model.replyShelf !== null);

  state = reduceConsoleState(state, {
    type: "dismiss_reply",
    key: model.replyShelf.key,
  });
  const afterDismiss = deriveConsoleModel({
    status: model.primary,
    pastRevision: null,
    statusVisibility: "tucked",
    state: reduceConsoleState(state, { type: "collapse" }),
  });
  assert.equal(afterDismiss.replyShelf, null);
  assert.equal(afterDismiss.showDrawer, false);
  assert.equal(afterDismiss.tucked, true);
  assert.equal(afterDismiss.morphKey, "tucked:Working · just now:");

  const expandedModel = deriveConsoleModel({
    status: model.primary,
    pastRevision: null,
    statusVisibility: "visible",
    state: reduceConsoleState(state, {
      type: "expand",
      attentionKey: afterDismiss.attentionKey,
    }),
  });
  assert.equal(expandedModel.tucked, false);
  assert.equal(expandedModel.morphKey, "expanded");

  const idlePill = {
    tone: "neutral" as const,
    text: "No agents working",
    idle: true,
  };
  assert.equal(resolveUnsuppressedStatus(null, idlePill, "visible"), idlePill);
  assert.equal(resolveUnsuppressedStatus(null, idlePill, "active"), null);
});

void test("reduceKeyboardState animates single-jump and multi-frame stepped opens monotonically without snapping to 0ms mid-open", () => {
  // Single-jump open -> settle -> single-jump close -> settle
  let kb = reduceKeyboardState(INITIAL_KEYBOARD_STATE, {
    type: "sample",
    keyboardOpen: true,
    rawInset: 364,
  });
  assert.equal(kb.phase, "opening");
  assert.equal(kb.inset, 364);
  assert.equal(kb.transitionMs, KEYBOARD_INSET_ANIM_MS);

  kb = reduceKeyboardState(kb, { type: "settle" });
  assert.equal(kb.phase, "open");
  assert.equal(kb.transitionMs, 0);

  kb = reduceKeyboardState(kb, {
    type: "sample",
    keyboardOpen: false,
    rawInset: 0,
  });
  assert.equal(kb.phase, "closing");
  assert.equal(kb.inset, 0);
  assert.equal(kb.transitionMs, KEYBOARD_INSET_ANIM_MS);

  kb = reduceKeyboardState(kb, { type: "settle" });
  assert.deepEqual(kb, INITIAL_KEYBOARD_STATE);

  // Multi-frame stepped open keeps KEYBOARD_INSET_ANIM_MS and stays monotonic
  let stepped = reduceKeyboardState(INITIAL_KEYBOARD_STATE, {
    type: "sample",
    keyboardOpen: true,
    rawInset: 64,
  });
  assert.equal(stepped.phase, "opening");
  assert.equal(stepped.inset, 64);
  assert.equal(stepped.transitionMs, KEYBOARD_INSET_ANIM_MS);

  stepped = reduceKeyboardState(stepped, {
    type: "sample",
    keyboardOpen: true,
    rawInset: 144,
  });
  assert.equal(stepped.phase, "opening");
  assert.equal(stepped.inset, 144);
  assert.equal(stepped.transitionMs, KEYBOARD_INSET_ANIM_MS);

  // Transient downward dip mid-open is ignored so the sheet never shrinks/snaps
  const dipped = reduceKeyboardState(stepped, {
    type: "sample",
    keyboardOpen: true,
    rawInset: 120,
  });
  assert.equal(dipped, stepped);

  stepped = reduceKeyboardState(stepped, {
    type: "sample",
    keyboardOpen: true,
    rawInset: 284,
  });
  assert.equal(stepped.phase, "opening");
  assert.equal(stepped.inset, 284);
  assert.equal(stepped.transitionMs, KEYBOARD_INSET_ANIM_MS);

  stepped = reduceKeyboardState(stepped, { type: "settle" });
  assert.equal(stepped.phase, "open");
  assert.equal(stepped.inset, 284);
  assert.equal(stepped.transitionMs, 0);

  // Closing animates smoothly then settles to closed
  stepped = reduceKeyboardState(stepped, {
    type: "sample",
    keyboardOpen: false,
    rawInset: 0,
  });
  assert.equal(stepped.phase, "closing");
  assert.equal(stepped.inset, 0);
  assert.equal(stepped.transitionMs, KEYBOARD_INSET_ANIM_MS);

  stepped = reduceKeyboardState(stepped, { type: "settle" });
  assert.deepEqual(stepped, INITIAL_KEYBOARD_STATE);

  // Reduced motion drops transitionMs to 0 immediately on open and close
  let reduced = reduceKeyboardState(INITIAL_KEYBOARD_STATE, {
    type: "sample",
    keyboardOpen: true,
    rawInset: 284,
    reducedMotion: true,
  });
  assert.equal(reduced.phase, "open");
  assert.equal(reduced.inset, 284);
  assert.equal(reduced.transitionMs, 0);

  reduced = reduceKeyboardState(reduced, {
    type: "sample",
    keyboardOpen: false,
    rawInset: 0,
    reducedMotion: true,
  });
  assert.deepEqual(reduced, INITIAL_KEYBOARD_STATE);
});

void test("reducePointerPhase transitions hover, drag-box, and selection cleanly without leaking stale rects", () => {
  const rect = { left: 10, top: 20, width: 120, height: 40 };
  let phase = reducePointerPhase(IDLE_POINTER_PHASE, {
    type: "hover_set",
    rect,
  });
  assert.equal(phase.kind, "hover");
  assert.deepEqual(phase.rect, rect);

  // Identical hover rect returns same reference (no-op re-render guard)
  assert.equal(
    reducePointerPhase(phase, { type: "hover_set", rect: { ...rect } }),
    phase,
  );

  // Selection overrides hover and blocks subsequent hover updates until cleared
  const draft = {
    anchor: {
      kind: "text" as const,
      quote: "hello",
      prefix: "",
      suffix: "",
      occurrence: 0,
      selector: "p",
    },
    rect: { left: 10, top: 20, width: 50, height: 18, docLeft: 10, docTop: 20 },
    docRect: { left: 10, top: 20, width: 50, height: 18 },
  };
  phase = reducePointerPhase(phase, { type: "selection_set", draft });
  assert.equal(phase.kind, "selecting");
  assert.equal(reducePointerPhase(phase, { type: "hover_set", rect }), phase);

  // Drag respects movement threshold, updates marquee rect, and ends back in idle
  const store = createPointerStore(phase);
  let notifications = 0;
  const unsub = store.subscribe(() => {
    notifications += 1;
  });
  store.dispatch({
    type: "drag_start",
    source: "capture",
    origin: { x: 100, y: 100 },
  });
  assert.equal(store.getState().kind, "dragging");
  store.dispatch({
    type: "drag_move",
    point: { x: 103, y: 102 },
    threshold: 6,
  });
  assert.equal(notifications, 1);
  store.dispatch({
    type: "drag_move",
    point: { x: 140, y: 130 },
    threshold: 6,
  });
  const dragging = store.getState();
  assert.equal(dragging.kind, "dragging");
  assert.deepEqual(dragging.rect, {
    left: 100,
    top: 100,
    width: 40,
    height: 30,
  });
  store.dispatch({ type: "drag_end" });
  assert.equal(store.getState().kind, "idle");
  unsub();
});

void test("selectStatusPill preserves active running runs alongside wake_unavailable and surfaces error runs alongside revision_ready", () => {
  const baseFeedback: FeedbackState = {
    artifactId: "art-1",
    lastEventId: 5,
    notes: [],
    threads: [
      {
        id: "thr-1",
        anchor: { kind: "page" },
        messages: [
          {
            id: "m-1",
            author: "reviewer",
            markdown: "Need help",
            attachments: [],
            delivery: {
              state: "wake_unavailable",
              updatedAt: "2026-12-24T12:05:00Z",
            },
            createdAt: "2026-12-24T12:05:00Z",
          },
        ],
        includeInReview: true,
        resolved: false,
        unread: false,
        createdAt: "2026-12-24T12:05:00Z",
        updatedAt: "2026-12-24T12:05:00Z",
      },
    ],
    submissions: [],
    inputs: {},
    runs: {
      "run-active": {
        runId: "run-active",
        label: "Builder",
        state: "running",
        startedAt: "2026-12-24T12:00:00Z",
        updatedAt: "2026-12-24T12:01:00Z",
        steps: [{ text: "Building bundle", at: "2026-12-24T12:01:00Z" }],
      },
    },
  };

  // B2: active running run must stay visible alongside wake_unavailable shelf
  const runningWithWake = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback: baseFeedback,
    nowMs: Date.parse("2026-12-24T12:06:00Z"),
  });
  assert.ok(runningWithWake);
  assert.equal(runningWithWake.busy, true);
  assert.equal(runningWithWake.runs?.[0]?.runId, "run-active");
  assert.ok(
    runningWithWake.shelves?.some((s) =>
      s.text.includes("Agent not connected"),
    ),
  );

  // B3: unrelated active artifact status must not mask a thread's failed wake delivery
  const thread = baseFeedback.threads[0];
  assert.ok(thread);
  assert.equal(
    activeThreadStatus(
      { kind: "thread", thread },
      { targetId: "art-1", text: "Refactoring auth…", state: "running" },
      { artifactId: "art-1", runs: baseFeedback.runs },
    ),
    undefined,
  );
  assert.equal(
    resolveVisibleStatusText(thread.messages, "Refactoring auth…"),
    undefined,
  );

  // B4: revision_ready must not hide a state:"error" run
  const crashedFeedback: FeedbackState = {
    ...baseFeedback,
    threads: [],
    runs: {
      "run-err": {
        runId: "run-err",
        label: "Builder",
        state: "error",
        startedAt: "2026-12-24T12:00:00Z",
        updatedAt: "2026-12-24T12:02:00Z",
        steps: [{ text: "crashed: disk full", at: "2026-12-24T12:02:00Z" }],
      },
    },
  };
  const errorWithRev = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback: crashedFeedback,
    revision: 2,
    loadedRevision: 1,
    nowMs: Date.parse("2026-12-24T12:03:00Z"),
  });
  assert.ok(errorWithRev);
  assert.equal(errorWithRev.tone, "danger");
  assert.match(errorWithRev.text, /crashed: disk full/);
  assert.ok(
    errorWithRev.shelves?.some((s) => s.action?.kind === "reload_revision"),
  );
});

void test("HttpTransportError parses server JSON errors for pingRun and formatSubmissionError distinguishes HTTP 409 conflicts", async () => {
  assert.equal(
    formatSubmissionError(
      new HttpTransportError("Overlay request failed (409)", {
        status: 409,
        serverError: "Round 2 is being prepared.",
      }),
    ),
    "Round 2 is being prepared.",
  );
  assert.equal(
    formatSubmissionError(
      new HttpTransportError("Overlay request failed (409)", { status: 409 }),
    ),
    STALE_SUBMISSION_ERROR_TEXT,
  );
  assert.equal(
    formatSubmissionError(new Error("network offline")),
    SAVE_ERROR_TEXT,
  );

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({ ok: false, error: "No active agent connected." }),
      { status: 409, headers: { "content-type": "application/json" } },
    );
  try {
    const transport = createHttpTransport({
      artifactId: "art-1",
      title: "Doc",
      apiBase: "http://127.0.0.1:4886/__pair/api/artifacts/art-1",
      revision: 1,
      hasPrevious: false,
    });
    await assert.rejects(
      () => transport.pingRun?.("run-1") ?? Promise.resolve(),
      (err: unknown) =>
        err instanceof HttpTransportError &&
        err.status === 409 &&
        err.serverError === "No active agent connected.",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

void test("SceneHistory undoes and redoes moves, renames, and clears, and clears redo on new mutations", () => {
  const box = {
    id: "box-1",
    type: "rectangle" as const,
    x: 10,
    y: 20,
    width: 100,
    height: 40,
    strokeColor: "#1e66f5",
    text: "Start",
  };
  const s0 = createBlankScene({ width: 400, height: 300, elements: [box] });
  const movedBox = { ...box, x: 80, y: 90 };
  const s1 = { ...s0, elements: [movedBox] };
  const s2 = { ...s1, elements: [{ ...movedBox, text: "Renamed" }] };

  let history = pushSceneHistory(EMPTY_SCENE_HISTORY, s0);
  history = pushSceneHistory(history, s1);

  const u1 = undoSceneHistory(history, s2);
  assert.ok(u1);
  assert.equal(u1.scene.elements[0]?.text, "Start");
  assert.equal(u1.scene.elements[0]?.x, 80);

  const u2 = undoSceneHistory(u1.history, u1.scene);
  assert.ok(u2);
  assert.equal(u2.scene.elements[0]?.x, 10);

  const r1 = redoSceneHistory(u2.history, u2.scene);
  assert.ok(r1);
  assert.equal(r1.scene.elements[0]?.x, 80);

  // New mutation clears redo stack
  const afterNew = pushSceneHistory(r1.history, r1.scene);
  assert.equal(afterNew.redo.length, 0);
});
