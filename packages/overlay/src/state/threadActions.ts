/**
 * Single-owner Thread & Feedback Action Pipeline:
 *  - Binary & legacy asset upload (`createFileUploader`)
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
import {
  readFiniteOr,
  readFirstString,
  readOptionalFiniteNumber,
  toRecord,
} from "../lib/decode.ts";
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
import { isAttachment, type OverlayTransport } from "../transport.ts";
import { readCloseThreadOnSend } from "./overlayPrefs.ts";
import { OPTIMISTIC_ID_PREFIX, SAVE_ERROR_TEXT } from "./runStatus.ts";
import {
  aliasItemKey,
  nextOptimisticId,
  resolveAliasedId,
} from "./threadStore.ts";

let clientRequestSeq = 0;

export function nextClientRequestId(): string {
  clientRequestSeq += 1;
  return `req-${Date.now().toString(36)}-${clientRequestSeq}`;
}

// ── File upload ──

function parseBinaryUploadResponse(raw: unknown): Attachment | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const att = toRecord(rec.attachment) ?? rec;
  const id = readFirstString(att, ["id"]);
  const fileName = readFirstString(att, ["name", "fileName"]);
  if (!id || !fileName) return null;
  const mimeType = readFirstString(
    att,
    ["mimeType"],
    "application/octet-stream",
  );
  return {
    id,
    kind:
      att.kind === "image" || mimeType.startsWith("image/") ? "image" : "file",
    mimeType,
    fileName,
    filePath:
      readFirstString(rec, ["url"]) ||
      readFirstString(att, ["path", "filePath"]),
    bytes: readOptionalFiniteNumber(att.bytes),
    width: readFiniteOr(att.width, 0),
    height: readFiniteOr(att.height, 0),
  };
}

function sendBinaryXhr(options: {
  url: string;
  file: File;
  onProgress?: (pct: number) => void;
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", options.url, true);
    xhr.setRequestHeader(
      "Content-Type",
      options.file.type || "application/octet-stream",
    );
    xhr.setRequestHeader("X-Filename", encodeURIComponent(options.file.name));
    xhr.upload.addEventListener("progress", (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        options.onProgress?.(
          Math.min(100, Math.round((ev.loaded / ev.total) * 100)),
        );
      }
    });
    xhr.addEventListener("load", () => {
      options.onProgress?.(100);
      resolve({ status: xhr.status, body: xhr.responseText });
    });
    xhr.addEventListener("error", () => reject(new Error("Upload failed")));
    xhr.addEventListener("abort", () => reject(new Error("Upload aborted")));
    xhr.send(options.file);
  });
}

type LegacyImageMime = "image/png" | "image/jpeg" | "image/webp";

const isLegacyImageMime = (mime: string): mime is LegacyImageMime =>
  mime === "image/png" || mime === "image/jpeg" || mime === "image/webp";

function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      resolve(result.slice(result.indexOf(",") + 1));
    });
    reader.addEventListener("error", () =>
      reject(new Error("Failed to read file")),
    );
    reader.readAsDataURL(file);
  });
}

/** Uploads to this overlay's artifact, or to `targetId` for an Inbox reply. */
export type FileUploader = (
  file: File,
  options?: {
    readonly targetId?: string;
    readonly onProgress?: (pct: number) => void;
  },
) => Promise<Attachment | null>;

export function createFileUploader(deps: {
  readonly hubBase: string;
  readonly artifactId: string;
  readonly transport: OverlayTransport;
}): FileUploader {
  const { hubBase, artifactId, transport } = deps;
  return async (file, { targetId = artifactId, onProgress } = {}) => {
    const result = await sendBinaryXhr({
      url: `${hubBase}/__pair/api/artifacts/${encodeURIComponent(targetId)}/assets`,
      file,
      onProgress,
    });
    const mimeType = file.type;
    if (
      result.status === 404 &&
      targetId === artifactId &&
      isLegacyImageMime(mimeType)
    ) {
      const res = await transport.send({
        type: "upload_asset",
        kind: "image",
        mimeType,
        dataBase64: await readFileBase64(file),
        width: 0,
        height: 0,
      });
      return isAttachment(res) ? res : null;
    }
    if (result.status < 200 || result.status >= 300) {
      throw new Error(`Upload failed (${result.status})`);
    }
    return parseBinaryUploadResponse(JSON.parse(result.body));
  };
}

