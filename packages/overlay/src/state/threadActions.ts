/**
 * Single-owner Thread & Feedback Action Pipeline:
 *  - Idempotent `clientRequestId` generation for retry-safe sends
 *  - Unified Popover submit / note edit / draft close / Ask conversion
 *  - Unified cross-target & local Workbench reply delivery
 */
import type {
  Anchor,
  Attachment,
  Note,
  Thread,
  ThreadMessage,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { StageEnv } from "../drawing/stageSession.ts";
import { toRecord } from "../lib/decode.ts";
import {
  extractCreatedId,
  popoverTargetIdentity,
  type PopoverTarget,
} from "../store/anchorReveal.ts";
import {
  EMPTY_DRAFT,
  IDLE_SURFACE,
  upsertAttachment,
  type OverlayStore,
  type OverlaySurface,
  type PopoverDraft,
  type PopoverSurface,
  type StageOrigin,
} from "../store/overlayStore.ts";
import { draftKeyForSelection } from "../store/surfaceMachine.ts";
import type { OverlaySyncRuntime } from "../store/syncEffects.ts";
import type { OverlayTransport } from "../transport.ts";
import { readCloseThreadOnSend } from "./overlayPrefs.ts";
import { isOptimisticId, SAVE_ERROR_TEXT } from "./runStatus.ts";
import {
  aliasItemKey,
  nextOptimisticId,
  type PendingThreadReply,
  resolveAliasedId,
} from "./threadStore.ts";
import type { WorkbenchStore } from "../workbench/workbenchStore.ts";

let clientRequestSeq = 0;

export function nextClientRequestId(): string {
  clientRequestSeq += 1;
  return `req-${Date.now().toString(36)}-${clientRequestSeq}`;
}

// ── Note & Thread Submit Pipeline ──

interface SubmitDeps {
  readonly store: OverlayStore;
  readonly runtime: OverlaySyncRuntime;
  readonly transport: OverlayTransport;
  readonly artifactId?: string;
  readonly workbenchStore?: WorkbenchStore;
}

type NoteFields = PopoverDraft & { draft: boolean };

function readTrimmedDraft(draft: PopoverDraft): PopoverDraft | null {
  const text = draft.text.trim();
  return text === "" && draft.attachments.length === 0
    ? null
    : { text, attachments: draft.attachments };
}

function patchAndPersistNote(
  note: Note,
  next: NoteFields,
  ctx: {
    readonly transport: OverlayTransport;
    readonly store?: OverlayStore;
    readonly onError?: () => void;
  },
): void {
  const settle = (saved?: Note): void =>
    ctx.store?.dispatch({
      type: "opt_patch_note",
      noteId: note.id,
      patch: null,
      saved,
    });
  ctx.store?.dispatch({ type: "opt_patch_note", noteId: note.id, patch: next });
  void ctx.transport
    .send({ type: "update_note", noteId: note.id, ...next })
    .then(() => settle({ ...note, ...next }))
    .catch(() => {
      settle();
      ctx.onError?.();
    });
}

function saveEditedDraftNote(
  note: Note | undefined,
  draft: PopoverDraft,
  ctx: { readonly transport: OverlayTransport; readonly store?: OverlayStore },
): void {
  if (!note?.draft || note.submittedIn) return;
  const sameAttachments =
    draft.attachments.length === note.attachments.length &&
    draft.attachments.every((a, i) => a.id === note.attachments[i]?.id);
  if (draft.text === note.text.trim() && sameAttachments) return;
  patchAndPersistNote(note, { ...draft, draft: true }, ctx);
}

/** Closes a popover, keeping unsent note text as a server-side draft. */
export function closePopoverDraft(
  popover: PopoverSurface,
  env: Pick<StageEnv, "feedback" | "transport" | "dispatch" | "readOnlyNotes">,
  options?: {
    readonly store?: OverlayStore;
    readonly nextSurface?: OverlaySurface;
  },
): void {
  const { selection } = popover;
  const { transport } = env;
  const draft = env.readOnlyNotes ? null : readTrimmedDraft(popover.draft);
  if (draft && selection.kind === "new" && selection.mode === "note") {
    void transport
      .send({
        type: "create_note",
        anchor: selection.anchor,
        ...draft,
        draft: true,
      })
      .catch(() => undefined);
  }
  if (draft && selection.kind === "note") {
    const note = env.feedback.notes.find((n) => n.id === selection.noteId);
    saveEditedDraftNote(note, draft, { transport, store: options?.store });
  }
  env.dispatch({
    type: "set_surface",
    next: options?.nextSurface ?? IDLE_SURFACE,
  });
}

function makeReviewerMessage(
  draft: PopoverDraft,
  selectedOptionId?: string,
): ThreadMessage {
  const now = new Date().toISOString();
  return {
    id: nextOptimisticId("msg"),
    author: "reviewer",
    markdown: draft.text,
    ...(selectedOptionId ? { selectedOptionId } : {}),
    attachments: draft.attachments,
    delivery: { state: "waking", updatedAt: now },
    createdAt: now,
  };
}

function extractFirstThreadMessageId(raw: unknown): string | undefined {
  const thread = toRecord(toRecord(raw)?.thread);
  const first = Array.isArray(thread?.messages) ? thread.messages[0] : null;
  const id = toRecord(first)?.id;
  return typeof id === "string" && id.length > 0 ? id : undefined;
}

function toSavedReplyMessage(
  entry: PendingThreadReply,
  id: string,
): ThreadMessage {
  return {
    id,
    author: "reviewer",
    markdown: entry.text,
    ...(entry.selectedOptionId
      ? { selectedOptionId: entry.selectedOptionId }
      : {}),
    attachments: [...(entry.attachments ?? [])],
    delivery: { state: "waking", updatedAt: entry.createdAt },
    createdAt: entry.createdAt,
  };
}

function makePendingReply(opts: {
  readonly targetId: string;
  readonly threadId: string;
  readonly draft: PopoverDraft;
  readonly optionId?: string;
  readonly clientRequestId: string;
}): PendingThreadReply {
  return {
    id: nextOptimisticId("msg"),
    clientRequestId: opts.clientRequestId,
    targetId: opts.targetId,
    threadId: opts.threadId,
    text: opts.draft.text,
    ...(opts.optionId ? { selectedOptionId: opts.optionId } : {}),
    attachments: [...opts.draft.attachments],
    status: "sending",
    createdAt: new Date().toISOString(),
  };
}

export function createFeedbackSubmit({
  store,
  runtime,
  transport,
  artifactId: configuredArtifactId,
  workbenchStore,
}: SubmitDeps) {
  const artifactId =
    configuredArtifactId ?? store.getState().feedback.artifactId;
  let submitting = false;
  const queuedOptimisticReplies = new Map<
    string,
    Array<{
      readonly entry?: PendingThreadReply;
      readonly draft: PopoverDraft;
      readonly optionId?: string;
      readonly closeOnSend?: boolean;
      readonly resolve: (ok: boolean) => void;
    }>
  >();

  const acquireSubmit = (): boolean => {
    if (submitting) return false;
    submitting = true;
    queueMicrotask(() => {
      submitting = false;
    });
    store.patch({ popoverError: null });
    return true;
  };

  const restorePopover = (itemId: string, popover: PopoverSurface): void => {
    store.dispatch({
      type: "set_surface",
      onlyIfIdleOrThreadId: itemId,
      next: popover,
    });
    if (store.getState().surface === popover) {
      store.patch({ popoverError: SAVE_ERROR_TEXT });
    }
  };

  const submitNewNote = (
    anchor: Anchor,
    popover: PopoverSurface,
    draft: PopoverDraft,
  ): void => {
    const now = new Date().toISOString();
    const note: Note = {
      ...draft,
      id: nextOptimisticId("note"),
      anchor,
      draft: false,
      createdAt: now,
      updatedAt: now,
    };
    const settle = (saved?: Note): void =>
      store.dispatch({ type: "opt_resolve_note", tempId: note.id, saved });
    store.dispatch({ type: "opt_add_note", note });
    store.setSurface(IDLE_SURFACE);
    void transport
      .send({ type: "create_note", anchor, ...draft, draft: false })
      .then((res) => {
        const id = extractCreatedId(res);
        if (id) aliasItemKey(note.id, id);
        settle(id ? { ...note, id } : undefined);
      })
      .catch(() => {
        settle();
        restorePopover(note.id, { ...popover, draft });
      });
  };

  const prepareReplyEntry = (
    threadId: string,
    draft: PopoverDraft,
    opts: {
      readonly optionId?: string;
      readonly existingEntry?: PendingThreadReply;
      readonly trackInStore?: boolean;
      readonly clientRequestId: string;
    },
  ): PendingThreadReply | undefined => {
    if (opts.trackInStore === false) return undefined;
    if (opts.existingEntry) {
      store.dispatch({
        type: "set_thread_reply_status",
        id: opts.existingEntry.id,
        status: "sending",
      });
      return { ...opts.existingEntry, threadId, status: "sending" };
    }
    const entry = makePendingReply({
      targetId: artifactId,
      threadId,
      draft,
      optionId: opts.optionId,
      clientRequestId: opts.clientRequestId,
    });
    store.dispatch({ type: "enqueue_thread_reply", entry });
    return entry;
  };

  const sendReply = (
    rawThreadId: string,
    draft: PopoverDraft,
    opts: {
      readonly optionId?: string;
      readonly closeOnSend?: boolean;
      readonly existingEntry?: PendingThreadReply;
      readonly trackInStore?: boolean;
    } = {},
  ): Promise<boolean> => {
    const threadId = resolveAliasedId(rawThreadId);
    const clientRequestId =
      opts.existingEntry?.clientRequestId ??
      draft.clientRequestId ??
      nextClientRequestId();
    const retryDraft: PopoverDraft = { ...draft, clientRequestId };
    const entry = prepareReplyEntry(threadId, draft, {
      ...opts,
      clientRequestId,
    });
    if (isOptimisticId(threadId)) {
      return new Promise((resolve) => {
        const list = queuedOptimisticReplies.get(threadId) ?? [];
        list.push({
          entry,
          draft: retryDraft,
          optionId: opts.optionId,
          closeOnSend: opts.closeOnSend,
          resolve,
        });
        queuedOptimisticReplies.set(threadId, list);
      });
    }
    return transport
      .send({
        type: "add_thread_message",
        threadId,
        markdown: draft.text,
        ...(opts.optionId ? { selectedOptionId: opts.optionId } : {}),
        attachments: draft.attachments,
        clientRequestId,
      })
      .then((res) => {
        const id = extractCreatedId(res, "message");
        if (entry) {
          if (id) aliasItemKey(entry.id, id);
          store.dispatch({
            type: "set_thread_reply_status",
            id: entry.id,
            status: "done",
            saved: id ? toSavedReplyMessage(entry, id) : undefined,
          });
        }
        return true;
      })
      .catch(() => {
        if (entry) {
          store.dispatch({
            type: "set_thread_reply_status",
            id: entry.id,
            status: "failed",
          });
          if (opts.closeOnSend) runtime.reportError(SAVE_ERROR_TEXT);
        }
        return false;
      });
  };

  const drainQueuedReplies = (
    tempThreadId: string,
    realThreadId?: string,
  ): void => {
    const queued = queuedOptimisticReplies.get(tempThreadId);
    queuedOptimisticReplies.delete(tempThreadId);
    if (!realThreadId) {
      store.dispatch({ type: "drop_thread_replies", threadId: tempThreadId });
      for (const item of queued ?? []) item.resolve(false);
      return;
    }
    for (const item of queued ?? []) {
      void sendReply(realThreadId, item.draft, {
        optionId: item.optionId,
        closeOnSend: item.closeOnSend,
        existingEntry: item.entry
          ? { ...item.entry, threadId: realThreadId }
          : undefined,
        trackInStore: Boolean(item.entry),
      }).then(item.resolve);
    }
  };

  const submitNewAsk = (input: {
    readonly anchor: Anchor;
    readonly popover: PopoverSurface;
    readonly draft: PopoverDraft;
    readonly target: PopoverTarget;
    readonly onCreated?: () => void;
  }): void => {
    const { anchor, popover, draft } = input;
    const clientRequestId = draft.clientRequestId ?? nextClientRequestId();
    const retryDraft: PopoverDraft = { ...draft, clientRequestId };
    const mountKey = popover.mountKey ?? popoverTargetIdentity(input.target);
    const msg = makeReviewerMessage(draft);
    const thread: Thread = {
      id: nextOptimisticId("thread"),
      anchor,
      messages: [msg],
      includeInReview: true,
      resolved: false,
      unread: false,
      createdAt: msg.createdAt,
      updatedAt: msg.createdAt,
    };
    const askDraftKey =
      draftKeyForSelection({
        kind: "new",
        mode: "ask",
        anchor,
        rect: { left: 0, top: 0, width: 0, height: 0 },
      }) ?? "new-ask";
    const settle = (saved?: Thread): void =>
      store.dispatch({ type: "opt_resolve_thread", tempId: thread.id, saved });
    const closeOnSend = readCloseThreadOnSend();
    store.dispatch({ type: "clear_popover_draft", key: askDraftKey });
    store.dispatch({ type: "opt_add_thread", thread });
    store.setSurface(
      closeOnSend
        ? IDLE_SURFACE
        : {
            kind: "popover",
            selection: { kind: "thread", threadId: thread.id },
            draft: EMPTY_DRAFT,
            mountKey,
          },
    );
    void transport
      .send({
        type: "create_thread",
        anchor,
        markdown: draft.text,
        attachments: draft.attachments,
        includeInReview: true,
        clientRequestId,
      })
      .then((res) => {
        const id = extractCreatedId(res, "thread");
        const firstMsgId = extractFirstThreadMessageId(res);
        if (id) aliasItemKey(thread.id, id);
        if (firstMsgId) aliasItemKey(msg.id, firstMsgId);
        const savedMsgs = firstMsgId
          ? [{ ...msg, id: firstMsgId }]
          : thread.messages;
        settle(id ? { ...thread, id, messages: savedMsgs } : undefined);
        if (id) {
          store.dispatch({
            type: "remap_thread_id",
            fromId: thread.id,
            toId: id,
          });
          workbenchStore?.dispatch({
            type: "remap_thread_id",
            targetId: artifactId,
            fromId: thread.id,
            toId: id,
          });
          runtime.flushOptimisticThread(thread.id, id);
          drainQueuedReplies(thread.id, id);
        } else {
          runtime.flushOptimisticThread(thread.id);
          drainQueuedReplies(thread.id);
        }
        input.onCreated?.();
      })
      .catch(() => {
        runtime.flushOptimisticThread(thread.id);
        drainQueuedReplies(thread.id);
        settle();
        store.dispatch({
          type: "set_popover_draft",
          key: askDraftKey,
          draft: retryDraft,
        });
        if (closeOnSend) {
          runtime.reportError(SAVE_ERROR_TEXT);
        } else {
          restorePopover(thread.id, {
            ...popover,
            draft: retryDraft,
            mountKey,
          });
        }
      });
  };

  const submitPopover = (args: {
    readonly target: PopoverTarget;
    readonly popover: PopoverSurface;
    readonly readOnlyNotes: boolean;
  }): void => {
    const { target, popover, readOnlyNotes } = args;
    const draft = readTrimmedDraft(popover.draft);
    if (!draft || !acquireSubmit()) return;
    if (target.kind === "new") {
      if (target.mode === "note" && !readOnlyNotes) {
        submitNewNote(target.anchor, popover, draft);
      } else {
        submitNewAsk({ anchor: target.anchor, popover, draft, target });
      }
      return;
    }
    if (target.kind === "note") {
      if (!readOnlyNotes) {
        patchAndPersistNote(
          target.note,
          { ...draft, draft: false },
          {
            transport,
            store,
            onError: () =>
              restorePopover(target.note.id, { ...popover, draft }),
          },
        );
        store.setSurface(IDLE_SURFACE);
      }
      return;
    }
    const closeOnSend = readCloseThreadOnSend();
    store.dispatch({ type: "popover_edit", edit: { kind: "clear_draft" } });
    if (closeOnSend) store.setSurface(IDLE_SURFACE);
    void sendReply(target.thread.id, draft, { closeOnSend });
  };

  return {
    isSubmitting: () => submitting,
    submitPopover,
    retryThreadReply: (replyId: string): void => {
      const failed = store
        .getState()
        .pendingReplies.find(
          (entry) => entry.id === replyId && entry.status === "failed",
        );
      if (!failed) return;
      void sendReply(
        failed.threadId,
        {
          text: failed.text,
          attachments: [...(failed.attachments ?? [])],
          clientRequestId: failed.clientRequestId,
        },
        { optionId: failed.selectedOptionId, existingEntry: failed },
      );
    },
    replyFromWorkbench: (args: {
      readonly threadId: string;
      readonly markdown: string;
      readonly attachments: Attachment[];
      readonly selectedOptionId?: string;
      readonly clientRequestId?: string;
    }): Promise<boolean> =>
      sendReply(
        args.threadId,
        {
          text: args.markdown,
          attachments: args.attachments,
          clientRequestId: args.clientRequestId,
        },
        { optionId: args.selectedOptionId, trackInStore: false },
      ),
    convertNoteToAsk: (args: {
      readonly note: Note;
      readonly popover: PopoverSurface;
      readonly readOnlyNotes: boolean;
    }): void => {
      const { note, popover } = args;
      if (note.submittedIn || args.readOnlyNotes) return;
      const draft = readTrimmedDraft(popover.draft);
      if (!draft || !acquireSubmit()) return;
      submitNewAsk({
        anchor: note.anchor,
        popover,
        draft,
        target: { kind: "note", note, number: 1 },
        onCreated: () => {
          const noteId = resolveAliasedId(note.id);
          if (!isOptimisticId(noteId)) runtime.deleteNote(noteId, true);
        },
      });
    },
    submitThreadOption: (thread: Thread, option: ThreadOption): void => {
      if (isOptimisticId(thread.id) || !acquireSubmit()) return;
      void sendReply(
        thread.id,
        { text: option.label, attachments: [] },
        { optionId: option.id },
      );
    },
    persistStageAttachment: (
      origin: StageOrigin,
      attachment: Attachment,
    ): void => {
      if (
        origin.kind !== "popover" ||
        origin.popover.selection.kind !== "note"
      ) {
        return;
      }
      const { selection, draft } = origin.popover;
      const noteId = resolveAliasedId(selection.noteId);
      const note = store
        .getState()
        .feedback.notes.find((item) => item.id === noteId);
      if (!note || note.submittedIn) return;
      patchAndPersistNote(
        note,
        {
          text: draft.text.trim() || note.text,
          attachments: upsertAttachment(
            draft.attachments,
            attachment,
            origin.replaceAttachmentId,
          ),
          draft: note.draft,
        },
        {
          transport,
          store,
          onError: () => store.patch({ popoverError: SAVE_ERROR_TEXT }),
        },
      );
    },
  };
}
