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

export interface PopoverSubmitContext {
  env: StageEnv;
  sync: OverlaySyncState;
  ui: SubmitUiState;
  onAliasNoteKey?: (fromId: string, toId: string) => void;
  onAliasThreadKey?: (fromId: string, toId: string) => void;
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
      ctx.ui.setPopoverError(SAVE_ERROR_TEXT);
      ctx.env.dispatch({
        type: "set_surface",
        onlyIfIdleOrThreadId: tempId,
        next: { ...input.popover, draft: input.draft, minimized: false },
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
  const now = new Date().toISOString();
  const tempThreadId = nextOptimisticId("thread");
  const tempMsgId = nextOptimisticId("msg");
  const optimisticMsg: ThreadMessage = {
    id: tempMsgId,
    author: "reviewer",
    markdown: input.draft.text,
    attachments: input.draft.attachments,
    delivery: { state: "waking", updatedAt: now },
    createdAt: now,
  };
  const optimisticThread: Thread = {
    id: tempThreadId,
    anchor: input.anchor,
    messages: [optimisticMsg],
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
      minimized: false,
      mountKey: input.mountKey,
      ...(input.popover.returnToMinimized
        ? { returnToMinimized: input.popover.returnToMinimized }
        : {}),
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
      const savedThread = savedId
        ? { ...optimisticThread, id: savedId }
        : undefined;
      if (savedId) ctx.onAliasThreadKey?.(tempThreadId, savedId);
      ctx.sync.optimistic.resolveThread(tempThreadId, savedThread);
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
      ctx.ui.setPopoverError(SAVE_ERROR_TEXT);
      ctx.env.dispatch({
        type: "set_surface",
        onlyIfIdleOrThreadId: tempThreadId,
        next: {
          ...input.popover,
          draft: input.draft,
          minimized: false,
          mountKey: input.mountKey,
        },
      });
    });
}

function submitOptimisticEditNote(
  input: { note: Note; popover: PopoverSurface; draft: PopoverDraft },
  ctx: PopoverSubmitContext,
): void {
  ctx.sync.optimistic.patchNote(input.note.id, input.draft);
  ctx.env.dispatch({ type: "set_surface", next: IDLE_SURFACE });

  void ctx.env.transport
    .send({
      type: "update_note",
      noteId: input.note.id,
      text: input.draft.text,
      draft: false,
      attachments: input.draft.attachments,
    })
    .then(() => {
      ctx.sync.optimistic.patchNote(input.note.id, null);
    })
    .catch(() => {
      ctx.sync.optimistic.patchNote(input.note.id, null);
      ctx.ui.setPopoverError(SAVE_ERROR_TEXT);
      ctx.env.dispatch({
        type: "set_surface",
        onlyIfIdleOrThreadId: input.note.id,
        next: { ...input.popover, draft: input.draft, minimized: false },
      });
    });
}

function submitOptimisticThreadReply(
  thread: Thread,
  draft: PopoverDraft,
  ctx: PopoverSubmitContext,
): void {
  if (thread.id.startsWith(OPTIMISTIC_ID_PREFIX)) return;
  const now = new Date().toISOString();
  const tempMsgId = nextOptimisticId("msg");
  const optimisticMsg: ThreadMessage = {
    id: tempMsgId,
    author: "reviewer",
    markdown: draft.text,
    attachments: draft.attachments,
    delivery: { state: "waking", updatedAt: now },
    createdAt: now,
  };
  ctx.sync.optimistic.addThreadMessage(thread.id, optimisticMsg);
  ctx.env.dispatch({ type: "popover_edit", edit: { kind: "clear_draft" } });

  void ctx.env.transport
    .send({
      type: "add_thread_message",
      threadId: thread.id,
      markdown: draft.text,
      attachments: draft.attachments,
    })
    .then((res) => {
      const savedId = extractCreatedId(res, "message");
      ctx.sync.optimistic.resolveThreadMessage(
        thread.id,
        tempMsgId,
        savedId ? { ...optimisticMsg, id: savedId } : undefined,
      );
    })
    .catch(() => {
      ctx.sync.optimistic.resolveThreadMessage(thread.id, tempMsgId);
      ctx.ui.setPopoverError(SAVE_ERROR_TEXT);
      ctx.env.dispatch({
        type: "popover_edit",
        edit: { kind: "restore_draft", draft },
      });
    });
}

export function submitPopoverSurface(
  target: PopoverTarget,
  popover: PopoverSurface,
  ctx: PopoverSubmitContext,
): void {
  const trimmed = popover.draft.text.trim();
  if (trimmed === "" && popover.draft.attachments.length === 0) return;
  if (ctx.ui.popoverSubmittingRef.current) return;
  ctx.ui.popoverSubmittingRef.current = true;
  queueMicrotask(() => {
    ctx.ui.popoverSubmittingRef.current = false;
  });
  ctx.ui.setPopoverError(null);
  const draft: PopoverDraft = {
    text: trimmed,
    attachments: popover.draft.attachments,
  };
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
    submitOptimisticEditNote({ note: target.note, popover, draft }, ctx);
    return;
  }
  submitOptimisticThreadReply(target.thread, draft, ctx);
}

export function convertNoteToAskThread(
  note: Note,
  popover: PopoverSurface,
  ctx: PopoverSubmitContext,
): void {
  if (note.submittedIn || ctx.env.readOnlyNotes) return;
  const trimmed = popover.draft.text.trim();
  if (trimmed === "" && popover.draft.attachments.length === 0) return;
  if (ctx.ui.popoverSubmittingRef.current) return;
  ctx.ui.popoverSubmittingRef.current = true;
  queueMicrotask(() => {
    ctx.ui.popoverSubmittingRef.current = false;
  });
  ctx.ui.setPopoverError(null);
  const draft: PopoverDraft = {
    text: trimmed,
    attachments: popover.draft.attachments,
  };
  const mountKey =
    popover.mountKey ??
    popoverTargetIdentity({ kind: "note", note, number: 1 });
  submitOptimisticNewAsk(
    {
      anchor: note.anchor,
      popover,
      draft,
      mountKey,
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
  if (thread.id.startsWith(OPTIMISTIC_ID_PREFIX)) return;
  if (ctx.ui.popoverSubmittingRef.current) return;
  ctx.ui.popoverSubmittingRef.current = true;
  queueMicrotask(() => {
    ctx.ui.popoverSubmittingRef.current = false;
  });
  ctx.ui.setPopoverError(null);
  const now = new Date().toISOString();
  const tempMsgId = nextOptimisticId("msg");
  const optimisticMsg: ThreadMessage = {
    id: tempMsgId,
    author: "reviewer",
    markdown: option.label,
    selectedOptionId: option.id,
    attachments: [],
    delivery: { state: "waking", updatedAt: now },
    createdAt: now,
  };
  ctx.sync.optimistic.addThreadMessage(thread.id, optimisticMsg);

  void ctx.env.transport
    .send({
      type: "add_thread_message",
      threadId: thread.id,
      markdown: option.label,
      selectedOptionId: option.id,
      attachments: [],
    })
    .then((res) => {
      const savedId = extractCreatedId(res, "message");
      ctx.sync.optimistic.resolveThreadMessage(
        thread.id,
        tempMsgId,
        savedId ? { ...optimisticMsg, id: savedId } : undefined,
      );
    })
    .catch(() => {
      ctx.sync.optimistic.resolveThreadMessage(thread.id, tempMsgId);
      ctx.ui.setPopoverError(SAVE_ERROR_TEXT);
    });
}
