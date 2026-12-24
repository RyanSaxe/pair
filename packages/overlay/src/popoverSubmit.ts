/**
 * Optimistic popover submission orchestration for notes, note edits, Ask
 * threads, and thread replies: applies local state immediately on Enter,
 * reconciles confirmed server IDs without flicker, and rolls back with draft
 * restoration on network failure.
 */
import type {
  Anchor,
  Note,
  Thread,
  ThreadMessage,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  aliasItemKey,
  extractCreatedId,
  popoverTargetIdentity,
  resolveAliasedId,
  type PopoverTarget,
} from "./actions.ts";
import type { StageEnv } from "./drawing/stageSession.ts";
import type { OverlaySyncState } from "./hooks/useOverlayState.ts";
import { nextOptimisticId, OPTIMISTIC_ID_PREFIX } from "./state/optimistic.ts";
import {
  EMPTY_DRAFT,
  IDLE_SURFACE,
  type PopoverDraft,
  type PopoverSurface,
} from "./state/surface.ts";

export const SAVE_ERROR_TEXT =
  "Could not save. Check connection and try again.";

export interface SubmitUiState {
  popoverSubmitting: boolean;
  popoverSubmittingRef: { current: boolean };
  popoverError: string | null;
  sheetError: string | null;
  setPopoverSubmitting: (busy: boolean) => void;
  setPopoverError: (err: string | null) => void;
  setSheetError: (err: string | null) => void;
}

interface PopoverSubmitContext {
  env: StageEnv;
  sync: OverlaySyncState;
  ui: SubmitUiState;
  onAliasNoteKey?: (fromId: string, toId: string) => void;
  onAliasThreadKey?: (fromId: string, toId: string) => void;
}

function acquireSubmitGuard(ui: SubmitUiState): boolean {
  if (ui.popoverSubmittingRef.current) return false;
  ui.popoverSubmittingRef.current = true;
  queueMicrotask(() => {
    ui.popoverSubmittingRef.current = false;
  });
  ui.setPopoverError(null);
  return true;
}

function readTrimmedDraft(draft: PopoverDraft): PopoverDraft | null {
  const text = draft.text.trim();
  if (text === "" && draft.attachments.length === 0) return null;
  return { text, attachments: draft.attachments };
}

function makeOptimisticMessage(
  markdown: string,
  attachments: PopoverDraft["attachments"],
  selectedOptionId?: string,
): { msg: ThreadMessage; now: string } {
  const now = new Date().toISOString();
  return {
    now,
    msg: {
      id: nextOptimisticId("msg"),
      author: "reviewer",
      markdown,
      ...(selectedOptionId ? { selectedOptionId } : {}),
      attachments,
      delivery: { state: "waking", updatedAt: now },
      createdAt: now,
    },
  };
}

function restorePopoverOnFailure(
  ctx: PopoverSubmitContext,
  targetId: string,
  popover: PopoverSurface,
): void {
  ctx.ui.setPopoverError(SAVE_ERROR_TEXT);
  ctx.env.dispatch({
    type: "set_surface",
    onlyIfIdleOrThreadId: targetId,
    next: popover,
  });
}

function submitOptimisticNewNote(
  input: { anchor: Anchor; popover: PopoverSurface; draft: PopoverDraft },
  ctx: PopoverSubmitContext,
): void {
  const now = new Date().toISOString();
  const tempId = nextOptimisticId("note");
  const optimisticNote: Note = {
    id: tempId,
    anchor: input.anchor,
    text: input.draft.text,
    draft: false,
    attachments: input.draft.attachments,
    createdAt: now,
    updatedAt: now,
  };
  ctx.sync.optimistic.addNote(optimisticNote);
  ctx.env.dispatch({ type: "set_surface", next: IDLE_SURFACE });

  void ctx.env.transport
    .send({
      type: "create_note",
      anchor: input.anchor,
      text: input.draft.text,
      draft: false,
      attachments: input.draft.attachments,
    })
    .then((res) => {
      const savedId = extractCreatedId(res);
      if (savedId) ctx.onAliasNoteKey?.(tempId, savedId);
      ctx.sync.optimistic.resolveNote(
        tempId,
        savedId ? { ...optimisticNote, id: savedId } : undefined,
      );
    })
    .catch(() => {
      ctx.sync.optimistic.resolveNote(tempId);
      restorePopoverOnFailure(ctx, tempId, {
        ...input.popover,
        draft: input.draft,
      });
    });
}

function submitOptimisticNewAsk(
  input: {
    anchor: Anchor;
    popover: PopoverSurface;
    draft: PopoverDraft;
    mountKey: string;
    onThreadCreated?: () => void;
  },
  ctx: PopoverSubmitContext,
): void {
  const tempThreadId = nextOptimisticId("thread");
  const { msg, now } = makeOptimisticMessage(
    input.draft.text,
    input.draft.attachments,
  );
  const optimisticThread: Thread = {
    id: tempThreadId,
    anchor: input.anchor,
    messages: [msg],
    includeInReview: true,
    resolved: false,
    unread: false,
    createdAt: now,
    updatedAt: now,
  };
  ctx.sync.optimistic.addThread(optimisticThread);
  ctx.env.dispatch({
    type: "set_surface",
    next: {
      kind: "popover",
      selection: { kind: "thread", threadId: tempThreadId },
      draft: EMPTY_DRAFT,
      mountKey: input.mountKey,
    },
  });

  void ctx.env.transport
    .send({
      type: "create_thread",
      anchor: input.anchor,
      markdown: input.draft.text,
      attachments: input.draft.attachments,
      includeInReview: true,
    })
    .then((res) => {
      const savedId = extractCreatedId(res, "thread");
      if (savedId) ctx.onAliasThreadKey?.(tempThreadId, savedId);
      ctx.sync.optimistic.resolveThread(
        tempThreadId,
        savedId ? { ...optimisticThread, id: savedId } : undefined,
      );
      if (savedId) {
        ctx.env.dispatch({
          type: "remap_thread_id",
          fromId: tempThreadId,
          toId: savedId,
        });
      }
      input.onThreadCreated?.();
    })
    .catch(() => {
      ctx.sync.optimistic.resolveThread(tempThreadId);
      restorePopoverOnFailure(ctx, tempThreadId, {
        ...input.popover,
        draft: input.draft,
        mountKey: input.mountKey,
      });
    });
}

