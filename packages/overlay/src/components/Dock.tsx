/**
 * Fixed-width draggable 8-snap floating dock with concentric pill geometry,
 * smooth fold/expand with mobile click-through guard, host-supplied dockActions,
 * one-shot Pick element button, unified Bell inbox & search button with unread
 * indicator (counting ONLY unread notifications/replies, never outgoing
 * drafts), Send with draft count badge, compact touch selection bar, and
 * offline handoff pill with HTTP-safe copy fallback.
 */
import type { CSSProperties, MouseEvent, ReactElement, RefObject } from "react";
import { useEffect, useRef, useState } from "react";
import { ArrowUp, ChevronRight, MoreHorizontal } from "lucide-react";
import type {
  DeliveryReceipt,
  DockActionConfig,
} from "@ryansaxe/pair-protocol/overlay-types";
import { formatSendBadgeCount } from "../actions.ts";
import { useDockDrag } from "../hooks/useDockDrag.ts";
import {
  computePlaceCoord,
  dockEdgeMargin,
  dockSide,
  estimateDockSize,
  resolveEffectiveDockPlace,
  useDockHostEffects,
  useDockRailY,
  useSyncDockTranslate,
  type DockCoord,
  type DockPlace,
  type SafeInsets,
} from "../hooks/useDockPosition.ts";
import { useElementSize } from "../hooks/useElementSize.ts";
import { useSafeRect } from "../hooks/useSafeRect.ts";
import {
  computeDockVisibleLimit,
  partitionByPriority,
} from "../state/dockPriority.ts";
import type { StatusPillAction, StatusPillModel } from "../state/status.ts";
import type { WakeRetryRequest } from "../transport.ts";
import { isCoarsePointer, isCompactViewport } from "../viewport.ts";
import { buildDockIconItems } from "./DockItems.tsx";
import { DockOverflowMenu, type DockOverflowItem } from "./DockOverflow.tsx";
import { DockSelectionPill } from "./DockSelectionPill.tsx";
import { StatusPill } from "./StatusPill.tsx";

const FOLD_CLICK_GUARD_MS = 240;
const FOLD_ANIM_MS = 280;
const POST_FOLD_TIP_SUPPRESS_MS = 320;

export interface DockProps {
  place: DockPlace;
  folded: boolean;
  reviewCount: number;
  bellUnreadCount: number;
  commentMode: boolean;
  captureMode?: boolean;
  showOutline?: boolean;
  outlineOpen?: boolean;
  settingsOpen?: boolean;
  selectionMode?: boolean;
  hideStatusPill?: boolean;
  hideTooltips?: boolean;
  statusPill: StatusPillModel | null;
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
  onOpenGeneral: () => void;
  onOpenBell: () => void;
  onOpenSettings: () => void;
  onOpenSend: () => void;
  onOpenOverflow?: () => void;
  onStatusAction: (action: StatusPillAction) => void;
  onDismissWake?: (key: string) => void;
  onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
  onChooseSelection?: (mode: "note" | "ask") => void;
  onCancelSelection?: () => void;
}

interface PillLayoutInput {
  place: DockPlace;
  coord: DockCoord;
  size: { w: number; h: number };
  safe: SafeInsets;
  viewport: { w: number; h: number };
}

const MAX_PILL_WIDTH = 460;

type SideRailPillCSS = CSSProperties & {
  "--st-side-inset"?: string;
  "--st-side-clear-inset"?: string;
  "--st-side-opp-edge"?: string;
};

function centeredInsetAnchor(edge: number, safe: SafeInsets): CSSProperties {
  const left = edge + safe.left;
  const right = edge + safe.right;
  return {
    left: `${left}px`,
    right: `${right}px`,
    width: "var(--st-slot-width, fit-content)",
    marginInline: "auto",
    maxWidth: `min(${MAX_PILL_WIDTH}px, calc(100vw - ${left + right}px))`,
  };
}

function barHorizontalAnchor(input: PillLayoutInput): CSSProperties {
  const vw = input.viewport.w;
  const edge = dockEdgeMargin(vw);
  if (input.place.endsWith("r")) {
    const right = Math.max(
      edge + input.safe.right,
      vw - (input.coord.x + input.size.w),
    );
    return {
      right: `${right}px`,
      maxWidth: `min(${MAX_PILL_WIDTH}px, calc(100vw - ${right + edge + input.safe.left}px))`,
    };
  }
  if (input.place.endsWith("c")) {
    return centeredInsetAnchor(edge, input.safe);
  }
  const left = Math.max(edge + input.safe.left, input.coord.x);
  return {
    left: `${left}px`,
    maxWidth: `min(${MAX_PILL_WIDTH}px, calc(100vw - ${left + edge + input.safe.right}px))`,
  };
}

