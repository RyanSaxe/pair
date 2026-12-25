/** Root component for the Shadow DOM annotation overlay. */
import type { ReactElement } from "react";
import { useRef, useState } from "react";
import { measureSelectorBox } from "./anchors.ts";
import { NavProgressBar } from "./components/NavProgressBar.tsx";
import { SelectionBar } from "./components/SelectionBar.tsx";
import {
  OverlayInteractionBoxes,
  SurfaceHost,
} from "./components/SurfaceHost.tsx";
import { TopEdgeConsole } from "./console/TopEdgeConsole.tsx";
import { Dock } from "./dock/Dock.tsx";
import * as stageOps from "./drawing/stageSession.ts";
import {
  useHostDrawerOpen,
  usePinEngineLifecycle,
} from "./hooks/usePinLifecycle.ts";
import {
  useCloseDockPopoverOnRouteChange,
  useMarkOutlineSeen,
  useOverlayShortcuts,
  useOverlaySyncRuntime,
  usePageImageLightbox,
  useSyncVisualViewportVars,
  useWindowEscapeGuard,
} from "./hooks/useOverlayEffects.ts";
import { usePointerLifecycle } from "./hooks/usePointerLifecycle.ts";
import { useSidebarOpen } from "./hooks/useRouteConfig.ts";
import { OverlayContext } from "./OverlayContext.tsx";
import {
  createOverlayKernel,
  useDeepLinks,
  useOverlayModel,
  type OverlayAppProps,
} from "./overlayModel.ts";
import { countCurrentRouteComments } from "./pins/pageComments.ts";
import { PinsLayer } from "./pins/PinsLayer.tsx";
import { attachRouteToAnchor, currentNormalizedRoute } from "./route.ts";
import { countUnifiedInboxItems } from "./state/notifications.ts";
import { toggleDockSlotEdge } from "./state/overlayPrefs.ts";
import { resolveOutlineBadgeState } from "./store/outline.ts";
import {
  IDLE_SURFACE,
  isUntouchedNewPopover,
  OverlayStoreContext,
  stableItemKey,
} from "./store/overlayStore.ts";
import {
  deriveOverlayPresentation,
  selectViewportLayoutKey,
  toDataFlag,
} from "./store/presentation.ts";
import { countSendItems } from "./store/reviewHelpers.ts";
import { useSurfaceMode, useVisualViewportSelect } from "./viewport.ts";
import { summarizeUnifiedThreads } from "./workbench/workbenchModel.ts";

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
    onToggleFolded: () => dockStore.dispatch({ type: "toggle_folded" }),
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

  const { notifications, remoteThreads } = ctx.notifications;
  const bellUnreadCount = countUnifiedInboxItems({
    threads: summarizeUnifiedThreads({
      remoteThreads,
      localThreads: state.feedback.threads,
      artifactId,
      unreadThreadIds: state.unreadThreadIds,
    }),
    notifications,
  });
  const dockSelection = visibleSel !== null && isSheetMode;

  return (
    <OverlayStoreContext.Provider value={store}>
      <OverlayContext.Provider value={ctx}>
        <div
          ref={bindRootRef}
          className="ov-root"
          data-theme={state.theme}
          data-sidebar-open={toDataFlag(sidebarOpen)}
          data-host-drawer-open={toDataFlag(hostDrawerOpen)}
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
          {visibleSel && !dockSelection && (
            <SelectionBar
              rect={visibleSel.rect}
              readOnlyNotes={readOnlyNotes}
              onChoose={chooseSelection}
            />
          )}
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
            reviewCount={countSendItems(
              state.feedback,
              ctx.sendUploads.attachments.length,
            )}
            bellUnreadCount={bellUnreadCount}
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
