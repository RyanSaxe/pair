import assert from "node:assert/strict";
import test from "node:test";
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
