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
import { ArrowUp, Minus, MoreHorizontal } from "lucide-react";
import type { DockActionConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { formatSendBadgeCount } from "../actions.ts";
import {
  applyDockTranslate,
  useDockDrag,
  useDockMorph,
  useSidebarReappear,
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
  computeSlotCoord,
  readDockSlot,
  resolveEffectiveDockSlot,
  setDockSlot,
  slotToDockPlace,
  slotToEdgeFlush,
  slotToOrientation,
  subscribeDockSlot,
  toggleDockSlotEdge,
  type DockSlot,
} from "../state/dockSlots.ts";
import { isCoarsePointer, isCompactViewport } from "../viewport.ts";
import { buildDockIconItems } from "./DockItems.tsx";
import { DockOverflowMenu, type DockOverflowItem } from "./DockOverflow.tsx";
import { DockSelectionPill } from "./DockSelectionPill.tsx";

const FOLD_CLICK_GUARD_MS = 240;
const FOLD_ANIM_MS = 340;
const POST_FOLD_TIP_SUPPRESS_MS = 360;

export interface DockProps {
  place: DockPlace;
  folded: boolean;
  reviewCount: number;
  bellUnreadCount: number;
  pageCommentCount?: number;
  commentMode: boolean;
  captureMode?: boolean;
  showOutline?: boolean;
  outlineOpen?: boolean;
  outlineKind?: "artifact" | "collection";
  outlineIsPast?: boolean;
  commentsOpen?: boolean;
  switcherOpen?: boolean;
  hideSwitcherButton?: boolean;
  settingsOpen?: boolean;
  selectionMode?: boolean;
  hideTooltips?: boolean;
  busyTone?: "warn" | "accent";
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
    [props.busyTone !== undefined, "busy"],
    [props.hideTooltips === true || props.suppressTips, "no-tips"],
    [motion.dragging, "dragging"],
  ];
  return [
    "dock",
    "ink",
    ...flags.filter(([on]) => on).map(([, name]) => name),
  ].join(" ");
}

interface SettledExpandedSizes {
  compact: boolean;
  bar: { w: number; h: number } | null;
  railH: number | null;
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
  return mode.folded && (measured.w > 220 || measured.h > 108);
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
          <span className="bell-cnt">{item.badge}</span>
        )}
      </span>
    </button>
  );
}

function resolveFoldDotTone(
  busyTone: "warn" | "accent" | undefined,
  reviewCount: number,
): "warn" | "accent" | "neutral" {
  if (busyTone) return busyTone;
  return reviewCount > 0 ? "accent" : "neutral";
}

function HorizontalTuckedTab(props: {
  unreadBadge: string | undefined;
  sendBadge: string | undefined;
  dotTone: "warn" | "accent" | "neutral";
  busy: boolean;
  onFoldClick: (e: MouseEvent<HTMLButtonElement>) => void;
}): ReactElement {
  return (
    <button
      type="button"
      className="pill grip is-h-tab"
      data-tip="Expand tools · H"
      aria-label="Expand tools"
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onFoldClick}
    >
      <span
        className={props.busy ? "dock-fold-dot is-busy" : "dock-fold-dot"}
        data-tone={props.dotTone}
        aria-hidden="true"
      />
      <span className="dock-fold-label">Tools</span>
      {props.unreadBadge && (
        <span className="gc is-inline" aria-hidden="true">
          {props.unreadBadge}
        </span>
      )}
      {props.sendBadge && (
        <span className="gc-send is-inline" aria-hidden="true">
          {props.sendBadge}
        </span>
      )}
    </button>
  );
}

function VerticalTuckedTab(props: {
  unreadBadge: string | undefined;
  sendBadge: string | undefined;
  onFoldClick: (e: MouseEvent<HTMLButtonElement>) => void;
}): ReactElement {
  return (
    <button
      type="button"
      className="pill grip is-v-tab"
      data-tip="Expand tools · H"
      aria-label="Expand tools"
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onFoldClick}
    >
      <span className="dock-tuck-handle" aria-hidden="true" />
      {props.unreadBadge && <span className="gc">{props.unreadBadge}</span>}
      {props.sendBadge && (
        <span className="gc-send" aria-hidden="true">
          {props.sendBadge}
        </span>
      )}
    </button>
  );
}

