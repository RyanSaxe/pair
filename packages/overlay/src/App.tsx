/**
 * Root component for the Shadow DOM annotation overlay. Orchestrates the
 * explicit OverlaySurface state machine across the dock (host dockActions,
 * icon-only Comment toggle, `+` general note, single Bell inbox with unread
 * indicator, CommandSheet search/curation, anchored SendPopover with optional
 * intents & raw binary uploads), numbered draggable pins, hidden-tab anchor
 * auto-reveal, U/Shift+U unread cycling, and delegated surface rendering.
 */
import type { ReactElement } from "react";
import {
  Suspense,
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type { OverlayConfig } from "@ryansaxe/pair-protocol/overlay-types";
import * as actions from "./actions.ts";
import { scrollAndPulseFindQuery } from "./findJump.ts";
import { measureSelectorBox } from "./anchors.ts";
import { ChunkErrorBoundary } from "./components/ChunkErrorBoundary.tsx";
import { Dock } from "./components/Dock.tsx";
import {
  OverlayInteractionBoxes,
  renderOverlaySurface,
} from "./components/OverlaySurfaces.tsx";
import { countCurrentRouteComments } from "./components/pageComments.ts";
import { PinsLayer, useHostDrawerOpen } from "./components/PinsLayer.tsx";
import { SelectionBar } from "./components/SelectionBar.tsx";
import { TopEdgeConsole } from "./components/TopEdgeConsole.tsx";
import {
  readVisualViewport,
  useSyncVisualViewportVars,
  useVisualViewportSelect,
} from "./viewport.ts";
import type { DockActionRegistry } from "./dockActions.ts";
import type { StageEnv } from "./drawing/stageSession.ts";
import { useCommentMode } from "./hooks/useCommentMode.ts";
import {
  dockEdgeMargin,
  dockSide,
  estimateDockSize,
  resolveEffectiveDockPlace,
  useDockAndHotkeys,
  type DockPlace,
} from "./hooks/useDockPosition.ts";
import { useSafeRect } from "./hooks/useSafeRect.ts";
import {
  useDockActionsState,
  useSendFileUploads,
} from "./hooks/useHostOverlayBridge.ts";
import { useNotifications } from "./hooks/useNotifications.ts";
import { useOverlaySync } from "./hooks/useOverlayState.ts";
import { useHashTarget } from "./hooks/useHashTarget.ts";
import { usePendingOpen } from "./hooks/usePendingOpen.ts";
import { useRoutePath } from "./hooks/useRoutePath.ts";
import { useSelectionAndHighlights } from "./hooks/useSelectionAndHighlights.ts";
import { summarizeUnifiedThreads } from "./hooks/workbenchTypes.ts";
import {
  deriveOverlayPresentation,
  isDockPopoverSurface,
  isEscapeBlockedByNestedControl,
  MODAL_BLOCKED_SURFACES,
  resolveActiveOpenThreadId,
  resolveDefaultMode,
  resolvePulsedId,
  shouldShowOutlineTrigger,
  toDataFlag,
} from "./overlayPresentation.ts";
import type { SubmitUiState } from "./popoverSubmit.ts";
import { attachRouteToAnchor, currentNormalizedRoute } from "./route.ts";
import {
  useOverlayRouteConfig,
  useSidebarOpenAttr,
} from "./state/hubHistory.ts";
import {
  countUnifiedInboxItems,
  cycleUnreadNotification,
  notificationMatchesThread,
  resolveHubBase,
} from "./state/notifications.ts";
import {
  readHubSwitcherMode,
  resolveSwitcherNextSurface,
} from "./state/hubMode.ts";
import {
  COMMENTS_SURFACE,
  IDLE_SURFACE,
  OUTLINE_SURFACE,
  overlayReducer,
  selectSurfaceFlags,
  SEND_SURFACE,
  SETTINGS_SURFACE,
  UPDATES_SHEET_SURFACE,
  type OverlaySurface,
} from "./state/surface.ts";
import { pickNextPriorityThread } from "./state/threadCycle.ts";
import {
  buildOfflineHandoffText,
  closePopoverDraft,
  filterCurrentPageNotifications,
  handleEscapeAction,
  handleStatusPillAction,
  jumpOnCurrentPage,
  navigateToNotification,
  openFeedbackItem,
  openNewPopoverSurface,
  openReviewSheet,
  resolveInitialOverlaySurface,
  runStageOps,
  smoothJumpToFeedbackItem,
  useMarkPulse,
  useOverlayShortcuts,
  useStagePersistDispatch,
} from "./surfaceActions.ts";
import type { OverlayTransport } from "./transport.ts";
import { ensureWindowGuard } from "./windowGuard.ts";

export interface OverlayAppProps {
  config: OverlayConfig;
  transport: OverlayTransport;
  hostElement: HTMLElement;
  dockActionRegistry?: DockActionRegistry;
}

function computeSelectionDockTop(
  place: DockPlace,
  folded: boolean,
  safeBottom: number,
): number {
  const vp = readVisualViewport();
  if (dockSide(place) !== "bottom") return vp.height - safeBottom;
  const dockH = estimateDockSize(place, folded, vp.surfaceMode === "sheet").h;
  return vp.height - dockEdgeMargin() - safeBottom - dockH;
}

function nowTimestampMs(): number {
  return performance.now();
}

const selectSheetMode = (snap: {
  readonly surfaceMode: "floating" | "sheet";
}): boolean => snap.surfaceMode === "sheet";

const selectViewportLayoutKey = (snap: {
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly left: number;
  readonly coarse: boolean;
  readonly keyboardOpen: boolean;
}): string =>
  `${snap.width}x${snap.height}@${snap.left},${snap.top}:${snap.coarse ? 1 : 0}:${snap.keyboardOpen ? 1 : 0}`;

export function OverlayApp(props: OverlayAppProps): ReactElement {
  const rootRef = useRef<HTMLDivElement | null>(null);
  useSyncVisualViewportVars(rootRef);
  const isSheetMode = useVisualViewportSelect(selectSheetMode);
  useVisualViewportSelect(selectViewportLayoutKey);
  const [surface, dispatch] = useReducer(
    overlayReducer,
    undefined,
    resolveInitialOverlaySurface,
  );
  const [pickMode, setPickMode] = useState(false);
  const [captureMode, setCaptureMode] = useState(false);
  const [popoverSubmitting, setPopoverSubmitting] = useState(false);
  const popoverSubmittingRef = useRef(false);
  const [popoverError, setPopoverError] = useState<string | null>(null);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [hoveredMarkId, setHoveredMarkId] = useState<string | null>(null);
  const [activeWorkbenchThreadId, setActiveWorkbenchThreadId] = useState<
    string | null
  >(null);
  const markPulse = useMarkPulse(650);
  const ignoreDismissUntilRef = useRef(0);
  const guardPageClickUntilRef = useRef(0);
  const openSeqRef = useRef(0);
  const lastUnreadNotifIdRef = useRef<string | null>(null);
  const sendSubmitRef = useRef<(() => void) | null>(null);
  const sheetEscapeRef = useRef<(() => boolean) | null>(null);
  const currentRoute = useRoutePath(props.config.artifactId);
  const hubBase = resolveHubBase(props.config);
  const flags = selectSurfaceFlags(surface);
  const effectiveOpenThreadId = resolveActiveOpenThreadId(
    flags.openThreadId,
    surface.kind,
    activeWorkbenchThreadId,
  );
  const dockActions = useDockActionsState(
    props.config.dockActions,
    props.config.settingsSections,
    props.dockActionRegistry,
  );

  const handleReadOnlyEnabled = useCallback((): void => {
    dispatch({ type: "set_surface", next: IDLE_SURFACE, force: true });
  }, []);
  const {
    readOnlyNotes,
    suppressStatusPill,
    loadedRevision,
    outline,
    sendIntents,
  } = useOverlayRouteConfig(props.config, handleReadOnlyEnabled);
  const defaultNewMode = resolveDefaultMode(readOnlyNotes);
  const safeRect = useSafeRect();
  const sidebarOpenAttr = useSidebarOpenAttr();
  const hostDrawerOpen = useHostDrawerOpen();

  const onAnnotate = useCallback(
    (selector: string, label: string): void => {
      ignoreDismissUntilRef.current = performance.now() + 150;
      setPopoverError(null);
      const route = currentNormalizedRoute(props.config.artifactId);
      openNewPopoverSurface(
        {
          anchor: attachRouteToAnchor(
            { kind: "element", selector, label },
            { currentRoute: route, isProxy: route !== "/" },
          ),
          rect: measureSelectorBox(selector),
          mode: defaultNewMode,
        },
        dispatch,
      );
    },
    [props.config.artifactId, defaultNewMode, setPopoverError],
  );
  const sync = useOverlaySync({
    config: props.config,
    transport: props.transport,
    openThreadId: effectiveOpenThreadId,
    sheetOpen: surface.kind === "sheet",
    readOnlyNotes,
    loadedRevision,
    hostStatus: dockActions.hostStatus,
    onAnnotate,
  });
  const notifications = useNotifications({
    hubBase,
    artifactId: props.config.artifactId,
    refreshSignal: sync.inboxSignal,
  });
  const sendUploads = useSendFileUploads({
    hubBase,
    artifactId: props.config.artifactId,
    transport: props.transport,
  });
  const showOutlineTrigger = shouldShowOutlineTrigger(props.config);

  const routeCtx = { currentRoute, isProxy: sync.isProxy };
  const dispatchWithStagePersist = useStagePersistDispatch({
    config: props.config,
    transport: props.transport,
    dispatch,
    sync,
    readOnlyNotes,
    onError: setPopoverError,
  });
  const env: StageEnv = {
    artifactId: props.config.artifactId,
    apiBase: props.config.apiBase,
    theme: sync.theme,
    feedback: sync.feedback,
    transport: props.transport,
    dispatch: dispatchWithStagePersist,
    readOnlyNotes,
  };
  const ui: SubmitUiState = {
    popoverSubmitting,
    popoverSubmittingRef,
    popoverError,
    sheetError,
    setPopoverSubmitting,
    setPopoverError,
    setSheetError,
  };

  const clearShieldModes = (): void => {
    setPickMode(false);
    setCaptureMode(false);
  };

  const closeOpenPopoverOrDockPanel = (): void => {
    if (surface.kind === "popover" && !surface.minimized) {
      closePopoverDraft(surface, env, sync);
    } else if (isDockPopoverSurface(surface.kind)) {
      dispatch({ type: "set_surface", next: IDLE_SURFACE });
    }
  };

  const toggleShieldMode = (mode: "pick" | "capture"): void => {
    if (MODAL_BLOCKED_SURFACES.has(surface.kind)) return;
    setPopoverError(null);
    setSheetError(null);
    if (mode === "pick") setCaptureMode(false);
    else setPickMode(false);
    if (popoverSubmittingRef.current) return;
    closeOpenPopoverOrDockPanel();
    if (mode === "pick") setPickMode((prev) => !prev);
    else setCaptureMode((prev) => !prev);
  };

  const togglePickMode = (): void => toggleShieldMode("pick");
  const toggleCaptureMode = (): void => toggleShieldMode("capture");

  const [hubMode] = useState(readHubSwitcherMode);
  const switchToSurface = (next: OverlaySurface): void => {
    if (surface.kind === "stage" || surface.kind === "lightbox") return;
    clearShieldModes();
    setSheetError(null);
    setHoveredMarkId(null);
    if (surface.kind === "popover" && !surface.minimized) {
      closePopoverDraft(surface, env, sync);
    }
    dispatch({ type: "set_surface", next });
  };
  const toggleDockPanel = (
    targetKind: "comments" | "outline" | "send",
    targetSurface: OverlaySurface,
  ): void =>
    switchToSurface(surface.kind === targetKind ? IDLE_SURFACE : targetSurface);
  const toggleComments = (): void =>
    toggleDockPanel("comments", COMMENTS_SURFACE);
  const toggleOutline = (): void => {
    if (showOutlineTrigger) toggleDockPanel("outline", OUTLINE_SURFACE);
  };
  const toggleSwitcher = (): void => {
    const next = resolveSwitcherNextSurface(surface, hubMode);
    if (next.kind === "sheet") notifications.refresh();
    switchToSurface(next);
  };
  const toggleSend = (): void => {
    if (!readOnlyNotes) toggleDockPanel("send", SEND_SURFACE);
  };

  const toggleSheet = (): void => {
    if (surface.kind === "stage" || surface.kind === "lightbox") return;
    clearShieldModes();
    if (surface.kind === "sheet" && surface.initialTab !== "updates") {
      setSheetError(null);
      dispatch({ type: "set_surface", next: IDLE_SURFACE });
      return;
    }
    notifications.refresh();
    openReviewSheet({ env, sync, setSheetError });
  };

  const toggleBell = (): void => {
    if (surface.kind === "stage" || surface.kind === "lightbox") return;
    clearShieldModes();
    setSheetError(null);
    if (surface.kind === "sheet" && surface.initialTab === "updates") {
      dispatch({ type: "set_surface", next: IDLE_SURFACE });
      return;
    }
    notifications.refresh();
    sync.markSheetOpened();
    dispatch({ type: "set_surface", next: UPDATES_SHEET_SURFACE });
  };

  const toggleSettings = (): void =>
    switchToSurface(
      surface.kind === "settings" ? IDLE_SURFACE : SETTINGS_SURFACE,
    );

  const jumpToNotification = (
    item: NotificationItem,
    opts?: { autoFocusComposer?: boolean },
  ): void => {
    lastUnreadNotifIdRef.current = item.id;
    const unansweredAskIds = new Set(
      notifications.remoteThreads
        .filter(
          (t) =>
            t.state === "unread" &&
            (t.options.length > 0 || t.messages[0]?.author === "agent") &&
            t.messages.at(-1)?.author !== "reviewer",
        )
        .map((t) => t.id),
    );
    if (item.unread && !notificationMatchesThread(item, unansweredAskIds)) {
      notifications.markRead(item.id);
    }
    if (item.targetId === props.config.artifactId) {
      jumpOnCurrentPage(item, {
        env,
        sync,
        openSeqRef,
        autoFocusComposer: opts?.autoFocusComposer,
      });
      return;
    }
    navigateToNotification(item);
  };

  const cycleUnread = (delta: 1 | -1): void => {
    if (surface.kind === "sheet") {
      window.dispatchEvent(
        new CustomEvent("pair-overlay:workbench-cycle-unread", {
          detail: { delta },
        }),
      );
      return;
    }
    if (MODAL_BLOCKED_SURFACES.has(surface.kind)) return;
    const pageNotifs = filterCurrentPageNotifications(
      notifications.notifications,
      {
        artifactId: props.config.artifactId,
        currentRoute,
        notes: sync.feedback.notes,
        threads: sync.feedback.threads,
      },
    );
    const picked = cycleUnreadNotification(
      pageNotifs,
      lastUnreadNotifIdRef.current,
      { direction: delta > 0 ? "next" : "prev" },
    );
    if (picked) {
      setCaptureMode(false);
      setPopoverError(null);
      jumpToNotification(picked, { autoFocusComposer: false });
      return;
    }
    const nextThread = pickNextPriorityThread({
      threads: sync.feedback.threads,
      unreadThreadIds: sync.unreadThreadIds,
      currentThreadId: flags.openThreadId,
      delta,
      currentRoute,
      artifactId: props.config.artifactId,
    });
    if (!nextThread) return;
    setCaptureMode(false);
    setPopoverError(null);
    openFeedbackItem("thread", nextThread.id, {
      env,
      sync,
      openSeqRef,
      autoFocusComposer: false,
    });
    markPulse.triggerPulse(nextThread.id);
  };

  const cycleThread = (delta: 1 | -1): void => {
    if (MODAL_BLOCKED_SURFACES.has(surface.kind)) return;
    const next = pickNextPriorityThread({
      threads: sync.feedback.threads,
      unreadThreadIds: sync.unreadThreadIds,
      currentThreadId: flags.openThreadId,
      delta,
      currentRoute,
      artifactId: props.config.artifactId,
    });
    if (!next) return;
    clearShieldModes();
    setPopoverError(null);
    openFeedbackItem("thread", next.id, {
      env,
      sync,
      openSeqRef,
      autoFocusComposer: false,
    });
    markPulse.triggerPulse(next.id);
  };

  const pres = deriveOverlayPresentation({
    surface,
    sync,
    flags,
    pickMode,
    captureMode,
    suppressStatusPill,
    sidebarOpen: sidebarOpenAttr === "true",
    isSheetMode,
    outline,
  });

  const prevRouteRef = useRef(currentRoute);
  useEffect(() => {
    if (prevRouteRef.current === currentRoute) return;
    prevRouteRef.current = currentRoute;
    if (isDockPopoverSurface(surface.kind)) {
      dispatch({ type: "set_surface", next: IDLE_SURFACE });
    }
  }, [currentRoute, surface.kind]);

  const triggerDockAction = (
    action: (typeof dockActions.actions)[number],
  ): void => {
    if (MODAL_BLOCKED_SURFACES.has(surface.kind)) return;
    clearShieldModes();
    closeOpenPopoverOrDockPanel();
    dockActions.trigger(action);
  };

  const openGeneralComposer = (): void => {
    clearShieldModes();
    sel.clearSelection();
    window.getSelection()?.removeAllRanges();
    setPopoverError(null);
    const route = currentNormalizedRoute(props.config.artifactId);
    openNewPopoverSurface(
      {
        anchor: attachRouteToAnchor(
          { kind: "page" },
          { currentRoute: route, isProxy: sync.isProxy },
        ),
        rect: { left: 0, top: 0, width: 0, height: 0 },
        mode: defaultNewMode,
        returnToMinimized: pres.activeMinimized,
      },
      dispatch,
    );
  };

  usePendingOpen({
    artifactId: props.config.artifactId,
    feedback: sync.feedback,
    onOpen: (kind, id) => {
      clearShieldModes();
      setPopoverError(null);
      openFeedbackItem(kind, id, { env, sync, openSeqRef });
    },
    onRestoreDraft: (pending) => {
      clearShieldModes();
      setPopoverError(null);
      actions.scrollAnchorIfOffscreen(pending.anchor);
      dispatch({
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
          minimized: false,
        },
      });
    },
  });

  useHashTarget({
    artifactId: props.config.artifactId,
    currentRoute,
    feedback: sync.feedback,
    hydrated: sync.hydrated,
    onOpenItem: (kind, id) => {
      clearShieldModes();
      setPopoverError(null);
      openFeedbackItem(kind, id, { env, sync, openSeqRef });
      markPulse.triggerPulse(id);
    },
    onOpenWorkbenchThread: (threadId) => {
      clearShieldModes();
      setSheetError(null);
      notifications.refresh();
      sync.markSheetOpened();
      dispatch({
        type: "set_surface",
        next: {
          kind: "sheet",
          initialTab: "updates",
          initialThreadId: threadId,
        },
      });
    },
    onFindText: (q) => scrollAndPulseFindQuery(q, props.hostElement),
  });

  const handleOverlayEscape = (): boolean => {
    // Let the picker’s or stage input’s own Escape listener run first.
    if (isEscapeBlockedByNestedControl(props.hostElement, surface)) {
      return false;
    }
    if (pickMode || captureMode) {
      clearShieldModes();
      return true;
    }
    if (
      (surface.kind === "sheet" || surface.kind === "switcher") &&
      sheetEscapeRef.current
    ) {
      return sheetEscapeRef.current();
    }
    setPopoverError(null);
    setSheetError(null);
    if (popoverSubmittingRef.current) return false;
    return handleEscapeAction(surface, env, sync);
  };

  const escapeRef = useRef(handleOverlayEscape);
  useEffect(() => {
    escapeRef.current = handleOverlayEscape;
  });
  useEffect(() => {
    const guard = ensureWindowGuard(props.hostElement.id);
    guard.onEscape = (): boolean => escapeRef.current();
    return (): void => {
      guard.onEscape = null;
    };
  }, [props.hostElement.id, escapeRef]);

  const dock = useDockAndHotkeys({
    artifactId: props.config.artifactId,
    hostElement: props.hostElement,
    dockActions: dockActions.actions,
    onTriggerDockAction: triggerDockAction,
    onEscape: handleOverlayEscape,
    onToggleComment: () => {
      if (surface.kind === "stage" || surface.kind === "lightbox") return;
      togglePickMode();
    },
    onToggleCapture: toggleCaptureMode,
    onToggleOutline: showOutlineTrigger ? toggleOutline : undefined,
    onToggleComments: toggleComments,
    onToggleSwitcher: toggleSwitcher,
    onToggleBell: toggleBell,
    onToggleSettings: toggleSettings,
    onSendHotkey: () => {
      if (surface.kind === "send") {
        sendSubmitRef.current?.();
        return;
      }
      toggleSend();
    },
    onOpenGeneral: () => {
      if (surface.kind === "stage" || surface.kind === "lightbox") return;
      openGeneralComposer();
    },
  });

  useOverlayShortcuts({
    surface,
    hostElement: props.hostElement,
    onToggleSheet: toggleSheet,
    onToggleFolded: dock.toggleFolded,
    onCycleThread: cycleThread,
    onCycleUnread: cycleUnread,
  });

  const dismissOpenPopover = (): void => {
    if (isDockPopoverSurface(surface.kind)) {
      setSheetError(null);
      setHoveredMarkId(null);
      dispatch({ type: "set_surface", next: IDLE_SURFACE });
      return;
    }
    if (
      surface.kind === "popover" &&
      !surface.minimized &&
      !popoverSubmittingRef.current
    ) {
      setPopoverError(null);
      closePopoverDraft(surface, env, sync);
    }
  };

  const sel = useSelectionAndHighlights({
    hostElement: props.hostElement,
    ignoreSelectors: props.config.ignoreSelectors,
    notes: sync.feedback.notes,
    threads: sync.feedback.threads,
    activeId: flags.activeId,
    hoveredId: hoveredMarkId,
    pulsedId: resolvePulsedId(markPulse.pulsedMark),
    currentRoute,
    artifactId: props.config.artifactId,
    dismissOutsideEnabled: flags.dismissOutsideEnabled,
    disabled: pres.selectionDisabled,
    captureEnabled: !pickMode && !captureMode,
    onHitItem: (kind, id) => {
      setPopoverError(null);
      openFeedbackItem(kind, id, { env, sync, openSeqRef });
    },
    onDismissOutside: () => {
      if (nowTimestampMs() < ignoreDismissUntilRef.current) return;
      dismissOpenPopover();
    },
    onSelectionCaptured: () => {
      if (
        surface.kind === "popover" &&
        surface.selection.kind === "new" &&
        !surface.minimized &&
        surface.draft.text.trim() === "" &&
        surface.draft.attachments.length === 0
      ) {
        dispatch({
          type: "set_surface",
          next: surface.returnToMinimized ?? IDLE_SURFACE,
        });
      }
    },
  });

  const comment = useCommentMode({
    enabled: pres.commentActive,
    pickMode,
    captureMode,
    allowShiftCapture: pres.allowShiftCapture,
    hostElement: props.hostElement,
    ignoreSelectors: props.config.ignoreSelectors,
    guardClickUntilRef: guardPageClickUntilRef,
    hasHighlightAt: sel.hasHighlightAt,
    onExitPick: () => setPickMode(false),
    onExitCapture: () => setCaptureMode(false),
    onPickElement: (anchor, rect, meta) => {
      ignoreDismissUntilRef.current = nowTimestampMs() + 150;
      setPopoverError(null);
      openNewPopoverSurface(
        {
          anchor: attachRouteToAnchor(anchor, routeCtx),
          rect,
          mode: defaultNewMode,
          returnToMinimized: pres.activeMinimized,
        },
        dispatch,
      );
      if (meta.captureCrop) {
        runStageOps(sync.reportError, (ops) => {
          ops.attachElementCrop(rect, env);
        });
      }
    },
    onPickRegion: (info) => {
      setCaptureMode(false);
      if (surface.kind === "popover" && !surface.minimized) {
        closePopoverDraft(surface, env, sync);
      }
      runStageOps(sync.reportError, (ops) => {
        ops.launchRegionStage(
          { ...info, anchor: attachRouteToAnchor(info.anchor, routeCtx) },
          env,
        );
      });
    },
  });

  const visibleSel = pres.allowSelectionBar ? sel.selection : null;
  const effectiveDockPlace = resolveEffectiveDockPlace(dock.place);
  const selectionDockTop = computeSelectionDockTop(
    effectiveDockPlace,
    dock.folded,
    safeRect.bottom,
  );
  const pageCommentCount = countCurrentRouteComments({
    notes: sync.feedback.notes,
    threads: sync.feedback.threads,
    currentRoute,
    artifactId: props.config.artifactId,
  });
  const sendDraftCount = actions.countSendItems(
    sync.feedback,
    sendUploads.attachments.length,
  );
  const bellUnreadCount = countUnifiedInboxItems({
    threads: summarizeUnifiedThreads({
      remoteThreads: notifications.remoteThreads,
      localThreads: sync.feedback.threads,
      artifactId: props.config.artifactId,
      unreadThreadIds: sync.unreadThreadIds,
    }),
    notifications: notifications.notifications,
  });
  const handoffText = buildOfflineHandoffText({
    title: props.config.title,
    handoffPrompt: props.config.handoffPrompt,
    feedback: sync.feedback,
    summary: sync.summary,
  });

  const chooseSelection = (mode: "note" | "ask"): void => {
    if (!visibleSel) return;
    setPopoverError(null);
    if (surface.kind === "popover" && !surface.minimized) {
      closePopoverDraft(surface, env, sync);
    }
    sel.clearSelection();
    window.getSelection()?.removeAllRanges();
    openNewPopoverSurface(
      {
        anchor: attachRouteToAnchor(visibleSel.anchor, routeCtx),
        rect: visibleSel.rect,
        mode: readOnlyNotes ? "ask" : mode,
        returnToMinimized: pres.activeMinimized,
      },
      dispatch,
    );
  };

  const useDockSelection = Boolean(visibleSel && isSheetMode);

  return (
    <div
      ref={rootRef}
      className="ov-root"
      data-theme={sync.theme}
      data-sidebar-open={sidebarOpenAttr}
      data-host-drawer-open={toDataFlag(hostDrawerOpen)}
    >
      <output className="sr-only" aria-live="polite" aria-atomic="true">
        {pres.liveStatusText}
      </output>
      <OverlayInteractionBoxes
        pickMode={pickMode}
        captureMode={captureMode}
        hoverRect={comment.hoverRect}
        dragRect={comment.dragRect}
        shieldHandlers={comment.shieldHandlers}
      />
      <PinsLayer
        notes={sync.feedback.notes}
        threads={sync.feedback.threads}
        unreadThreadIds={sync.unreadThreadIds}
        activeId={flags.activeId}
        hoveredId={hoveredMarkId}
        pulsedMark={markPulse.pulsedMark}
        currentRoute={currentRoute}
        artifactId={props.config.artifactId}
        safeBottom={safeRect.bottom}
        keyForId={actions.stableItemKey}
        hidden={flags.pinsHidden}
        onHoverItem={setHoveredMarkId}
        onSelect={(kind, id) => {
          setPopoverError(null);
          openFeedbackItem(kind, id, { env, sync, openSeqRef });
        }}
        onOpenGroup={(filterIds) => {
          setPopoverError(null);
          dispatch({
            type: "set_surface",
            next: { kind: "comments", filterIds },
          });
        }}
      />
      {visibleSel && !useDockSelection && (
        <SelectionBar
          rect={visibleSel.rect}
          readOnlyNotes={readOnlyNotes}
          dockTop={selectionDockTop}
          onChoose={chooseSelection}
        />
      )}
      <ChunkErrorBoundary
        resetKey={surface.kind}
        onChunkError={() => {
          dispatch({ type: "set_surface", next: IDLE_SURFACE });
          sync.reportError(pres.chunkErrMsg);
        }}
      >
        <Suspense fallback={null}>
          {renderOverlaySurface(surface, {
            artifactTitle: props.config.title,
            hubBase,
            hostElement: props.hostElement,
            namespace: props.config.namespace,
            scopeLabel: props.config.scopeLabel,
            revisionLabel: props.config.revisionLabel,
            revisionHrefTemplate: props.config.revisionHrefTemplate,
            hideRevisionFooter: props.config.hideRevisionFooter,
            enableHubsTab: hubMode === "workbench",
            readOnlyNotes,
            outline,
            env,
            sync,
            ui,
            currentRoute,
            notifications,
            sendSubmitRef,
            sheetEscapeRef,
            settingsSections: dockActions.settingsSections,
            onSettingChange: dockActions.triggerSettingChange,
            sendState: {
              sendIntents,
              liveness: props.config.liveness,
              handoffText,
              attachments: sendUploads.attachments,
              uploadState: sendUploads.uploadState,
              uploadError: sendUploads.uploadError,
              onUploadFiles: sendUploads.uploadFiles,
              onUpsertAttachment: sendUploads.upsertAttachment,
              onRemoveAttachment: sendUploads.removeAttachment,
              onClearAttachments: sendUploads.clearAttachments,
              onClearUploadError: sendUploads.clearUploadError,
            },
            dockLayout: {
              place: effectiveDockPlace,
              folded: dock.folded,
              safe: safeRect,
            },
            onJumpNotification: jumpToNotification,
            onRunStageOps: (fn) => runStageOps(sync.reportError, fn),
            onClosePopover: (pop) => closePopoverDraft(pop, env, sync),
            onOpenFeedbackItem: (kind, id) => {
              openFeedbackItem(kind, id, { env, sync, openSeqRef });
              markPulse.triggerPulse(id);
            },
            onJumpPageComment: (kind, id) => {
              setPopoverError(null);
              smoothJumpToFeedbackItem(kind, id, {
                env,
                sync,
                openSeqRef,
                onPulseMark: markPulse.triggerPulse,
              });
            },
            onHoverMark: setHoveredMarkId,
            activeMarkId: flags.activeId,
            onActiveThreadChange: setActiveWorkbenchThreadId,
          })}
        </Suspense>
      </ChunkErrorBoundary>
      <TopEdgeConsole
        status={pres.consoleStatus}
        hidden={pres.hideConsole}
        openThreadId={effectiveOpenThreadId}
        onStatusAction={(action) =>
          handleStatusPillAction(action, {
            env,
            sync,
            openSeqRef,
            onCancelPick: () => setPickMode(false),
            onCancelCapture: () => setCaptureMode(false),
          })
        }
        onDismissWake={sync.dismissWake}
        onRetryWake={sync.retryWake}
      />
      {flags.dockVisible && !dockActions.dockHidden && (
        <Dock
          place={dock.place}
          folded={dock.folded}
          reviewCount={sendDraftCount}
          bellUnreadCount={bellUnreadCount}
          pageCommentCount={pageCommentCount}
          commentMode={pickMode}
          captureMode={captureMode}
          showOutline={showOutlineTrigger}
          outlineOpen={surface.kind === "outline"}
          outlineKind={pres.outlineKind}
          outlineIsPast={pres.outlineIsPast}
          commentsOpen={surface.kind === "comments"}
          switcherOpen={surface.kind === "switcher"}
          hideSwitcherButton={hubMode === "workbench"}
          settingsOpen={surface.kind === "settings"}
          selectionMode={useDockSelection}
          hideTooltips={pres.hideDockTooltips}
          busyTone={pres.consoleBusyTone}
          dockActions={dockActions.actions}
          readOnlyNotes={readOnlyNotes}
          safe={safeRect}
          onPlaceChange={dock.setPlace}
          onToggleFold={dock.toggleFolded}
          onGuardPageClick={(ms) => {
            guardPageClickUntilRef.current = performance.now() + ms;
          }}
          onTriggerDockAction={triggerDockAction}
          onToggleComment={togglePickMode}
          onToggleCapture={toggleCaptureMode}
          onToggleOutline={toggleOutline}
          onToggleComments={toggleComments}
          onToggleSwitcher={toggleSwitcher}
          onOpenGeneral={openGeneralComposer}
          onOpenBell={() => {
            if (surface.kind === "sheet") {
              switchToSurface(IDLE_SURFACE);
              return;
            }
            notifications.refresh();
            if (bellUnreadCount > 0) {
              sync.markSheetOpened();
              switchToSurface(UPDATES_SHEET_SURFACE);
            } else {
              openReviewSheet({ env, sync, setSheetError });
            }
          }}
          onOpenSettings={toggleSettings}
          onOpenSend={toggleSend}
          onOpenOverflow={dismissOpenPopover}
          onChooseSelection={chooseSelection}
          onCancelSelection={() => {
            sel.clearSelection();
            window.getSelection()?.removeAllRanges();
          }}
        />
      )}
    </div>
  );
}
