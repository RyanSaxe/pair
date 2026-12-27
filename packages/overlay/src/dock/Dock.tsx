/**
 * Pair Bezel Dock: pure UI component reading single-owner `DockStore`,
 * `OverlayStore`, `useVisualViewport`, `useOverlayPrefsLive`, and singleton
 * `useSafeRect`, with all external DOM/browser subscriptions in
 * `hooks/useDockLifecycle.ts`.
 */
import {
  useRef,
  type MouseEvent,
  type ReactElement,
  type RefObject,
} from "react";
import {
  MOTION_MENU_EXIT_MS,
  useFoldPresence,
} from "../hooks/surfaceMotion.ts";
import { useDockLifecycle } from "../hooks/useDockLifecycle.ts";
import { flagAttr } from "../lib/dom.ts";
import {
  isDesktopDockExplicit,
  readActiveDockSlot,
  resolveLayoutBucket,
} from "../state/overlayPrefs.ts";
import { useOverlayStore, type OverlayState } from "../store/overlayStore.ts";
import {
  isCoarsePointer,
  isCompactViewport,
  useVisualViewport,
  type SafeInsets,
} from "../viewport.ts";
import {
  resolveDockEdgeFlushState,
  resolveDockPlacement,
  resolveDockTargetCoord,
  resolvedDockSize,
  computeDockVisibleLimit,
  partitionByPriority,
} from "./dockGeometry.ts";
import {
  buildDockIconItems,
  type DockItemsSource,
  type DockOverflowItem,
  DockItemsStrip,
} from "./dockItems.tsx";
import {
  toggleDockPlacementWithSeam,
  useDockStore,
  useOverlayPrefsLive,
  type DockState,
  type DockStore,
} from "./dockMachine.ts";
import {
  DockDragPreviewGhost,
  DockOverflowMenu,
  DockSelectionPill,
  buildDockSummaryChips,
  buildDockSummaryKey,
  DockGripButton,
} from "./DockMenus.tsx";
import {
  dockEdgeMargin,
  estimateDockSize,
  isCoarseOrNarrowHorizontalOnly,
  resolveEffectiveDockSlot,
  type DockSize,
  DEFAULT_FRAME_SEAM_EDGES,
  resolveSeamDerived,
  slotToFrameSeamEdge,
  type FrameSeamEdge,
} from "./dockSlots.ts";
import { useSafeRect } from "./dockAnchor.ts";

interface DockProps extends DockItemsSource {
  readonly dockStore: DockStore;
  readonly dockHidden?: boolean;
  readonly frameSelector?: string;
  readonly frameEdges?: readonly FrameSeamEdge[];
  readonly reviewCount: number;
  readonly selectionMode?: boolean;
  readonly hideTooltips?: boolean;
  readonly toggleFoldRef?: RefObject<(() => void) | null>;
  readonly onGuardPageClick?: (ms: number) => void;
  readonly onOpenSend: () => void;
  readonly onOpenOverflow?: () => void;
  readonly onChooseSelection?: (mode: "note" | "ask") => void;
  readonly onCancelSelection?: () => void;
}

function deriveLayout(
  props: DockProps,
  state: DockState,
  env: {
    readonly viewport: DockSize;
    readonly compact: boolean;
    readonly attachToFrame: boolean;
    readonly safe: SafeInsets;
  },
) {
  const { viewport, compact, attachToFrame, safe } = env;
  const bucket = resolveLayoutBucket(viewport.w, viewport.h);
  const allowVertical = !isCoarseOrNarrowHorizontalOnly(viewport.w, viewport.h);
  const effectiveSlot = resolveEffectiveDockSlot(
    readActiveDockSlot(viewport.w, viewport.h),
    viewport.w,
    viewport.h,
  );
  const observe = allowVertical && bucket === "desktop";
  const seam = resolveSeamDerived({
    snapshot: state.seamSnapshot,
    frameEdges: props.frameEdges ?? DEFAULT_FRAME_SEAM_EDGES,
    prevEdge: state.attachedSeamEdge,
    railWidth: estimateDockSize("vertical", false, compact).w,
    barHeight: estimateDockSize("horizontal", false, compact).h,
    viewport,
    active: Boolean(props.frameSelector && observe),
    attachEnabled: observe && attachToFrame,
    targetEnabled: allowVertical && attachToFrame,
    preferredEdge: slotToFrameSeamEdge(effectiveSlot, isDesktopDockExplicit()),
  });
  const seamEdge = seam.attachedEdge;
  const placement = resolveDockPlacement({ seamEdge, effectiveSlot });
  const mode = {
    orientation: placement.orientation,
    folded: state.folded,
    compact,
    animatingFold: state.animatingFold,
  };
  const measured =
    state.measuredSize ??
    estimateDockSize(mode.orientation, mode.folded, compact);
  const size = resolvedDockSize(mode, measured, state.settledSizes);
  return {
    viewport,
    compact,
    safe,
    bucket,
    allowVertical,
    effectiveSlot,
    placement,
    seamSnapshot: seam.resolved,
    seamTarget: seam.target,
    seamAvailableEdges: seam.availableEdges,
    attachedSeamEdge: seamEdge,
    size,
    coord: resolveDockTargetCoord({
      seamEdge,
      seamSnapshot: seam.resolved,
      effectiveSlot,
      size,
      viewport,
      safe,
    }),
    edgeFlush: resolveDockEdgeFlushState({
      dragging: state.drag.active,
      seamEdge,
      effectiveSlot,
    }),
  };
}

