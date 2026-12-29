import assert from "node:assert/strict";
import test from "node:test";
import {
  createInitialConsoleState,
  deriveConsoleModel,
  reduceConsoleState,
  resolveUnsuppressedStatus,
} from "../src/console/consoleMachine.ts";
import { selectStatusPill } from "../src/console/statusModel.ts";
import {
  readCloseThreadOnSend,
  setCloseThreadOnSend,
} from "../src/state/overlayPrefs.ts";
import {
  createInitialDockState,
  reduceDockState,
} from "../src/dock/dockMachine.ts";
import { resolveThreadDeliveryStage } from "../src/state/runStatus.ts";
import {
  dispatchStackEscape,
  pushHostLayer,
  pushSurfaceLayer,
  readStackDepth,
  reduceSurfaceTransition,
  registerRootScrollLockProvider,
  resolveSurfaceHandoff,
} from "../src/state/surfaceStack.ts";
import {
  reconcileDeliveredReplyAliases,
  stableItemKey,
} from "../src/state/threadStore.ts";
import {
  clearUndoScope,
  pushUndoToast,
  readActiveUndoToast,
  triggerUndoToast,
} from "../src/state/undoStore.ts";
import {
  createPointerStore,
  IDLE_POINTER_PHASE,
  reducePointerPhase,
} from "../src/targeting/domTarget.ts";
import {
  INITIAL_KEYBOARD_STATE,
  KEYBOARD_INSET_ANIM_MS,
  reduceKeyboardState,
} from "../src/keyboardState.ts";

void test("SurfaceStackMachine dispatches Escape LIFO across host & popup layers and balances scroll locks", () => {
  let lockCount = 0;
  registerRootScrollLockProvider(() => {
    lockCount += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      lockCount -= 1;
    };
  });

  const closed: string[] = [];
  const baseDepth = readStackDepth();
  const popHost = pushHostLayer({
    id: "host-sidebar",
    lockScroll: true,
    onClose: () => {
      closed.push("host-sidebar");
    },
  });
  const popMenu = pushSurfaceLayer({
    id: "reaction-picker",
    onClose: () => {
      closed.push("reaction-picker");
      return true;
    },
  });

  assert.equal(readStackDepth(), baseDepth + 2);
  assert.equal(lockCount, 1);

  // Top layer handles first Escape
  assert.equal(dispatchStackEscape(), true);
  assert.deepEqual(closed, ["reaction-picker"]);

  // Popping top layer lets host layer receive next Escape
  popMenu();
  assert.equal(readStackDepth(), baseDepth + 1);
  assert.equal(dispatchStackEscape(), true);
  assert.deepEqual(closed, ["reaction-picker", "host-sidebar"]);

  // Releasing host layer is idempotent and releases scroll lock once
  popHost();
  popHost();
  assert.equal(readStackDepth(), baseDepth);
  assert.equal(lockCount, 0);
});

void test("resolveSurfaceHandoff restricts horizontal push-slide handoffs to narrow phone sheets only", () => {
  // Narrow portrait phone: horizontal push-slide between popover and sheet
  assert.deepEqual(resolveSurfaceHandoff("popover", "sheet", true), {
    exitEdge: "right",
    enterEdge: "left",
  });
  assert.deepEqual(resolveSurfaceHandoff("sheet", "popover", true), {
    exitEdge: "left",
    enterEdge: "right",
  });
  // Unfolded foldable (820x840) / tablet (1024x768) where narrow === false: no edge slide!
  assert.deepEqual(resolveSurfaceHandoff("popover", "sheet", false), {});
  assert.deepEqual(resolveSurfaceHandoff("sheet", "popover", false), {});
  assert.deepEqual(resolveSurfaceHandoff("sheet", "idle", true), {});
});

void test("reduceSurfaceTransition tracks exiting surface and staggered chrome return on sheet close", () => {
  const opened = reduceSurfaceTransition(
    { currentKind: "idle", exitingKind: null, chromeReturning: false },
    {
      type: "sync_kind",
      nextKind: "sheet",
      isNarrow: false,
      isSheetMode: false,
    },
  );
  assert.equal(opened.currentKind, "sheet");
  assert.equal(opened.exitingKind, null);
  assert.equal(opened.chromeReturning, false);

  const closing = reduceSurfaceTransition(opened, {
    type: "sync_kind",
    nextKind: "idle",
    isNarrow: false,
    isSheetMode: false,
  });
  assert.equal(closing.currentKind, "idle");
  assert.equal(closing.exitingKind, "sheet");
  assert.equal(closing.chromeReturning, true);

  const exited = reduceSurfaceTransition(closing, { type: "exit_finished" });
  assert.equal(exited.exitingKind, null);
  assert.equal(exited.chromeReturning, true);

  const settled = reduceSurfaceTransition(exited, {
    type: "chrome_return_settled",
  });
  assert.equal(settled.chromeReturning, false);
});

