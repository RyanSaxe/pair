/**
 * Fixed-width draggable 8-snap floating dock with concentric pill geometry,
 * smooth fold/expand with mobile click-through guard, host-supplied dockActions,
 * icon-only Comment toggle, single Bell inbox button with unread indicator
 * (counting ONLY unread notifications/replies, never outgoing drafts), Search,
 * Send with draft count badge, compact touch selection bar, and offline handoff
 * pill with HTTP-safe copy fallback.
 */
import type { CSSProperties, MouseEvent, ReactElement, RefObject } from "react";
import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Bell,
  Camera,
  ChevronRight,
  Home,
  Layers,
  Menu,
  MessageSquare,
  MessageSquarePlus,
  MoreHorizontal,
  PanelLeft,
  Plus,
  Search,
  Settings,
  Sparkles,
  X,
} from "lucide-react";
import type {
  DeliveryReceipt,
  DockActionConfig,
} from "@pair/protocol/overlay-types";
import { formatSendBadgeCount } from "../actions.ts";
import { useDockDrag } from "../hooks/useDockDrag.ts";
import {
  computePlaceCoord,
  dockEdgeMargin,
  dockSide,
  estimateDockSize,
  useDockRailY,
  useSyncDockTranslate,
  type DockCoord,
  type DockPlace,
  type SafeInsets,
} from "../hooks/useDockPosition.ts";
import { useElementSize } from "../hooks/useElementSize.ts";
import { useSafeRect } from "../hooks/useSafeRect.ts";
import type { StatusPillAction, StatusPillModel } from "../state/status.ts";
import type { WakeRetryRequest } from "../transport.ts";
import { isCompactViewport } from "../viewport.ts";
import {
  DOCK_ICON_PRIORITIES,
  DockOverflowMenu,
  formatActionTip,
  partitionByPriority,
  type DockOverflowItem,
} from "./DockOverflow.tsx";
import { StatusPill } from "./StatusPill.tsx";

export { StatusPill };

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
  onOpenGeneral: () => void;
  onOpenBell: () => void;
  onOpenSheet: () => void;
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
}

const MAX_PILL_WIDTH = 460;

function centeredInsetAnchor(edge: number, safe: SafeInsets): CSSProperties {
  const left = edge + safe.left;
  const right = edge + safe.right;
  return {
    left: `${left}px`,
    right: `${right}px`,
    width: "fit-content",
    marginInline: "auto",
    maxWidth: `min(${MAX_PILL_WIDTH}px, calc(100vw - ${left + right}px))`,
  };
}

function barHorizontalAnchor(input: PillLayoutInput): CSSProperties {
  const vw = window.innerWidth;
  const edge = dockEdgeMargin(vw);
  if (input.place.endsWith("r")) {
    const right = Math.max(
      edge + input.safe.right,
      vw - (input.coord.x + input.size.w),
    );
    return { right: `${right}px` };
  }
  if (input.place.endsWith("c")) {
    return centeredInsetAnchor(edge, input.safe);
  }
  return { left: `${Math.max(edge + input.safe.left, input.coord.x)}px` };
}

function sideRailPillStyle(
  safe: SafeInsets,
  side: "left" | "right",
): CSSProperties {
  const top = `${16 + safe.top}px`;
  return side === "right"
    ? { top, right: `${16 + safe.right}px` }
    : { top, left: `${16 + safe.left}px` };
}

function statusPillAlign(place: DockPlace): "start" | "center" | "end" {
  if (place.endsWith("r")) return "end";
  if (place.endsWith("l")) return "start";
  return "center";
}

function statusPillOpenDirection(place: DockPlace): "above" | "below" {
  return dockSide(place) === "bottom" ? "above" : "below";
}