function buildDockClass(
  props: DockProps,
  state: DockState,
  ctx: { readonly rail: boolean; readonly showOverflowMenu: boolean },
): string {
  const { rail, showOverflowMenu } = ctx;
  const classFlags: Readonly<Record<string, boolean>> = {
    rail: rail,
    min: state.folded,
    folding: state.animatingFold,
    still: state.still,
    has: props.reviewCount > 0 && !props.readOnlyNotes,
    unread: props.bellUnreadCount > 0,
    "no-tips":
      Boolean(props.hideTooltips) || state.suppressTips || showOverflowMenu,
    dragging: state.drag.active,
  };
  const activeClasses = Object.keys(classFlags).filter((k) => classFlags[k]);
  return ["dock ov-row ov-gap-2", "ink", ...activeClasses].join(" ");
}

const isShieldActive = (overlay: OverlayState): boolean =>
  overlay.pickMode || overlay.captureMode;

function deriveChrome(
  props: DockProps,
  overlay: OverlayState,
  ctx: {
    readonly state: DockState;
    readonly rail: boolean;
    readonly overflowCount: number;
  },
) {
  const { state } = ctx;
  const dragging = state.drag.active;
  const hidden = !overlay.surfaceFlags.dockVisible || Boolean(props.dockHidden);
  const idle = !hidden && !dragging;
  const chooseSelection =
    idle && props.selectionMode ? props.onChooseSelection : undefined;
  const shieldActive = isShieldActive(overlay);
  // Folding the dock already closes the menu in the dock store.
  const showOverflowMenu =
    idle && state.overflowOpen && !chooseSelection && ctx.overflowCount > 0;
  return {
    hidden,
    shieldActive,
    popupOverlap: state.popupOverlap && !shieldActive && !dragging,
    chooseSelection,
    showOverflowMenu,
    className: buildDockClass(props, state, {
      rail: ctx.rail,
      showOverflowMenu,
    }),
  };
}

function DockTransientMenus(props: {
  readonly chooseSelection: ((mode: "note" | "ask") => void) | undefined;
  readonly showOverflowMenu: boolean;
  readonly overflowItems: readonly DockOverflowItem[];
  readonly slot: ReturnType<typeof resolveDockPlacement>["slot"];
  readonly folded: boolean;
  readonly coord: ReturnType<typeof resolveDockTargetCoord>;
  readonly size: DockSize;
  readonly safe: SafeInsets;
  readonly readOnlyNotes?: boolean;
  readonly overflowTriggerRef: RefObject<HTMLButtonElement | null>;
  readonly onCancelSelection?: () => void;
  readonly onCloseOverflow: () => void;
}): ReactElement {
  const { slot, folded, coord, size, safe } = props;
  const selectionPresence = useFoldPresence(
    props.chooseSelection
      ? { slot, folded, coord, size, onChoose: props.chooseSelection }
      : null,
    MOTION_MENU_EXIT_MS,
    { animateOnMount: true },
  );
  const overflowPresence = useFoldPresence(
    props.showOverflowMenu
      ? { items: props.overflowItems, slot, coord, size }
      : null,
    MOTION_MENU_EXIT_MS,
    { animateOnMount: true },
  );
  return (
    <>
      {selectionPresence.mounted && selectionPresence.value && (
        <DockSelectionPill
          open={selectionPresence.open}
          slot={selectionPresence.value.slot}
          folded={selectionPresence.value.folded}
          coord={selectionPresence.value.coord}
          size={selectionPresence.value.size}
          safe={safe}
          readOnlyNotes={props.readOnlyNotes}
          onChoose={selectionPresence.value.onChoose}
          onCancel={props.onCancelSelection}
        />
      )}
      {overflowPresence.mounted && overflowPresence.value && (
        <DockOverflowMenu
          open={overflowPresence.open}
          active={props.showOverflowMenu}
          items={overflowPresence.value.items}
          slot={overflowPresence.value.slot}
          coord={overflowPresence.value.coord}
          size={overflowPresence.value.size}
          safe={safe}
          triggerRef={props.overflowTriggerRef}
          onClose={props.onCloseOverflow}
        />
      )}
    </>
  );
}

