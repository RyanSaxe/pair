/**
 * Pair Bezel Dock: pure UI component reading single-owner `DockStore`,
 * `OverlayStore`, `useVisualViewport`, `useOverlayPrefsLive`, and singleton
 * `useSafeRect`, with all external DOM/browser subscriptions in
 * `hooks/useDockLifecycle.ts`.
 */
import type { MouseEvent, ReactElement, RefObject } from "react";
import { Fragment, useRef } from "react";
import { MoreHorizontal } from "lucide-react";
import { useDockLifecycle } from "../hooks/useDockLifecycle.ts";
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
} from "../viewport.ts";
import {
  computeDockVisibleLimit,
  DEFAULT_FRAME_SEAM_EDGES,
  dockEdgeMargin,
  estimateDockSize,
  isCoarseOrNarrowHorizontalOnly,
  partitionByPriority,
  resolveDockEdgeFlushState,
  resolveDockPlacement,
  resolveDockTargetCoord,
  resolvedDockSize,
  resolveEffectiveDockSlot,
  resolveSeamDerived,
  slotToFrameSeamEdge,
  type DockSize,
  type FrameSeamEdge,
  type SafeInsets,
} from "./dockGeometry.ts";
import {
  buildDockIconItems,
  buildDockSummaryChips,
  buildDockSummaryKey,
  DockDragPreviewGhost,
  DockGripButton,
  DockIconButton,
  DockSendButton,
  type DockItemsSource,
  type DockOverflowItem,
} from "./dockItems.tsx";
import {
  toggleDockPlacementWithSeam,
  useDockStore,
  useOverlayPrefsLive,
  type DockState,
  type DockStore,
} from "./dockMachine.ts";
import { DockOverflowMenu, DockSelectionPill } from "./DockMenus.tsx";
import { useSafeRect } from "./safeRect.ts";

export interface DockProps extends DockItemsSource {
  readonly dockStore: DockStore;
  readonly dockHidden?: boolean;
  readonly frameSelector?: string;
  readonly frameEdges?: readonly FrameSeamEdge[];
  readonly reviewCount: number;
  readonly selectionMode?: boolean;
  readonly hideTooltips?: boolean;
  readonly onGuardPageClick?: (ms: number) => void;
  readonly onOpenSend: () => void;
  readonly onOpenOverflow?: () => void;
  readonly onChooseSelection?: (mode: "note" | "ask") => void;
  readonly onCancelSelection?: () => void;
}

function buildDockClass(opts: {
  readonly props: DockProps;
  readonly state: DockState;
  readonly rail: boolean;
  readonly showOverflowMenu: boolean;
}): string {
  const { props, state, rail, showOverflowMenu } = opts;
  const flags: readonly [boolean, string][] = [
    [rail, "rail"],
    [state.folded, "min"],
    [state.animatingFold, "folding"],
    [state.still, "still"],
    [props.reviewCount > 0 && !props.readOnlyNotes, "has"],
    [props.bellUnreadCount > 0, "unread"],
    [
      Boolean(props.hideTooltips) || state.suppressTips || showOverflowMenu,
      "no-tips",
    ],
    [state.drag.active, "dragging"],
  ];
  return [
    "dock",
    "ink",
    ...flags.filter(([on]) => on).map(([, cls]) => cls),
  ].join(" ");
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
  const seamEdge =
    seam.attachedEdge && seam.resolved ? seam.attachedEdge : null;
  const placement = resolveDockPlacement({ seamEdge, effectiveSlot });
  const measured =
    state.measuredSize ??
    estimateDockSize(placement.orientation, state.folded, compact);
  const size = resolvedDockSize(
    {
      orientation: placement.orientation,
      folded: state.folded,
      compact,
      animatingFold: state.animatingFold,
    },
    measured,
    state.settledSizes,
  );
  const coord = resolveDockTargetCoord({
    seamEdge: placement.seamEdge,
    seamSnapshot: seam.resolved,
    effectiveSlot,
    size,
    viewport,
    safe,
  });
  const edgeFlush = resolveDockEdgeFlushState({
    dragging: state.drag.active,
    seamEdge: placement.seamEdge,
    effectiveSlot,
  });
  return {
    bucket,
    allowVertical,
    effectiveSlot,
    placement,
    seam,
    size,
    coord,
    edgeFlush,
  };
}

function isOverflowVisible(opts: {
  readonly hidden: boolean;
  readonly state: DockState;
  readonly choosingSelection: boolean;
  readonly overflowCount: number;
}): boolean {
  return (
    !opts.hidden &&
    opts.state.overflowOpen &&
    !opts.state.folded &&
    !opts.choosingSelection &&
    !opts.state.drag.active &&
    opts.overflowCount > 0
  );
}

const toTrueAttr = (on: boolean): "true" | undefined =>
  on ? "true" : undefined;

function deriveChrome(
  props: DockProps,
  overlay: OverlayState,
  ctx: {
    readonly state: DockState;
    readonly layout: ReturnType<typeof deriveLayout>;
    readonly overflowCount: number;
  },
) {
  const { state, layout, overflowCount } = ctx;
  const hidden = !overlay.surfaceFlags.dockVisible || Boolean(props.dockHidden);
  const canSelect =
    !hidden && !state.drag.active && Boolean(props.selectionMode);
  const chooseSelection = canSelect ? props.onChooseSelection : undefined;
  const shieldActive = overlay.pickMode || overlay.captureMode;
  const showOverflowMenu = isOverflowVisible({
    hidden,
    state,
    choosingSelection: Boolean(chooseSelection),
    overflowCount,
  });
  const className = buildDockClass({
    props,
    state,
    rail: layout.placement.orientation === "vertical",
    showOverflowMenu,
  });
  return {
    hidden,
    chooseSelection,
    shieldActive,
    showOverflowMenu,
    className,
    hiddenAttr: toTrueAttr(hidden),
    overlapAttr: toTrueAttr(
      !shieldActive && !state.drag.active && state.popupOverlap,
    ),
  };
}