function sendOptimisticReply(
  thread: Thread,
  payload: {
    markdown: string;
    attachments: PopoverDraft["attachments"];
    selectedOptionId?: string;
    onFail?: () => void;
  },
  ctx: PopoverSubmitContext,
): void {
  if (thread.id.startsWith(OPTIMISTIC_ID_PREFIX)) return;
  const { msg } = makeOptimisticMessage(
    payload.markdown,
    payload.attachments,
    payload.selectedOptionId,
  );
  ctx.sync.optimistic.addThreadMessage(thread.id, msg);
  void ctx.env.transport
    .send({
      type: "add_thread_message",
      threadId: thread.id,
      markdown: payload.markdown,
      ...(payload.selectedOptionId
        ? { selectedOptionId: payload.selectedOptionId }
        : {}),
      attachments: payload.attachments,
    })
    .then((res) => {
      const savedId = extractCreatedId(res, "message");
      if (savedId) aliasItemKey(msg.id, savedId);
      ctx.sync.optimistic.resolveThreadMessage(
        thread.id,
        msg.id,
        savedId ? { ...msg, id: savedId } : undefined,
      );
    })
    .catch(() => {
      ctx.sync.optimistic.resolveThreadMessage(thread.id, msg.id);
      ctx.ui.setPopoverError(SAVE_ERROR_TEXT);
      payload.onFail?.();
    });
}

export function submitPopoverSurface(
  target: PopoverTarget,
  popover: PopoverSurface,
  ctx: PopoverSubmitContext,
): void {
  const draft = readTrimmedDraft(popover.draft);
  if (!draft || !acquireSubmitGuard(ctx.ui)) return;
  if (target.kind === "new") {
    if (target.mode === "note" && !ctx.env.readOnlyNotes) {
      submitOptimisticNewNote({ anchor: target.anchor, popover, draft }, ctx);
    } else {
      submitOptimisticNewAsk(
        {
          anchor: target.anchor,
          popover,
          draft,
          mountKey: popover.mountKey ?? popoverTargetIdentity(target),
        },
        ctx,
      );
    }
    return;
  }
  if (target.kind === "note") {
    if (ctx.env.readOnlyNotes) return;
    ctx.sync.optimistic.patchNote(target.note.id, draft);
    ctx.env.dispatch({ type: "set_surface", next: IDLE_SURFACE });
    void ctx.env.transport
      .send({
        type: "update_note",
        noteId: target.note.id,
        text: draft.text,
        draft: false,
        attachments: draft.attachments,
      })
      .then(() => ctx.sync.optimistic.patchNote(target.note.id, null))
      .catch(() => {
        ctx.sync.optimistic.patchNote(target.note.id, null);
        restorePopoverOnFailure(ctx, target.note.id, { ...popover, draft });
      });
    return;
  }
  if (target.thread.id.startsWith(OPTIMISTIC_ID_PREFIX)) return;
  ctx.env.dispatch({ type: "popover_edit", edit: { kind: "clear_draft" } });
  sendOptimisticReply(
    target.thread,
    {
      markdown: draft.text,
      attachments: draft.attachments,
      onFail: () =>
        ctx.env.dispatch({
          type: "popover_edit",
          edit: { kind: "restore_draft", draft },
        }),
    },
    ctx,
  );
}

export function convertNoteToAskThread(
  note: Note,
  popover: PopoverSurface,
  ctx: PopoverSubmitContext,
): void {
  if (note.submittedIn || ctx.env.readOnlyNotes) return;
  const draft = readTrimmedDraft(popover.draft);
  if (!draft || !acquireSubmitGuard(ctx.ui)) return;
  submitOptimisticNewAsk(
    {
      anchor: note.anchor,
      popover,
      draft,
      mountKey:
        popover.mountKey ??
        popoverTargetIdentity({ kind: "note", note, number: 1 }),
      onThreadCreated: () => {
        const resolvedId = resolveAliasedId(note.id);
        if (!resolvedId.startsWith(OPTIMISTIC_ID_PREFIX)) {
          ctx.sync.deleteNote(resolvedId, true);
        }
      },
    },
    ctx,
  );
}

export function submitPopoverThreadOption(
  thread: Thread,
  option: ThreadOption,
  ctx: PopoverSubmitContext,
): void {
  if (
    thread.id.startsWith(OPTIMISTIC_ID_PREFIX) ||
    !acquireSubmitGuard(ctx.ui)
  ) {
    return;
  }
  sendOptimisticReply(
    thread,
    {
      markdown: option.label,
      selectedOptionId: option.id,
      attachments: [],
    },
    ctx,
  );
}
