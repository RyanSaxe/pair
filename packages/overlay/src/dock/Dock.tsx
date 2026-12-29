/**
 * Pair Bezel Dock: pure UI component reading single-owner `DockStore`,
 * `OverlayStore`, `useVisualViewport`, `useOverlayPrefsLive`, and singleton
 * `useSafeRect`, with external DOM/browser synchronization in
 * `hooks/useDockLifecycle.ts`.
 */
import {
  useRef,
  type MouseEvent,
  type ReactElement,
  type RefObject,
} from "react";
import {
  Bell,
  Camera,
  LayoutGrid,
  MessageSquareText,
  MousePointerClick,
  PanelLeft,
  Plus,
  Settings,
} from "lucide-react";
import type { DockActionConfig } from "@ryansaxe/pair-protocol/overlay-types";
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
  toggleDockPlacementWithSeam,
  useOverlayPrefsLive,
} from "../state/overlayPrefs.ts";
import { useOverlayStore, type OverlayState } from "../store/overlayStore.ts";
import { formatSendBadgeCount } from "../store/presentation.ts";
import {
  isCoarsePointer,
  isCompactViewport,
  useVisualViewport,
  type SafeInsets,
} from "../viewport.ts";
import {
  computeDockVisibleLimit,
  DEFAULT_FRAME_SEAM_EDGES,
  DOCK_ICON_PRIORITIES,
  dockEdgeMargin,
  estimateDockSize,
  formatActionTip,
  HIGH_PRIORITY_HOST_THRESHOLD,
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
} from "./dockGeometry.ts";
import {
  useDockStore,
  useSafeRect,
  type DockState,
  type DockStore,
} from "./dockMachine.ts";
import {
  buildDockSummaryChips,
  buildDockSummaryKey,
  DockDragPreviewGhost,
  DockGripButton,
  DockItemsStrip,
  DockOverflowMenu,
  DockSelectionPill,
  formatHostBadge,
  HostActionIcon,
  type DockOverflowItem,
} from "./DockMenus.tsx";

interface DockProps {
  readonly dockStore: DockStore;
  readonly dockActions?: readonly DockActionConfig[];
  readonly dockHidden?: boolean;
  readonly frameSelector?: string;
  readonly frameEdges?: readonly FrameSeamEdge[];
  readonly bellUnreadCount: number;
  readonly bellHasWarning?: boolean;
  readonly hubsUpdateCount?: number;
  readonly pageCommentCount?: number;
  readonly reviewCount: number;
  readonly showOutline?: boolean;
  readonly outlineKind?: "artifact" | "collection";
  readonly outlineIsPast?: boolean;
  readonly outlineBadgeCount?: number;
  readonly readOnlyNotes?: boolean;
  readonly selectionMode?: boolean;
  readonly hideTooltips?: boolean;
  readonly toggleFoldRef?: RefObject<(() => void) | null>;
  readonly onGuardPageClick?: (ms: number) => void;
  readonly onTriggerDockAction?: (action: DockActionConfig) => void;
  readonly onToggleComment: () => void;
  readonly onToggleCapture?: () => void;
  readonly onToggleOutline?: () => void;
  readonly onToggleComments?: () => void;
  readonly onToggleSwitcher?: () => void;
  readonly onOpenGeneral: () => void;
  readonly onOpenBell: () => void;
  readonly onOpenSettings: () => void;
  readonly onOpenSend: () => void;
  readonly onOpenOverflow?: () => void;
  readonly onChooseSelection?: (mode: "note" | "ask") => void;
  readonly onCancelSelection?: () => void;
}

