import { useState } from "react";
import type {
  Attachment,
  FeedbackState,
  LiveRun,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  launchEditStage,
  launchPopoverDrawingStage,
} from "../drawing/stageSession.ts";
import { useOverlayContext } from "../OverlayContext.tsx";
import { useLiveClock } from "../state/liveClock.ts";
import { useOverlayPrefsLive } from "../state/overlayPrefs.ts";
import {
  activeThreadError,
  activeThreadStatus,
  findThreadRun,
  needsThreadOfflineNotice,
  resolveLocalThreadStalledSinceMs,
} from "../state/runStatus.ts";
import { reconcileDeliveredReplyAliases } from "../state/threadStore.ts";
import {
  hasWideHtmlContent,
  popoverMeta,
  type PopoverTarget,
} from "../store/anchorReveal.ts";
import {
  EMPTY_DRAFT,
  IDLE_SURFACE,
  type OverlayStore,
  type PopoverEdit,
  type PopoverSurface,
} from "../store/overlayStore.ts";
import type { RemoteEnrichedThread } from "../workbench/workbenchModel.ts";

function messageNeedsWideWidth(msg: Thread["messages"][number]): boolean {
  return Boolean(msg.tsx?.trim()) || hasWideHtmlContent(msg.html, msg.markdown);
}

const threadNeedsWideWidth = (thread: Thread | null): boolean =>
  Boolean(thread?.messages.some((msg) => messageNeedsWideWidth(msg)));

function needsOfflineAskNotice(
  target: PopoverTarget,
  liveness: string | undefined,
): boolean {
  if (liveness !== "offline" && liveness !== "archived") return false;
  if (target.kind === "new") return target.mode === "ask";
  return target.kind === "thread"
    ? needsThreadOfflineNotice(target.thread, liveness)
    : false;
}

function resolveFallbackSteps(opts: {
  readonly thread: Thread | null;
  readonly artifactId: string;
  readonly runs: FeedbackState["runs"];
  readonly remoteThreads: readonly RemoteEnrichedThread[];
}): LiveRun["steps"] | undefined {
  const { thread } = opts;
  if (!thread) return undefined;
  const activeRun = findThreadRun(opts.runs, thread.id);
  if (activeRun?.state === "running" && activeRun.steps.length > 0) {
    return activeRun.steps;
  }
  return opts.remoteThreads.find(
    (r) => r.id === thread.id && r.targetId === opts.artifactId,
  )?.activeRunSteps;
}

function usePopoverUpload(
  uploadFile: (file: File) => Promise<Attachment | null>,
  onUploaded: (attachment: Attachment) => void,
) {
  const [uploadState, setUploadState] = useState<{
    readonly count: number;
    readonly error: string | null;
  }>({ count: 0, error: null });

  const uploadFiles = (files: readonly File[]): void => {
    if (files.length === 0) return;
    setUploadState((prev) => ({
      count: prev.count + files.length,
      error: null,
    }));
    for (const file of files) {
      void uploadFile(file)
        .catch(() => null)
        .then((attachment) => {
          if (attachment) onUploaded(attachment);
          setUploadState((prev) => ({
            count: Math.max(0, prev.count - 1),
            error: attachment ? prev.error : `Could not upload ${file.name}.`,
          }));
        });
    }
  };

  return {
    uploadingCount: uploadState.count,
    uploadError: uploadState.error,
    clearUploadError: (): void => {
      if (uploadState.error) setUploadState((s) => ({ ...s, error: null }));
    },
    uploadFiles,
  };
}

function isSamePopoverTarget(
  selection: PopoverSurface["selection"],
  target: PopoverTarget,
): boolean {
  if (target.kind === "new") return selection.kind === "new";
  if (target.kind === "note") {
    return selection.kind === "note" && selection.noteId === target.note.id;
  }
  return selection.kind === "thread" && selection.threadId === target.thread.id;
}

function attachPopoverUpload(
  store: OverlayStore,
  target: PopoverTarget,
  attachment: Attachment,
): void {
  const { surface, popoverDrafts } = store.getState();
  if (
    surface.kind === "popover" &&
    isSamePopoverTarget(surface.selection, target)
  ) {
    store.dispatch({
      type: "popover_edit",
      edit: { kind: "add_attachment", attachment },
    });
    return;
  }
  if (target.kind !== "thread") return;
  const existing = popoverDrafts.get(target.thread.id) ?? EMPTY_DRAFT;
  store.dispatch({
    type: "set_popover_draft",
    key: target.thread.id,
    draft: {
      text: existing.text,
      attachments: [...existing.attachments, attachment],
    },
  });
}

