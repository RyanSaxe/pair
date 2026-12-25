/**
 * What one open Note / Ask / Thread popover shows and does, resolved once from
 * the overlay context so its header, body, and composer share one answer.
 */
import type {
  Attachment,
  Note,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  launchEditStage,
  launchPopoverDrawingStage,
} from "../drawing/stageSession.ts";
import { useOverlayContext } from "../OverlayContext.tsx";
import { popoverMeta } from "../popoverLayout.ts";
import {
  IDLE_SURFACE,
  OPTIMISTIC_ID_PREFIX,
  type PopoverEdit,
  type PopoverSurface,
} from "../store/overlayStore.ts";
import {
  activeThreadStatus,
  hasWideHtmlContent,
  isWakeDeliveryFailed,
  type PopoverTarget,
} from "../store/reviewHelpers.ts";

export type PopoverModel = ReturnType<typeof usePopoverModel>;

const threadNeedsWideWidth = (thread: Thread | null): boolean =>
  Boolean(
    thread?.messages.some(
      (msg) =>
        Boolean(msg.tsx?.trim()) || hasWideHtmlContent(msg.html, msg.markdown),
    ),
  );

function needsOfflineAskNotice(
  target: PopoverTarget,
  liveness: string | undefined,
): boolean {
  if (liveness !== "offline" && liveness !== "archived") return false;
  if (target.kind === "new") return target.mode === "ask";
  if (target.kind === "note") return false;
  const last = target.thread.messages.at(-1);
  if (isWakeDeliveryFailed(last)) return false;
  return last?.author === "reviewer" || !target.thread.resolved;
}

export function usePopoverModel(
  popover: PopoverSurface,
  target: PopoverTarget,
) {
  const ctx = useOverlayContext();
  const { actions, commands, config, runtime, state, store } = ctx;
  const { readOnlyNotes } = ctx.route;
  const thread: Thread | null = target.kind === "thread" ? target.thread : null;
  const note: Note | null = target.kind === "note" ? target.note : null;
  const isEditableNote = note !== null && !note.submittedIn && !readOnlyNotes;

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
    offlineAskNotice: needsOfflineAskNotice(target, config.liveness),
    submitting:
      commands.isSubmitting() ||
      Boolean(thread?.id.startsWith(OPTIMISTIC_ID_PREFIX)),
    statusText: activeThreadStatus(target, state.feedback.status, {
      artifactId: config.artifactId,
      runs: state.feedback.runs,
    }),
    edit: (edit: PopoverEdit): void => {
      if (state.popoverError) store.patch({ popoverError: null });
      store.dispatch({ type: "popover_edit", edit });
    },
    submit: (): void =>
      commands.submitPopover({ target, popover, readOnlyNotes }),
    askNow: (): void => {
      if (note) commands.convertNoteToAsk({ note, popover, readOnlyNotes });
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
    uploadImage: (file: File): void => {
      void actions
        .uploadFile(file)
        .then((attachment) => {
          if (!attachment) return;
          store.dispatch({
            type: "popover_edit",
            edit: { kind: "add_attachment", attachment },
          });
        })
        .catch(() =>
          runtime.reportError("Could not upload file. Check connection."),
        );
    },
    previewAttachment: (attachment: Attachment, editable: boolean): void =>
      actions.openLightbox(attachment, { kind: "popover", popover, editable }),
    editDrawing: (attachment: Attachment): void =>
      launchEditStage(
        attachment,
        { kind: "popover", popover },
        actions.stageEnv(),
      ),
    openDraw: (): void =>
      launchPopoverDrawingStage(popover, actions.stageEnv()),
  };
}