function statusPillStyle(input: PillLayoutInput): CSSProperties {
  const side = dockSide(input.place);
  if (side === "left" || side === "right") {
    return sideRailPillStyle(input.safe, side);
  }
  const horiz = barHorizontalAnchor(input);
  if (side === "top") {
    return { top: `${input.coord.y + input.size.h + 8}px`, ...horiz };
  }
  const edge = dockEdgeMargin();
  const bottom = Math.max(
    edge + input.safe.bottom,
    window.innerHeight - input.coord.y + 8,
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

function DockActionIcon(props: { action: DockActionConfig }): ReactElement {
  const { icon, svgPath } = props.action;
  if (icon === "sidebar") return <PanelLeft size={16} />;
  if (icon === "menu") return <Menu size={16} />;
  if (icon === "home") return <Home size={16} />;
  if (icon === "layers") return <Layers size={16} />;
  return (
    <svg viewBox="0 0 24 24" width={16} height={16} aria-hidden="true">
      <path d={svgPath ?? "M4 6h16M4 12h16M4 18h16"} />
    </svg>
  );
}

function buildHostIconItem(
  action: DockActionConfig,
  slot: "start" | "end",
  onTrigger?: (action: DockActionConfig) => void,
): DockOverflowItem {
  return {
    id: `action:${action.id}`,
    slot,
    priority: action.priority ?? DOCK_ICON_PRIORITIES.defaultHostAction,
    label: action.label,
    tip: formatActionTip(action.label, action.shortcut),
    ariaLabel: action.label,
    dataAct: `action:${action.id}`,
    className: action.active
      ? "pill dock-action-btn on"
      : "pill dock-action-btn",
    active: action.active === true,
    ariaPressed: action.active === true,
    shortcut: action.shortcut,
    icon: <DockActionIcon action={action} />,
    onClick: () => onTrigger?.(action),
  };
}

function buildDockIconItems(props: DockProps): DockOverflowItem[] {
  const actions = props.dockActions ?? [];
  const startItems = actions
    .filter((a) => a.position !== "end")
    .map((a) => buildHostIconItem(a, "start", props.onTriggerDockAction));
  const endItems = actions
    .filter((a) => a.position === "end")
    .map((a) => buildHostIconItem(a, "end", props.onTriggerDockAction));
  const bellLabel =
    props.bellUnreadCount > 0
      ? `Notifications (${props.bellUnreadCount} unread)`
      : "Notifications and threads";
  const generalLabel = props.readOnlyNotes ? "Ask about page" : "General note";
  const coreItems: DockOverflowItem[] = [
    {
      id: "comment",
      slot: "core",
      priority: DOCK_ICON_PRIORITIES.comment,
      label: "Comment",
      tip: "Comment · C",
      ariaLabel: "Comment mode",
      dataAct: "comment",
      className: props.commentMode ? "pill comment-btn on" : "pill comment-btn",
      active: props.commentMode,
      ariaPressed: props.commentMode,
      shortcut: "C",
      icon: <MessageSquarePlus size={16} />,
      onClick: props.onToggleComment,
    },
    {
      id: "capture",
      slot: "core",
      priority: DOCK_ICON_PRIORITIES.capture,
      label: "Screenshot",
      tip: "Screenshot · S",
      ariaLabel: "Capture screenshot",
      dataAct: "capture",
      className: props.captureMode ? "pill capture-btn on" : "pill capture-btn",
      active: props.captureMode === true,
      ariaPressed: props.captureMode === true,
      shortcut: "S",
      icon: <Camera size={16} />,
      onClick: () => props.onToggleCapture?.(),
    },
    {
      id: "general",
      slot: "core",
      priority: DOCK_ICON_PRIORITIES.general,
      label: generalLabel,
      tip: `${generalLabel} · G`,
      ariaLabel: `${generalLabel} · G`,
      dataAct: "general",
      className: "pill general-btn",
      shortcut: "G",
      icon: <Plus size={16} />,
      onClick: props.onOpenGeneral,
    },
    {
      id: "bell",
      slot: "core",
      priority: DOCK_ICON_PRIORITIES.bell,
      label: "Inbox",
      tip: "Inbox · B",
      ariaLabel: bellLabel,
      dataAct: "bell",
      className: "pill bell-btn",
      shortcut: "B",
      badge: formatSendBadgeCount(props.bellUnreadCount),
      icon: <Bell size={16} />,
      onClick: props.onOpenBell,
    },
    {
      id: "review",
      slot: "core",
      priority: DOCK_ICON_PRIORITIES.search,
      label: "Search & history",
      tip: "Search & history · ⌘K",
      ariaLabel: "Search notes, threads, and history",
      dataAct: "review",
      className: "pill review-btn",
      shortcut: "⌘K",
      icon: <Search size={16} />,
      onClick: props.onOpenSheet,
    },
    {
      id: "settings",
      slot: "core",
      priority: DOCK_ICON_PRIORITIES.settings,
      label: "Settings",
      tip: "Settings · ,",
      ariaLabel: "Settings",
      dataAct: "settings",
      className: props.settingsOpen
        ? "pill settings-btn on"
        : "pill settings-btn",
      active: props.settingsOpen === true,
      ariaPressed: props.settingsOpen === true,
      shortcut: ",",
      icon: <Settings size={16} />,
      onClick: props.onOpenSettings,
    },
  ];
  return [...startItems, ...coreItems, ...endItems];
}

function DockIconButton(props: { item: DockOverflowItem }): ReactElement {
  const { item } = props;
  return (
    <button
      type="button"
      className={item.className}
      data-act={item.dataAct}
      data-tip={item.tip}
      aria-label={item.ariaLabel}
      aria-pressed={item.ariaPressed}
      onClick={item.onClick}
    >
      <span className="ic">
        {item.icon}
        {item.badge && <span className="bell-cnt">{item.badge}</span>}
      </span>
    </button>
  );
}

function DockSelectionButtons(props: {
  readOnlyNotes?: boolean;
  onChoose: (mode: "note" | "ask") => void;
  onCancel?: () => void;
}): ReactElement {
  return (
    <>
      {!props.readOnlyNotes && (
        <button
          type="button"
          className="pill"
          data-act="sel-note"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => props.onChoose("note")}
        >
          <span className="ic">
            <MessageSquare size={15} />
          </span>
          <span className="lb">Note</span>
        </button>
      )}
      <button
        type="button"
        className="pill primary"
        data-act="sel-ask"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => props.onChoose("ask")}
      >
        <span className="ic">
          <Sparkles size={15} />
        </span>
        <span className="lb">Ask</span>
      </button>
      <span className="dock-sep" />
      <button
        type="button"
        className="pill grip"
        aria-label="Clear selection"
        onMouseDown={(e) => e.preventDefault()}
        onClick={props.onCancel}
      >
        <span className="ic">
          <X size={16} />
        </span>
      </button>
    </>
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
      onClick={props.onOpenSend}
    >
      <span className="ic">
        <ArrowUp size={16} />
      </span>
      <span className="lb">Send</span>
      {badge && !readonly && <span className="send-cnt">{badge}</span>}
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
            <DockIconButton key={item.id} item={item} />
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
            readOnlyNotes={props.readOnlyNotes}
            onOpenSend={props.onOpenSend}
          />
          {endItems.map((item) => (
            <DockIconButton key={item.id} item={item} />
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
  expandedRailHeight?: number;
  barWidth: number;
}): ReactElement | null {
  if (!props.ghostPlace) return null;
  const base = estimateDockSize(props.ghostPlace, props.folded, props.compact);
  const isBar =
    !props.folded && props.ghostPlace !== "ml" && props.ghostPlace !== "mr";
  const size = isBar ? { w: props.barWidth, h: base.h } : base;
  const coord = computePlaceCoord(props.ghostPlace, size, {
    ...props.safe,
    railY: props.railY,
    folded: props.folded,
    compact: props.compact,
    expandedRailHeight: props.expandedRailHeight,
  });
  return (
    <div
      className="snap-ghost"
      style={{
        translate: `${coord.x}px ${coord.y}px`,
        width: `${size.w}px`,
        height: `${size.h}px`,
        borderRadius: `${Math.min(size.w, size.h) / 2}px`,
      }}
    />
  );
}

function resolveDockPresentation(props: DockProps): {
  chooseSelection: ((mode: "note" | "ask") => void) | undefined;
  effectivePlace: DockPlace;
  effectiveFolded: boolean;
} {
  const chooseSelection = props.selectionMode
    ? props.onChooseSelection
    : undefined;
  const isSideRail = props.place === "ml" || props.place === "mr";
  return {
    chooseSelection,
    effectivePlace: chooseSelection && isSideRail ? "bc" : props.place,
    effectiveFolded: props.folded && !chooseSelection,
  };
}

function readNextRailY(
  place: DockPlace,
  el: HTMLDivElement | null,
): number | null {
  if (!el || (place !== "ml" && place !== "mr")) return null;
  return readDroppedTranslateY(el);
}

function resolveVisibleStatusPill(
  props: DockProps,
  opts: {
    chooseSelection: unknown;
    dragging: boolean;
    showOverflowMenu: boolean;
    side: "top" | "bottom" | "left" | "right";
    coordY: number;
  },
): StatusPillModel | null {
  if (
    opts.chooseSelection ||
    opts.dragging ||
    props.hideStatusPill ||
    props.folded
  ) {
    return null;
  }
  const isSideRail = opts.side === "left" || opts.side === "right";
  if (opts.showOverflowMenu && (!isSideRail || opts.coordY < 72)) {
    return null;
  }
  return props.statusPill;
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

function useOverflowMenuState(contextKey: string): {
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
    toggle: () => setOpen((prev) => !prev),
  };
}

export function Dock(props: DockProps): ReactElement {
  const dockRef = useRef<HTMLDivElement | null>(null);
  const overflowTriggerRef = useRef<HTMLButtonElement | null>(null);
  const measuredSafe = useSafeRect(props.safe === undefined);
  const safe = props.safe ?? measuredSafe;
  const compact = isCompactViewport();
  const [railY, setRailY] = useDockRailY(props.place);

  const { chooseSelection, effectivePlace, effectiveFolded } =
    resolveDockPresentation(props);
  const fold = useFoldTransition({
    folded: effectiveFolded,
    onGuardPageClick: props.onGuardPageClick,
    onToggleFold: props.onToggleFold,
  });
  const allIconItems = buildDockIconItems(props);
  const { visible: visibleIconItems, overflow: overflowItems } =
    partitionByPriority(allIconItems);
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
  const expandedRailHeight = settled.railH ?? undefined;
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
    selectionActive: Boolean(chooseSelection),
    guardUntilRef: fold.foldGuardUntilRef,
    onPlaceChange: (next) => {
      setRailY(readNextRailY(next, dockRef.current));
      props.onPlaceChange(next);
    },
  });
  const overflowKey = `${effectivePlace}:${String(effectiveFolded)}:${String(chooseSelection)}:${String(drag.dragging)}:${overflowItems.length}`;
  const overflow = useOverflowMenuState(overflowKey);
  useSyncDockTranslate(dockRef, coord, drag.dragging);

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
    showOverflowMenu,
    side,
    coordY: coord.y,
  });
  const pillPos = statusPillStyle({ place: effectivePlace, coord, size, safe });
  const defaultBarW = estimateDockSize("bc", false, compact).w;

  return (
    <>
      <DockGhost
        ghostPlace={drag.ghostPlace}
        folded={effectiveFolded}
        compact={compact}
        safe={safe}
        railY={railY}
        expandedRailHeight={expandedRailHeight}
        barWidth={isBar ? size.w : defaultBarW}
      />
      {pill && (
        <StatusPill
          pill={pill}
          style={pillPos}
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
        data-selection={chooseSelection ? "true" : undefined}
        data-busy-tone={resolveBusyTone(props.statusPill)}
        role="toolbar"
        aria-label={
          chooseSelection ? "Annotate selection" : "Artifact feedback dock"
        }
        onPointerDown={drag.onPointerDown}
        onClickCapture={drag.onClickCapture}
      >
        {chooseSelection ? (
          <DockSelectionButtons
            readOnlyNotes={props.readOnlyNotes}
            onChoose={chooseSelection}
            onCancel={props.onCancelSelection}
          />
        ) : (
          <DockDefaultButtons
            {...props}
            visibleItems={visibleIconItems}
            hasOverflow={overflowItems.length > 0}
            overflowOpen={showOverflowMenu}
            overflowTriggerRef={overflowTriggerRef}
            onToggleOverflow={() => {
              if (!overflow.open) props.onOpenOverflow?.();
              overflow.toggle();
            }}
            onFoldClick={fold.handleFoldClick}
          />
        )}
      </div>
    </>
  );
}
