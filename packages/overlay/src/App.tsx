import {
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactElement,
  useState,
} from "react";
import type { OverlayConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { createConsoleStore } from "./console/consoleMachine.ts";
import { nextCalmClockDelayMs } from "./console/statusModel.ts";
import { frameSeamEdgeToSlot } from "./dock/dockGeometry.ts";
import {
  createDockStore,
  useDockStore,
  useSafeRect,
} from "./dock/dockMachine.ts";
import { useActiveDockSlot } from "./state/overlayPrefs.ts";
import { scrollAndPulseFindQuery } from "./highlights.ts";
import {
  useHashTarget,
  useHostModalCommands,
  usePendingOpen,
  useCloseDockPopoverOnRouteChange,
  useMarkOutlineSeen,
  useOverlayShortcuts,
  useOverlaySyncRuntime,
  usePageImageLightbox,
  useSyncVisualViewportVars,
  useWindowEscapeGuard,
  useOverlayRouteConfig,
  useSidebarOpen,
} from "./hooks/useOverlayEffects.ts";
import {
  useHubUnseenSummary,
  useInboxDataSync,
} from "./hooks/useLivePagePreview.ts";
import {
  useDockActionsState,
  useHostDrawerOpen,
  type DockActionRegistry,
} from "./hostBridge.ts";
import { useRoutePath } from "./lib/navigation.ts";
import { createOverlayActions } from "./overlayActions.ts";
import {
  type OverlayContextValue,
  OverlayContext,
  useSendFileUploads,
} from "./OverlayContext.tsx";
import {
  createPinEngine,
  countCurrentRouteComments,
} from "./pins/pinEngine.ts";
import {
  filterItemsByRevision,
  attachRouteToAnchor,
  currentNormalizedRoute,
} from "./route.ts";
import { readLiveClock, useCalmClock } from "./state/liveClock.ts";
import {
  countActionableActivity,
  hasDeliveryFailureActivity,
  resolveHubBase,
} from "./state/notifications.ts";
import { resolveOutlineBadgeState } from "./state/seenStore.ts";
import {
  createSurfaceTransitionStore,
  useSurfaceTransition,
} from "./state/surfaceStack.ts";
import { useNoteDeleteUndoToast } from "./state/undoStore.ts";
import { scrollAnchorIfOffscreen } from "./store/anchorReveal.ts";
import { createOverlayCommands } from "./store/commands.ts";
import { bindBidirectionalThreadDraftSync } from "./store/draftSync.ts";
import {
  shouldShowOutlineTrigger,
  createOverlaySyncRuntime,
} from "./store/syncEffects.ts";
import {
  createOverlayStore,
  IDLE_SURFACE,
  isUntouchedNewPopover,
  OverlayStoreContext,
  stableItemKey,
} from "./store/overlayStore.ts";
import {
  selectDerivedStatus,
  deriveOverlayPresentation,
  selectViewportLayoutKey,
  toDataFlag,
  countEffectiveSendItems,
} from "./store/presentation.ts";
import { createPointerStore } from "./targeting/domTarget.ts";
import type { OverlayTransport } from "./transport.ts";
import { createFileUploader } from "./state/fileUpload.ts";
import {
  createWorkbenchStore,
  sheetOpenKey,
} from "./workbench/workbenchStore.ts";
import { measureSelectorBox } from "./anchors.ts";
import {
  NavProgressBar,
  SelectionBar,
  OverlayInteractionBoxes,
  SurfaceHost,
} from "./components/SurfaceHost.tsx";
import { TopEdgeConsole } from "./console/TopEdgeConsole.tsx";
import { Dock } from "./dock/Dock.tsx";
import * as stageOps from "./drawing/stageSession.ts";
import { usePinEngineLifecycle } from "./hooks/usePinLifecycle.ts";
import { usePointerLifecycle } from "./hooks/usePointerLifecycle.ts";
import { PinsLayer } from "./pins/PinsLayer.tsx";
import { toggleDockSlotEdge } from "./state/overlayPrefs.ts";
import {
  readVisualViewport,
  useSurfaceMode,
  useVisualViewportSelect,
} from "./viewport.ts";
import { summarizeUnifiedThreads } from "./workbench/workbenchModel.ts";

interface OverlayAppProps {
  readonly config: OverlayConfig;
  readonly transport: OverlayTransport;
  readonly hostElement: HTMLElement;
  readonly dockActionRegistry: DockActionRegistry;
}

type OverlayKernel = ReturnType<typeof createOverlayKernel>;

function createOverlayKernel({ config, transport }: OverlayAppProps) {
  const store = createOverlayStore(config);
  const runtime = createOverlaySyncRuntime({ store, config, transport });
  const workbenchStore = createWorkbenchStore();
  const surfaceTransitionStore = createSurfaceTransitionStore(
    store.getState().surface.kind,
  );
  const syncOverlayDerived = (): void => {
    const { surface } = store.getState();
    const vp = readVisualViewport();
    surfaceTransitionStore.syncKind(surface.kind, {
      isNarrow: vp.narrow,
      isSheetMode: vp.surfaceMode === "sheet",
    });
    if (surface.kind !== "sheet") return;
    workbenchStore.syncOpenSession({
      openKey: sheetOpenKey(surface),
      initialTab: surface.initialTab,
      initialThreadId: surface.initialThreadId,
      initialNotificationId: surface.initialNotificationId,
      pendingReplyDraft: surface.pendingReplyDraft,
    });
  };
  bindBidirectionalThreadDraftSync({
    artifactId: config.artifactId,
    overlayStore: store,
    workbenchStore,
  });
  syncOverlayDerived();
  store.subscribe(syncOverlayDerived);
  return {
    store,
    surfaceTransitionStore,
    runtime,
    commands: createOverlayCommands({
      store,
      runtime,
      config,
      transport,
      workbenchStore,
    }),
    dockStore: createDockStore(config.artifactId),
    consoleStore: createConsoleStore(),
    workbenchStore,
    pointerStore: createPointerStore(),
    pinEngine: createPinEngine(),
  };
}

/** Server, route, and dock data behind every surface, plus their actions. */
function useOverlayModel(props: OverlayAppProps, kernel: OverlayKernel) {
  const { config, transport, hostElement } = props;
  const { store, runtime, commands, workbenchStore } = kernel;
  const { artifactId } = config;
  const state = useSyncExternalStore(
    store.subscribe,
    store.getState,
    store.getState,
  );
  const currentRoute = useRoutePath(artifactId);
  const hubBase = resolveHubBase(config);
  const dockActions = useDockActionsState(props.dockActionRegistry);
  useHostModalCommands(props.dockActionRegistry, store);
  const route = useOverlayRouteConfig(config, () =>
    store.dispatch({ type: "set_surface", next: IDLE_SURFACE, force: true }),
  );
  const { readOnlyNotes, loadedRevision } = route;
  const baseNowMs = readLiveClock().nowMs;
  const calmDelayMs = nextCalmClockDelayMs(state.feedback, baseNowMs);
  const calmClock = useCalmClock(
    calmDelayMs === null ? null : baseNowMs + calmDelayMs,
  );
  const undoDelete = useNoteDeleteUndoToast();
  const derived = selectDerivedStatus({
    state,
    config,
    loadedRevision,
    readOnlyNotes,
    hostStatus: dockActions.hostStatus,
    undoDelete,
    nowMs: calmClock.nowMs,
  });
  const notifications = useInboxDataSync({
    hubBase,
    artifactId,
    refreshSignal: derived.inboxSignal,
  });
  const hubsSummary = useHubUnseenSummary({
    hubBase,
    currentArtifactId: artifactId,
    refreshSignal: derived.hubsSignal,
  });
  const uploadFile = useMemo(
    () => createFileUploader({ hubBase, artifactId, transport }),
    [hubBase, artifactId, transport],
  );
  const sendUploads = useSendFileUploads(uploadFile);
  const showOutlineTrigger = shouldShowOutlineTrigger(config, route.outline);
  const actions = createOverlayActions({
    config,
    transport,
    hostElement,
    store,
    runtime,
    commands,
    workbenchStore,
    readOnlyNotes,
    showOutlineTrigger,
    notifications,
    hubsSummary,
    dockActions,
    sendUploads,
    uploadFile,
  });
  const unifiedThreads = summarizeUnifiedThreads({
    remoteThreads: notifications.remoteThreads,
    localThreads: state.feedback.threads,
    artifactId,
    unreadThreadIds: state.unreadThreadIds,
  });
  const bellUnreadCount = countActionableActivity({
    threads: unifiedThreads,
    notifications: notifications.notifications,
  });
  const bellHasWarning = hasDeliveryFailureActivity(unifiedThreads);
  const activeDockSlot = useActiveDockSlot();
  const dockState = useDockStore(kernel.dockStore);
  const effectiveDockSlot = dockState.attachedSeamEdge
    ? frameSeamEdgeToSlot(dockState.attachedSeamEdge)
    : activeDockSlot;
  const context: OverlayContextValue = {
    config,
    hubBase,
    hostElement,
    transport,
    store,
    surfaceTransitionStore: kernel.surfaceTransitionStore,
    state,
    runtime,
    commands,
    actions,
    workbenchStore,
    route,
    currentRoute,
    routeComments: filterItemsByRevision({
      notes: state.feedback.notes,
      threads: state.feedback.threads,
      revision: loadedRevision,
      scopeByRevision: route.scopeCommentsByRevision,
      readOnlyNotes,
    }),
    notifications,
    bellUnreadCount,
    bellHasWarning,
    sendUploads,
    dockActions,
    dockSlot: effectiveDockSlot,
    dockFolded: dockState.folded,
    dockSafe: useSafeRect(),
    handoffText: derived.handoffText,
    sendSubmitRef: useRef<(() => void) | null>(null),
    sheetEscapeRef: useRef<(() => boolean) | null>(null),
  };
  return { context, derived, hubsSummary, showOutlineTrigger };
}

/** Restores work after a navigation: pending opens, drafts, and hash links. */
function useDeepLinks(ctx: OverlayContextValue): void {
  const { config, state, store, commands, actions, currentRoute } = ctx;
  const { artifactId } = config;
  const openItem = (kind: "note" | "thread", id: string): void => {
    actions.resetModes();
    commands.openFeedbackItem(kind, id);
  };
  const openResolvedHashItem = (kind: "note" | "thread", id: string): void => {
    actions.resetModes();
    commands.openFeedbackItem(kind, id, { skipRouteRedirect: true });
  };
  usePendingOpen({
    artifactId,
    feedback: state.feedback,
    onOpen: openItem,
    onRestoreDraft: ({ mode, anchor, rect, draft }) => {
      actions.resetModes();
      scrollAnchorIfOffscreen(anchor);
      store.setSurface({
        kind: "popover",
        selection: { kind: "new", mode, anchor, rect },
        draft,
      });
    },
  });
  useHashTarget({
    artifactId,
    currentRoute,
    feedback: state.feedback,
    hydrated: state.hydrated,
    onOpenItem: openResolvedHashItem,
    onOpenWorkbenchThread: (initialThreadId) => {
      actions.resetModes();
      actions.openUpdatesSheet({ initialThreadId });
    },
    onFindText: (query) => {
      store.dispatch({
        type: "set_surface",
        next: IDLE_SURFACE,
        onlyIfKind: "sheet",
      });
      scrollAndPulseFindQuery(query, ctx.hostElement);
    },
  });
}

/** Opening from a press must outlast that same press's outside-click check. */
const DISMISS_GUARD_MS = 150;

const clearPageSelection = (): void => window.getSelection()?.removeAllRanges();

export function OverlayApp(props: OverlayAppProps): ReactElement {
  const { config, hostElement } = props;
  const { artifactId } = config;
  const [kernel] = useState(() => createOverlayKernel(props));
  const { store, runtime, commands, dockStore, consoleStore, pinEngine } =
    kernel;
  const model = useOverlayModel(props, kernel);
  const { context: ctx, derived, showOutlineTrigger } = model;
  const { actions, currentRoute, route, routeComments, state } = ctx;
  const { surface, surfaceFlags: flags, isProxy } = state;
  const { readOnlyNotes, loadedRevision, outline } = route;

  const bindRootRef = useSyncVisualViewportVars();
  const isSheetMode = useSurfaceMode() === "sheet";
  useVisualViewportSelect(selectViewportLayoutKey);
  const sidebarOpen = useSidebarOpen();
  const hostDrawerOpen = useHostDrawerOpen();
  const ignoreDismissUntilRef = useRef(0);
  const guardPageClickUntilRef = useRef(0);
  const dockFoldRef = useRef<(() => void) | null>(null);

  const onAnnotate = (selector: string, label: string): void => {
    ignoreDismissUntilRef.current = performance.now() + DISMISS_GUARD_MS;
    store.patch({ popoverError: null });
    const liveRoute = currentNormalizedRoute(artifactId);
    actions.openNewPopover(
      attachRouteToAnchor(
        { kind: "element", selector, label },
        { currentRoute: liveRoute, isProxy: false },
      ),
      measureSelectorBox(selector),
    );
  };
  useOverlaySyncRuntime(runtime, { loadedRevision, onAnnotate });
  useMarkOutlineSeen(outline);
  useCloseDockPopoverOnRouteChange(currentRoute, store);
  const handleEscape = (): boolean =>
    actions.handleEscape(() => ctx.sheetEscapeRef.current?.());
  useWindowEscapeGuard(hostElement.id, handleEscape);
  usePageImageLightbox(store, state);
  useDeepLinks(ctx);

  const pres = deriveOverlayPresentation({
    state,
    statusPill: derived.statusPill,
    suppressStatusPill: route.suppressStatusPill,
    sidebarOpen,
    isSheetMode,
    outline,
  });
  usePinEngineLifecycle(pinEngine, {
    ...routeComments,
    activeId: flags.activeId,
    hoveredId: state.hoveredMarkId,
    currentRoute,
    artifactId,
    visible: !flags.pinsHidden && !hostDrawerOpen,
  });

  const routeCtx = { currentRoute, isProxy };
  const pointer = usePointerLifecycle({
    store: kernel.pointerStore,
    hostElement,
    ignoreSelectors: config.ignoreSelectors,
    commentEnabled: surface.kind === "idle",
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
      if (performance.now() >= ignoreDismissUntilRef.current) {
        actions.dismissOpenPopover();
      }
    },
    onSelectionCaptured: () => {
      if (isUntouchedNewPopover(surface)) store.setSurface(IDLE_SURFACE);
    },
    onExitPick: () => store.patch({ pickMode: false }),
    onExitCapture: () => store.patch({ captureMode: false }),
    onPickElement: (anchor, rect, meta) => {
      ignoreDismissUntilRef.current = performance.now() + DISMISS_GUARD_MS;
      store.patch({ popoverError: null });
      actions.openNewPopover(attachRouteToAnchor(anchor, routeCtx), rect);
      if (meta.captureCrop) {
        stageOps.attachElementCrop(rect, actions.stageEnv());
      }
    },
    onPickRegion: (info) => {
      store.patch({ captureMode: false });
      actions.closePopover();
      stageOps.launchRegionStage(
        { ...info, anchor: attachRouteToAnchor(info.anchor, routeCtx) },
        actions.stageEnv(),
      );
    },
  });
  const cancelSelection = (): void => {
    pointer.clearSelection();
    clearPageSelection();
  };
  const openGeneralComposer = (): void => {
    actions.resetModes();
    cancelSelection();
    actions.openNewPopover(
      attachRouteToAnchor(
        { kind: "page" },
        { currentRoute: currentNormalizedRoute(artifactId), isProxy },
      ),
      { left: 0, top: 0, width: 0, height: 0 },
    );
  };
  const visibleSel = pres.allowSelectionBar ? pointer.selection : null;
  const chooseSelection = (mode: "note" | "ask"): void => {
    if (!visibleSel) return;
    store.patch({ popoverError: null });
    actions.closePopover();
    cancelSelection();
    actions.openNewPopover(
      attachRouteToAnchor(visibleSel.anchor, routeCtx),
      visibleSel.rect,
      readOnlyNotes ? "ask" : mode,
    );
  };

  const isImmersive = surface.kind === "stage" || surface.kind === "lightbox";
  useOverlayShortcuts({
    surface,
    hostElement,
    dockActions: ctx.dockActions.actions,
    onTriggerDockAction: actions.triggerDockAction,
    onEscape: handleEscape,
    onToggleSheet: () => actions.toggleSheet("search"),
    onToggleFolded: () => {
      if (dockFoldRef.current) dockFoldRef.current();
      else dockStore.dispatch({ type: "toggle_folded" });
    },
    onToggleConsoleDrawer: () => consoleStore.triggerShortcut("toggle_drawer"),
    onToggleConsoleTuck: () => consoleStore.triggerShortcut("toggle_tuck"),
    onToggleOrientation: toggleDockSlotEdge,
    onToggleShortcuts: actions.toggleShortcuts,
    onToggleComment: () => {
      if (!isImmersive) actions.togglePickMode();
    },
    onToggleCapture: actions.toggleCaptureMode,
    onToggleOutline: showOutlineTrigger ? actions.toggleOutline : undefined,
    onToggleComments: actions.toggleComments,
    onToggleSwitcher: actions.toggleSwitcher,
    onToggleBell: () => actions.toggleSheet("updates"),
    onToggleSettings: actions.toggleSettings,
    onSendHotkey: () => {
      if (surface.kind === "send") ctx.sendSubmitRef.current?.();
      else actions.toggleSend();
    },
    onOpenGeneral: () => {
      if (!isImmersive) openGeneralComposer();
    },
    onCycleUnread: actions.cycleUnread,
  });

  const { bellUnreadCount, bellHasWarning } = ctx;
  const dockSelection = visibleSel !== null && isSheetMode;
  const surfaceTransition = useSurfaceTransition(kernel.surfaceTransitionStore);

  return (
    <OverlayStoreContext.Provider value={store}>
      <OverlayContext.Provider value={ctx}>
        <div
          ref={bindRootRef}
          className="ov-root"
          data-theme={state.theme}
          data-sidebar-open={toDataFlag(sidebarOpen)}
          data-host-drawer-open={toDataFlag(hostDrawerOpen)}
          data-chrome-returning={toDataFlag(surfaceTransition.chromeReturning)}
        >
          <NavProgressBar />
          <output
            className="sr-only ov-nowrap"
            aria-live="polite"
            aria-atomic="true"
          >
            {pres.liveStatusText}
          </output>
          <OverlayInteractionBoxes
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
            artifactId={artifactId}
            safeBottom={ctx.dockSafe.bottom}
            keyForId={stableItemKey}
            hidden={flags.pinsHidden}
            onHoverItem={(hoveredMarkId) => store.patch({ hoveredMarkId })}
            onSelect={actions.openItem}
            onOpenGroup={(filterIds) => {
              store.patch({ popoverError: null });
              store.setSurface({ kind: "comments", filterIds });
            }}
          />
          <SelectionBar
            rect={visibleSel && !dockSelection ? visibleSel.rect : null}
            readOnlyNotes={readOnlyNotes}
            onChoose={chooseSelection}
          />
          <SurfaceHost />
          <TopEdgeConsole
            consoleStore={consoleStore}
            status={pres.consoleStatus}
            idleStatus={derived.idleStatus}
            pastRevision={pres.pastRevision}
            hidden={pres.hideConsole}
            onStatusAction={commands.handleStatusPillAction}
            onDismissWake={runtime.dismissWake}
            onRetryWake={runtime.retryWake}
            onPingRun={(runId) => ctx.transport.pingRun?.(runId)}
          />
          <Dock
            dockStore={dockStore}
            dockHidden={ctx.dockActions.dockHidden}
            frameSelector={config.frameSelector}
            frameEdges={config.frameEdges}
            reviewCount={countEffectiveSendItems(
              state,
              ctx.sendUploads.attachments.length,
            )}
            bellUnreadCount={bellUnreadCount}
            bellHasWarning={bellHasWarning}
            hubsUpdateCount={model.hubsSummary.updateCount}
            pageCommentCount={countCurrentRouteComments({
              ...routeComments,
              currentRoute,
              artifactId,
            })}
            showOutline={showOutlineTrigger}
            outlineKind={outline?.kind}
            outlineIsPast={pres.pastRevision !== null}
            outlineBadgeCount={resolveOutlineBadgeState(outline).badgeCount}
            selectionMode={dockSelection}
            hideTooltips={pres.hideDockTooltips}
            toggleFoldRef={dockFoldRef}
            dockActions={ctx.dockActions.actions}
            readOnlyNotes={readOnlyNotes}
            onGuardPageClick={(ms) => {
              guardPageClickUntilRef.current = performance.now() + ms;
            }}
            onTriggerDockAction={actions.triggerDockAction}
            onToggleComment={actions.togglePickMode}
            onToggleCapture={actions.toggleCaptureMode}
            onToggleOutline={actions.toggleOutline}
            onToggleComments={actions.toggleComments}
            onToggleSwitcher={actions.toggleSwitcher}
            onOpenGeneral={openGeneralComposer}
            onOpenBell={() => actions.openBell(bellUnreadCount)}
            onOpenSettings={actions.toggleSettings}
            onOpenSend={actions.toggleSend}
            onOpenOverflow={actions.dismissOpenPopover}
            onChooseSelection={chooseSelection}
            onCancelSelection={cancelSelection}
          />
        </div>
      </OverlayContext.Provider>
    </OverlayStoreContext.Provider>
  );
}
