/**
 * Pair Bezel: edge-anchored architectural dock sibling of the flush .ink
 * Top-Edge Console. Docks strictly to viewport perimeter edge slots (right,
 * left, or bottom — avoiding Top Center where the Top-Edge Console lives),
 * automatically switches vertical/horizontal orientation per edge, FLIP-morphs
 * smoothly into whisper-thin flush edge tabs via the quiet Minus control, and
 * keeps every existing tool, badge, shortcut, overflow menu, and popover intact.
 */
import type { MouseEvent, ReactElement, RefObject } from "react";
import { Fragment, useEffect, useRef, useState } from "react";
import { Minus, MoreHorizontal, Send } from "lucide-react";
import type { DockActionConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { formatSendBadgeCount } from "../actions.ts";
import {
  applyDockTranslate,
  useDockDrag,
  useDockMorph,
  useSyncDockClearanceVars,
  useSyncDockTranslate,
  useViewportSize,
} from "../hooks/useDockDrag.ts";
import {
  dockEdgeMargin,
  dockSide,
  estimateDockSize,
  isCoarseOrNarrowHorizontalOnly,
  subscribeDockOrientation,
  useDockHostEffects,
  type DockOrientation,
  type DockPlace,
  type SafeInsets,
} from "../hooks/useDockPosition.ts";
import { useElementSize } from "../hooks/useElementSize.ts";
import { useSafeRect } from "../hooks/useSafeRect.ts";
import {
  computeDockVisibleLimit,
  partitionByPriority,
} from "../state/dockPriority.ts";
import {
  resolveEffectiveDockSlot,
  slotToDockPlace,
  type DockEdgeFlush,
  type DockSlot,
} from "../state/dockSlots.ts";
import {
  readActiveDockSlot,
  readOverlayPrefs,
  resolveLayoutBucket,
  setBarPlacementSlot,
  subscribeOverlayPrefs,
} from "../state/overlayPrefs.ts";
import type { FrameSeamEdge } from "../hooks/useFrameSeam.ts";
import { isCoarsePointer, isCompactViewport } from "../viewport.ts";
import { buildDockIconItems } from "./DockItems.tsx";
import { DockOverflowMenu, type DockOverflowItem } from "./DockOverflow.tsx";
import { DockSelectionPill } from "./DockSelectionPill.tsx";
import {
  commitFrameSeamEdge,
  DockDragPreviewGhost,
  resolveDockEdgeFlushState,
  resolveDockTargetCoord,
  toggleDockPlacementWithSeam,
  useDockSeamPlacement,
  type SettledExpandedSizes,
} from "./dockPlacementHelpers.tsx";
import {
  buildDockSummaryChips,
  buildDockSummaryKey,
  DockTuckedTab,
  type DockSummaryChip,
} from "./DockTuckedTab.tsx";

const FOLD_CLICK_GUARD_MS = 220;
const FOLD_ANIM_MS = 210;
const POST_FOLD_TIP_SUPPRESS_MS = 240;

export interface DockProps {
  hidden?: boolean;
  place: DockPlace;
  folded: boolean;
  frameSelector?: string;
  frameEdges?: readonly FrameSeamEdge[];
  reviewCount: number;
  bellUnreadCount: number;
  hubsUpdateCount?: number;
  pageCommentCount?: number;
  commentMode: boolean;
  captureMode?: boolean;
  showOutline?: boolean;
  outlineOpen?: boolean;
  outlineKind?: "artifact" | "collection";
  outlineIsPast?: boolean;
  outlineBadgeCount?: number;
  commentsOpen?: boolean;
  switcherOpen?: boolean;
  settingsOpen?: boolean;
  selectionMode?: boolean;
  hideTooltips?: boolean;
  dockActions?: readonly DockActionConfig[];
  readOnlyNotes?: boolean;
  safe?: SafeInsets;
  onPlaceChange: (place: DockPlace) => void;
  onToggleFold: () => void;
  onGuardPageClick?: (ms: number) => void;
  onTriggerDockAction?: (action: DockActionConfig) => void;
  onToggleComment: () => void;
  onToggleCapture?: () => void;
  onToggleOutline?: () => void;
  onToggleComments?: () => void;
  onToggleSwitcher?: () => void;
  onOpenGeneral: () => void;
  onOpenBell: () => void;
  onOpenSettings: () => void;
  onOpenSend: () => void;
  onOpenOverflow?: () => void;
  onChooseSelection?: (mode: "note" | "ask") => void;
  onCancelSelection?: () => void;
}

function buildDockClass(
  props: DockProps & {
    orientation: DockOrientation;
    effectiveFolded: boolean;
    animatingFold: boolean;
    suppressTips: boolean;
  },
  motion: { still: boolean; dragging: boolean },
): string {
  const rail = props.orientation === "vertical";
  const flags: Array<[boolean, string]> = [
    [rail, "rail"],
    [props.effectiveFolded, "min"],
    [props.animatingFold, "folding"],
    [motion.still, "still"],
    [props.reviewCount > 0 && props.readOnlyNotes !== true, "has"],
    [props.bellUnreadCount > 0, "unread"],
    [props.hideTooltips === true || props.suppressTips, "no-tips"],
    [motion.dragging, "dragging"],
  ];
  return [
    "dock",
    "ink",
    ...flags.filter(([on]) => on).map(([, name]) => name),
  ].join(" ");
}

function sameSize(
  a: { w: number; h: number } | null,
  b: { w: number; h: number },
): boolean {
  return a !== null && a.w === b.w && a.h === b.h;
}

function nextSettledExpandedSizes(
  settled: SettledExpandedSizes,
  opts: {
    place: DockPlace;
    folded: boolean;
    animatingFold: boolean;
    compact: boolean;
  },
  measured: { w: number; h: number },
): SettledExpandedSizes | null {
  if (settled.compact !== opts.compact) {
    return { compact: opts.compact, bar: null, railH: null };
  }
  if (opts.folded || opts.animatingFold) return null;
  if (opts.place === "ml" || opts.place === "mr") {
    if (measured.h < 120 || settled.railH === measured.h) return null;
    return { ...settled, railH: measured.h };
  }
  if (measured.w < 120 || sameSize(settled.bar, measured)) return null;
  return { ...settled, bar: { w: measured.w, h: measured.h } };
}

function useSettledExpandedSizes(
  opts: {
    place: DockPlace;
    folded: boolean;
    animatingFold: boolean;
    compact: boolean;
  },
  measured: { w: number; h: number },
): SettledExpandedSizes {
  const [settled, setSettled] = useState<SettledExpandedSizes>({
    compact: opts.compact,
    bar: null,
    railH: null,
  });
  const next = nextSettledExpandedSizes(settled, opts, measured);
  if (next) {
    setSettled(next);
    return next;
  }
  return settled;
}

function animatingTargetSize(
  opts: { folded: boolean; isRail: boolean; isBar: boolean },
  fallback: { w: number; h: number },
  settled: SettledExpandedSizes,
): { w: number; h: number; isBar: boolean } {
  if (opts.folded) return { ...fallback, isBar: opts.isBar };
  if (opts.isRail) {
    return {
      w: fallback.w,
      h: settled.railH ?? fallback.h,
      isBar: opts.isBar,
    };
  }
  return { ...(settled.bar ?? fallback), isBar: opts.isBar };
}

function isStaleMeasurement(
  mode: { folded: boolean; isRail: boolean; isBar: boolean },
  measured: { w: number; h: number },
): boolean {
  if (mode.isBar) return measured.w < 120;
  if (mode.isRail) return measured.w > 80 || measured.h < 120;
  return mode.folded && (measured.w > 280 || measured.h > 220);
}

function resolvedDockSize(
  opts: {
    place: DockPlace;
    folded: boolean;
    compact: boolean;
    animatingFold: boolean;
  },
  measured: { w: number; h: number },
  settled: SettledExpandedSizes,
): { w: number; h: number; isBar: boolean } {
  const { place, folded, compact, animatingFold } = opts;
  const fallback = estimateDockSize(place, folded, compact);
  const isRail = !folded && (place === "ml" || place === "mr");
  const isBar = !folded && !isRail;
  const mode = { folded, isRail, isBar };
  if (animatingFold || isStaleMeasurement(mode, measured)) {
    return animatingTargetSize(mode, fallback, settled);
  }
  return { w: measured.w, h: measured.h, isBar };
}

function DockIconButton(props: {
  item: DockOverflowItem;
  folded: boolean;
}): ReactElement {
  const { item, folded } = props;
  return (
    <button
      type="button"
      className={item.className}
      data-act={item.dataAct}
      data-tip={item.tip}
      aria-label={item.ariaLabel}
      aria-pressed={item.ariaPressed}
      aria-expanded={item.ariaExpanded}
      onMouseDown={(event) => event.preventDefault()}
      onClick={item.onClick}
    >
      <span className="ic">
        {item.icon}
        {!folded && item.badge && (
          <span
            className="bell-cnt"
            data-wide={item.badge.length > 1 ? "true" : undefined}
          >
            {item.badge}
          </span>
        )}
      </span>
    </button>
  );
}

function DockGripButton(props: {
  folded: boolean;
  orientation: DockOrientation;
  edgeFlush: DockEdgeFlush;
  summaryChips: readonly DockSummaryChip[];
  onFoldClick: (e: MouseEvent<HTMLButtonElement>) => void;
}): ReactElement {
  if (props.folded) {
    return (
      <DockTuckedTab
        orientation={props.orientation}
        edgeFlush={props.edgeFlush}
        chips={props.summaryChips}
        onFoldClick={props.onFoldClick}
      />
    );
  }
  return (
    <button
      type="button"
      className="pill grip"
      data-tip="Minimize tools · H"
      aria-label="Minimize tools"
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onFoldClick}
    >
      <span className="ic">
        <Minus size={14} aria-hidden="true" />
      </span>
    </button>
  );
}

