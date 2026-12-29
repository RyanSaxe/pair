/**
 * User-intent handlers bound to one overlay render: mode shields, surface
 * switching, unread jumps, Escape policy, uploads, and review sending.
 */
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type {
  Anchor,
  Attachment,
  DockActionConfig,
  OverlayConfig,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { StageEnv } from "./drawing/stageSession.ts";
import type { DockActionsController } from "./hostBridge.ts";
import type { SendUploads } from "./OverlayContext.tsx";
import {
  isSummaryOnlyNotification,
  navigateToNotification,
} from "./lib/navigation.ts";
import { navigateHostOrAssign } from "./route.ts";
import { isOriginRelativeHref } from "./state/notifications.ts";
import {
  notificationMatchesThread,
  type HubUnseenSummary,
} from "./state/seenStore.ts";
import { dispatchStackEscape } from "./state/surfaceStack.ts";
import {
  pickNextUnreadOrWaitingTarget,
  type UnreadJumpScope,
} from "./state/threadCycle.ts";
import { formatSubmissionError, SAVE_ERROR_TEXT } from "./state/runStatus.ts";
import {
  openNewPopoverSurface,
  type OverlayCommands,
} from "./store/commands.ts";
import {
  COMMENTS_SURFACE,
  HUBS_SHEET_SURFACE,
  IDLE_SURFACE,
  isDockPopoverSurface,
  MODAL_BLOCKED_SURFACES,
  OUTLINE_SURFACE,
  SEND_SURFACE,
  SETTINGS_SURFACE,
  SHORTCUTS_SETTINGS_SURFACE,
  UPDATES_SHEET_SURFACE,
  type LightboxReturn,
  type OverlayStore,
  type OverlaySurface,
} from "./store/overlayStore.ts";
import {
  isEscapeBlockedByNestedControl,
  resolveDefaultMode,
} from "./store/presentation.ts";
import type { OverlaySyncRuntime } from "./store/syncEffects.ts";
import type { BoxRect } from "./targeting/domTarget.ts";
import type { OverlayTransport } from "./transport.ts";
import type { FileUploader } from "./state/threadActions.ts";
import type { NotificationsController } from "./workbench/hubDataClient.ts";
import type { WorkbenchStore } from "./workbench/workbenchStore.ts";

interface OverlayActionDeps {
  readonly config: OverlayConfig;
  readonly transport: OverlayTransport;
  readonly hostElement: HTMLElement;
  readonly store: OverlayStore;
  readonly runtime: OverlaySyncRuntime;
  readonly commands: OverlayCommands;
  readonly workbenchStore: WorkbenchStore;
  readonly readOnlyNotes: boolean;
  readonly showOutlineTrigger: boolean;
  readonly notifications: NotificationsController;
  readonly hubsSummary: HubUnseenSummary;
  readonly dockActions: DockActionsController;
  readonly sendUploads: SendUploads;
  readonly uploadFile: FileUploader;
}

export type OverlayActions = ReturnType<typeof createOverlayActions>;

const MODES_OFF = { pickMode: false, captureMode: false } as const;

const isImmersive = (kind: OverlaySurface["kind"]): boolean =>
  kind === "stage" || kind === "lightbox";

const isNavigableThreadHref = (
  href: string | null | undefined,
): href is string =>
  Boolean(href && isOriginRelativeHref(href) && !href.startsWith("/?inbox=1"));

async function sendReview(
  deps: OverlayActionDeps,
  text: string,
  intent: string | undefined,
): Promise<void> {
  const { config, store, sendUploads } = deps;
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
    const outcome = await deps.runtime.sendReview(text, {
      intent,
      attachments: [...sendUploads.attachments],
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
    sendUploads.clearAttachments();
    store.dispatch({
      type: "set_surface",
      next: IDLE_SURFACE,
      onlyIfKind: "send",
    });
    const popoverOpen = deps.hostElement.shadowRoot?.querySelector(".popover");
    if (window.location.pathname === sentFromPath && !popoverOpen) {
      window.dispatchEvent(
        new CustomEvent("pair-overlay:feedback-sent", {
          detail: { artifactId: config.artifactId, intent },
        }),
      );
    }
  } catch (err: unknown) {
    store.patch({ sheetError: formatSubmissionError(err) });
  }
}

export function createOverlayActions(deps: OverlayActionDeps) {
  const { store, runtime, commands, notifications, readOnlyNotes } = deps;
  const readSurface = (): OverlaySurface => store.getState().surface;

  /** Clears pick/capture and any popover error before opening something. */
  const resetModes = (): void =>
    store.patch({ ...MODES_OFF, popoverError: null });

  const closeSurface = (): void => {
    store.patch({ sheetError: null });
    store.setSurface(IDLE_SURFACE);
  };

  const closePopover = (): void => {
    const surface = readSurface();
    if (surface.kind === "popover") {
      commands.closePopover(surface, readOnlyNotes);
    }
  };

  const closePopoverOrDockPanel = (): void => {
    closePopover();
    if (isDockPopoverSurface(readSurface().kind)) {
      store.setSurface(IDLE_SURFACE);
    }
  };

  const toggleShieldMode = (mode: "pickMode" | "captureMode"): void => {
    if (MODAL_BLOCKED_SURFACES.has(readSurface().kind)) return;
    const wasOn = store.getState()[mode];
    store.patch({ popoverError: null, sheetError: null });
    if (commands.isSubmitting()) return;
    closePopoverOrDockPanel();
    store.patch({ ...MODES_OFF, [mode]: !wasOn });
  };

  const switchToSurface = (next: OverlaySurface): void => {
    const current = readSurface();
    if (isImmersive(current.kind)) return;
    store.patch({ ...MODES_OFF, sheetError: null, hoveredMarkId: null });
    if (current.kind === "popover") {
      commands.closePopover(current, readOnlyNotes, next);
      return;
    }
    store.setSurface(next);
  };

  const toggleSurface = (target: OverlaySurface): void =>
    switchToSurface(readSurface().kind === target.kind ? IDLE_SURFACE : target);

  const openUpdatesSheet = (focus: {
    initialThreadId?: string;
    initialNotificationId?: string;
  }): void => {
    notifications.refresh();
    runtime.markSheetOpened();
    store.setSurface({ kind: "sheet", initialTab: "updates", ...focus });
  };

  const markThreadNotificationsRead = (threadId: string): void => {
    const ids = new Set([threadId]);
    for (const notif of notifications.notifications) {
      if (notif.unread && notificationMatchesThread(notif, ids)) {
        notifications.markRead(notif.id);
      }
    }
  };

  const openItem = (kind: "note" | "thread", id: string): void => {
    store.patch({ popoverError: null, sheetError: null });
    if (kind === "thread") markThreadNotificationsRead(id);
    commands.openFeedbackItem(kind, id);
  };

  const jumpToNotification = (
    item: NotificationItem,
    autoFocusComposer?: boolean,
  ): void => {
    if (item.unread) {
      notifications.markRead(item.id);
    }
    if (item.targetId === deps.config.artifactId) {
      commands.jumpOnCurrentPage(item, autoFocusComposer);
    } else {
      navigateToNotification(item);
    }
  };

  const cycleUnread = (scope: UnreadJumpScope): void => {
    const state = store.getState();
    if (state.surface.kind === "sheet") {
      deps.workbenchStore.triggerCycleUnread(scope);
      return;
    }
    if (MODAL_BLOCKED_SURFACES.has(state.surface.kind)) return;
    const picked = pickNextUnreadOrWaitingTarget({
      remoteThreads: notifications.remoteThreads,
      localThreads: state.feedback.threads,
      unreadThreadIds: state.unreadThreadIds,
      notifications: notifications.notifications,
      currentTargetId: deps.config.artifactId,
      currentThreadId: state.surfaceFlags.openThreadId,
      scope,
    });
    if (!picked) return;
    resetModes();
    if (picked.kind === "notification") {
      if (isSummaryOnlyNotification(picked.notification)) {
        openUpdatesSheet({ initialNotificationId: picked.notification.id });
      } else {
        jumpToNotification(picked.notification, false);
      }
      return;
    }
    markThreadNotificationsRead(picked.threadId);
    if (picked.isLocal && !picked.isExternal) {
      commands.openFeedbackItem("thread", picked.threadId, {
        autoFocusComposer: false,
      });
    } else if (isNavigableThreadHref(picked.href)) {
      navigateHostOrAssign(picked.href);
    } else {
      openUpdatesSheet({ initialThreadId: picked.threadId });
    }
  };

  const handleEscape = (trySheetEscape: () => boolean | undefined): boolean => {
    if (dispatchStackEscape()) return true;
    const { surface, pickMode, captureMode } = store.getState();
    if (isEscapeBlockedByNestedControl(deps.hostElement, surface)) return false;
    if (pickMode || captureMode) {
      store.patch(MODES_OFF);
      return true;
    }
    if (surface.kind === "sheet" || surface.kind === "comments") {
      const handled = trySheetEscape();
      if (handled !== undefined) return handled;
    }
    store.patch({ popoverError: null, sheetError: null });
    return !commands.isSubmitting() && commands.handleEscape(readOnlyNotes);
  };

  const dismissOpenPopover = (): void => {
    const { kind } = readSurface();
    if (isDockPopoverSurface(kind)) {
      store.patch({ sheetError: null, hoveredMarkId: null });
      store.setSurface(IDLE_SURFACE);
    } else if (kind === "popover" && !commands.isSubmitting()) {
      store.patch({ popoverError: null });
      closePopover();
    }
  };

  /** Search and Bell share one sheet and differ in which tab closes it. */
  const toggleSheet = (tab: "search" | "updates"): void => {
    const surface = readSurface();
    if (isImmersive(surface.kind)) return;
    store.patch(MODES_OFF);
    const showsUpdates =
      surface.kind === "sheet" && surface.initialTab === "updates";
    if (surface.kind === "sheet" && showsUpdates === (tab === "updates")) {
      closeSurface();
      return;
    }
    notifications.refresh();
    if (tab === "search") {
      commands.openReviewSheet();
      return;
    }
    runtime.markSheetOpened();
    store.patch({ sheetError: null });
    store.setSurface(UPDATES_SHEET_SURFACE);
  };

  const openBell = (unreadCount: number): void => {
    if (readSurface().kind === "sheet") {
      switchToSurface(IDLE_SURFACE);
      return;
    }
    notifications.refresh();
    if (unreadCount > 0) {
      runtime.markSheetOpened();
      switchToSurface(UPDATES_SHEET_SURFACE);
    } else {
      commands.openReviewSheet();
    }
  };

  const toggleSwitcher = (): void => {
    const surface = readSurface();
    if (surface.kind === "sheet" && surface.initialTab === "hubs") {
      switchToSurface(IDLE_SURFACE);
      return;
    }
    notifications.refresh();
    deps.hubsSummary.refresh();
    switchToSurface(HUBS_SHEET_SURFACE);
  };

  const toggleShortcuts = (): void => {
    const surface = readSurface();
    const open =
      surface.kind === "settings" && surface.initialTab === "shortcuts";
    switchToSurface(open ? IDLE_SURFACE : SHORTCUTS_SETTINGS_SURFACE);
  };

  return {
    resetModes,
    closeSurface,
    closePopover,
    switchToSurface,
    openUpdatesSheet,
    openItem,
    jumpToNotification,
    cycleUnread,
    handleEscape,
    dismissOpenPopover,
    toggleSheet,
    openBell,
    toggleSwitcher,
    toggleShortcuts,
    togglePickMode: (): void => toggleShieldMode("pickMode"),
    toggleCaptureMode: (): void => toggleShieldMode("captureMode"),
    toggleComments: (): void => toggleSurface(COMMENTS_SURFACE),
    toggleSettings: (): void => toggleSurface(SETTINGS_SURFACE),
    toggleOutline: (): void => {
      if (deps.showOutlineTrigger) toggleSurface(OUTLINE_SURFACE);
    },
    toggleSend: (): void => {
      if (!readOnlyNotes) toggleSurface(SEND_SURFACE);
    },
    triggerDockAction: (action: DockActionConfig): void => {
      if (MODAL_BLOCKED_SURFACES.has(readSurface().kind)) return;
      store.patch(MODES_OFF);
      closePopoverOrDockPanel();
      deps.dockActions.trigger(action);
    },
    openNewPopover: (
      anchor: Anchor,
      rect: BoxRect,
      mode: "note" | "ask" = resolveDefaultMode(readOnlyNotes),
    ): void => openNewPopoverSurface({ anchor, rect, mode }, store.dispatch),
    stageEnv: (): StageEnv => commands.buildStageEnv(readOnlyNotes),
    openLightbox: (attachment: Attachment, returnTo: LightboxReturn): void =>
      store.setSurface({ kind: "lightbox", attachment, returnTo }),
    uploadFile: deps.uploadFile,
    sendReview: (text: string, intent?: string): Promise<void> =>
      sendReview(deps, text, intent),
    replyToThread: (
      threadId: string,
      markdown: string,
      attachments: Attachment[],
    ): void => {
      void deps.transport
        .send({ type: "add_thread_message", threadId, markdown, attachments })
        .catch(() => runtime.reportError(SAVE_ERROR_TEXT));
    },
  };
}