export function usePopoverModel(
  popover: PopoverSurface,
  target: PopoverTarget,
) {
  const ctx = useOverlayContext();
  const { actions, commands, config, notifications, runtime, state, store } =
    ctx;
  const { readOnlyNotes } = ctx.route;
  const { staleRunMinutes } = useOverlayPrefsLive();
  const clock = useLiveClock();
  const upload = usePopoverUpload(actions.uploadFile, (attachment) =>
    attachPopoverUpload(store, target, attachment),
  );
  const thread = target.kind === "thread" ? target.thread : null;
  const note = target.kind === "note" ? target.note : null;
  const isEditableNote = note !== null && !note.submittedIn && !readOnlyNotes;
  const runOpts = { artifactId: config.artifactId, runs: state.feedback.runs };
  const fallbackSteps = resolveFallbackSteps({
    thread,
    artifactId: config.artifactId,
    runs: state.feedback.runs,
    remoteThreads: notifications.remoteThreads,
  });
  const unsentReplies = thread
    ? reconcileDeliveredReplyAliases({
        targetId: config.artifactId,
        threadId: thread.id,
        messages: thread.messages,
        pending: state.pendingReplies.filter((r) => r.threadId === thread.id),
      })
    : [];
  const runError = activeThreadError(target, state.feedback.status, runOpts);
  const stalledSinceMs = thread
    ? resolveLocalThreadStalledSinceMs({
        thread,
        runs: state.feedback.runs,
        fallbackSteps,
        hasUnsent: unsentReplies.length > 0,
        runError,
        staleRunMinutes,
        clock,
      })
    : undefined;

  return {
    popover,
    target,
    thread,
    note,
    meta: popoverMeta(target),
    draft: popover.draft,
    wide: threadNeedsWideWidth(thread),
    readOnlyNotes,
    isEditableNote,
    submittedNote: isEditableNote ? null : note,
    submissions: state.feedback.submissions,
    artifactId: config.artifactId,
    apiBase: config.apiBase,
    theme: state.theme,
    currentRoute: ctx.currentRoute,
    errorMessage: state.popoverError,
    uploadingCount: upload.uploadingCount,
    uploadError: upload.uploadError,
    offlineAskNotice: needsOfflineAskNotice(target, state.liveness),
    submitting: commands.isSubmitting(),
    statusText: activeThreadStatus(target, state.feedback.status, runOpts),
    runs: state.feedback.runs,
    fallbackSteps,
    runError,
    stalledSinceMs,
    unsentReplies,
    edit: (edit: PopoverEdit): void => {
      if (state.popoverError) store.patch({ popoverError: null });
      upload.clearUploadError();
      store.dispatch({ type: "popover_edit", edit });
    },
    submit: (): void => {
      if (upload.uploadingCount === 0) {
        commands.submitPopover({ target, popover, readOnlyNotes });
      }
    },
    askNow: (): void => {
      if (note && upload.uploadingCount === 0) {
        commands.convertNoteToAsk({ note, popover, readOnlyNotes });
      }
    },
    close: (): void => {
      store.patch({ popoverError: null });
      if (commands.isSubmitting()) store.setSurface(IDLE_SURFACE);
      else commands.closePopover(popover, readOnlyNotes);
    },
    deleteNote: (): void => {
      store.patch({ popoverError: null });
      if (note) runtime.deleteNote(note.id);
      store.setSurface(IDLE_SURFACE);
    },
    uploadFiles: upload.uploadFiles,
    previewAttachment: (attachment: Attachment, editable: boolean) =>
      actions.openLightbox(attachment, { kind: "popover", popover, editable }),
    editDrawing: (attachment: Attachment) =>
      launchEditStage(
        attachment,
        { kind: "popover", popover },
        actions.stageEnv(),
      ),
    openDraw: () => launchPopoverDrawingStage(popover, actions.stageEnv()),
  };
}

export type PopoverModel = ReturnType<typeof usePopoverModel>;