export function Dock(props: DockProps): ReactElement {
  const dockRef = useRef<HTMLDivElement | null>(null);
  const overflowTriggerRef = useRef<HTMLButtonElement | null>(null);
  const overlay = useOverlayStore();
  const state = useDockStore(props.dockStore);
  const prefs = useOverlayPrefsLive();
  const vv = useVisualViewport();
  const safe = useSafeRect();
  const viewport = { w: vv.width, h: vv.height };
  const compact = isCompactViewport();

  const layout = deriveLayout(props, state, {
    viewport,
    compact,
    attachToFrame: prefs.desktop.attachToFrame,
    safe,
  });
  const { placement } = layout;

  const allIcons = buildDockIconItems(props, overlay, vv.narrow || vv.coarse);
  const { visible: visibleItems, overflow: overflowItems } =
    partitionByPriority(
      allIcons,
      computeDockVisibleLimit(allIcons.length, {
        slot: placement.slot,
        viewport,
        safe,
        edge: dockEdgeMargin(viewport.w),
        compact,
      }),
    );
  const summaryChips = buildDockSummaryChips({
    dockActions: props.dockActions,
    hubsUpdateCount: props.hubsUpdateCount ?? 0,
    unreadCount: props.bellUnreadCount,
    bellHasWarning: props.bellHasWarning,
    reviewCount: props.readOnlyNotes ? 0 : props.reviewCount,
    pageCommentCount: props.pageCommentCount ?? 0,
  });
  const chrome = deriveChrome(props, overlay, {
    state,
    rail: placement.orientation === "vertical",
    overflowCount: overflowItems.length,
  });
  const morphKey = state.folded
    ? `${placement.slotKey}:1:${buildDockSummaryKey(summaryChips)}`
    : `${placement.slotKey}:0:${chrome.chooseSelection ? "sel" : "bar"}`;

  const lifecycle = useDockLifecycle({
    dockRef,
    dockStore: props.dockStore,
    state,
    frameSelector: props.frameSelector,
    ...layout,
    morphKey,
    hidden: chrome.hidden,
    shieldActive: chrome.shieldActive,
    toggleFoldRef: props.toggleFoldRef,
    onGuardPageClick: props.onGuardPageClick,
  });

  const handleDoubleClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (isCoarsePointer() || viewport.w <= 640) return;
    if (!(event.target instanceof Element) || event.target.closest(".pill")) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    lifecycle.captureRect();
    toggleDockPlacementWithSeam({
      bucket: layout.bucket,
      seamAttached: placement.seamEdge !== null,
      seamAvailableEdges: layout.seamAvailableEdges,
      attachToFrame: prefs.desktop.attachToFrame,
      orientation: placement.orientation,
      viewport,
    });
  };

  return (
    <>
      <DockDragPreviewGhost
        drag={state.drag}
        seamSnapshot={layout.seamSnapshot}
        folded={state.folded}
        compact={compact}
        viewport={viewport}
        safe={safe}
        settled={state.settledSizes}
      />
      <DockTransientMenus
        chooseSelection={chrome.chooseSelection}
        showOverflowMenu={chrome.showOverflowMenu}
        overflowItems={overflowItems}
        slot={placement.slot}
        folded={state.folded}
        coord={layout.coord}
        size={layout.size}
        safe={safe}
        readOnlyNotes={props.readOnlyNotes}
        overflowTriggerRef={overflowTriggerRef}
        onCancelSelection={props.onCancelSelection}
        onCloseOverflow={() =>
          props.dockStore.dispatch({ type: "close_overflow" })
        }
      />
      <div
        ref={dockRef}
        className={chrome.className}
        data-edge={placement.edge}
        data-slot={placement.slot}
        data-orientation={placement.orientation}
        data-edge-flush={layout.edgeFlush}
        data-frame-seam={placement.seamEdge ?? undefined}
        data-folded={String(state.folded)}
        data-popup-overlap={flagAttr(chrome.popupOverlap)}
        data-dock-hidden={flagAttr(chrome.hidden)}
        aria-hidden={flagAttr(chrome.hidden)}
        role="toolbar"
        aria-label="Review toolbar"
        tabIndex={-1}
        onPointerDown={lifecycle.onPointerDown}
        onClickCapture={lifecycle.onClickCapture}
        onDoubleClick={handleDoubleClick}
        onPointerEnter={() =>
          props.dockStore.dispatch({ type: "set_peeking", peeking: true })
        }
        onPointerLeave={() =>
          props.dockStore.dispatch({ type: "set_peeking", peeking: false })
        }
      >
        <DockGripButton
          folded={state.folded}
          orientation={placement.orientation}
          edgeFlush={layout.edgeFlush}
          chips={summaryChips}
          onFoldClick={lifecycle.handleFoldClick}
        />
        {!state.folded && <span className="dock-cap-sep" aria-hidden="true" />}
        <DockItemsStrip
          folded={state.folded}
          visibleItems={visibleItems}
          hasOverflow={overflowItems.length > 0}
          showOverflowMenu={chrome.showOverflowMenu}
          overflowTriggerRef={overflowTriggerRef}
          reviewCount={props.reviewCount}
          readOnlyNotes={props.readOnlyNotes}
          onToggleOverflow={() => {
            if (!state.overflowOpen) props.onOpenOverflow?.();
            props.dockStore.dispatch({ type: "toggle_overflow" });
          }}
          onOpenSend={props.onOpenSend}
        />
      </div>
    </>
  );
}