function makeItem(spec: {
  readonly id: string;
  readonly slot?: "start" | "core" | "end";
  readonly group: "nav" | "tools" | "meta";
  readonly priority: number;
  readonly neverOverflow?: boolean;
  readonly label: string;
  readonly tip?: string;
  readonly ariaLabel?: string;
  readonly btnClass: string;
  readonly extraClass?: string;
  readonly active?: boolean;
  readonly ariaMode?: "pressed" | "expanded";
  readonly shortcut?: string;
  readonly badge?: string;
  readonly badgeTone?: "warn";
  readonly icon: ReactElement;
  readonly onClick: () => void;
}): DockOverflowItem {
  const active = spec.active === true;
  return {
    id: spec.id,
    slot: spec.slot ?? "core",
    group: spec.group,
    priority: spec.priority,
    neverOverflow: spec.neverOverflow,
    label: spec.label,
    tip: spec.tip ?? formatActionTip(spec.label, spec.shortcut),
    ariaLabel: spec.ariaLabel ?? spec.label,
    className: ["pill", spec.btnClass, active ? "on" : spec.extraClass]
      .filter(Boolean)
      .join(" "),
    active,
    ariaPressed: spec.ariaMode === "pressed" ? active : undefined,
    ariaExpanded: spec.ariaMode === "expanded" ? active : undefined,
    shortcut: spec.shortcut,
    badge: spec.badge,
    badgeTone: spec.badgeTone,
    icon: spec.icon,
    onClick: spec.onClick,
  };
}

function buildHostIconItem(
  action: DockActionConfig,
  slot: "start" | "end",
  onTrigger?: (action: DockActionConfig) => void,
): DockOverflowItem {
  const badge = formatHostBadge(action.badge);
  const priority = action.priority ?? DOCK_ICON_PRIORITIES.defaultHostAction;
  return makeItem({
    id: `action:${action.id}`,
    slot,
    group: slot === "start" ? "nav" : "meta",
    priority,
    neverOverflow:
      Boolean(badge) ||
      (slot === "start" && priority >= HIGH_PRIORITY_HOST_THRESHOLD),
    label: action.label,
    ariaLabel: badge ? `${action.label} (${badge})` : action.label,
    btnClass: "dock-action-btn",
    active: action.active === true,
    ariaMode: "pressed",
    shortcut: action.shortcut,
    badge,
    icon: (
      <HostActionIcon icon={action.icon} size={16} svgPath={action.svgPath} />
    ),
    onClick: () => onTrigger?.(action),
  });
}

const formatBellAria = (count: number, hasWarning?: boolean): string =>
  count > 0
    ? `Inbox, hubs & search (${count}${hasWarning ? ", needs retry" : " unread"})`
    : "Inbox, hubs & search";

function buildCoreItems(
  props: DockProps,
  overlay: OverlayState,
): DockOverflowItem[] {
  const updates = props.hubsUpdateCount ?? 0;
  const pageCount = props.pageCommentCount ?? 0;
  const generalLabel = props.readOnlyNotes
    ? "General question"
    : "General comment";
  return [
    makeItem({
      id: "switcher",
      group: "nav",
      priority: DOCK_ICON_PRIORITIES.switcher,
      label: "Hubs",
      tip: updates > 0 ? `Hubs (${updates} updates) · J` : "Hubs · J",
      ariaLabel: updates > 0 ? `Hubs (${updates} updates)` : "Hubs",
      btnClass: "switcher-btn",
      active:
        overlay.surface.kind === "sheet" &&
        overlay.surface.initialTab === "hubs",
      ariaMode: "expanded",
      shortcut: "J",
      badge: formatSendBadgeCount(updates),
      icon: <LayoutGrid size={16} />,
      onClick: () => props.onToggleSwitcher?.(),
    }),
    makeItem({
      id: "comment",
      group: "tools",
      priority: DOCK_ICON_PRIORITIES.comment,
      label: "Pick element",
      tip: "Pick element · C (or ⌥+Click)",
      ariaLabel: "Pick element to comment",
      btnClass: "comment-btn",
      active: overlay.pickMode,
      ariaMode: "pressed",
      shortcut: "C",
      icon: <MousePointerClick size={16} />,
      onClick: props.onToggleComment,
    }),
    makeItem({
      id: "comments",
      group: "tools",
      priority: DOCK_ICON_PRIORITIES.comments,
      label: "Comments on this page",
      tip: "Page comments · M",
      ariaLabel:
        pageCount > 0
          ? `Comments on this page (${pageCount})`
          : "Comments on this page",
      btnClass: "comments-btn",
      active: overlay.surface.kind === "comments",
      ariaMode: "expanded",
      shortcut: "M",
      badge: formatSendBadgeCount(pageCount),
      icon: <MessageSquareText size={16} />,
      onClick: () => props.onToggleComments?.(),
    }),
    makeItem({
      id: "capture",
      group: "tools",
      priority: DOCK_ICON_PRIORITIES.capture,
      label: "Screenshot",
      ariaLabel: "Capture screenshot",
      btnClass: "capture-btn",
      active: overlay.captureMode,
      ariaMode: "pressed",
      shortcut: "S",
      icon: <Camera size={16} />,
      onClick: () => props.onToggleCapture?.(),
    }),
    makeItem({
      id: "general",
      group: "tools",
      priority: DOCK_ICON_PRIORITIES.general,
      label: generalLabel,
      ariaLabel: `${generalLabel} · G`,
      btnClass: "general-btn",
      shortcut: "G",
      icon: <Plus size={16} />,
      onClick: props.onOpenGeneral,
    }),
    makeItem({
      id: "bell",
      group: "meta",
      priority: DOCK_ICON_PRIORITIES.bell,
      neverOverflow: true,
      label: "Inbox, hubs & search",
      ariaLabel: formatBellAria(props.bellUnreadCount, props.bellHasWarning),
      btnClass: "bell-btn",
      shortcut: "⌘K",
      badge: formatSendBadgeCount(props.bellUnreadCount),
      badgeTone: props.bellHasWarning ? "warn" : undefined,
      icon: <Bell size={16} />,
      onClick: props.onOpenBell,
    }),
    makeItem({
      id: "settings",
      group: "meta",
      priority: DOCK_ICON_PRIORITIES.settings,
      label: "Settings",
      btnClass: "settings-btn",
      active: overlay.surface.kind === "settings",
      ariaMode: "pressed",
      shortcut: ",",
      icon: <Settings size={16} />,
      onClick: props.onOpenSettings,
    }),
  ];
}