function DockSendButton(props: {
  reviewCount: number;
  folded: boolean;
  readOnlyNotes?: boolean;
  onOpenSend: () => void;
}): ReactElement {
  const readonly = props.readOnlyNotes === true;
  const badge = readonly ? undefined : formatSendBadgeCount(props.reviewCount);
  const hasDrafts = Boolean(badge);
  return (
    <button
      type="button"
      className={hasDrafts ? "pill primary has-drafts" : "pill primary"}
      data-act="send"
      data-tip={readonly ? "Read-only snapshot" : "Send · ⌘↵"}
      aria-label={
        hasDrafts ? `Send feedback (${props.reviewCount})` : "Send feedback"
      }
      disabled={readonly}
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onOpenSend}
    >
      <span className="ic">
        <Send size={15} />
      </span>
      {!props.folded && badge && (
        <span
          className="send-cnt"
          data-wide={badge.length > 1 ? "true" : undefined}
        >
          {badge}
        </span>
      )}
    </button>
  );
}

function DockDefaultButtons(
  props: DockProps & {
    orientation: DockOrientation;
    edgeFlush: DockEdgeFlush;
    summaryChips: readonly DockSummaryChip[];
    visibleItems: readonly DockOverflowItem[];
    hasOverflow: boolean;
    overflowOpen: boolean;
    overflowTriggerRef: RefObject<HTMLButtonElement | null>;
    onToggleOverflow: () => void;
    onFoldClick: (e: MouseEvent<HTMLButtonElement>) => void;
  },
): ReactElement {
  const startAndCore = props.visibleItems.filter((item) => item.slot !== "end");
  const endItems = props.visibleItems.filter((item) => item.slot === "end");
  const grip = (
    <DockGripButton
      folded={props.folded}
      orientation={props.orientation}
      edgeFlush={props.edgeFlush}
      summaryChips={props.summaryChips}
      onFoldClick={props.onFoldClick}
    />
  );

  return (
    <>
      {grip}
      {!props.folded && <span className="dock-cap-sep" aria-hidden="true" />}
      <div
        className="dock-items"
        aria-hidden={props.folded || undefined}
        inert={props.folded || undefined}
      >
        <div className="dock-items-inner">
          {startAndCore.map((item, idx) => {
            const prev = idx > 0 ? startAndCore[idx - 1] : undefined;
            const showGroupSep =
              prev !== undefined &&
              prev.group !== undefined &&
              item.group !== undefined &&
              prev.group !== item.group;
            return (
              <Fragment key={item.id}>
                {showGroupSep && (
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
                props.overflowOpen
                  ? "pill overflow-btn on"
                  : "pill overflow-btn"
              }
              data-act="more"
              data-tip="More actions"
              aria-label="More dock actions"
              aria-haspopup="menu"
              onMouseDown={(event) => event.preventDefault()}
              aria-expanded={props.overflowOpen}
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
    </>
  );
}

function useFoldTransition(options: {
  folded: boolean;
  onBeforeFold?: () => void;
  onGuardPageClick?: (ms: number) => void;
  onToggleFold: () => void;
}): {
  foldGuardUntilRef: RefObject<number>;
  animatingFold: boolean;
  suppressTips: boolean;
  finishFoldAnim: () => void;
  handleFoldClick: (event: MouseEvent<HTMLButtonElement>) => void;
} {
  const foldGuardUntilRef = useRef(0);
  const [foldSeq, setFoldSeq] = useState(0);
  const [animatingFold, setAnimatingFold] = useState(false);
  const [suppressTips, setSuppressTips] = useState(false);
  const [prevFolded, setPrevFolded] = useState(options.folded);
  if (prevFolded !== options.folded) {
    setPrevFolded(options.folded);
    setFoldSeq((seq) => seq + 1);
    setAnimatingFold(true);
    setSuppressTips(true);
  }

  useEffect(() => {
    if (foldSeq === 0) return undefined;
    const animId = window.setTimeout(() => {
      setAnimatingFold(false);
    }, FOLD_ANIM_MS);
    const tipId = window.setTimeout(() => {
      setSuppressTips(false);
    }, POST_FOLD_TIP_SUPPRESS_MS);
    return (): void => {
      window.clearTimeout(animId);
      window.clearTimeout(tipId);
    };
  }, [foldSeq]);

  const handleFoldClick = (event: MouseEvent<HTMLButtonElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    options.onBeforeFold?.();
    foldGuardUntilRef.current = performance.now() + FOLD_CLICK_GUARD_MS;
    setFoldSeq((seq) => seq + 1);
    setAnimatingFold(true);
    setSuppressTips(true);
    options.onGuardPageClick?.(FOLD_CLICK_GUARD_MS);
    options.onToggleFold();
  };

  return {
    foldGuardUntilRef,
    animatingFold,
    suppressTips,
    finishFoldAnim: () => setAnimatingFold(false),
    handleFoldClick,
  };
}

function isOverflowMenuVisible(opts: {
  open: boolean;
  folded: boolean;
  selection: unknown;
  overflowCount: number;
  dragging: boolean;
}): boolean {
  return (
    opts.open &&
    !opts.folded &&
    !opts.selection &&
    !opts.dragging &&
    opts.overflowCount > 0
  );
}

function useOverflowMenuState(
  contextKey: string,
  onOpen?: () => void,
): {
  open: boolean;
  close: () => void;
  toggle: () => void;
} {
  const [open, setOpen] = useState(false);
  const [prevKey, setPrevKey] = useState(contextKey);
  if (prevKey !== contextKey) {
    setPrevKey(contextKey);
    if (open) setOpen(false);
  }
  return {
    open,
    close: () => setOpen(false),
    toggle: () => {
      if (!open) onOpen?.();
      setOpen((prev) => !prev);
    },
  };
}

function resolveSelectionHandler(
  chooseSelection: ((mode: "note" | "ask") => void) | undefined,
  motion: { dragging: boolean },
): ((mode: "note" | "ask") => void) | undefined {
  return motion.dragging ? undefined : chooseSelection;
}

function isDockRotateTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest(".pill") === null;
}

function useSyncSeamSurfaceVar(
  dockRef: RefObject<HTMLDivElement | null>,
  seamEdge: FrameSeamEdge | null,
  snapshot: {
    readonly surfaceBg: string | null;
    readonly surfaceBorder?: string | null;
  } | null,
): void {
  const surfaceBg = snapshot?.surfaceBg ?? null;
  const surfaceBorder = snapshot?.surfaceBorder ?? null;
  useEffect(() => {
    const el = dockRef.current;
    if (!el) return;
    if (seamEdge && surfaceBg) {
      el.style.setProperty("--ov-frame-bg", surfaceBg);
    } else {
      el.style.removeProperty("--ov-frame-bg");
    }
    if (seamEdge && surfaceBorder) {
      el.style.setProperty("--ov-frame-border", surfaceBorder);
    } else {
      el.style.removeProperty("--ov-frame-border");
    }
  }, [dockRef, seamEdge, surfaceBg, surfaceBorder]);
}

function useDockLayoutPrefs(
  viewport: { readonly w: number; readonly h: number },
  morphCaptureRef: RefObject<() => void>,
): {
  readonly bucket: "desktop" | "compact";
  readonly effectiveSlot: DockSlot;
  readonly attachToFrame: boolean;
} {
  const [, setPrefsTick] = useState(0);
  useEffect(
    () =>
      subscribeOverlayPrefs(() => {
        morphCaptureRef.current();
        setPrefsTick((n) => n + 1);
      }),
    [morphCaptureRef],
  );
  useEffect(
    () =>
      subscribeDockOrientation((nextOrientation) => {
        const nextSlot: DockSlot = nextOrientation === "vertical" ? "rm" : "bc";
        setBarPlacementSlot({
          bucket: "desktop",
          target: "dock",
          slot: nextSlot,
        });
      }),
    [],
  );
  const bucket = resolveLayoutBucket(viewport.w, viewport.h);
  const slot = readActiveDockSlot(viewport.w, viewport.h);
  const prefs = readOverlayPrefs();
  return {
    bucket,
    effectiveSlot: resolveEffectiveDockSlot(slot, viewport.w, viewport.h),
    attachToFrame: prefs.desktop.attachToFrame,
  };
}

function buildDockMorphKey(opts: {
  readonly slotKey: string;
  readonly folded: boolean;
  readonly summaryKey: string;
  readonly selectionMode: boolean;
}): string {
  if (opts.folded) return `${opts.slotKey}:1:${opts.summaryKey}`;
  return [opts.slotKey, "0", opts.selectionMode ? "sel" : "bar"].join(":");
}

function resolveDockSummaryChips(props: DockProps): {
  readonly chips: readonly DockSummaryChip[];
  readonly key: string;
} {
  const chips = buildDockSummaryChips({
    dockActions: props.dockActions,
    hubsUpdateCount: props.hubsUpdateCount ?? 0,
    unreadCount: props.bellUnreadCount,
    reviewCount: props.readOnlyNotes ? 0 : props.reviewCount,
    pageCommentCount: props.pageCommentCount ?? 0,
  });
  return { chips, key: buildDockSummaryKey(chips) };
}

function resolveDockOverlayVisibility(opts: {
  readonly hidden: boolean;
  readonly overflowOpen: boolean;
  readonly folded: boolean;
  readonly chooseSelection: ((mode: "note" | "ask") => void) | undefined;
  readonly overflowCount: number;
  readonly dragging: boolean;
  readonly still: boolean;
}): {
  readonly showOverflowMenu: boolean;
  readonly selectionHandler: ((mode: "note" | "ask") => void) | undefined;
  readonly morphDisabled: boolean;
  readonly hiddenAttr: "true" | undefined;
} {
  const hiddenAttr: "true" | undefined = opts.hidden ? "true" : undefined;
  if (opts.hidden) {
    return {
      showOverflowMenu: false,
      selectionHandler: undefined,
      morphDisabled: true,
      hiddenAttr,
    };
  }
  return {
    showOverflowMenu: isOverflowMenuVisible({
      open: opts.overflowOpen,
      folded: opts.folded,
      selection: opts.chooseSelection,
      overflowCount: opts.overflowCount,
      dragging: opts.dragging,
    }),
    selectionHandler: resolveSelectionHandler(opts.chooseSelection, {
      dragging: opts.dragging,
    }),
    morphDisabled: opts.dragging || opts.still,
    hiddenAttr,
  };
}

export function Dock(props: DockProps): ReactElement {
  const dockRef = useRef<HTMLDivElement | null>(null);
  const overflowTriggerRef = useRef<HTMLButtonElement | null>(null);
  const viewport = useViewportSize();
  const measuredSafe = useSafeRect(props.safe === undefined);
  const safe = props.safe ?? measuredSafe;
  const compact = isCompactViewport();
  const hidden = Boolean(props.hidden);
  const morphCaptureRef = useRef<() => void>(() => undefined);
  const { bucket, effectiveSlot, attachToFrame } = useDockLayoutPrefs(
    viewport,
    morphCaptureRef,
  );

  const allowVertical = !isCoarseOrNarrowHorizontalOnly(viewport.w, viewport.h);
  const placement = useDockSeamPlacement({
    frameSelector: props.frameSelector,
    frameEdges: props.frameEdges,
    attachToFrame,
    allowVertical,
    bucket,
    compact,
    effectiveSlot,
    viewport,
  });
  const {
    frameSeam,
    seamEdge,
    seamAttached,
    frameSeamTarget,
    orientation: effectiveOrientation,
    place: derivedPlace,
    slotKey,
  } = placement;
  const chooseSelection = props.selectionMode
    ? props.onChooseSelection
    : undefined;
  const effectiveFolded = props.folded;
  const summary = resolveDockSummaryChips(props);
  const summaryChips = summary.chips;
  const summaryKey = summary.key;

  const fold = useFoldTransition({
    folded: effectiveFolded,
    onBeforeFold: () => morphCaptureRef.current(),
    onGuardPageClick: props.onGuardPageClick,
    onToggleFold: props.onToggleFold,
  });

  const allIconItems = buildDockIconItems(props);
  const maxVisibleIcons = computeDockVisibleLimit(allIconItems, {
    place: derivedPlace,
    viewport,
    safe,
    edge: dockEdgeMargin(viewport.w),
    compact,
  });
  const { visible: visibleIconItems, overflow: overflowItems } =
    partitionByPriority(allIconItems, maxVisibleIcons);

  const measured = useElementSize(
    dockRef,
    estimateDockSize(derivedPlace, effectiveFolded, compact),
  );
  const settled = useSettledExpandedSizes(
    {
      place: derivedPlace,
      folded: effectiveFolded,
      animatingFold: fold.animatingFold,
      compact,
    },
    measured,
  );
  const { w, h } = resolvedDockSize(
    {
      place: derivedPlace,
      folded: effectiveFolded,
      compact,
      animatingFold: fold.animatingFold,
    },
    measured,
    settled,
  );
  const size = { w, h };
  const coord = resolveDockTargetCoord({
    seamEdge,
    seamSnapshot: frameSeam.snapshot,
    effectiveSlot,
    size,
    viewport,
    safe,
  });

  const onPlaceChangeRef = useRef(props.onPlaceChange);
  useEffect(() => {
    onPlaceChangeRef.current = props.onPlaceChange;
  });

  useEffect(() => {
    if (props.place !== derivedPlace) {
      onPlaceChangeRef.current(derivedPlace);
    }
  }, [derivedPlace, props.place]);

  useSyncDockClearanceVars({
    orientation: effectiveOrientation,
    coord,
    size,
    expandedBarHeight:
      settled.bar?.h ?? estimateDockSize("bc", false, compact).h,
    viewport,
    frameSeamAttached: seamAttached,
  });

  const handleSlotCommit = (nextSlot: DockSlot): void => {
    setBarPlacementSlot({ bucket, target: "dock", slot: nextSlot });
    onPlaceChangeRef.current(slotToDockPlace(nextSlot));
  };

  const handleFrameSeamCommit = (edge: FrameSeamEdge): void => {
    morphCaptureRef.current();
    onPlaceChangeRef.current(commitFrameSeamEdge(edge));
  };

  const drag = useDockDrag({
    dockRef,
    folded: effectiveFolded,
    flushX: true,
    allowVertical,
    safe,
    size,
    coord,
    frameSeamTarget,
    guardUntilRef: fold.foldGuardUntilRef,
    onSlotCommit: handleSlotCommit,
    onFrameSeamCommit: handleFrameSeamCommit,
  });

  const edgeFlush = resolveDockEdgeFlushState({
    dragging: drag.dragging,
    seamEdge,
    effectiveSlot,
  });
  const overflowKey = `${slotKey}:${String(effectiveFolded)}:${String(chooseSelection)}:${String(drag.dragging)}:${overflowItems.length}`;
  const overflow = useOverflowMenuState(overflowKey, props.onOpenOverflow);
  const hostFx = useDockHostEffects(dockRef, {
    commentMode: props.commentMode,
    captureMode: props.captureMode,
    dragging: drag.dragging,
  });
  useSyncDockTranslate(dockRef, {
    coord,
    dragging: drag.dragging,
    orientation: effectiveOrientation,
    place: derivedPlace,
    edgeFlush,
    frameSeamAttached: seamAttached,
    size,
    safe,
    viewport,
  });
  useSyncSeamSurfaceVar(dockRef, seamEdge, frameSeam.snapshot);

  const morphKey = buildDockMorphKey({
    slotKey,
    folded: effectiveFolded,
    summaryKey,
    selectionMode: Boolean(chooseSelection),
  });
  const viewportKey = `${viewport.w}x${viewport.h}`;
  const liveRectKey = `${coord.x}:${coord.y}:${size.w}:${size.h}:${viewportKey}`;
  const visibility = resolveDockOverlayVisibility({
    hidden,
    overflowOpen: overflow.open,
    folded: effectiveFolded,
    chooseSelection,
    overflowCount: overflowItems.length,
    dragging: drag.dragging,
    still: drag.still,
  });
  const morph = useDockMorph(dockRef, {
    morphKey,
    liveRectKey,
    viewportKey,
    disabled: visibility.morphDisabled,
    onMorphEnd: fold.finishFoldAnim,
    resolveTargetPosition: (el, naturalSize) => {
      const exactCoord = resolveDockTargetCoord({
        seamEdge,
        seamSnapshot: frameSeam.snapshot,
        effectiveSlot,
        size: naturalSize,
        viewport,
        safe,
      });
      applyDockTranslate(el, {
        coord: exactCoord,
        orientation: effectiveOrientation,
        place: derivedPlace,
        edgeFlush,
        frameSeamAttached: seamAttached,
        size: naturalSize,
        safe,
        viewport,
      });
    },
  });
  useEffect(() => {
    morphCaptureRef.current = morph.captureRect;
  }, [morph.captureRect]);

  const { showOverflowMenu, selectionHandler, hiddenAttr } = visibility;
  const side = dockSide(derivedPlace);

  const handleDockDoubleClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (isCoarsePointer() || viewport.w <= 640) return;
    if (!isDockRotateTarget(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    morph.captureRect();
    toggleDockPlacementWithSeam({
      bucket,
      seamAttached,
      frameSeam,
      attachToFrame,
      orientation: effectiveOrientation,
      viewport,
    });
  };

  return (
    <>
      <DockDragPreviewGhost
        dragging={drag.dragging}
        previewFrameSeamEdge={drag.previewFrameSeamEdge}
        previewSlot={drag.previewSlot}
        seamSnapshot={frameSeam.snapshot}
        folded={effectiveFolded}
        compact={compact}
        viewport={viewport}
        safe={safe}
        settled={settled}
      />
      {selectionHandler && (
        <DockSelectionPill
          place={derivedPlace}
          folded={effectiveFolded}
          coord={coord}
          size={size}
          safe={safe}
          readOnlyNotes={props.readOnlyNotes}
          onChoose={selectionHandler}
          onCancel={props.onCancelSelection}
        />
      )}
      {showOverflowMenu && (
        <DockOverflowMenu
          items={overflowItems}
          place={derivedPlace}
          coord={coord}
          size={size}
          safe={safe}
          triggerRef={overflowTriggerRef}
          onClose={overflow.close}
        />
      )}
      <div
        ref={dockRef}
        className={buildDockClass(
          {
            ...props,
            orientation: effectiveOrientation,
            effectiveFolded,
            animatingFold: fold.animatingFold,
            suppressTips: fold.suppressTips || showOverflowMenu,
          },
          {
            still: drag.still,
            dragging: drag.dragging,
          },
        )}
        data-at={side}
        data-place={derivedPlace}
        data-slot={effectiveSlot}
        data-orientation={effectiveOrientation}
        data-edge-flush={edgeFlush}
        data-frame-seam={seamEdge ?? undefined}
        data-popup-overlap={hostFx.overlapAttr}
        data-dock-hidden={hiddenAttr}
        aria-hidden={hiddenAttr}
        role="toolbar"
        aria-label="Review toolbar"
        tabIndex={-1}
        onPointerDown={drag.onPointerDown}
        onClickCapture={drag.onClickCapture}
        onDoubleClick={handleDockDoubleClick}
      >
        <DockDefaultButtons
          {...props}
          orientation={effectiveOrientation}
          edgeFlush={edgeFlush}
          summaryChips={summaryChips}
          place={derivedPlace}
          visibleItems={visibleIconItems}
          hasOverflow={overflowItems.length > 0}
          overflowOpen={showOverflowMenu}
          overflowTriggerRef={overflowTriggerRef}
          onToggleOverflow={overflow.toggle}
          onFoldClick={fold.handleFoldClick}
        />
      </div>
    </>
  );
}
