/**
 * Pure pin-drag optimistic overlay and monotonic SSE reconciliation helpers
 * for serialized pin position patches.
 */
import type {
  Anchor,
  FeedbackState,
  PinOffset,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { OverlayAction } from "../transport.ts";

export interface PendingPinMove {
  kind: "note" | "thread";
  id: string;
  pinOffset: PinOffset;
  seq: number;
}

export interface PinPatchBaseline {
  sentAtEventId: number;
  updatedAt: string | undefined;
  pinOffset: PinOffset | undefined;
}

function patchAnchorPinOffset(anchor: Anchor, pinOffset: PinOffset): Anchor {
  return anchor.kind === "text" || anchor.kind === "page"
    ? anchor
    : { ...anchor, pinOffset };
}

export function applyPendingPinMoves(
  fb: FeedbackState,
  pending: ReadonlyMap<string, PendingPinMove>,
): FeedbackState {
  if (pending.size === 0) return fb;
  const notes = fb.notes.map((n) => {
    const move = pending.get(`note:${n.id}`);
    return move
      ? { ...n, anchor: patchAnchorPinOffset(n.anchor, move.pinOffset) }
      : n;
  });
  const threads = fb.threads.map((t) => {
    const move = pending.get(`thread:${t.id}`);
    return move
      ? { ...t, anchor: patchAnchorPinOffset(t.anchor, move.pinOffset) }
      : t;
  });
  return { ...fb, notes, threads };
}

function findPinItem(
  fb: FeedbackState,
  kind: "note" | "thread",
  id: string,
): { anchor: Anchor; updatedAt: string } | undefined {
  return kind === "note"
    ? fb.notes.find((n) => n.id === id)
    : fb.threads.find((t) => t.id === id);
}

export function buildPinPatchRequest(
  fb: FeedbackState,
  move: PendingPinMove,
): { action: OverlayAction; base: PinPatchBaseline } {
  const baseItem = findPinItem(fb, move.kind, move.id);
  const base: PinPatchBaseline = {
    sentAtEventId: fb.lastEventId,
    updatedAt: baseItem?.updatedAt,
    pinOffset:
      baseItem &&
      baseItem.anchor.kind !== "text" &&
      baseItem.anchor.kind !== "page"
        ? baseItem.anchor.pinOffset
        : undefined,
  };
  const action: OverlayAction =
    move.kind === "note"
      ? { type: "update_note", noteId: move.id, pinOffset: move.pinOffset }
      : {
          type: "update_thread",
          threadId: move.id,
          pinOffset: move.pinOffset,
        };
  return { action, base };
}

function hasPinItemChanged(
  current: { anchor: Anchor; updatedAt: string },
  base: PinPatchBaseline,
): boolean {
  if (current.updatedAt !== base.updatedAt) return true;
  const cur =
    current.anchor.kind === "text" || current.anchor.kind === "page"
      ? undefined
      : current.anchor.pinOffset;
  return cur?.dx !== base.pinOffset?.dx || cur?.dy !== base.pinOffset?.dy;
}

export function reconcilePinPatchFeedback(
  prev: FeedbackState,
  move: PendingPinMove,
  base: PinPatchBaseline,
): FeedbackState {
  const current = findPinItem(prev, move.kind, move.id);
  if (!current) return prev;
  if (
    prev.lastEventId > base.sentAtEventId &&
    hasPinItemChanged(current, base)
  ) {
    return prev;
  }
  return applyPendingPinMoves(
    prev,
    new Map([[`${move.kind}:${move.id}`, move]]),
  );
}

export function pruneDeletedPinMoves(
  pending: Map<string, PendingPinMove>,
  queued: Map<string, PendingPinMove>,
  next: FeedbackState,
): boolean {
  if (pending.size === 0 && queued.size === 0) return false;
  const noteIds = new Set(next.notes.map((n) => n.id));
  const threadIds = new Set(next.threads.map((t) => t.id));
  let changed = false;
  for (const [key, move] of pending) {
    const exists =
      move.kind === "note" ? noteIds.has(move.id) : threadIds.has(move.id);
    if (!exists) {
      pending.delete(key);
      queued.delete(key);
      changed = true;
    }
  }
  return changed;
}
