/**
 * Active overlay surface renderer: dispatches Popover, Floating CommandSheet,
 * compact anchored SendPopover, lazy DrawingStage, and lazy Lightbox from the
 * OverlaySurface state machine.
 */
import type { CSSProperties, Dispatch, ReactElement, RefObject } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type {
  Attachment,
  DockActionConfig,
  Note,
  OverlayOutlineConfig,
  SendIntentOption,
  SettingsSectionConfig,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import * as actions from "../actions.ts";
import type { StageEnv } from "../drawing/stageSession.ts";
import { ELEMENT_HIGHLIGHT_OUTSET } from "../hooks/commentTargeting.ts";
import type {
  BoxRect,
  ShieldPointerHandlers,
} from "../hooks/useCommentMode.ts";
import type { DockPlace, SafeInsets } from "../hooks/useDockPosition.ts";
import type { NotificationsController } from "../hooks/useNotifications.ts";
import type { OverlaySyncState } from "../hooks/useOverlayState.ts";
import {
  convertNoteToAskThread,
  SAVE_ERROR_TEXT,
  submitPopoverSurface,
  submitPopoverThreadOption,
  type SubmitUiState,
} from "../popoverSubmit.ts";
import { OPTIMISTIC_ID_PREFIX } from "../state/optimistic.ts";
import {
  IDLE_SURFACE,
  type HostModalSurface,
  type LightboxReturn,
  type OverlaySurface,
  type PopoverSurface,
  type SheetInitialTab,
  type StageMode,
  type StageSurface,
  type SurfaceAction,
} from "../state/surface.ts";
import { resolveTargetApiBase, uploadBinaryFile } from "../transport.ts";
import { CommandSheet } from "./CommandSheet.tsx";
import { CommentsDrawer } from "./CommentsDrawer.tsx";
import { CompareModal } from "./CompareModal.tsx";
import { DrawingStage } from "./DrawingStage.tsx";
import { HostModal } from "./HostModal.tsx";
import { Lightbox } from "./Lightbox.tsx";
import { OutlinePopover } from "./OutlinePopover.tsx";
import { Popover } from "./Popover.tsx";
import { SendPopover } from "./SendPopover.tsx";
import { SettingsModal } from "./SettingsModal.tsx";

export type StageOpsModule = typeof import("../drawing/stageSession.ts");

const LazyDrawingStage = DrawingStage;
const LazyLightbox = Lightbox;

export interface DockLayoutInfo {
  place: DockPlace;
  folded: boolean;
  safe?: SafeInsets;
}

export interface SendSurfaceState {
  sendIntents?: readonly SendIntentOption[];
  sendDisabledReason?: string;
  liveness?: "live" | "offline" | "archived";
  handoffText?: string;
  attachments: readonly Attachment[];
  uploadState: { fileName: string; progress: number } | null;
  uploadError: string | null;
  onUploadFiles: (files: readonly File[]) => void;
  onUpsertAttachment: (attachment: Attachment, replaceId?: string) => void;
  onRemoveAttachment: (id: string) => void;
  onClearAttachments: () => void;
  onClearUploadError: () => void;
}

export interface SendUploadsBridge {
  readonly attachments: readonly Attachment[];
  readonly uploadState: { fileName: string; progress: number } | null;
  readonly uploadError: string | null;
  readonly uploadFiles: (files: readonly File[]) => void;
  readonly upsertAttachment: (
    attachment: Attachment,
    replaceId?: string,
  ) => void;
  readonly removeAttachment: (id: string) => void;
  readonly clearAttachments: () => void;
  readonly clearUploadError: () => void;
}

export function buildSendSurfaceState(opts: {
  readonly sendIntents?: readonly SendIntentOption[];
  readonly sendDisabledReason?: string;
  readonly liveness?: "live" | "offline" | "archived";
  readonly handoffText?: string;
  readonly uploads: SendUploadsBridge;
}): SendSurfaceState {
  const { uploads } = opts;
  return {
    sendIntents: opts.sendIntents,
    sendDisabledReason: opts.sendDisabledReason,
    liveness: opts.liveness,
    handoffText: opts.handoffText,
    attachments: uploads.attachments,
    uploadState: uploads.uploadState,
    uploadError: uploads.uploadError,
    onUploadFiles: uploads.uploadFiles,
    onUpsertAttachment: uploads.upsertAttachment,
    onRemoveAttachment: uploads.removeAttachment,
    onClearAttachments: uploads.clearAttachments,
    onClearUploadError: uploads.clearUploadError,
  };
}

export interface SurfaceRenderContext {
  artifactTitle: string;
  hubBase: string;
  hostElement: HTMLElement;
  namespace?: string;
  scopeLabel?: string;
  revisionLabel?: string;
  revisionHrefTemplate?: string;
  hideRevisionFooter?: boolean;
  readOnlyNotes?: boolean;
  routeComments?: {
    readonly notes: readonly Note[];
    readonly threads: readonly Thread[];
  };
  isProxy?: boolean;
  outline?: OverlayOutlineConfig;
  outlineSeenRevisions?: Readonly<Record<string, number>>;
  onOpenCompare?: () => void;
  onExportHtml?: (href: string) => void;
  env: StageEnv;
  sync: OverlaySyncState;
  ui: SubmitUiState;
  dockLayout: DockLayoutInfo;
  currentRoute: string;
  notifications: NotificationsController;
  sendState: SendSurfaceState;
  sendSubmitRef: RefObject<(() => void) | null>;
  sheetEscapeRef: RefObject<(() => boolean) | null>;
  settingsSections: readonly SettingsSectionConfig[];
  dockActions?: readonly DockActionConfig[];
  hostOwnsNavigation?: boolean;
  hasFrameSeam?: boolean;
  onSettingChange: (
    section: SettingsSectionConfig,
    fieldId: string,
    value: unknown,
  ) => void;
  onJumpNotification: (item: NotificationItem) => void;
  onRunStageOps: (fn: (ops: StageOpsModule) => void) => void;
  onClosePopover: (popover: PopoverSurface) => void;
  onOpenFeedbackItem: (kind: "note" | "thread", id: string) => void;
  onJumpPageComment: (
    kind: "note" | "thread",
    id: string,
    highlightQuery?: string,
  ) => void;
  activeMarkId: string | null;
  onActiveThreadChange?: (threadId: string | null) => void;
}

function openLightboxSurface(
  attachment: Attachment,
  returnTo: LightboxReturn,
  dispatch: Dispatch<SurfaceAction>,
): void {
  dispatch({
    type: "set_surface",
    next: { kind: "lightbox", attachment, returnTo },
  });
}

function deriveStageTitle(surface: StageSurface): string | undefined {
  if (surface.origin.kind === "region") {
    const label =
      surface.origin.anchor.kind === "region" ||
      surface.origin.anchor.kind === "element"
        ? surface.origin.anchor.label
        : undefined;
    if (!label) return undefined;
    return label.replace(/^(?:Region|Diagram)\s*·\s*/i, "").trim() || undefined;
  }
  return surface.origin.replaceAttachmentId ? "Edit drawing" : "Sketch";
}

function stablePopoverKey(
  popover: PopoverSurface,
  target: actions.PopoverTarget,
): string {
  return popover.mountKey ?? actions.popoverTargetIdentity(target);
}

function uploadFileForContext(
  file: File,
  ctx: SurfaceRenderContext,
): Promise<Attachment | null> {
  return uploadBinaryFile({
    file,
    hubBase: ctx.hubBase,
    artifactId: ctx.env.artifactId,
    transport: ctx.env.transport,
  }).catch(() => {
    ctx.sync.reportError("Could not upload file. Check connection.");
    return null;
  });
}

function uploadAndAttachFile(file: File, ctx: SurfaceRenderContext): void {
  void uploadFileForContext(file, ctx).then((attachment) => {
    if (attachment) {
      ctx.env.dispatch({
        type: "popover_edit",
        edit: { kind: "add_attachment", attachment },
      });
    }
  });
}

function isLiveSession(liveness: SendSurfaceState["liveness"]): boolean {
  return liveness !== "offline" && liveness !== "archived";
}

function buildPopoverAskNowHandler(
  target: actions.PopoverTarget,
  popover: PopoverSurface,
  ctx: SurfaceRenderContext,
): (() => void) | undefined {
  if (target.kind !== "note" || target.note.submittedIn || ctx.readOnlyNotes) {
    return undefined;
  }
  const { env, sync, ui } = ctx;
  return (): void =>
    convertNoteToAskThread(target.note, popover, {
      env,
      sync,
      ui,
      onAliasThreadKey: (fromId, toId) => actions.aliasItemKey(fromId, toId),
    });
}

function renderPopover(
  popover: PopoverSurface,
  ctx: SurfaceRenderContext,
): ReactElement | null {
  const { env, sync, ui, dockLayout, currentRoute } = ctx;
  const target = actions.resolvePopoverTarget(
    popover.selection,
    sync.feedback.notes,
    sync.feedback.threads,
  );
  if (!target) return null;
  const thread = target.kind === "thread" ? target.thread : null;
  const instanceKey = stablePopoverKey(popover, target);
  const onAskNow = buildPopoverAskNowHandler(target, popover, ctx);
  return (
    <Popover
      key={instanceKey}
      instanceKey={instanceKey}
      target={target}
      draft={popover.draft}
      submissions={sync.feedback.submissions}
      artifactId={env.artifactId}
      currentRoute={currentRoute}
      dockPlace={dockLayout.place}
      dockFolded={dockLayout.folded}
      dockSafe={dockLayout.safe}
      apiBase={env.apiBase}
      theme={env.theme}
      autoFocusComposer={popover.autoFocusComposer}
      highlightQuery={popover.highlightQuery}
      statusText={actions.activeThreadStatus(target, sync.feedback.status, {
        artifactId: env.artifactId,
        runs: sync.feedback.runs,
      })}
      errorMessage={ui.popoverError}
      readOnlyNotes={ctx.readOnlyNotes}
      isLive={isLiveSession(ctx.sendState.liveness)}
      submitting={
        ui.popoverSubmitting ||
        (thread !== null && thread.id.startsWith(OPTIMISTIC_ID_PREFIX))
      }
      onEdit={(edit) => {
        if (ui.popoverError) ui.setPopoverError(null);
        env.dispatch({ type: "popover_edit", edit });
      }}
      onSubmit={() =>
        submitPopoverSurface(target, popover, {
          env,
          sync,
          ui,
          onAliasNoteKey: (fromId, toId) => actions.aliasItemKey(fromId, toId),
          onAliasThreadKey: (fromId, toId) =>
            actions.aliasItemKey(fromId, toId),
        })
      }
      onAskNow={onAskNow}
      onClose={() => {
        ui.setPopoverError(null);
        if (ui.popoverSubmittingRef.current) {
          env.dispatch({
            type: "set_surface",
            next: IDLE_SURFACE,
          });
          return;
        }
        ctx.onClosePopover(popover);
      }}
      onDelete={() => {
        ui.setPopoverError(null);
        if (target.kind === "note") sync.deleteNote(target.note.id);
        env.dispatch({
          type: "set_surface",
          next: IDLE_SURFACE,
        });
      }}
      onPickOption={
        thread && !thread.resolved
          ? (option): void =>
              submitPopoverThreadOption(thread, option, { env, sync, ui })
          : undefined
      }
      onToggleResolve={
        thread
          ? (): void => sync.resolveThread(thread.id, !thread.resolved)
          : undefined
      }
      onReaction={
        thread
          ? (messageId, emoji) =>
              sync.toggleReaction(thread.id, messageId, emoji)
          : undefined
      }
      onToggleIncludeInReview={
        thread
          ? (): void =>
              sync.toggleThreadInclude(thread.id, !thread.includeInReview)
          : undefined
      }
      onUploadImage={(file) => uploadAndAttachFile(file, ctx)}
      onPreviewAttachment={(att, editable) =>
        openLightboxSurface(
          att,
          { kind: "popover", popover, editable },
          env.dispatch,
        )
      }
      onEditDrawing={(att) => {
        ctx.onRunStageOps((ops) => {
          ops.launchEditDrawingStage(att, popover, env);
        });
      }}
      onOpenDraw={() => {
        ctx.onRunStageOps((ops) => {
          ops.launchPopoverDrawingStage(popover, env);
        });
      }}
      onRetryWake={sync.retryWake}
    />
  );
}

function submitSheetThreadReply(
  reply: { threadId: string; markdown: string; attachments: Attachment[] },
  ctx: SurfaceRenderContext,
): void {
  const { env, sync } = ctx;
  void env.transport
    .send({
      type: "add_thread_message",
      threadId: reply.threadId,
      markdown: reply.markdown,
      attachments: reply.attachments,
    })
    .catch(() => {
      sync.reportError(SAVE_ERROR_TEXT);
    });
}

function renderSheet(
  surface: Extract<OverlaySurface, { kind: "sheet" }>,
  ctx: SurfaceRenderContext,
): ReactElement {
  const { env, sync, ui, notifications } = ctx;
  const initialTab: SheetInitialTab | undefined = surface.initialTab;
  return (
    <CommandSheet
      key={`${initialTab ?? "default"}:${surface.initialThreadId ?? ""}:${surface.initialNotificationId ?? ""}`}
      artifactId={env.artifactId}
      artifactTitle={ctx.artifactTitle}
      apiBase={env.apiBase}
      hubBase={ctx.hubBase}
      namespace={ctx.namespace}
      scopeLabel={ctx.scopeLabel}
      revisionLabel={ctx.revisionLabel}
      revisionHrefTemplate={ctx.revisionHrefTemplate}
      hideRevisionFooter={ctx.hideRevisionFooter}
      initialTab={initialTab}
      initialThreadId={surface.initialThreadId}
      initialNotificationId={surface.initialNotificationId}
      pendingReplyDraft={surface.pendingReplyDraft}
      hasPrevious={sync.hasPrevious}
      revision={sync.revision}
      feedback={sync.feedback}
      unreadThreadIds={sync.unreadThreadIds}
      notifications={notifications.notifications}
      remoteThreads={notifications.remoteThreads}
      onUpsertRemoteThread={notifications.upsertRemoteThread}
      onRefreshThreads={notifications.refresh}
      hubsRefreshSignal={sync.hubsSignal}
      currentRoute={ctx.currentRoute}
      escapeHandlerRef={ctx.sheetEscapeRef}
      onMarkNotificationRead={notifications.markRead}
      onJumpNotification={(item) => {
        env.dispatch({ type: "set_surface", next: IDLE_SURFACE });
        ctx.onJumpNotification(item);
      }}
      onClose={() => {
        ui.setSheetError(null);
        env.dispatch({ type: "set_surface", next: IDLE_SURFACE });
      }}
      onSelectNote={(id) => {
        ui.setSheetError(null);
        ctx.onOpenFeedbackItem("note", id);
      }}
      onSelectThread={(id) => {
        ui.setSheetError(null);
        ctx.onOpenFeedbackItem("thread", id);
      }}
      undoDelete={
        sync.undoDelete
          ? {
              noteNumber: sync.undoDelete.noteNumber,
              undo: () => {
                if (sync.undoDelete) {
                  sync.cancelPendingDelete(sync.undoDelete.noteId);
                }
              },
            }
          : undefined
      }
      onDeleteNote={ctx.readOnlyNotes ? undefined : sync.deleteNote}
      onResolveThread={sync.resolveThread}
      onReaction={sync.toggleReaction}
      onMarkThreadRead={sync.markThreadSeen}
      onActiveThreadChange={ctx.onActiveThreadChange}
      onReplyThread={(threadId, markdown, attachments) =>
        submitSheetThreadReply({ threadId, markdown, attachments }, ctx)
      }
      onUploadFile={(targetId, file) =>
        uploadBinaryFile({
          file,
          hubBase: ctx.hubBase,
          artifactId: targetId,
          transport: targetId === env.artifactId ? env.transport : undefined,
        }).catch(() => null)
      }
      onOpenDraw={(origin) => {
        ctx.onRunStageOps((ops) => {
          ops.launchSheetDrawingStage(origin, env.dispatch);
        });
      }}
      onEditDrawing={(att, origin) => {
        ctx.onRunStageOps((ops) => {
          ops.launchEditSheetDrawingStage(att, origin, env);
        });
      }}
      onPreviewAttachment={(req) =>
        openLightboxSurface(
          req.attachment,
          {
            kind: "sheet",
            initialTab: req.initialTab,
            initialThreadId: req.initialThreadId,
            targetId: req.targetId,
            pendingReplyDraft: req.pendingReplyDraft,
            editable: req.editable,
          },
          env.dispatch,
        )
      }
    />
  );
}

function renderSendPopover(ctx: SurfaceRenderContext): ReactElement {
  const { env, sync, ui, dockLayout, sendState } = ctx;
  return (
    <SendPopover
      apiBase={env.apiBase}
      dockPlace={dockLayout.place}
      dockFolded={dockLayout.folded}
      dockSafe={dockLayout.safe}
      feedback={sync.feedback}
      inputMeta={sync.inputMeta}
      summary={sync.summary}
      sending={sync.sending}
      errorMessage={ui.sheetError}
      uploadError={sendState.uploadError}
      undoDelete={sync.undoDelete}
      sendIntents={sendState.sendIntents}
      sendDisabledReason={sendState.sendDisabledReason}
      liveness={sendState.liveness}
      handoffText={sendState.handoffText}
      readOnlyNotes={ctx.readOnlyNotes}
      attachments={sendState.attachments}
      uploadState={sendState.uploadState}
      submitHandlerRef={ctx.sendSubmitRef}
      onChangeSummary={(val) => {
        if (ui.sheetError) ui.setSheetError(null);
        sync.setSummary(val);
      }}
      onUploadFiles={sendState.onUploadFiles}
      onOpenDraw={() => {
        ctx.onRunStageOps((ops) => {
          ops.launchSendDrawingStage(env.dispatch);
        });
      }}
      onEditDrawing={(att) => {
        ctx.onRunStageOps((ops) => {
          ops.launchEditSendDrawingStage(att, env);
        });
      }}
      onRemoveAttachment={sendState.onRemoveAttachment}
      onClearUploadError={sendState.onClearUploadError}
      onUndoDelete={sync.cancelPendingDelete}
      onClose={() => {
        ui.setSheetError(null);
        sendState.onClearUploadError();
        env.dispatch({ type: "set_surface", next: IDLE_SURFACE });
      }}
      onSelectNote={(id) => {
        ui.setSheetError(null);
        ctx.onOpenFeedbackItem("note", id);
      }}
      onSelectThread={(id) => {
        ui.setSheetError(null);
        ctx.onOpenFeedbackItem("thread", id);
      }}
      onDeleteNote={sync.deleteNote}
      onToggleThreadInclude={sync.toggleThreadInclude}
      onRetryWake={sync.retryWake}
      onSend={async (text, intent) => {
        ui.setSheetError(null);
        const sentFromPath = window.location.pathname;
        try {
          const outcome = await sync.sendReview(text, {
            intent,
            attachments: [...sendState.attachments],
          });
          if (outcome === "sent") {
            sendState.onClearAttachments();
            env.dispatch({
              type: "set_surface",
              next: IDLE_SURFACE,
              onlyIfKind: "send",
            });
            const hasOpenPopover = Boolean(
              ctx.hostElement.shadowRoot?.querySelector(".popover"),
            );
            if (window.location.pathname === sentFromPath && !hasOpenPopover) {
              window.dispatchEvent(
                new CustomEvent("pair-overlay:feedback-sent", {
                  detail: { artifactId: env.artifactId, intent },
                }),
              );
            }
          }
        } catch {
          ui.setSheetError(SAVE_ERROR_TEXT);
        }
      }}
    />
  );
}

function renderStage(
  surface: StageSurface,
  ctx: SurfaceRenderContext,
): ReactElement {
  const { env } = ctx;
  const modeOrder: StageMode[] = ["diagram", "region", "blank"];
  const availableModes = modeOrder.filter((m) => Boolean(surface.scenes[m]));
  return (
    <LazyDrawingStage
      scene={surface.scene}
      stageMode={surface.mode}
      availableModes={availableModes}
      title={deriveStageTitle(surface)}
      theme={env.theme}
      onEdit={(edit) => env.dispatch({ type: "stage_edit", edit })}
      onAttach={(scene) => {
        ctx.onRunStageOps((ops) => {
          ops.attachStageAndUpload(surface, scene, {
            ...env,
            onSendAttached: ctx.sendState.onUpsertAttachment,
          });
        });
      }}
    />
  );
}

function buildLightboxEditHandler(
  returnTo: LightboxReturn,
  ctx: SurfaceRenderContext,
): ((att: Attachment) => void) | undefined {
  const { env } = ctx;
  if (returnTo.kind === "popover" && returnTo.editable) {
    const pop = returnTo.popover;
    return (att: Attachment): void => {
      ctx.onRunStageOps((ops) => {
        ops.launchEditDrawingStage(att, pop, env);
      });
    };
  }
  if (returnTo.kind === "host-modal" && returnTo.editable) {
    const modal = returnTo.modal;
    return (att: Attachment): void => {
      ctx.onRunStageOps((ops) => {
        ops.launchEditHostModalDrawingStage(att, modal, env);
      });
    };
  }
  if (
    returnTo.kind === "sheet" &&
    returnTo.editable &&
    returnTo.pendingReplyDraft &&
    returnTo.initialThreadId &&
    returnTo.targetId
  ) {
    const draft = returnTo.pendingReplyDraft;
    const threadId = returnTo.initialThreadId;
    const targetId = returnTo.targetId;
    const initialTab = returnTo.initialTab;
    return (att: Attachment): void => {
      ctx.onRunStageOps((ops) => {
        ops.launchEditSheetDrawingStage(
          att,
          {
            initialTab,
            threadKey: draft.threadKey,
            threadId,
            targetId,
            draftText: draft.text,
            attachments: draft.attachments,
          },
          env,
        );
      });
    };
  }
  return undefined;
}

function renderLightbox(
  surface: Extract<OverlaySurface, { kind: "lightbox" }>,
  ctx: SurfaceRenderContext,
): ReactElement {
  const { env } = ctx;
  const lightboxApiBase =
    surface.returnTo.kind === "sheet" && surface.returnTo.targetId
      ? resolveTargetApiBase(env.apiBase, surface.returnTo.targetId)
      : env.apiBase;
  return (
    <LazyLightbox
      attachment={surface.attachment}
      image={surface.image}
      apiBase={lightboxApiBase}
      onEdit={
        surface.attachment
          ? buildLightboxEditHandler(surface.returnTo, ctx)
          : undefined
      }
      onClose={() => env.dispatch({ type: "close_lightbox" })}
    />
  );
}

function renderOutlinePopover(ctx: SurfaceRenderContext): ReactElement | null {
  if (!ctx.outline) return null;
  return (
    <OutlinePopover
      outline={ctx.outline}
      hubBase={ctx.hubBase}
      isProxy={ctx.isProxy}
      threads={ctx.sync.feedback.threads}
      unreadThreadIds={ctx.sync.unreadThreadIds}
      seenRevisions={ctx.outlineSeenRevisions ?? {}}
      dockPlace={ctx.dockLayout.place}
      dockFolded={ctx.dockLayout.folded}
      onOpenCompare={ctx.onOpenCompare}
      onExportHtml={ctx.onExportHtml}
      onClose={() =>
        ctx.env.dispatch({ type: "set_surface", next: IDLE_SURFACE })
      }
    />
  );
}

function renderCompareModal(
  surface: Extract<OverlaySurface, { kind: "compare" }>,
  ctx: SurfaceRenderContext,
): ReactElement | null {
  if (!ctx.outline) return null;
  return (
    <CompareModal
      outline={ctx.outline}
      initialLeftRev={surface.leftRev}
      initialRightRev={surface.rightRev}
      onClose={() =>
        ctx.env.dispatch({ type: "set_surface", next: IDLE_SURFACE })
      }
    />
  );
}

function renderCommentsDrawer(
  surface: Extract<OverlaySurface, { kind: "comments" }>,
  ctx: SurfaceRenderContext,
): ReactElement {
  const scoped = ctx.routeComments ?? ctx.sync.feedback;
  return (
    <CommentsDrawer
      notes={scoped.notes}
      threads={scoped.threads}
      unreadThreadIds={ctx.sync.unreadThreadIds}
      currentRoute={ctx.currentRoute}
      artifactId={ctx.env.artifactId}
      activeId={ctx.activeMarkId}
      filterIds={surface.filterIds}
      dockPlace={ctx.dockLayout.place}
      dockFolded={ctx.dockLayout.folded}
      onJumpToItem={ctx.onJumpPageComment}
      escapeHandlerRef={ctx.sheetEscapeRef}
      onClose={() =>
        ctx.env.dispatch({ type: "set_surface", next: IDLE_SURFACE })
      }
    />
  );
}

function renderHostModal(
  surface: HostModalSurface,
  ctx: SurfaceRenderContext,
): ReactElement {
  const { env } = ctx;
  const closeModal = (): void => {
    surface.spec.onClose?.();
    env.dispatch({ type: "set_surface", next: IDLE_SURFACE });
  };
  return (
    <HostModal
      spec={surface.spec}
      values={surface.values}
      attachments={surface.attachments}
      apiBase={env.apiBase}
      onEdit={(edit) => env.dispatch({ type: "host_modal_edit", edit })}
      onUploadFiles={async (files) => {
        for (const file of files) {
          const uploaded = await uploadBinaryFile({
            file,
            hubBase: ctx.hubBase,
            artifactId: env.artifactId,
            transport: env.transport,
          });
          if (uploaded) {
            env.dispatch({
              type: "host_modal_edit",
              edit: { kind: "add_attachment", attachment: uploaded },
            });
          }
        }
      }}
      onOpenDraw={() => {
        ctx.onRunStageOps((ops) => {
          ops.launchHostModalDrawingStage(surface, env.dispatch);
        });
      }}
      onPreviewAttachment={(att, editable) =>
        openLightboxSurface(
          att,
          { kind: "host-modal", modal: surface, editable },
          env.dispatch,
        )
      }
      onClose={closeModal}
    />
  );
}

function renderSettings(
  surface: Extract<OverlaySurface, { kind: "settings" }>,
  ctx: SurfaceRenderContext,
): ReactElement {
  return (
    <SettingsModal
      hubBase={ctx.hubBase}
      theme={ctx.env.theme}
      hostElement={ctx.hostElement}
      sections={ctx.settingsSections}
      initialTab={surface.initialTab}
      dockActions={ctx.dockActions}
      hostOwnsNavigation={ctx.hostOwnsNavigation}
      hasFrameSeam={ctx.hasFrameSeam}
      onSettingChange={ctx.onSettingChange}
      onClose={() =>
        ctx.env.dispatch({ type: "set_surface", next: IDLE_SURFACE })
      }
    />
  );
}

function boxStyle(r: BoxRect, outset = 0): CSSProperties {
  return {
    left: `${r.left - outset}px`,
    top: `${r.top - outset}px`,
    width: `${r.width + outset * 2}px`,
    height: `${r.height + outset * 2}px`,
  };
}

export function OverlayInteractionBoxes(props: {
  pickMode: boolean;
  captureMode: boolean;
  hoverRect: BoxRect | null;
  dragRect: BoxRect | null;
  shieldHandlers: ShieldPointerHandlers;
}): ReactElement {
  return (
    <>
      {(props.pickMode || props.captureMode) && (
        <div
          className="pick-shield"
          data-mode={props.captureMode ? "capture" : "pick"}
          aria-hidden="true"
          {...props.shieldHandlers}
        />
      )}
      {props.hoverRect && (
        <div
          className="inspect-box"
          style={boxStyle(props.hoverRect, ELEMENT_HIGHLIGHT_OUTSET)}
        />
      )}
      {props.dragRect && (
        <div className="capture-box" style={boxStyle(props.dragRect)} />
      )}
    </>
  );
}

const STATIC_SURFACE_RENDERERS: Readonly<
  Partial<
    Record<
      OverlaySurface["kind"],
      (ctx: SurfaceRenderContext) => ReactElement | null
    >
  >
> = {
  idle: () => null,
  send: renderSendPopover,
  outline: renderOutlinePopover,
};

export function renderOverlaySurface(
  surface: OverlaySurface,
  ctx: SurfaceRenderContext,
): ReactElement | null {
  const staticRenderer = STATIC_SURFACE_RENDERERS[surface.kind];
  if (staticRenderer) return staticRenderer(ctx);
  if (surface.kind === "settings") return renderSettings(surface, ctx);
  if (surface.kind === "compare") return renderCompareModal(surface, ctx);
  if (surface.kind === "comments") return renderCommentsDrawer(surface, ctx);
  if (surface.kind === "popover") return renderPopover(surface, ctx);
  if (surface.kind === "host-modal") return renderHostModal(surface, ctx);
  if (surface.kind === "sheet") return renderSheet(surface, ctx);
  if (surface.kind === "stage") return renderStage(surface, ctx);
  if (surface.kind === "lightbox") return renderLightbox(surface, ctx);
  return null;
}