function buildDockIconItems(
  props: DockProps,
  overlay: OverlayState,
): DockOverflowItem[] {
  const actions = props.dockActions ?? [];
  const startItems = actions
    .filter((a) => a.position !== "end")
    .map((a) => buildHostIconItem(a, "start", props.onTriggerDockAction));
  if (props.showOutline && props.onToggleOutline) {
    const label =
      props.outlineKind === "artifact" ? "Revisions" : "Pages and history";
    const newCount = props.outlineBadgeCount ?? 0;
    const badge = formatSendBadgeCount(newCount);
    startItems.push(
      makeItem({
        id: "outline",
        slot: "start",
        group: "nav",
        priority: DOCK_ICON_PRIORITIES.outline,
        neverOverflow: true,
        label,
        ariaLabel: badge ? `${label} (${newCount} new)` : label,
        btnClass: "outline-btn",
        extraClass: props.outlineIsPast ? "is-past" : undefined,
        active: overlay.surface.kind === "outline",
        ariaMode: "expanded",
        shortcut: "O",
        badge,
        icon: <PanelLeft size={16} />,
        onClick: props.onToggleOutline,
      }),
    );
  }
  const endItems = actions
    .filter((a) => a.position === "end")
    .map((a) => buildHostIconItem(a, "end", props.onTriggerDockAction));
  return [...startItems, ...buildCoreItems(props, overlay), ...endItems];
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
  const flags: Readonly<Record<string, boolean>> = {
    rail: ctx.rail,
    min: state.folded,
    folding: state.animatingFold,
    still: state.still,
    has: props.reviewCount > 0 && !props.readOnlyNotes,
    unread: props.bellUnreadCount > 0,
    "no-tips":
      Boolean(props.hideTooltips) || state.suppressTips || ctx.showOverflowMenu,
    dragging: state.drag.active,
  };
  return [
    "dock ov-row ov-gap-2",
    "ink",
    ...Object.keys(flags).filter((k) => flags[k]),
  ].join(" ");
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
  const { state, rail, overflowCount } = ctx;
  const dragging = state.drag.active;
  const hidden = !overlay.surfaceFlags.dockVisible || Boolean(props.dockHidden);
  const idle = !hidden && !dragging;
  const chooseSelection =
    idle && props.selectionMode ? props.onChooseSelection : undefined;
  const shieldActive = isShieldActive(overlay);
  const showOverflowMenu =
    idle && state.overflowOpen && !chooseSelection && overflowCount > 0;
  return {
    hidden,
    shieldActive,
    popupOverlap: state.popupOverlap && !shieldActive && !dragging,
    chooseSelection,
    showOverflowMenu,
    className: buildDockClass(props, state, { rail, showOverflowMenu }),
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

  const allIcons = buildDockIconItems(props, overlay);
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