// ── Note & Thread Submit Pipeline ──

interface SubmitDeps {
  readonly store: OverlayStore;
  readonly runtime: OverlaySyncRuntime;
  readonly transport: OverlayTransport;
}

type NoteFields = PopoverDraft & { draft: boolean };

const isOptimisticId = (id: string): boolean =>
  id.startsWith(OPTIMISTIC_ID_PREFIX);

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

export function createFeedbackSubmit({
  store,
  runtime,
  transport,
}: SubmitDeps) {
  let submitting = false;
  const queuedOptimisticReplies = new Map<
    string,
    Array<{
      readonly msg: ThreadMessage;
      readonly draft: PopoverDraft;
      readonly optionId?: string;
      readonly onFail?: (retryDraft: PopoverDraft) => void;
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

  const restorePopover = (targetId: string, popover: PopoverSurface): void => {
    store.dispatch({
      type: "set_surface",
      onlyIfIdleOrThreadId: targetId,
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

  const sendReply = (
    threadId: string,
    draft: PopoverDraft,
    opts: {
      readonly optionId?: string;
      readonly onFail?: (retryDraft: PopoverDraft) => void;
      readonly existingMsg?: ThreadMessage;
    } = {},
  ): void => {
    const clientRequestId = draft.clientRequestId ?? nextClientRequestId();
    const retryDraft: PopoverDraft = { ...draft, clientRequestId };
    const msg = opts.existingMsg ?? makeReviewerMessage(draft, opts.optionId);
    const settle = (saved?: ThreadMessage): void =>
      store.dispatch({
        type: "opt_resolve_thread_message",
        threadId,
        tempId: msg.id,
        saved,
      });
    store.dispatch({ type: "opt_add_thread_message", threadId, msg });
    if (isOptimisticId(threadId)) {
      const list = queuedOptimisticReplies.get(threadId) ?? [];
      list.push({
        msg,
        draft: retryDraft,
        optionId: opts.optionId,
        onFail: opts.onFail,
      });
      queuedOptimisticReplies.set(threadId, list);
      return;
    }
    void transport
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
        if (id) aliasItemKey(msg.id, id);
        settle(id ? { ...msg, id } : undefined);
      })
      .catch(() => {
        settle();
        const active = store.getState().surface;
        if (
          active.kind === "popover" &&
          active.selection.kind === "thread" &&
          active.selection.threadId === threadId
        ) {
          store.patch({ popoverError: SAVE_ERROR_TEXT });
        }
        opts.onFail?.(retryDraft);
      });
  };

  const drainQueuedReplies = (
    tempThreadId: string,
    realThreadId?: string,
  ): void => {
    const queued = queuedOptimisticReplies.get(tempThreadId);
    queuedOptimisticReplies.delete(tempThreadId);
    for (const entry of queued ?? []) {
      store.dispatch({
        type: "opt_resolve_thread_message",
        threadId: tempThreadId,
        tempId: entry.msg.id,
      });
      if (realThreadId) {
        sendReply(realThreadId, entry.draft, {
          optionId: entry.optionId,
          onFail: entry.onFail,
          existingMsg: entry.msg,
        });
      }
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
        if (id) aliasItemKey(thread.id, id);
        settle(id ? { ...thread, id } : undefined);
        if (id) {
          store.dispatch({
            type: "remap_thread_id",
            fromId: thread.id,
            toId: id,
          });
          drainQueuedReplies(thread.id, id);
        }
        input.onCreated?.();
      })
      .catch(() => {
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
    sendReply(target.thread.id, draft, {
      onFail: (retryDraft) => {
        if (closeOnSend) {
          store.dispatch({
            type: "set_popover_draft",
            key: target.thread.id,
            draft: retryDraft,
          });
          runtime.reportError(SAVE_ERROR_TEXT);
          return;
        }
        store.dispatch({
          type: "popover_edit",
          edit: { kind: "restore_draft", draft: retryDraft },
        });
      },
    });
  };

  return {
    isSubmitting: () => submitting,
    submitPopover,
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
      sendReply(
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