void test("undoStore isolates inbox, hubs, and note-delete scopes and invokes undo once", () => {
  const calls: string[] = [];
  pushUndoToast({
    id: "resolve:t1",
    scope: "inbox",
    label: "Thread resolved",
    durationMs: 0,
    onUndo: () => calls.push("inbox"),
  });
  pushUndoToast({
    id: "archive:h1",
    scope: "hubs",
    label: "Hub archived",
    durationMs: 0,
    onUndo: () => calls.push("hubs"),
  });
  pushUndoToast({
    id: "delete:n1",
    scope: "note-delete",
    label: "Note 1 deleted",
    durationMs: 0,
    noteDelete: { noteId: "n1", noteNumber: 1 },
    onUndo: () => calls.push("note-delete"),
  });

  assert.equal(readActiveUndoToast("inbox")?.label, "Thread resolved");
  assert.equal(readActiveUndoToast("hubs")?.label, "Hub archived");
  assert.equal(readActiveUndoToast("note-delete")?.noteDelete?.noteNumber, 1);

  assert.equal(triggerUndoToast("inbox"), true);
  assert.equal(triggerUndoToast("inbox"), false);
  assert.equal(readActiveUndoToast("inbox"), null);
  assert.equal(readActiveUndoToast("hubs")?.label, "Hub archived");
  assert.deepEqual(calls, ["inbox"]);

  clearUndoScope("hubs");
  clearUndoScope("note-delete");
  assert.equal(readActiveUndoToast("hubs"), null);
  assert.equal(readActiveUndoToast("note-delete"), null);
});

void test("reconcileDeliveredReplyAliases aligns echoed server replies with optimistic keys and deduplicates unsent rows", () => {
  const now = new Date().toISOString();
  const pending = [
    {
      id: "wb-send-101",
      clientRequestId: "req-101",
      targetId: "t-target",
      threadId: "thr-1",
      text: "Looks great",
      status: "sending" as const,
      createdAt: now,
    },
  ];
  const initialKey = stableItemKey("wb-send-101");
  const beforeEcho = reconcileDeliveredReplyAliases({
    targetId: "t-target",
    threadId: "thr-1",
    messages: [],
    pending,
  });
  assert.equal(beforeEcho.length, 1);

  const afterEcho = reconcileDeliveredReplyAliases({
    targetId: "t-target",
    threadId: "thr-1",
    messages: [
      {
        id: "srv-msg-99",
        author: "reviewer",
        markdown: "Looks great",
        attachments: [],
        createdAt: now,
      },
    ],
    pending,
  });
  assert.equal(afterEcho.length, 0);
  assert.equal(stableItemKey("srv-msg-99"), initialKey);
});

void test("resolveThreadDeliveryStage transitions cleanly from Sending to Waiting for agent without flashing", () => {
  const createdAt = "2026-12-28T00:00:00.000Z";
  const sending = resolveThreadDeliveryStage({
    threadId: "thr-1",
    messages: [
      {
        id: "opt-msg-1",
        author: "reviewer",
        delivery: { state: "waking", updatedAt: createdAt },
        createdAt,
      },
    ],
  });
  assert.equal(sending?.phase, "waking");
  assert.equal(sending?.label, "Sending…");

  const waiting = resolveThreadDeliveryStage({
    threadId: "thr-1",
    messages: [
      {
        id: "msg-1",
        author: "reviewer",
        delivery: { state: "delivered", updatedAt: createdAt },
        createdAt,
      },
    ],
  });
  assert.equal(waiting?.phase, "sent");
  assert.equal(waiting?.label, "Waiting for agent");
});

void test("reduceDockState keeps overflow closed while folded or dragging and settles expanded sizes cleanly", () => {
  let state = createInitialDockState({ folded: false, compact: false });
  assert.equal(state.still, true);
  assert.equal(state.overflowOpen, false);

  state = reduceDockState(state, { type: "mount_settled" });
  assert.equal(state.still, false);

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
  state = reduceDockState(state, { type: "toggle_overflow" });
  assert.equal(state.overflowOpen, false);
  state = reduceDockState(state, { type: "drag_end" });
  assert.equal(state.drag.active, false);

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

  state = reduceDockState(state, { type: "toggle_folded" });
  assert.equal(state.folded, false);
  state = reduceDockState(state, {
    type: "dock_measured",
    size: { w: 360, h: 42 },
    orientation: "horizontal",
    compact: false,
  });
  assert.equal(state.settledSizes.bar, null);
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

  state = reduceConsoleState(state, {
    type: "untuck_and_open",
    attentionKey: "calm##",
    hasDrawer: true,
  });
  assert.equal(state.tuckedForKey, null);
  assert.equal(state.expandedForKey, "calm##");
  assert.equal(state.drawerOpen, true);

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

  assert.equal(
    reducePointerPhase(phase, { type: "hover_set", rect: { ...rect } }),
    phase,
  );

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

void test("selectStatusPill omits green Sent shelf when a working run is live and closeThreadOnSend defaults false", () => {
  assert.equal(readCloseThreadOnSend(), false);
  setCloseThreadOnSend(true);
  assert.equal(readCloseThreadOnSend(), true);
  setCloseThreadOnSend(false);
  assert.equal(readCloseThreadOnSend(), false);

  const now = new Date().toISOString();
  const pill = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback: {
      artifactId: "a-1",
      lastEventId: 0,
      inputs: {},
      notes: [],
      threads: [],
      submissions: [],
      status: {
        targetId: "a-1",
        text: "Working on refactor",
        updatedAt: now,
        startedAt: now,
        state: "running",
      },
      runs: {
        main: {
          runId: "main",
          label: "Agent",
          state: "running",
          startedAt: now,
          updatedAt: now,
          steps: [{ text: "Working on refactor", at: now, status: "running" }],
        },
      },
    },
    banner: { kind: "feedback_sent" },
    seenThreadReplyKeys: {},
    dismissedStates: new Set(),
  });
  assert.ok(pill);
  assert.equal(pill.busy, true);
  const shelfTexts = (pill.shelves ?? []).map((s) => s.text);
  assert.equal(
    shelfTexts.includes("Sent to agent"),
    false,
    `busy working console must not stack green Sent shelf: ${JSON.stringify(shelfTexts)}`,
  );
});