function DockItemsStrip(props: {
  readonly folded: boolean;
  readonly visibleItems: readonly DockOverflowItem[];
  readonly hasOverflow: boolean;
  readonly showOverflowMenu: boolean;
  readonly overflowTriggerRef: RefObject<HTMLButtonElement | null>;
  readonly reviewCount: number;
  readonly readOnlyNotes?: boolean;
  readonly onToggleOverflow: () => void;
  readonly onOpenSend: () => void;
}): ReactElement {
  const startAndCore = props.visibleItems.filter((item) => item.slot !== "end");
  const endItems = props.visibleItems.filter((item) => item.slot === "end");
  return (
    <div
      className="dock-items"
      aria-hidden={props.folded || undefined}
      inert={props.folded || undefined}
    >
      <div className="dock-items-inner">
        {startAndCore.map((item, idx) => {
          const prev = idx > 0 ? startAndCore[idx - 1] : undefined;
          const showSep =
            prev?.group !== undefined &&
            item.group !== undefined &&
            prev.group !== item.group;
          return (
            <Fragment key={item.id}>
              {showSep && (
                <span className="dock-group-sep" aria-hidden="true" />
              )}
              <DockIconButton item={item} folded={props.folded} />
            </Fragment>
          );
        })}
        {props.hasOverflow && (
          <button
            ref={props.overflowTriggerRef}
            type="button"
            className={
              props.showOverflowMenu
                ? "pill overflow-btn on"
                : "pill overflow-btn"
            }
            data-act="more"
            data-tip="More actions"
            aria-label="More dock actions"
            aria-haspopup="menu"
            aria-expanded={props.showOverflowMenu}
            onMouseDown={(event) => event.preventDefault()}
            onClick={props.onToggleOverflow}
          >
            <span className="ic">
              <MoreHorizontal size={16} />
            </span>
          </button>
        )}
        <span className="dock-sep" aria-hidden="true" />
        <DockSendButton
          reviewCount={props.reviewCount}
          folded={props.folded}
          readOnlyNotes={props.readOnlyNotes}
          onOpenSend={props.onOpenSend}
        />
        {endItems.map((item) => (
          <DockIconButton key={item.id} item={item} folded={props.folded} />
        ))}
      </div>
    </div>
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
  const { placement, seam } = layout;

  const allIcons = buildDockIconItems(props, overlay);
  const { visible: visibleItems, overflow: overflowItems } =
    partitionByPriority(
      allIcons,
      computeDockVisibleLimit(allIcons, {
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
    reviewCount: props.readOnlyNotes ? 0 : props.reviewCount,
    pageCommentCount: props.pageCommentCount ?? 0,
  });
  const chrome = deriveChrome(props, overlay, {
    state,
    layout,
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
    viewport,
    compact,
    bucket: layout.bucket,
    allowVertical: layout.allowVertical,
    effectiveSlot: layout.effectiveSlot,
    placement,
    seamSnapshot: seam.resolved,
    seamTarget: seam.target,
    attachedSeamEdge: seam.attachedEdge,
    safe,
    size: layout.size,
    coord: layout.coord,
    edgeFlush: layout.edgeFlush,
    morphKey,
    hidden: chrome.hidden,
    shieldActive: chrome.shieldActive,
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
      seamAttached: placement.seamEdge !== null && seam.resolved !== null,
      seamAvailableEdges: seam.availableEdges,
      attachToFrame: prefs.desktop.attachToFrame,
      orientation: placement.orientation,
      viewport,
    });
  };

  return (
    <>
      <DockDragPreviewGhost
        dragging={state.drag.active}
        previewSeamEdge={state.drag.previewSeamEdge}
        previewSlot={state.drag.previewSlot}
        seamSnapshot={seam.resolved}
        folded={state.folded}
        compact={compact}
        viewport={viewport}
        safe={safe}
        settled={state.settledSizes}
      />
      {chrome.chooseSelection && (
        <DockSelectionPill
          slot={placement.slot}
          folded={state.folded}
          coord={layout.coord}
          size={layout.size}
          safe={safe}
          readOnlyNotes={props.readOnlyNotes}
          onChoose={chrome.chooseSelection}
          onCancel={props.onCancelSelection}
        />
      )}
      {chrome.showOverflowMenu && (
        <DockOverflowMenu
          items={overflowItems}
          slot={placement.slot}
          coord={layout.coord}
          size={layout.size}
          safe={safe}
          triggerRef={overflowTriggerRef}
          onClose={() => props.dockStore.dispatch({ type: "close_overflow" })}
        />
      )}
      <div
        ref={dockRef}
        className={chrome.className}
        data-edge={placement.edge}
        data-slot={placement.slot}
        data-orientation={placement.orientation}
        data-edge-flush={layout.edgeFlush}
        data-frame-seam={placement.seamEdge ?? undefined}
        data-folded={String(state.folded)}
        data-popup-overlap={chrome.overlapAttr}
        data-dock-hidden={chrome.hiddenAttr}
        aria-hidden={chrome.hiddenAttr}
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
