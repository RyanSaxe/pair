/** Root component for the Shadow DOM annotation overlay. */
import type { ReactElement } from "react";
import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type { OverlayConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { measureSelectorBox } from "./anchors.ts";
import { Dock } from "./dock/Dock.tsx";
import {
  createDockStore,
  useActiveDockSlot,
  useDockStore,
} from "./dock/dockMachine.ts";
import { useSafeRect } from "./dock/safeRect.ts";
import { NavProgressBar } from "./components/NavProgressBar.tsx";
import { SelectionBar } from "./components/SelectionBar.tsx";
import {
  OverlayInteractionBoxes,
  SurfaceHost,
} from "./components/SurfaceHost.tsx";
import { createConsoleStore } from "./console/consoleMachine.ts";
import { TopEdgeConsole } from "./console/TopEdgeConsole.tsx";
import * as stageOps from "./drawing/stageSession.ts";
import { scrollAndPulseFindQuery } from "./highlights.ts";
import { useDockActionsState, type DockActionRegistry } from "./hostBridge.ts";
import {
  useHostDrawerOpen,
  usePinEngineLifecycle,
} from "./hooks/usePinLifecycle.ts";
import { usePointerLifecycle } from "./hooks/usePointerLifecycle.ts";
import {
  useHubUnseenSummary,
  useInboxDataSync,
} from "./hooks/useWorkbenchLifecycle.ts";
import {
  useHashTarget,
  useHostModalCommands,
  useOverlayRouteConfig,
  useOverlayShortcuts,
  usePageImageLightbox,
  usePendingOpen,
  useSendFileUploads,
  useSidebarOpenAttr,
} from "./hooks/useOverlayEffects.ts";
import {
  useCloseDockPopoverOnRouteChange,
  useMarkOutlineSeen,
  useOverlaySyncRuntime,
  useWindowEscapeGuard,
} from "./hooks/useSurfaceLifecycle.ts";
import { countCurrentRouteComments } from "./pins/pageComments.ts";
import { createPinEngine } from "./pins/pinEngine.ts";
import { PinsLayer } from "./pins/PinsLayer.tsx";
import { createPointerStore } from "./targeting/pointerMachine.ts";
import {
  isSummaryOnlyNotification,
  navigateToNotification,
  useRoutePath,
} from "./lib/navigation.ts";
import {
  attachRouteToAnchor,
  currentNormalizedRoute,
  filterItemsByRevision,
  navigateHostOrAssign,
} from "./route.ts";
import {
  countUnifiedInboxItems,
  isOriginRelativeHref,
  notificationMatchesThread,
  resolveHubBase,
} from "./state/notifications.ts";
import { summarizeUnifiedThreads } from "./workbench/workbenchModel.ts";
import {
  createWorkbenchStore,
  type WorkbenchStore,
} from "./workbench/workbenchStore.ts";
import { toggleDockSlotEdge } from "./state/overlayPrefs.ts";
import {
  pickNextUnreadOrWaitingTarget,
  type UnreadJumpScope,
} from "./state/threadCycle.ts";
import {
  countSendItems,
  createOverlayCommands,
  openNewPopoverSurface,
  scrollAnchorIfOffscreen,
  type OverlayCommands,
} from "./store/commands.ts";
import {
  COMMENTS_SURFACE,
  COMPARE_SURFACE,
  createOverlayStore,
  HUBS_SHEET_SURFACE,
  IDLE_SURFACE,
  isDockPopoverSurface,
  MODAL_BLOCKED_SURFACES,
  OUTLINE_SURFACE,
  OverlayStoreContext,
  SEND_SURFACE,
  SETTINGS_SURFACE,
  SHORTCUTS_SETTINGS_SURFACE,
  stableItemKey,
  UPDATES_SHEET_SURFACE,
  type OverlayState,
  type OverlayStore,
  type OverlaySurface,
} from "./store/overlayStore.ts";
import {
  deriveOverlayPresentation,
  isEscapeBlockedByNestedControl,
  resolveDefaultMode,
  resolveOutlineBadgeState,
  selectDerivedStatus,
  selectSheetMode,
  selectViewportLayoutKey,
  shouldShowOutlineTrigger,
  toDataFlag,
} from "./store/presentation.ts";
import {
  createOverlaySyncRuntime,
  type OverlaySyncRuntime,
} from "./store/syncEffects.ts";
import type { OverlayTransport } from "./transport.ts";
import {
  useSyncVisualViewportVars,
  useVisualViewportSelect,
} from "./viewport.ts";

export interface OverlayAppProps {
  config: OverlayConfig;
  transport: OverlayTransport;
  hostElement: HTMLElement;
  dockActionRegistry?: DockActionRegistry;
}

interface OverlayKernel {
  readonly store: OverlayStore;
  readonly runtime: OverlaySyncRuntime;
  readonly commands: OverlayCommands;
}

function createOverlayKernel(props: OverlayAppProps): OverlayKernel {
  const store = createOverlayStore(props.config);
  const runtime = createOverlaySyncRuntime({
    store,
    config: props.config,
    transport: props.transport,
    onAnnotate: () => undefined,
  });
  const commands = createOverlayCommands({
    store,
    runtime,
    config: props.config,
    transport: props.transport,
  });
  return { store, runtime, commands };
}

interface AppControllerDeps {
  readonly props: OverlayAppProps;
  readonly kernel: OverlayKernel;
  readonly workbenchStore: WorkbenchStore;
  readonly state: OverlayState;
  readonly readOnlyNotes: boolean;
  readonly showOutlineTrigger: boolean;
  readonly notifications: ReturnType<typeof useInboxDataSync>;
  readonly hubsSummary: ReturnType<typeof useHubUnseenSummary>;
  readonly dockActions: ReturnType<typeof useDockActionsState>;
}

function isNavigableThreadHref(
  href: string | null | undefined,
): href is string {
  return Boolean(
    href && isOriginRelativeHref(href) && !href.startsWith("/?inbox=1"),
  );
}

function createAppController(deps: AppControllerDeps) {
  const { props, kernel, state, readOnlyNotes, notifications, hubsSummary } =
    deps;
  const { store, runtime, commands } = kernel;
  const { surface, surfaceFlags } = state;

  const clearShieldModes = (): void =>
    store.patch({ pickMode: false, captureMode: false });

  const closeOpenPopoverOrDockPanel = (): void => {
    if (surface.kind === "popover") {
      commands.closePopover(surface, readOnlyNotes);
    } else if (isDockPopoverSurface(surface.kind)) {
      store.dispatch({ type: "set_surface", next: IDLE_SURFACE });
    }
  };

  const toggleShieldMode = (mode: "pick" | "capture"): void => {
    if (MODAL_BLOCKED_SURFACES.has(surface.kind)) return;
    store.patch({ popoverError: null, sheetError: null });
    if (commands.isSubmitting()) return;
    closeOpenPopoverOrDockPanel();
    store.patch(
      mode === "pick"
        ? { pickMode: !state.pickMode, captureMode: false }
        : { pickMode: false, captureMode: !state.captureMode },
    );
  };

  const switchToSurface = (next: OverlaySurface): void => {
    if (surface.kind === "stage" || surface.kind === "lightbox") return;
    store.patch({
      pickMode: false,
      captureMode: false,
      sheetError: null,
      hoveredMarkId: null,
    });
    if (surface.kind === "popover") {
      commands.closePopover(surface, readOnlyNotes);
    }
    store.dispatch({ type: "set_surface", next });
  };

  const toggleDockPanel = (
    targetKind: "comments" | "outline" | "send",
    targetSurface: OverlaySurface,
  ): void =>
    switchToSurface(surface.kind === targetKind ? IDLE_SURFACE : targetSurface);

  const openUpdatesSheetOn = (focus: {
    initialThreadId?: string;
    initialNotificationId?: string;
  }): void => {
    notifications.refresh();
    runtime.markSheetOpened();
    store.dispatch({
      type: "set_surface",
      next: { kind: "sheet", initialTab: "updates", ...focus },
    });
  };

  const markMatchingNotificationsRead = (threadId: string): void => {
    const ids = new Set([threadId]);
    for (const notif of notifications.notifications) {
      if (notif.unread && notificationMatchesThread(notif, ids)) {
        notifications.markRead(notif.id);
      }
    }
  };

  const jumpToNotification = (
    item: NotificationItem,
    opts?: { autoFocusComposer?: boolean },
  ): void => {
    if (item.unread) notifications.markRead(item.id);
    if (item.targetId === props.config.artifactId) {
      commands.jumpOnCurrentPage(item, opts?.autoFocusComposer);
      return;
    }
    navigateToNotification(item);
  };

  const cycleUnread = (scope: UnreadJumpScope): void => {
    if (surface.kind === "sheet") {
      deps.workbenchStore.triggerCycleUnread(scope);
      return;
    }
    if (MODAL_BLOCKED_SURFACES.has(surface.kind)) return;
    const picked = pickNextUnreadOrWaitingTarget({
      remoteThreads: notifications.remoteThreads,
      localThreads: state.feedback.threads,
      unreadThreadIds: state.unreadThreadIds,
      notifications: notifications.notifications,
      currentTargetId: props.config.artifactId,
      currentThreadId: surfaceFlags.openThreadId,
      scope,
    });
    if (!picked) return;
    store.patch({ pickMode: false, captureMode: false, popoverError: null });
    if (picked.kind === "notification") {
      if (isSummaryOnlyNotification(picked.notification)) {
        openUpdatesSheetOn({ initialNotificationId: picked.notification.id });
      } else {
        jumpToNotification(picked.notification, { autoFocusComposer: false });
      }
      return;
    }
    markMatchingNotificationsRead(picked.threadId);
    if (picked.isLocal && !picked.isExternal) {
      commands.openFeedbackItem("thread", picked.threadId, {
        autoFocusComposer: false,
      });
      return;
    }
    if (isNavigableThreadHref(picked.href)) {
      navigateHostOrAssign(picked.href);
      return;
    }
    openUpdatesSheetOn({ initialThreadId: picked.threadId });
  };

  const handleEscape = (trySheetEscape: () => boolean | undefined): boolean => {
    if (isEscapeBlockedByNestedControl(props.hostElement, surface)) {
      return false;
    }
    if (state.pickMode || state.captureMode) {
      clearShieldModes();
      return true;
    }
    if (surface.kind === "sheet" || surface.kind === "comments") {
      const handled = trySheetEscape();
      if (handled !== undefined) return handled;
    }
    store.patch({ popoverError: null, sheetError: null });
    if (commands.isSubmitting()) return false;
    return commands.handleEscape(readOnlyNotes);
  };

  const dismissOpenPopover = (): void => {
    if (isDockPopoverSurface(surface.kind)) {
      store.patch({ sheetError: null, hoveredMarkId: null });
      store.dispatch({ type: "set_surface", next: IDLE_SURFACE });
      return;
    }
    if (surface.kind === "popover" && !commands.isSubmitting()) {
      store.patch({ popoverError: null });
      commands.closePopover(surface, readOnlyNotes);
    }
  };

  const toggleSheet = (): void => {
    if (surface.kind === "stage" || surface.kind === "lightbox") return;
    clearShieldModes();
    if (surface.kind === "sheet" && surface.initialTab !== "updates") {
      store.patch({ sheetError: null });
      store.dispatch({ type: "set_surface", next: IDLE_SURFACE });
      return;
    }
    notifications.refresh();
    commands.openReviewSheet();
  };

  const toggleBell = (): void => {
    if (surface.kind === "stage" || surface.kind === "lightbox") return;
    store.patch({ pickMode: false, captureMode: false, sheetError: null });
    if (surface.kind === "sheet" && surface.initialTab === "updates") {
      store.dispatch({ type: "set_surface", next: IDLE_SURFACE });
      return;
    }
    notifications.refresh();
    runtime.markSheetOpened();
    store.dispatch({ type: "set_surface", next: UPDATES_SHEET_SURFACE });
  };

  return {
    clearShieldModes,
    switchToSurface,
    togglePickMode: (): void => toggleShieldMode("pick"),
    toggleCaptureMode: (): void => toggleShieldMode("capture"),
    toggleComments: (): void => toggleDockPanel("comments", COMMENTS_SURFACE),
    toggleOutline: (): void => {
      if (deps.showOutlineTrigger) toggleDockPanel("outline", OUTLINE_SURFACE);
    },
    toggleSwitcher: (): void => {
      if (surface.kind === "sheet" && surface.initialTab === "hubs") {
        switchToSurface(IDLE_SURFACE);
        return;
      }
      notifications.refresh();
      hubsSummary.refresh();
      switchToSurface(HUBS_SHEET_SURFACE);
    },
    toggleSend: (): void => {
      if (!readOnlyNotes) toggleDockPanel("send", SEND_SURFACE);
    },
    toggleSheet,
    toggleBell,
    toggleSettings: (): void =>
      switchToSurface(
        surface.kind === "settings" ? IDLE_SURFACE : SETTINGS_SURFACE,
      ),
    toggleShortcuts: (): void =>
      switchToSurface(
        surface.kind === "settings" && surface.initialTab === "shortcuts"
          ? IDLE_SURFACE
          : SHORTCUTS_SETTINGS_SURFACE,
      ),
    triggerDockAction: (
      action: (typeof deps.dockActions.actions)[number],
    ): void => {
      if (MODAL_BLOCKED_SURFACES.has(surface.kind)) return;
      clearShieldModes();
      closeOpenPopoverOrDockPanel();
      deps.dockActions.trigger(action);
    },
    openUpdatesSheetOn,
    markMatchingNotificationsRead,
    jumpToNotification,
    cycleUnread,
    handleEscape,
    dismissOpenPopover,
  };
}

export function OverlayApp(props: OverlayAppProps): ReactElement {
  const [kernel] = useState(() => createOverlayKernel(props));
  const [dockStore] = useState(() => createDockStore(props.config.artifactId));
  const [consoleStore] = useState(() => createConsoleStore());
  const [workbenchStore] = useState(() => createWorkbenchStore());
  const [pointerStore] = useState(() => createPointerStore());
  const [pinEngine] = useState(() => createPinEngine());
  const { store, runtime, commands } = kernel;
  const state = useSyncExternalStore(
    store.subscribe,
    store.getState,
    store.getState,
  );
  const { surface, surfaceFlags: flags } = state;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const bindRootRef = useSyncVisualViewportVars(rootRef);
  const isSheetMode = useVisualViewportSelect(selectSheetMode);
  useVisualViewportSelect(selectViewportLayoutKey);

  const ignoreDismissUntilRef = useRef(0);
  const guardPageClickUntilRef = useRef(0);
  const sendSubmitRef = useRef<(() => void) | null>(null);
  const sheetEscapeRef = useRef<(() => boolean) | null>(null);

  const currentRoute = useRoutePath(props.config.artifactId);
  const hubBase = resolveHubBase(props.config);
  const dockActions = useDockActionsState(
    props.config.dockActions,
    props.config.settingsSections,
    props.dockActionRegistry,
  );
  useHostModalCommands(props.dockActionRegistry, store.dispatch);

  const handleReadOnlyEnabled = useCallback((): void => {
    store.dispatch({ type: "set_surface", next: IDLE_SURFACE, force: true });
  }, [store]);
  const routeCfg = useOverlayRouteConfig(props.config, handleReadOnlyEnabled);
  const { readOnlyNotes, loadedRevision, outline } = routeCfg;

  const safeRect = useSafeRect();
  const sidebarOpenAttr = useSidebarOpenAttr();
  const hostDrawerOpen = useHostDrawerOpen();

  const onAnnotate = useCallback(
    (selector: string, label: string): void => {
      ignoreDismissUntilRef.current = performance.now() + 150;
      store.patch({ popoverError: null });
      const route = currentNormalizedRoute(props.config.artifactId);
      openNewPopoverSurface(
        {
          anchor: attachRouteToAnchor(
            { kind: "element", selector, label },
            { currentRoute: route, isProxy: route !== "/" },
          ),
          rect: measureSelectorBox(selector),
          mode: resolveDefaultMode(readOnlyNotes),
        },
        store.dispatch,
      );
    },
    [props.config.artifactId, readOnlyNotes, store],
  );
  useOverlaySyncRuntime(runtime, { loadedRevision, onAnnotate });

  const derived = selectDerivedStatus({
    state,
    config: props.config,
    loadedRevision,
    readOnlyNotes,
    hostStatus: dockActions.hostStatus,
  });
  const notifications = useInboxDataSync({
    hubBase,
    artifactId: props.config.artifactId,
    refreshSignal: derived.inboxSignal,
  });
  const hubsSummary = useHubUnseenSummary({
    hubBase,
    currentArtifactId: props.config.artifactId,
    refreshSignal: derived.hubsSignal,
  });
  const sendUploads = useSendFileUploads({
    hubBase,
    artifactId: props.config.artifactId,
    transport: props.transport,
  });

  const showOutlineTrigger = shouldShowOutlineTrigger(props.config, outline);
  useMarkOutlineSeen(outline);
  const outlineBadge = resolveOutlineBadgeState(outline);

  const ctrl = createAppController({
    props,
    kernel,
    workbenchStore,
    state,
    readOnlyNotes,
    showOutlineTrigger,
    notifications,
    hubsSummary,
    dockActions,
  });

  const handleEscape = (): boolean =>
    ctrl.handleEscape(() => sheetEscapeRef.current?.());

  const pres = deriveOverlayPresentation({
    surface,
    statusPill: derived.statusPill,
    flags,
    pickMode: state.pickMode,
    captureMode: state.captureMode,
    suppressStatusPill: routeCfg.suppressStatusPill,
    sidebarOpen: sidebarOpenAttr === "true",
    isSheetMode,
    outline,
  });

  useCloseDockPopoverOnRouteChange(currentRoute, surface.kind, () =>
    store.dispatch({ type: "set_surface", next: IDLE_SURFACE }),
  );
  useWindowEscapeGuard(props.hostElement.id, handleEscape);
  usePageImageLightbox({
    enabled: !state.isProxy,
    surface,
    pickMode: state.pickMode,
    captureMode: state.captureMode,
    dispatch: store.dispatch,
  });

  usePendingOpen({
    artifactId: props.config.artifactId,
    feedback: state.feedback,
    onOpen: (kind, id) => {
      store.patch({ pickMode: false, captureMode: false, popoverError: null });
      commands.openFeedbackItem(kind, id);
    },
    onRestoreDraft: (pending) => {
      store.patch({ pickMode: false, captureMode: false, popoverError: null });
      scrollAnchorIfOffscreen(pending.anchor);
      store.dispatch({
        type: "set_surface",
        next: {
          kind: "popover",
          selection: {
            kind: "new",
            mode: pending.mode,
            anchor: pending.anchor,
            rect: pending.rect,
          },
          draft: pending.draft,
        },
      });
    },
  });

  useHashTarget({
    artifactId: props.config.artifactId,
    currentRoute,
    feedback: state.feedback,
    hydrated: state.hydrated,
    onOpenItem: (kind, id) => {
      store.patch({ pickMode: false, captureMode: false, popoverError: null });
      commands.openFeedbackItem(kind, id);
    },
    onOpenWorkbenchThread: (threadId) => {
      store.patch({ pickMode: false, captureMode: false, sheetError: null });
      ctrl.openUpdatesSheetOn({ initialThreadId: threadId });
    },
    onFindText: (q) => {
      store.dispatch({
        type: "set_surface",
        next: IDLE_SURFACE,
        onlyIfKind: "sheet",
      });
      scrollAndPulseFindQuery(q, props.hostElement);
    },
  });

  const routeComments = filterItemsByRevision({
    notes: state.feedback.notes,
    threads: state.feedback.threads,
    revision: loadedRevision,
    scopeByRevision: routeCfg.scopeCommentsByRevision,
    readOnlyNotes,
  });
  const pinsActive =
    !flags.pinsHidden &&
    !hostDrawerOpen &&
    (routeComments.notes.length > 0 || routeComments.threads.length > 0);
  usePinEngineLifecycle(pinEngine, {
    notes: routeComments.notes,
    threads: routeComments.threads,
    activeId: flags.activeId,
    hoveredId: state.hoveredMarkId,
    currentRoute,
    artifactId: props.config.artifactId,
    pinsActive,
  });

  const routeCtx = { currentRoute, isProxy: state.isProxy };
  const pointer = usePointerLifecycle({
    store: pointerStore,
    hostElement: props.hostElement,
    ignoreSelectors: props.config.ignoreSelectors,
    commentEnabled: pres.commentActive,
    pickMode: state.pickMode,
    captureMode: state.captureMode,
    allowShiftCapture: pres.allowShiftCapture,
    selectionDisabled: pres.selectionDisabled,
    dismissOutsideEnabled: flags.dismissOutsideEnabled,
    guardClickUntilRef: guardPageClickUntilRef,
    hitTestHighlight: pinEngine.hitTestHighlight,
    onHitHighlight: (kind, id) => {
      store.patch({ popoverError: null });
      commands.openFeedbackItem(kind, id);
    },
    onDismissOutside: () => {
      if (performance.now() < ignoreDismissUntilRef.current) return;
      ctrl.dismissOpenPopover();
    },
    onSelectionCaptured: () => {
      if (
        surface.kind === "popover" &&
        surface.selection.kind === "new" &&
        surface.draft.text.trim() === "" &&
        surface.draft.attachments.length === 0
      ) {
        store.dispatch({ type: "set_surface", next: IDLE_SURFACE });
      }
    },
    onExitPick: () => store.patch({ pickMode: false }),
    onExitCapture: () => store.patch({ captureMode: false }),
    onPickElement: (anchor, rect, meta) => {
      ignoreDismissUntilRef.current = performance.now() + 150;
      store.patch({ popoverError: null });
      openNewPopoverSurface(
        {
          anchor: attachRouteToAnchor(anchor, routeCtx),
          rect,
          mode: resolveDefaultMode(readOnlyNotes),
        },
        store.dispatch,
      );
      if (meta.captureCrop) {
        stageOps.attachElementCrop(rect, commands.buildStageEnv(readOnlyNotes));
      }
    },
    onPickRegion: (info) => {
      store.patch({ captureMode: false });
      if (surface.kind === "popover") {
        commands.closePopover(surface, readOnlyNotes);
      }
      stageOps.launchRegionStage(
        { ...info, anchor: attachRouteToAnchor(info.anchor, routeCtx) },
        commands.buildStageEnv(readOnlyNotes),
      );
    },
  });

  const openGeneralComposer = (): void => {
    store.patch({ pickMode: false, captureMode: false, popoverError: null });
    pointer.clearSelection();
    window.getSelection()?.removeAllRanges();
    const route = currentNormalizedRoute(props.config.artifactId);
    openNewPopoverSurface(
      {
        anchor: attachRouteToAnchor(
          { kind: "page" },
          { currentRoute: route, isProxy: state.isProxy },
        ),
        rect: { left: 0, top: 0, width: 0, height: 0 },
        mode: resolveDefaultMode(readOnlyNotes),
      },
      store.dispatch,
    );
  };

  const dockState = useDockStore(dockStore);
  const activeDockSlot = useActiveDockSlot();
  useOverlayShortcuts({
    surface,
    hostElement: props.hostElement,
    dockActions: dockActions.actions,
    onTriggerDockAction: ctrl.triggerDockAction,
    onEscape: handleEscape,
    onToggleSheet: ctrl.toggleSheet,
    onToggleFolded: () => dockStore.dispatch({ type: "toggle_folded" }),
    onToggleConsoleDrawer: () => consoleStore.triggerShortcut("toggle_drawer"),
    onToggleConsoleTuck: () => consoleStore.triggerShortcut("toggle_tuck"),
    onToggleOrientation: toggleDockSlotEdge,
    onToggleShortcuts: ctrl.toggleShortcuts,
    onToggleComment: () => {
      if (surface.kind !== "stage" && surface.kind !== "lightbox") {
        ctrl.togglePickMode();
      }
    },
    onToggleCapture: ctrl.toggleCaptureMode,
    onToggleOutline: showOutlineTrigger ? ctrl.toggleOutline : undefined,
    onToggleComments: ctrl.toggleComments,
    onToggleSwitcher: ctrl.toggleSwitcher,
    onToggleBell: ctrl.toggleBell,
    onToggleSettings: ctrl.toggleSettings,
    onSendHotkey: () => {
      if (surface.kind === "send") sendSubmitRef.current?.();
      else ctrl.toggleSend();
    },
    onOpenGeneral: () => {
      if (surface.kind !== "stage" && surface.kind !== "lightbox") {
        openGeneralComposer();
      }
    },
    onCycleUnread: ctrl.cycleUnread,
  });

  const visibleSel = pres.allowSelectionBar ? pointer.selection : null;
  const pageCommentCount = countCurrentRouteComments({
    notes: routeComments.notes,
    threads: routeComments.threads,
    currentRoute,
    artifactId: props.config.artifactId,
  });
  const sendDraftCount = countSendItems(
    state.feedback,
    sendUploads.attachments.length,
  );
  const bellUnreadCount = countUnifiedInboxItems({
    threads: summarizeUnifiedThreads({
      remoteThreads: notifications.remoteThreads,
      localThreads: state.feedback.threads,
      artifactId: props.config.artifactId,
      unreadThreadIds: state.unreadThreadIds,
    }),
    notifications: notifications.notifications,
  });
  const chooseSelection = (mode: "note" | "ask"): void => {
    if (!visibleSel) return;
    store.patch({ popoverError: null });
    if (surface.kind === "popover") {
      commands.closePopover(surface, readOnlyNotes);
    }
    pointer.clearSelection();
    window.getSelection()?.removeAllRanges();
    openNewPopoverSurface(
      {
        anchor: attachRouteToAnchor(visibleSel.anchor, routeCtx),
        rect: visibleSel.rect,
        mode: readOnlyNotes ? "ask" : mode,
      },
      store.dispatch,
    );
  };
  const useDockSelection = Boolean(visibleSel && isSheetMode);

  return (
    <OverlayStoreContext.Provider value={store}>
      <div
        ref={bindRootRef}
        className="ov-root"
        data-theme={state.theme}
        data-sidebar-open={sidebarOpenAttr}
        data-host-drawer-open={toDataFlag(hostDrawerOpen)}
      >
        <NavProgressBar />
        <output className="sr-only" aria-live="polite" aria-atomic="true">
          {pres.liveStatusText}
        </output>
        <OverlayInteractionBoxes
          pickMode={state.pickMode}
          captureMode={state.captureMode}
          hoverRect={pointer.hoverRect}
          dragRect={pointer.dragRect}
          shieldHandlers={pointer.shieldHandlers}
        />
        <PinsLayer
          engine={pinEngine}
          notes={routeComments.notes}
          threads={routeComments.threads}
          unreadThreadIds={state.unreadThreadIds}
          activeId={flags.activeId}
          hoveredId={state.hoveredMarkId}
          currentRoute={currentRoute}
          artifactId={props.config.artifactId}
          safeBottom={safeRect.bottom}
          keyForId={stableItemKey}
          hidden={flags.pinsHidden}
          onHoverItem={(hoveredMarkId) => store.patch({ hoveredMarkId })}
          onSelect={(kind, id) => {
            store.patch({ popoverError: null });
            if (kind === "thread") ctrl.markMatchingNotificationsRead(id);
            commands.openFeedbackItem(kind, id);
          }}
          onOpenGroup={(filterIds) => {
            store.patch({ popoverError: null });
            store.dispatch({
              type: "set_surface",
              next: { kind: "comments", filterIds },
            });
          }}
        />
        {visibleSel && !useDockSelection && (
          <SelectionBar
            rect={visibleSel.rect}
            readOnlyNotes={readOnlyNotes}
            onChoose={chooseSelection}
          />
        )}
        <SurfaceHost
          config={props.config}
          hubBase={hubBase}
          hostElement={props.hostElement}
          transport={props.transport}
          runtime={runtime}
          commands={commands}
          workbenchStore={workbenchStore}
          readOnlyNotes={readOnlyNotes}
          sendDisabledReason={routeCfg.sendDisabledReason}
          sendIntents={routeCfg.sendIntents}
          outline={outline}
          outlineSeenRevisions={outlineBadge.seen}
          routeComments={routeComments}
          currentRoute={currentRoute}
          notifications={notifications}
          sendUploads={sendUploads}
          dockLayout={{
            slot: activeDockSlot,
            folded: dockState.folded,
            safe: safeRect,
          }}
          settingsSections={dockActions.settingsSections}
          dockActions={dockActions.actions}
          sendSubmitRef={sendSubmitRef}
          sheetEscapeRef={sheetEscapeRef}
          handoffText={derived.handoffText}
          activeMarkId={flags.activeId}
          onOpenCompare={() => ctrl.switchToSurface(COMPARE_SURFACE)}
          onSettingChange={dockActions.triggerSettingChange}
          onJumpNotification={ctrl.jumpToNotification}
          onMarkThreadNotificationsRead={ctrl.markMatchingNotificationsRead}
        />
        <TopEdgeConsole
          consoleStore={consoleStore}
          status={pres.consoleStatus}
          idleStatus={derived.idleStatus}
          pastRevision={pres.pastRevision}
          hidden={pres.hideConsole}
          onStatusAction={(action) =>
            commands.handleStatusPillAction(action, {
              onCancelPick: () => store.patch({ pickMode: false }),
              onCancelCapture: () => store.patch({ captureMode: false }),
            })
          }
          onDismissWake={runtime.dismissWake}
          onRetryWake={runtime.retryWake}
          onPingRun={(runId) => props.transport.pingRun?.(runId)}
        />
        <Dock
          dockStore={dockStore}
          dockHidden={dockActions.dockHidden}
          frameSelector={props.config.frameSelector}
          frameEdges={props.config.frameEdges}
          reviewCount={sendDraftCount}
          bellUnreadCount={bellUnreadCount}
          hubsUpdateCount={hubsSummary.updateCount}
          pageCommentCount={pageCommentCount}
          showOutline={showOutlineTrigger}
          outlineKind={pres.outlineKind}
          outlineIsPast={pres.outlineIsPast}
          outlineBadgeCount={outlineBadge.badgeCount}
          selectionMode={useDockSelection}
          hideTooltips={pres.hideDockTooltips}
          dockActions={dockActions.actions}
          readOnlyNotes={readOnlyNotes}
          onGuardPageClick={(ms) => {
            guardPageClickUntilRef.current = performance.now() + ms;
          }}
          onTriggerDockAction={ctrl.triggerDockAction}
          onToggleComment={ctrl.togglePickMode}
          onToggleCapture={ctrl.toggleCaptureMode}
          onToggleOutline={ctrl.toggleOutline}
          onToggleComments={ctrl.toggleComments}
          onToggleSwitcher={ctrl.toggleSwitcher}
          onOpenGeneral={openGeneralComposer}
          onOpenBell={() => {
            if (surface.kind === "sheet") {
              ctrl.switchToSurface(IDLE_SURFACE);
              return;
            }
            notifications.refresh();
            if (bellUnreadCount > 0) {
              runtime.markSheetOpened();
              ctrl.switchToSurface(UPDATES_SHEET_SURFACE);
            } else {
              commands.openReviewSheet();
            }
          }}
          onOpenSettings={ctrl.toggleSettings}
          onOpenSend={ctrl.toggleSend}
          onOpenOverflow={ctrl.dismissOpenPopover}
          onChooseSelection={chooseSelection}
          onCancelSelection={() => {
            pointer.clearSelection();
            window.getSelection()?.removeAllRanges();
          }}
        />
      </div>
    </OverlayStoreContext.Provider>
  );
}
