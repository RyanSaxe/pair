/**
 * Active overlay surface host: reads OverlayStore directly and renders the
 * active surface (Popover, CommandSheet, SendPopover, DrawingStage, Lightbox,
 * OutlinePopover, CompareModal, CommentsDrawer, HostModal, SettingsModal)
 * plus pick/capture interaction boxes.
 */
import type { CSSProperties, ReactElement, RefObject } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type {
  Attachment,
  DockActionConfig,
  Note,
  OverlayConfig,
  OverlayOutlineConfig,
  SendIntentOption,
  SettingsSectionConfig,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import * as stageOps from "../drawing/stageSession.ts";
import { ELEMENT_HIGHLIGHT_OUTSET } from "../hooks/commentTargeting.ts";
import type {
  BoxRect,
  ShieldPointerHandlers,
} from "../hooks/useCommentMode.ts";
import type { NotificationsController } from "../hooks/useNotifications.ts";
import type { DockSlot, SafeInsets } from "../dock/dockGeometry.ts";
import {
  IDLE_SURFACE,
  OPTIMISTIC_ID_PREFIX,
  useOverlayStore,
  useOverlayStoreInstance,
  type HostModalSurface,
  type LightboxReturn,
  type OverlayState,
  type OverlayStore,
  type OverlaySurface,
  type PopoverSurface,
  type StageMode,
  type StageSurface,
} from "../store/overlayStore.ts";
import {
  activeThreadStatus,
  popoverTargetIdentity,
  resolvePopoverTarget,
  SAVE_ERROR_TEXT,
  type OverlayCommands,
  type PopoverTarget,
} from "../store/commands.ts";
import type { OverlaySyncRuntime } from "../store/syncEffects.ts";
import {
  resolveTargetApiBase,
  uploadBinaryFile,
  type OverlayTransport,
} from "../transport.ts";
import { CommandSheet } from "./CommandSheet.tsx";
import { CommentsDrawer } from "./CommentsDrawer.tsx";
import { CompareModal } from "./CompareModal.tsx";
import { DrawingStage } from "./DrawingStage.tsx";
import { HostModal } from "./HostModal.tsx";
import { Lightbox } from "./Lightbox.tsx";
import { OutlinePopover } from "./OutlinePopover.tsx";
import { SurfaceLayers } from "./OverlaySurface.tsx";
import { Popover } from "./Popover.tsx";
import { SendPopover } from "./SendPopover.tsx";
import { SettingsModal } from "./SettingsModal.tsx";

export interface DockLayoutInfo {
  readonly slot: DockSlot;
  readonly folded: boolean;
  readonly safe?: SafeInsets;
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

export interface SurfaceHostProps {
  readonly config: OverlayConfig;
  readonly hubBase: string;
  readonly hostElement: HTMLElement;
  readonly transport: OverlayTransport;
  readonly runtime: OverlaySyncRuntime;
  readonly commands: OverlayCommands;
  readonly readOnlyNotes: boolean;
  readonly sendDisabledReason?: string;
  readonly sendIntents?: readonly SendIntentOption[];
  readonly outline?: OverlayOutlineConfig;
  readonly outlineSeenRevisions?: Readonly<Record<string, number>>;
  readonly routeComments: {
    readonly notes: readonly Note[];
    readonly threads: readonly Thread[];
  };
  readonly currentRoute: string;
  readonly notifications: NotificationsController;
  readonly sendUploads: SendUploadsBridge;
  readonly dockLayout: DockLayoutInfo;
  readonly settingsSections: readonly SettingsSectionConfig[];
  readonly dockActions: readonly DockActionConfig[];
  readonly sendSubmitRef: RefObject<(() => void) | null>;
  readonly sheetEscapeRef: RefObject<(() => boolean) | null>;
  readonly handoffText: string;
  readonly activeMarkId: string | null;
  readonly onOpenCompare: () => void;
  readonly onSettingChange: (
    section: SettingsSectionConfig,
    fieldId: string,
    value: unknown,
  ) => void;
  readonly onJumpNotification: (item: NotificationItem) => void;
  readonly onMarkThreadNotificationsRead: (threadId: string) => void;
}

interface HostCtx {
  readonly props: SurfaceHostProps;
  readonly state: OverlayState;
  readonly store: OverlayStore;
}

function openLightbox(
  store: OverlayStore,
  attachment: Attachment,
  returnTo: LightboxReturn,
): void {
  store.dispatch({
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

function isLiveSession(liveness: OverlayConfig["liveness"]): boolean {
  return liveness !== "offline" && liveness !== "archived";
}

function uploadPopoverImage(file: File, ctx: HostCtx): void {
  const { props, store } = ctx;
  void uploadBinaryFile({
    file,
    hubBase: props.hubBase,
    artifactId: props.config.artifactId,
    transport: props.transport,
  })
    .then((attachment) => {
      if (attachment) {
        store.dispatch({
          type: "popover_edit",
          edit: { kind: "add_attachment", attachment },
        });
      }
    })
    .catch(() => {
      props.runtime.reportError("Could not upload file. Check connection.");
    });
}

function buildAskNowHandler(
  target: PopoverTarget,
  popover: PopoverSurface,
  ctx: HostCtx,
): (() => void) | undefined {
  if (
    target.kind !== "note" ||
    target.note.submittedIn ||
    ctx.props.readOnlyNotes
  ) {
    return undefined;
  }
  return (): void =>
    ctx.props.commands.convertNoteToAsk({
      note: target.note,
      popover,
      readOnlyNotes: ctx.props.readOnlyNotes,
    });
}

function buildPopoverThreadHandlers(
  thread: Thread | null,
  props: SurfaceHostProps,
) {
  if (!thread) return {};
  return {
    onPickOption: thread.resolved
      ? undefined
      : (option: Parameters<OverlayCommands["submitThreadOption"]>[1]): void =>
          props.commands.submitThreadOption(thread, option),
    onToggleResolve: (): void =>
      props.runtime.resolveThread(thread.id, !thread.resolved),
    onReaction: (messageId: string, emoji: string): void =>
      props.runtime.toggleReaction(thread.id, messageId, emoji),
    onToggleIncludeInReview: (): void =>
      props.runtime.toggleThreadInclude(
        thread.id,
        !thread.includeInReview,
        true,
      ),
  };
}

function renderPopover(
  popover: PopoverSurface,
  ctx: HostCtx,
): ReactElement | null {
  const { props, state, store } = ctx;
  const target = resolvePopoverTarget(
    popover.selection,
    state.feedback.notes,
    state.feedback.threads,
  );
  if (!target) return null;
  const thread = target.kind === "thread" ? target.thread : null;
  const instanceKey = popover.mountKey ?? popoverTargetIdentity(target);
  const env = props.commands.buildStageEnv(props.readOnlyNotes);
  const threadHandlers = buildPopoverThreadHandlers(thread, props);
  return (
    <Popover
      key={instanceKey}
      instanceKey={instanceKey}
      target={target}
      draft={popover.draft}
      submissions={state.feedback.submissions}
      artifactId={props.config.artifactId}
      currentRoute={props.currentRoute}
      dockSlot={props.dockLayout.slot}
      dockFolded={props.dockLayout.folded}
      dockSafe={props.dockLayout.safe}
      apiBase={props.config.apiBase}
      theme={state.theme}
      autoFocusComposer={popover.autoFocusComposer}
      highlightQuery={popover.highlightQuery}
      statusText={activeThreadStatus(target, state.feedback.status, {
        artifactId: props.config.artifactId,
        runs: state.feedback.runs,
      })}
      errorMessage={state.popoverError}
      readOnlyNotes={props.readOnlyNotes}
      isLive={isLiveSession(props.config.liveness)}
      submitting={
        props.commands.isSubmitting() ||
        (thread !== null && thread.id.startsWith(OPTIMISTIC_ID_PREFIX))
      }
      onEdit={(edit) => {
        if (state.popoverError) store.patch({ popoverError: null });
        store.dispatch({ type: "popover_edit", edit });
      }}
      onSubmit={() =>
        props.commands.submitPopover({
          target,
          popover,
          readOnlyNotes: props.readOnlyNotes,
        })
      }
      onAskNow={buildAskNowHandler(target, popover, ctx)}
      onClose={() => {
        store.patch({ popoverError: null });
        if (props.commands.isSubmitting()) {
          store.dispatch({ type: "set_surface", next: IDLE_SURFACE });
          return;
        }
        props.commands.closePopover(popover, props.readOnlyNotes);
      }}
      onDelete={() => {
        store.patch({ popoverError: null });
        if (target.kind === "note") props.runtime.deleteNote(target.note.id);
        store.dispatch({ type: "set_surface", next: IDLE_SURFACE });
      }}
      {...threadHandlers}
      onUploadImage={(file) => uploadPopoverImage(file, ctx)}
      onPreviewAttachment={(att, editable) =>
        openLightbox(store, att, { kind: "popover", popover, editable })
      }
      onEditDrawing={(att) =>
        stageOps.launchEditStage(att, { kind: "popover", popover }, env)
      }
      onOpenDraw={() => stageOps.launchPopoverDrawingStage(popover, env)}
      onRetryWake={props.runtime.retryWake}
    />
  );
}

function submitSheetReply(
  reply: { threadId: string; markdown: string; attachments: Attachment[] },
  props: SurfaceHostProps,
): void {
  void props.transport
    .send({
      type: "add_thread_message",
      threadId: reply.threadId,
      markdown: reply.markdown,
      attachments: reply.attachments,
    })
    .catch(() => {
      props.runtime.reportError(SAVE_ERROR_TEXT);
    });
}

function renderSheet(
  surface: Extract<OverlaySurface, { kind: "sheet" }>,
  ctx: HostCtx,
): ReactElement {
  const { props, state, store } = ctx;
  const env = props.commands.buildStageEnv(props.readOnlyNotes);
  const openItem = (kind: "note" | "thread", id: string): void => {
    store.patch({ sheetError: null });
    if (kind === "thread") props.onMarkThreadNotificationsRead(id);
    props.commands.openFeedbackItem(kind, id);
  };
  return (
    <CommandSheet
      key={`${surface.initialTab ?? "default"}:${surface.initialThreadId ?? ""}:${surface.initialNotificationId ?? ""}`}
      artifactId={props.config.artifactId}
      artifactTitle={props.config.title}
      apiBase={props.config.apiBase}
      hubBase={props.hubBase}
      namespace={props.config.namespace}
      scopeLabel={props.config.scopeLabel}
      revisionLabel={props.config.revisionLabel}
      revisionHrefTemplate={props.config.revisionHrefTemplate}
      hideRevisionFooter={props.config.hideRevisionFooter}
      initialTab={surface.initialTab}
      initialThreadId={surface.initialThreadId}
      initialNotificationId={surface.initialNotificationId}
      pendingReplyDraft={surface.pendingReplyDraft}
      hasPrevious={state.hasPrevious}
      revision={state.revision}
      feedback={state.feedback}
      unreadThreadIds={state.unreadThreadIds}
      notifications={props.notifications.notifications}
      remoteThreads={props.notifications.remoteThreads}
      onUpsertRemoteThread={props.notifications.upsertRemoteThread}
      onRefreshThreads={props.notifications.refresh}
      hubsRefreshSignal={state.inboxSeq + state.hubsSeq}
      currentRoute={props.currentRoute}
      escapeHandlerRef={props.sheetEscapeRef}
      onMarkNotificationRead={props.notifications.markRead}
      onJumpNotification={(item) => {
        store.dispatch({ type: "set_surface", next: IDLE_SURFACE });
        props.onJumpNotification(item);
      }}
      onClose={() => {
        store.patch({ sheetError: null });
        store.dispatch({ type: "set_surface", next: IDLE_SURFACE });
      }}
      onSelectNote={(id) => openItem("note", id)}
      onSelectThread={(id) => openItem("thread", id)}
      undoDelete={
        state.undoDelete
          ? {
              noteNumber: state.undoDelete.noteNumber,
              undo: () => {
                if (state.undoDelete) {
                  props.runtime.cancelPendingDelete(state.undoDelete.noteId);
                }
              },
            }
          : undefined
      }
      onDeleteNote={props.readOnlyNotes ? undefined : props.runtime.deleteNote}
      onResolveThread={props.runtime.resolveThread}
      onReaction={props.runtime.toggleReaction}
      onMarkThreadRead={props.runtime.markThreadSeen}
      onRetryWake={props.runtime.retryWake}
      onActiveThreadChange={(threadId) =>
        store.patch({ activeWorkbenchThreadId: threadId })
      }
      onReplyThread={(threadId, markdown, attachments) =>
        submitSheetReply({ threadId, markdown, attachments }, props)
      }
      onUploadFile={(targetId, file) =>
        uploadBinaryFile({
          file,
          hubBase: props.hubBase,
          artifactId: targetId,
          transport:
            targetId === props.config.artifactId ? props.transport : undefined,
        }).catch(() => null)
      }
      onOpenDraw={(origin) =>
        stageOps.launchBlankStage({ kind: "sheet", ...origin }, env.dispatch)
      }
      onEditDrawing={(att, origin) =>
        stageOps.launchEditStage(att, { kind: "sheet", ...origin }, env)
      }
      onPreviewAttachment={(req) =>
        openLightbox(store, req.attachment, {
          kind: "sheet",
          initialTab: req.initialTab,
          initialThreadId: req.initialThreadId,
          targetId: req.targetId,
          pendingReplyDraft: req.pendingReplyDraft,
          editable: req.editable,
        })
      }
    />
  );
}

async function handleSendReviewSubmit(
  text: string,
  intent: string | undefined,
  ctx: HostCtx,
): Promise<void> {
  const { props, store } = ctx;
  store.patch({ sheetError: null });
  const sentFromPath = window.location.pathname;
  const preSend = store.getState().feedback;
  const sentNoteIds = new Set(
    preSend.notes.filter((n) => !n.submittedIn && !n.draft).map((n) => n.id),
  );
  const sentThreadUpdatedAt = new Map(
    preSend.threads
      .filter((t) => !t.resolved && t.includeInReview)
      .map((t) => [t.id, t.updatedAt] as const),
  );
  try {
    const outcome = await props.runtime.sendReview(text, {
      intent,
      attachments: [...props.sendUploads.attachments],
    });
    if (outcome !== "sent") return;
    store.dispatch({
      type: "mark_optimistic_sent",
      snapshot: {
        lastEventId: preSend.lastEventId,
        submissionCount: preSend.submissions.length,
        sentNoteIds,
        sentThreadUpdatedAt,
        sentInputs: { ...preSend.inputs },
      },
    });
    props.sendUploads.clearAttachments();
    store.dispatch({
      type: "set_surface",
      next: IDLE_SURFACE,
      onlyIfKind: "send",
    });
    const hasOpenPopover = Boolean(
      props.hostElement.shadowRoot?.querySelector(".popover"),
    );
    if (window.location.pathname === sentFromPath && !hasOpenPopover) {
      window.dispatchEvent(
        new CustomEvent("pair-overlay:feedback-sent", {
          detail: { artifactId: props.config.artifactId, intent },
        }),
      );
    }
  } catch {
    store.patch({ sheetError: SAVE_ERROR_TEXT });
  }
}

function renderSendPopover(ctx: HostCtx): ReactElement {
  const { props, state, store } = ctx;
  const env = props.commands.buildStageEnv(props.readOnlyNotes);
  const openItem = (kind: "note" | "thread", id: string): void => {
    store.patch({ sheetError: null });
    if (kind === "thread") props.onMarkThreadNotificationsRead(id);
    props.commands.openFeedbackItem(kind, id);
  };
  return (
    <SendPopover
      apiBase={props.config.apiBase}
      dockSlot={props.dockLayout.slot}
      dockFolded={props.dockLayout.folded}
      dockSafe={props.dockLayout.safe}
      uploadError={props.sendUploads.uploadError}
      sendIntents={props.sendIntents}
      sendDisabledReason={props.sendDisabledReason}
      liveness={props.config.liveness}
      handoffText={props.handoffText}
      readOnlyNotes={props.readOnlyNotes}
      attachments={props.sendUploads.attachments}
      uploadState={props.sendUploads.uploadState}
      submitHandlerRef={props.sendSubmitRef}
      onChangeSummary={(val) => {
        if (state.sheetError) store.patch({ sheetError: null });
        props.runtime.setSummary(val);
      }}
      onUploadFiles={props.sendUploads.uploadFiles}
      onOpenDraw={() =>
        stageOps.launchBlankStage({ kind: "send" }, env.dispatch)
      }
      onEditDrawing={(att) =>
        stageOps.launchEditStage(att, { kind: "send" }, env)
      }
      onRemoveAttachment={props.sendUploads.removeAttachment}
      onClearUploadError={props.sendUploads.clearUploadError}
      onUndoDelete={props.runtime.cancelPendingDelete}
      onClose={() => {
        store.patch({ sheetError: null });
        props.sendUploads.clearUploadError();
        store.dispatch({ type: "set_surface", next: IDLE_SURFACE });
      }}
      onSelectNote={(id) => openItem("note", id)}
      onSelectThread={(id) => openItem("thread", id)}
      onDeleteNote={props.runtime.deleteNote}
      onToggleThreadInclude={(threadId, include) =>
        props.runtime.toggleThreadInclude(threadId, include, true)
      }
      onRetryWake={props.runtime.retryWake}
      onSend={(text, intent) => handleSendReviewSubmit(text, intent, ctx)}
    />
  );
}

function renderStage(surface: StageSurface, ctx: HostCtx): ReactElement {
  const { props, state, store } = ctx;
  const env = props.commands.buildStageEnv(props.readOnlyNotes);
  const modeOrder: StageMode[] = ["diagram", "region", "blank"];
  const availableModes = modeOrder.filter((m) => Boolean(surface.scenes[m]));
  return (
    <DrawingStage
      scene={surface.scene}
      stageMode={surface.mode}
      availableModes={availableModes}
      title={deriveStageTitle(surface)}
      theme={state.theme}
      onEdit={(edit) => store.dispatch({ type: "stage_edit", edit })}
      onAttach={(scene) =>
        stageOps.attachStageAndUpload(surface, scene, {
          ...env,
          onSendAttached: props.sendUploads.upsertAttachment,
        })
      }
    />
  );
}

function buildLightboxEditHandler(
  returnTo: LightboxReturn,
  ctx: HostCtx,
): ((att: Attachment) => void) | undefined {
  const env = ctx.props.commands.buildStageEnv(ctx.props.readOnlyNotes);
  if (returnTo.kind === "popover" && returnTo.editable) {
    const pop = returnTo.popover;
    return (att: Attachment): void =>
      stageOps.launchEditStage(att, { kind: "popover", popover: pop }, env);
  }
  if (returnTo.kind === "host-modal" && returnTo.editable) {
    const modal = returnTo.modal;
    return (att: Attachment): void =>
      stageOps.launchEditStage(att, { kind: "host-modal", modal }, env);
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
    return (att: Attachment): void =>
      stageOps.launchEditStage(
        att,
        {
          kind: "sheet",
          initialTab,
          threadKey: draft.threadKey,
          threadId,
          targetId,
          draftText: draft.text,
          attachments: draft.attachments,
        },
        env,
      );
  }
  return undefined;
}

function renderLightbox(
  surface: Extract<OverlaySurface, { kind: "lightbox" }>,
  ctx: HostCtx,
): ReactElement {
  const { props, store } = ctx;
  const lightboxApiBase =
    surface.returnTo.kind === "sheet" && surface.returnTo.targetId
      ? resolveTargetApiBase(props.config.apiBase, surface.returnTo.targetId)
      : props.config.apiBase;
  return (
    <Lightbox
      attachment={surface.attachment}
      image={surface.image}
      apiBase={lightboxApiBase}
      onEdit={
        surface.attachment
          ? buildLightboxEditHandler(surface.returnTo, ctx)
          : undefined
      }
      onClose={() => store.dispatch({ type: "close_lightbox" })}
    />
  );
}

function renderHostModal(
  surface: HostModalSurface,
  ctx: HostCtx,
): ReactElement {
  const { props, store } = ctx;
  const env = props.commands.buildStageEnv(props.readOnlyNotes);
  return (
    <HostModal
      spec={surface.spec}
      values={surface.values}
      attachments={surface.attachments}
      apiBase={props.config.apiBase}
      onEdit={(edit) => store.dispatch({ type: "host_modal_edit", edit })}
      onUploadFiles={async (files) => {
        for (const file of files) {
          const uploaded = await uploadBinaryFile({
            file,
            hubBase: props.hubBase,
            artifactId: props.config.artifactId,
            transport: props.transport,
          });
          if (uploaded) {
            store.dispatch({
              type: "host_modal_edit",
              edit: { kind: "add_attachment", attachment: uploaded },
            });
          }
        }
      }}
      onOpenDraw={() =>
        stageOps.launchBlankStage(
          { kind: "host-modal", modal: surface },
          env.dispatch,
        )
      }
      onPreviewAttachment={(att, editable) =>
        openLightbox(store, att, {
          kind: "host-modal",
          modal: surface,
          editable,
        })
      }
      onClose={() => {
        surface.spec.onClose?.();
        store.dispatch({ type: "set_surface", next: IDLE_SURFACE });
      }}
    />
  );
}

function renderOutlineOrCompare(
  surface: Extract<OverlaySurface, { kind: "outline" | "compare" }>,
  ctx: HostCtx,
): ReactElement | null {
  const { props, state, store } = ctx;
  if (!props.outline) return null;
  const close = (): void =>
    store.dispatch({ type: "set_surface", next: IDLE_SURFACE });
  if (surface.kind === "compare") {
    return (
      <CompareModal
        outline={props.outline}
        initialLeftRev={surface.leftRev}
        initialRightRev={surface.rightRev}
        onClose={close}
      />
    );
  }
  return (
    <OutlinePopover
      outline={props.outline}
      hubBase={props.hubBase}
      isProxy={state.isProxy}
      threads={state.feedback.threads}
      unreadThreadIds={state.unreadThreadIds}
      seenRevisions={props.outlineSeenRevisions ?? {}}
      dockSlot={props.dockLayout.slot}
      dockFolded={props.dockLayout.folded}
      onOpenCompare={props.onOpenCompare}
      onExportHtml={(href) => window.location.assign(href)}
      onClose={close}
    />
  );
}

function renderCommentsOrSettings(
  surface: Extract<OverlaySurface, { kind: "comments" | "settings" }>,
  ctx: HostCtx,
): ReactElement {
  const { props, state, store } = ctx;
  const close = (): void =>
    store.dispatch({ type: "set_surface", next: IDLE_SURFACE });
  if (surface.kind === "comments") {
    return (
      <CommentsDrawer
        notes={props.routeComments.notes}
        threads={props.routeComments.threads}
        unreadThreadIds={state.unreadThreadIds}
        currentRoute={props.currentRoute}
        artifactId={props.config.artifactId}
        activeId={props.activeMarkId}
        filterIds={surface.filterIds}
        dockSlot={props.dockLayout.slot}
        dockFolded={props.dockLayout.folded}
        onJumpToItem={(kind, id, highlightQuery) => {
          store.patch({ popoverError: null });
          props.commands.smoothJumpToFeedbackItem(kind, id, highlightQuery);
        }}
        escapeHandlerRef={props.sheetEscapeRef}
        onClose={close}
      />
    );
  }
  return (
    <SettingsModal
      hubBase={props.hubBase}
      theme={state.theme}
      hostElement={props.hostElement}
      sections={props.settingsSections}
      initialTab={surface.initialTab}
      dockActions={props.dockActions}
      hostOwnsNavigation={props.config.hostOwnsNavigation}
      hasFrameSeam={Boolean(props.config.frameSelector)}
      onSettingChange={props.onSettingChange}
      onClose={close}
    />
  );
}

const SURFACE_DISPATCH = {
  idle: () => null,
  send: (_surface: Extract<OverlaySurface, { kind: "send" }>, ctx: HostCtx) =>
    renderSendPopover(ctx),
  popover: renderPopover,
  sheet: renderSheet,
  stage: renderStage,
  lightbox: renderLightbox,
  "host-modal": renderHostModal,
  outline: renderOutlineOrCompare,
  compare: renderOutlineOrCompare,
  comments: renderCommentsOrSettings,
  settings: renderCommentsOrSettings,
};

function renderSurface(
  surface: OverlaySurface,
  ctx: HostCtx,
): ReactElement | null {
  if (surface.kind === "idle") return null;
  if (surface.kind === "send") return SURFACE_DISPATCH.send(surface, ctx);
  if (surface.kind === "popover") return SURFACE_DISPATCH.popover(surface, ctx);
  if (surface.kind === "sheet") return SURFACE_DISPATCH.sheet(surface, ctx);
  if (surface.kind === "stage") return SURFACE_DISPATCH.stage(surface, ctx);
  if (surface.kind === "lightbox") {
    return SURFACE_DISPATCH.lightbox(surface, ctx);
  }
  if (surface.kind === "host-modal") {
    return SURFACE_DISPATCH["host-modal"](surface, ctx);
  }
  if (surface.kind === "outline" || surface.kind === "compare") {
    return SURFACE_DISPATCH[surface.kind](surface, ctx);
  }
  return SURFACE_DISPATCH[surface.kind](surface, ctx);
}

export function SurfaceHost(props: SurfaceHostProps): ReactElement {
  const store = useOverlayStoreInstance();
  const state = useOverlayStore();
  return (
    <SurfaceLayers kind={state.surface.kind}>
      {renderSurface(state.surface, { props, state, store })}
    </SurfaceLayers>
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