function DockGripButton(props: {
  folded: boolean;
  orientation: DockOrientation;
  unreadCount: number;
  reviewCount: number;
  busyTone?: "warn" | "accent";
  onFoldClick: (e: MouseEvent<HTMLButtonElement>) => void;
}): ReactElement {
  const unreadBadge = props.folded
    ? formatSendBadgeCount(props.unreadCount)
    : undefined;
  const sendBadge = props.folded
    ? formatSendBadgeCount(props.reviewCount)
    : undefined;
  if (props.folded && props.orientation === "horizontal") {
    return (
      <HorizontalTuckedTab
        unreadBadge={unreadBadge}
        sendBadge={sendBadge}
        dotTone={resolveFoldDotTone(props.busyTone, props.reviewCount)}
        busy={props.busyTone !== undefined}
        onFoldClick={props.onFoldClick}
      />
    );
  }
  if (props.folded) {
    return (
      <VerticalTuckedTab
        unreadBadge={unreadBadge}
        sendBadge={sendBadge}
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

function DockEdgeRail(props: {
  folded: boolean;
  busyTone?: "warn" | "accent";
  hasDrafts: boolean;
}): ReactElement | null {
  if (!props.folded || (!props.busyTone && !props.hasDrafts)) return null;
  const tone = props.busyTone ?? "accent";
  return (
    <div className="dock-chrome-clip" aria-hidden="true">
      <div
        className={props.busyTone ? "dock-edge-rail is-busy" : "dock-edge-rail"}
        data-tone={tone}
      />
    </div>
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
        <ArrowUp size={hasDrafts ? 14 : 15} />
      </span>
      <span className="lb">Send</span>
      {!props.folded && badge && <span className="send-cnt">{badge}</span>}
    </button>
  );
}

function DockDefaultButtons(
  props: DockProps & {
    orientation: DockOrientation;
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
  const hasDrafts = props.reviewCount > 0 && props.readOnlyNotes !== true;
  const grip = (
    <DockGripButton
      folded={props.folded}
      orientation={props.orientation}
      unreadCount={props.bellUnreadCount}
      reviewCount={props.readOnlyNotes ? 0 : props.reviewCount}
      busyTone={props.busyTone}
      onFoldClick={props.onFoldClick}
    />
  );

  return (
    <>
      <DockEdgeRail
        folded={props.folded}
        busyTone={props.busyTone}
        hasDrafts={hasDrafts}
      />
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

function DockSnapGhost(props: {
  slot: DockSlot;
  folded: boolean;
  compact: boolean;
  viewport: { w: number; h: number };
  safe: SafeInsets;
  settled: SettledExpandedSizes;
}): ReactElement {
  const orientation = slotToOrientation(props.slot);
  const place = slotToDockPlace(props.slot);
  const fallback = estimateDockSize(place, props.folded, props.compact);
  let targetSize = fallback;
  if (!props.folded && orientation === "vertical" && props.settled.railH) {
    targetSize = { w: fallback.w, h: props.settled.railH };
  } else if (
    !props.folded &&
    orientation === "horizontal" &&
    props.settled.bar
  ) {
    targetSize = props.settled.bar;
  }
  const pos = computeSlotCoord({
    slot: props.slot,
    size: targetSize,
    viewport: props.viewport,
    safe: props.safe,
  });
  const edge = slotToEdgeFlush(props.slot);
  return (
    <div
      className={props.folded ? "dock-snap-ghost is-min" : "dock-snap-ghost"}
      data-edge-flush={edge}
      aria-hidden="true"
      style={{
        left: `${pos.x}px`,
        top: `${pos.y}px`,
        width: `${targetSize.w}px`,
        height: `${targetSize.h}px`,
      }}
    />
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

  return { foldGuardUntilRef, animatingFold, suppressTips, handleFoldClick };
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

export function Dock(props: DockProps): ReactElement {
  const dockRef = useRef<HTMLDivElement | null>(null);
  const overflowTriggerRef = useRef<HTMLButtonElement | null>(null);
  const viewport = useViewportSize();
  const measuredSafe = useSafeRect(props.safe === undefined);
  const safe = props.safe ?? measuredSafe;
  const compact = isCompactViewport();
  const sidebarReappear = useSidebarReappear();
  const [slot, setSlot] = useState<DockSlot>(readDockSlot);

  const effectiveSlot = resolveEffectiveDockSlot(slot, viewport.w, viewport.h);
  const effectiveOrientation = slotToOrientation(effectiveSlot);
  const derivedPlace = slotToDockPlace(effectiveSlot);
  const allowVertical = !isCoarseOrNarrowHorizontalOnly(viewport.w, viewport.h);
  const chooseSelection = props.selectionMode
    ? props.onChooseSelection
    : undefined;
  const effectiveFolded = props.folded;

  const morphCaptureRef = useRef<() => void>(() => undefined);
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
  const coord = computeSlotCoord({
    slot: effectiveSlot,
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

  useEffect(
    () =>
      subscribeDockSlot((nextSlot) => {
        morphCaptureRef.current();
        setSlot(nextSlot);
        onPlaceChangeRef.current(slotToDockPlace(nextSlot));
      }),
    [],
  );

  useEffect(
    () =>
      subscribeDockOrientation((nextOrientation) => {
        const nextSlot: DockSlot = nextOrientation === "vertical" ? "rm" : "bc";
        setDockSlot(nextSlot);
      }),
    [],
  );

  useSyncDockClearanceVars({
    orientation: effectiveOrientation,
    coord,
    size,
    viewport,
  });

  const handleSlotCommit = (nextSlot: DockSlot): void => {
    setSlot(nextSlot);
    setDockSlot(nextSlot);
    onPlaceChangeRef.current(slotToDockPlace(nextSlot));
  };

  const drag = useDockDrag({
    dockRef,
    folded: effectiveFolded,
    flushX: true,
    allowVertical,
    safe,
    size,
    coord,
    guardUntilRef: fold.foldGuardUntilRef,
    onSlotCommit: handleSlotCommit,
  });

  const edgeFlush = drag.dragging ? "none" : slotToEdgeFlush(effectiveSlot);
  const overflowKey = `${effectiveSlot}:${String(effectiveFolded)}:${String(chooseSelection)}:${String(drag.dragging)}:${overflowItems.length}`;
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
    size,
    safe,
    viewport,
  });

  const morph = useDockMorph(dockRef, {
    morphKey: `${effectiveSlot}:${String(effectiveFolded)}`,
    disabled: drag.dragging || drag.still,
    resolveTargetPosition: (el, naturalSize) => {
      const exactCoord = computeSlotCoord({
        slot: effectiveSlot,
        size: naturalSize,
        viewport,
        safe,
      });
      applyDockTranslate(el, {
        coord: exactCoord,
        orientation: effectiveOrientation,
        place: derivedPlace,
        edgeFlush,
        size: naturalSize,
        safe,
        viewport,
      });
    },
  });
  useEffect(() => {
    morphCaptureRef.current = morph.captureRect;
  }, [morph.captureRect]);

  const showOverflowMenu = isOverflowMenuVisible({
    open: overflow.open,
    folded: effectiveFolded,
    selection: chooseSelection,
    overflowCount: overflowItems.length,
    dragging: drag.dragging,
  });
  const side = dockSide(derivedPlace);
  const selectionHandler = resolveSelectionHandler(chooseSelection, drag);

  const handleDockDoubleClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (isCoarsePointer() || viewport.w <= 640) return;
    if (!isDockRotateTarget(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    morph.captureRect();
    toggleDockSlotEdge();
  };

  return (
    <>
      {drag.dragging && drag.previewSlot && (
        <DockSnapGhost
          slot={drag.previewSlot}
          folded={effectiveFolded}
          compact={compact}
          viewport={viewport}
          safe={safe}
          settled={settled}
        />
      )}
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
        data-busy-tone={props.busyTone}
        data-popup-overlap={hostFx.overlapAttr}
        data-sidebar-reappear={sidebarReappear.attr}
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