function sideRailPillStyle(
  input: PillLayoutInput,
  side: "left" | "right",
): SideRailPillCSS {
  const bottom = `${16 + input.safe.bottom}px`;
  const edge = dockEdgeMargin(input.viewport.w);
  const railCrowdsBottom =
    input.coord.y + input.size.h > input.viewport.h - 62 - input.safe.bottom;
  const sideSafe = side === "right" ? input.safe.right : input.safe.left;
  const oppSafe = side === "right" ? input.safe.left : input.safe.right;
  const clearedInset = edge + input.size.w + 10 + sideSafe;
  const baseInset = railCrowdsBottom ? clearedInset : 16 + sideSafe;
  const oppEdge = edge + oppSafe;
  const sideAnchor: CSSProperties =
    side === "right"
      ? { right: "var(--st-slot-inset, var(--st-side-inset))" }
      : { left: "var(--st-slot-inset, var(--st-side-inset))" };
  const style: SideRailPillCSS = {
    bottom,
    ...sideAnchor,
    maxWidth: `min(${MAX_PILL_WIDTH}px, calc(100vw - var(--st-slot-inset, var(--st-side-inset)) - var(--st-side-opp-edge)))`,
    "--st-side-inset": `${baseInset}px`,
    "--st-side-clear-inset": `${clearedInset}px`,
    "--st-side-opp-edge": `${oppEdge}px`,
  };
  return style;
}

function statusPillAlign(place: DockPlace): "start" | "center" | "end" {
  if (place.endsWith("r")) return "end";
  if (place.endsWith("l")) return "start";
  return "center";
}

function statusPillOpenDirection(place: DockPlace): "above" | "below" {
  return dockSide(place) === "top" ? "below" : "above";
}

function statusPillStyle(input: PillLayoutInput): CSSProperties {
  const side = dockSide(input.place);
  if (side === "left" || side === "right") {
    return sideRailPillStyle(input, side);
  }
  const horiz = barHorizontalAnchor(input);
  if (side === "top") {
    return { top: `${input.coord.y + input.size.h + 8}px`, ...horiz };
  }
  const edge = dockEdgeMargin(input.viewport.w);
  const bottom = Math.max(
    edge + input.safe.bottom,
    input.viewport.h - input.coord.y + 8,
  );
  return { bottom: `${bottom}px`, ...horiz };
}

function resolveBusyTone(
  pill: StatusPillModel | null,
): "warn" | "accent" | undefined {
  if (!pill?.busy) return undefined;
  return pill.tone === "warn" ? "warn" : "accent";
}

function buildDockClass(
  props: DockProps & {
    effectivePlace: DockPlace;
    effectiveFolded: boolean;
    animatingFold: boolean;
    suppressTips: boolean;
  },
  motion: { still: boolean; dragging: boolean; settling: boolean },
  hasPill: boolean,
): string {
  const rail = props.effectivePlace === "ml" || props.effectivePlace === "mr";
  const flags: Array<[boolean, string]> = [
    [rail, "rail"],
    [props.effectiveFolded, "min"],
    [props.animatingFold, "folding"],
    [motion.still, "still"],
    [motion.settling, "settling"],
    [props.reviewCount > 0, "has"],
    [props.bellUnreadCount > 0, "unread"],
    [props.statusPill?.busy === true, "busy"],
    [hasPill, "has-pill"],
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
  return mode.folded && (measured.w > 64 || measured.h > 64);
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

function isRightSnappedBar(place: DockPlace): boolean {
  return place === "br" || place === "tr";
}

function DockGripButton(props: {
  folded: boolean;
  unreadCount: number;
  onFoldClick: (e: MouseEvent<HTMLButtonElement>) => void;
}): ReactElement {
  return (
    <button
      type="button"
      className="pill grip"
      data-tip={props.folded ? "Expand · H" : "Fold · H"}
      aria-label={props.folded ? "Expand dock" : "Fold dock"}
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onFoldClick}
    >
      <span className="ic">
        <ChevronRight size={16} />
      </span>
      <span className="gc">{formatSendBadgeCount(props.unreadCount)}</span>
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
  const badge = formatSendBadgeCount(props.reviewCount);
  return (
    <button
      type="button"
      className="pill primary"
      data-act="send"
      data-tip={readonly ? "Read-only snapshot" : "Send · ⌘↵"}
      aria-label="Send feedback"
      disabled={readonly}
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onOpenSend}
    >
      <span className="ic">
        <ArrowUp size={16} />
      </span>
      <span className="lb">Send</span>
      {!props.folded && badge && !readonly && (
        <span className="send-cnt">{badge}</span>
      )}
    </button>
  );
}

function DockDefaultButtons(
  props: DockProps & {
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
  const gripAtEnd = isRightSnappedBar(props.place);
  const grip = (
    <DockGripButton
      folded={props.folded}
      unreadCount={props.bellUnreadCount}
      onFoldClick={props.onFoldClick}
    />
  );

  return (
    <>
      {!gripAtEnd && grip}
      <div
        className="dock-items"
        aria-hidden={props.folded || undefined}
        inert={props.folded || undefined}
      >
        <div className="dock-items-inner">
          {startAndCore.map((item) => (
            <DockIconButton key={item.id} item={item} folded={props.folded} />
          ))}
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
          <span className="dock-sep" />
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
      {gripAtEnd && grip}
    </>
  );
}

function readDroppedTranslateY(el: HTMLDivElement): number | null {
  const parts = el.style.translate.trim().split(/\s+/);
  const parsed = parts.length >= 2 ? Number.parseFloat(parts[1] ?? "") : NaN;
  if (Number.isFinite(parsed)) return Math.round(parsed);
  const top = el.getBoundingClientRect().top;
  return Number.isFinite(top) ? Math.round(top) : null;
}

function DockGhost(props: {
  ghostPlace: DockPlace | null;
  folded: boolean;
  compact: boolean;
  safe: SafeInsets;
  railY: number | null;
  dragRailY?: number | null;
  expandedRailHeight?: number;
  barWidth: number;
}): ReactElement | null {
  if (!props.ghostPlace) return null;
  const base = estimateDockSize(props.ghostPlace, props.folded, props.compact);
  const isRail =
    !props.folded && (props.ghostPlace === "ml" || props.ghostPlace === "mr");
  const isBar = !props.folded && !isRail;
  let size = base;
  if (isBar) {
    size = { w: props.barWidth, h: base.h };
  } else if (isRail && props.expandedRailHeight) {
    size = { w: base.w, h: props.expandedRailHeight };
  }
  const coord = computePlaceCoord(props.ghostPlace, size, {
    ...props.safe,
    railY: props.dragRailY ?? props.railY,
    folded: props.folded,
    compact: props.compact,
    expandedRailHeight: props.expandedRailHeight,
  });
  return (
    <div
      className="snap-ghost"
      data-side={dockSide(props.ghostPlace)}
      aria-hidden="true"
      style={{
        translate: `${coord.x}px ${coord.y}px`,
        width: `${size.w}px`,
        height: `${size.h}px`,
        borderRadius: `${Math.min(size.w, size.h) / 2}px`,
      }}
    />
  );
}

function resolveDockPresentation(
  props: DockProps,
  viewport: { w: number; h: number },
): {
  chooseSelection: ((mode: "note" | "ask") => void) | undefined;
  effectivePlace: DockPlace;
  effectiveFolded: boolean;
} {
  return {
    chooseSelection: props.selectionMode ? props.onChooseSelection : undefined,
    effectivePlace: resolveEffectiveDockPlace(
      props.place,
      viewport.h,
      viewport.w,
    ),
    effectiveFolded: props.folded,
  };
}

function readNextRailY(
  place: DockPlace,
  el: HTMLDivElement | null,
): number | null {
  if (!el || (place !== "ml" && place !== "mr")) return null;
  return readDroppedTranslateY(el);
}

function normalizePickPillCopy(
  pill: StatusPillModel | null,
): StatusPillModel | null {
  if (
    pill?.action?.kind === "cancel_pick" &&
    pill.text === "Tap anything to comment" &&
    !isCoarsePointer()
  ) {
    return { ...pill, text: "Click anything to comment" };
  }
  return pill;
}

function isStatusPillSuppressed(
  props: DockProps,
  opts: {
    chooseSelection: unknown;
    dragging: boolean;
    settling: boolean;
    popupOverlap: boolean;
  },
): boolean {
  return Boolean(
    opts.chooseSelection ||
    opts.dragging ||
    opts.settling ||
    opts.popupOverlap ||
    props.hideStatusPill ||
    props.folded,
  );
}

function resolveVisibleStatusPill(
  props: DockProps,
  opts: {
    chooseSelection: unknown;
    dragging: boolean;
    settling: boolean;
    popupOverlap: boolean;
    showOverflowMenu: boolean;
    side: "top" | "bottom" | "left" | "right";
    coordY: number;
  },
): StatusPillModel | null {
  if (isStatusPillSuppressed(props, opts)) return null;
  const isSideRail = opts.side === "left" || opts.side === "right";
  if (
    opts.showOverflowMenu &&
    (!isSideRail || window.innerHeight - opts.coordY < 160)
  ) {
    return null;
  }
  return normalizePickPillCopy(props.statusPill);
}

function useFoldTransition(options: {
  folded: boolean;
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

function useViewportSize(): { w: number; h: number } {
  const [size, setSize] = useState<{ w: number; h: number }>(() => ({
    w: window.innerWidth,
    h: window.innerHeight,
  }));

  useEffect(() => {
    const sync = (): void => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    window.addEventListener("resize", sync, { passive: true });
    window.addEventListener("orientationchange", sync, { passive: true });
    window.visualViewport?.addEventListener("resize", sync, { passive: true });
    return (): void => {
      window.removeEventListener("resize", sync);
      window.removeEventListener("orientationchange", sync);
      window.visualViewport?.removeEventListener("resize", sync);
    };
  }, []);

  return size;
}

const SIDEBAR_REAPPEAR_MS = 320;
let dockHiddenBySidebar = false;

function useSidebarReappear(): { attr?: "true"; pillClass?: string } {
  const [reappearing, setReappearing] = useState<boolean>(() => {
    const prev = dockHiddenBySidebar;
    dockHiddenBySidebar = false;
    return prev;
  });
  useEffect(() => {
    if (!reappearing) return undefined;
    const id = window.setTimeout(
      () => setReappearing(false),
      SIDEBAR_REAPPEAR_MS,
    );
    return (): void => window.clearTimeout(id);
  }, [reappearing]);
  useEffect(
    () => (): void => {
      if (document.documentElement.hasAttribute("data-pair-sidebar-open")) {
        dockHiddenBySidebar = true;
      }
    },
    [],
  );
  return reappearing ? { attr: "true", pillClass: "sidebar-reappear" } : {};
}

function resolveExpandedTargets(
  opts: { isBar: boolean; barWidth: number; visibleCount: number },
  settled: SettledExpandedSizes,
): { barW: number; expandedRailHeight: number } {
  const fallbackBarW = opts.visibleCount * 32 + 130;
  const fallbackRailH = opts.visibleCount * 34 + 92;
  return {
    barW: opts.isBar ? opts.barWidth : (settled.bar?.w ?? fallbackBarW),
    expandedRailHeight: settled.railH ?? fallbackRailH,
  };
}

function resolveSelectionHandler(
  chooseSelection: ((mode: "note" | "ask") => void) | undefined,
  motion: { dragging: boolean; settling: boolean },
): ((mode: "note" | "ask") => void) | undefined {
  return motion.dragging || motion.settling ? undefined : chooseSelection;
}

export function Dock(props: DockProps): ReactElement {
  const dockRef = useRef<HTMLDivElement | null>(null);
  const overflowTriggerRef = useRef<HTMLButtonElement | null>(null);
  const viewport = useViewportSize();
  const measuredSafe = useSafeRect(props.safe === undefined);
  const safe = props.safe ?? measuredSafe;
  const compact = isCompactViewport();
  const [railY, setRailY] = useDockRailY(props.place);
  const sidebarReappear = useSidebarReappear();

  const { chooseSelection, effectivePlace, effectiveFolded } =
    resolveDockPresentation(props, viewport);
  const fold = useFoldTransition({
    folded: effectiveFolded,
    onGuardPageClick: props.onGuardPageClick,
    onToggleFold: props.onToggleFold,
  });
  const allIconItems = buildDockIconItems(props);
  const maxVisibleIcons = computeDockVisibleLimit(allIconItems, {
    place: effectivePlace,
    viewport,
    safe,
    edge: dockEdgeMargin(viewport.w),
    compact,
  });
  const { visible: visibleIconItems, overflow: overflowItems } =
    partitionByPriority(allIconItems, maxVisibleIcons);
  const measured = useElementSize(
    dockRef,
    estimateDockSize(effectivePlace, effectiveFolded, compact),
  );
  const settled = useSettledExpandedSizes(
    {
      place: effectivePlace,
      folded: effectiveFolded,
      animatingFold: fold.animatingFold,
      compact,
    },
    measured,
  );
  const { w, h, isBar } = resolvedDockSize(
    {
      place: effectivePlace,
      folded: effectiveFolded,
      compact,
      animatingFold: fold.animatingFold,
    },
    measured,
    settled,
  );
  const size = { w, h };
  const { barW, expandedRailHeight } = resolveExpandedTargets(
    { isBar, barWidth: size.w, visibleCount: visibleIconItems.length },
    settled,
  );
  const coord = computePlaceCoord(effectivePlace, size, {
    ...safe,
    railY,
    folded: effectiveFolded,
    compact,
    expandedRailHeight,
  });
  const drag = useDockDrag({
    dockRef,
    place: effectivePlace,
    folded: effectiveFolded,
    compact,
    safe,
    size,
    coord,
    expandedBarWidth: barW,
    expandedRailHeight,
    guardUntilRef: fold.foldGuardUntilRef,
    onPlaceChange: (next) => {
      setRailY(readNextRailY(next, dockRef.current));
      props.onPlaceChange(next);
    },
  });
  const overflowKey = `${effectivePlace}:${String(effectiveFolded)}:${String(chooseSelection)}:${String(drag.dragging)}:${overflowItems.length}`;
  const overflow = useOverflowMenuState(overflowKey, props.onOpenOverflow);
  const hostFx = useDockHostEffects(dockRef, {
    commentMode: props.commentMode,
    captureMode: props.captureMode,
    dragging: drag.dragging,
  });
  useSyncDockTranslate(dockRef, {
    coord,
    dragging: drag.dragging,
    place: effectivePlace,
    safeBottom: safe.bottom,
    settling: drag.settling,
    animatingFold: fold.animatingFold,
  });

  const showOverflowMenu = isOverflowMenuVisible({
    open: overflow.open,
    folded: effectiveFolded,
    selection: chooseSelection,
    overflowCount: overflowItems.length,
    dragging: drag.dragging,
  });
  const side = dockSide(effectivePlace);
  const pill = resolveVisibleStatusPill(props, {
    chooseSelection,
    dragging: drag.dragging,
    settling: drag.settling,
    popupOverlap: hostFx.popupOverlap,
    showOverflowMenu,
    side,
    coordY: coord.y,
  });
  const pillPos = statusPillStyle({
    place: effectivePlace,
    coord,
    size,
    safe,
    viewport,
  });
  const selectionHandler = resolveSelectionHandler(chooseSelection, drag);

  return (
    <>
      <DockGhost
        ghostPlace={drag.ghostPlace}
        folded={effectiveFolded}
        compact={compact}
        safe={safe}
        railY={railY}
        dragRailY={drag.dragY}
        expandedRailHeight={expandedRailHeight}
        barWidth={barW}
      />
      {selectionHandler && (
        <DockSelectionPill
          place={effectivePlace}
          folded={effectiveFolded}
          coord={coord}
          size={size}
          safe={safe}
          readOnlyNotes={props.readOnlyNotes}
          onChoose={selectionHandler}
          onCancel={props.onCancelSelection}
        />
      )}
      {pill && (
        <StatusPill
          pill={pill}
          style={pillPos}
          className={sidebarReappear.pillClass}
          align={statusPillAlign(effectivePlace)}
          openDirection={statusPillOpenDirection(effectivePlace)}
          onStatusAction={props.onStatusAction}
          onDismissWake={props.onDismissWake}
          onRetryWake={props.onRetryWake}
        />
      )}
      {showOverflowMenu && (
        <DockOverflowMenu
          items={overflowItems}
          place={effectivePlace}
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
            effectivePlace,
            effectiveFolded,
            animatingFold: fold.animatingFold,
            suppressTips: fold.suppressTips || showOverflowMenu,
          },
          {
            still: drag.still,
            dragging: drag.dragging,
            settling: drag.settling,
          },
          pill !== null,
        )}
        data-at={side}
        data-place={effectivePlace}
        data-busy-tone={resolveBusyTone(props.statusPill)}
        data-popup-overlap={hostFx.overlapAttr}
        data-sidebar-reappear={sidebarReappear.attr}
        role="toolbar"
        aria-label="Review toolbar"
        onPointerDown={drag.onPointerDown}
        onClickCapture={drag.onClickCapture}
      >
        <DockDefaultButtons
          {...props}
          place={effectivePlace}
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
