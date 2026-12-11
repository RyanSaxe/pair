/**
 * Fixed-width draggable 8-snap floating dock with concentric pill geometry,
 * smooth fold/expand with mobile click-through guard, host-supplied dockActions,
 * icon-only Comment toggle, single Bell inbox button with unread indicator
 * (counting ONLY unread notifications/replies, never outgoing drafts), Search,
 * Send with draft count badge, compact touch selection bar, and offline handoff
 * pill with HTTP-safe copy fallback.
 */
import type { CSSProperties, MouseEvent, ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Bell,
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Home,
  Layers,
  Menu,
  MessageSquare,
  MessageSquarePlus,
  PanelLeft,
  Plus,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import type {
  DeliveryReceipt,
  DockActionConfig,
} from "@pair/protocol/overlay-types";
import { copyTextSafely } from "../clipboard.ts";
import { useDockDrag } from "../hooks/useDockDrag.ts";
import {
  computePlaceCoord,
  dockEdgeMargin,
  dockSide,
  estimateDockSize,
  useDockRailY,
  useSafeInsets,
  useSyncDockTranslate,
  type DockCoord,
  type DockPlace,
  type SafeInsets,
} from "../hooks/useDockPosition.ts";
import { useElementSize } from "../hooks/useElementSize.ts";
import type { StatusPillAction, StatusPillModel } from "../state/status.ts";
import type { WakeRetryRequest } from "../transport.ts";
import { isCompactViewport } from "../viewport.ts";
import { StatusPill } from "./StatusPill.tsx";

export { StatusPill };

const FOLD_CLICK_GUARD_MS = 240;
const FOLD_ANIM_MS = 240;
const POST_FOLD_TIP_SUPPRESS_MS = 300;

export interface DockProps {
  place: DockPlace;
  folded: boolean;
  reviewCount: number;
  bellUnreadCount: number;
  commentMode: boolean;
  captureMode?: boolean;
  selectionMode?: boolean;
  hideStatusPill?: boolean;
  hideTooltips?: boolean;
  statusPill: StatusPillModel | null;
  dockActions?: readonly DockActionConfig[];
  liveness?: "live" | "offline" | "archived";
  handoffText?: string;
  onPlaceChange: (place: DockPlace) => void;
  onToggleFold: () => void;
  onGuardPageClick?: (ms: number) => void;
  onTriggerDockAction?: (action: DockActionConfig) => void;
  onToggleComment: () => void;
  onToggleCapture?: () => void;
  onOpenGeneral: () => void;
  onOpenBell: () => void;
  onOpenSheet: () => void;
  onOpenSend: () => void;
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
  input: PillLayoutInput,
  side: "left" | "right",
): CSSProperties {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const edge = dockEdgeMargin(vw);
  const { coord, size, safe } = input;
  const roomBelow = vh - (coord.y + size.h);
  if (roomBelow < 56 + safe.bottom) {
    const bottom = `${Math.max(edge + safe.bottom, roomBelow)}px`;
    if (side === "right") {
      const maxW = Math.min(
        MAX_PILL_WIDTH,
        Math.max(180, coord.x - 8 - edge - safe.left),
      );
      return { bottom, right: `${vw - coord.x + 8}px`, maxWidth: `${maxW}px` };
    }
    const leftPx = coord.x + size.w + 8;
    const maxW = Math.min(
      MAX_PILL_WIDTH,
      Math.max(180, vw - leftPx - edge - safe.right),
    );
    return { bottom, left: `${leftPx}px`, maxWidth: `${maxW}px` };
  }
  const bottom = `${edge + safe.bottom}px`;
  if (vw <= 600) {
    return { bottom, ...centeredInsetAnchor(edge, safe) };
  }
  return side === "right"
    ? { bottom, right: `${edge + safe.right}px` }
    : { bottom, left: `${edge + safe.left}px` };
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
  dragging: boolean,
  hasPill: boolean,
): string {
  const rail = props.effectivePlace === "ml" || props.effectivePlace === "mr";
  const flags: Array<[boolean, string]> = [
    [rail, "rail"],
    [props.effectiveFolded, "min"],
    [props.animatingFold, "folding"],
    [props.reviewCount > 0, "has"],
    [props.bellUnreadCount > 0, "unread"],
    [props.statusPill?.busy === true, "busy"],
    [hasPill, "has-pill"],
    [props.hideTooltips === true || props.suppressTips, "no-tips"],
    [dragging, "dragging"],
  ];
  return [
    "dock",
    "ink",
    ...flags.filter(([on]) => on).map(([, name]) => name),
  ].join(" ");
}

function resolvedDockSize(
  opts: { place: DockPlace; folded: boolean; compact: boolean },
  measured: { w: number; h: number },
): { w: number; h: number; isBar: boolean } {
  const { place, folded, compact } = opts;
  const fallback = estimateDockSize(place, folded, compact);
  const isRail = !folded && (place === "ml" || place === "mr");
  const isBar = !folded && !isRail;
  if (isBar && measured.w < 120) return { ...fallback, isBar };
  if (isRail && measured.w > 80) return { ...fallback, isBar };
  if (folded && measured.w > 64) return { ...fallback, isBar };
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

function DockActionButtons(props: {
  actions: readonly DockActionConfig[];
  onTrigger?: (action: DockActionConfig) => void;
}): ReactElement | null {
  if (props.actions.length === 0) return null;
  return (
    <>
      {props.actions.map((action) => (
        <button
          key={action.id}
          type="button"
          className={
            action.active ? "pill dock-action-btn on" : "pill dock-action-btn"
          }
          data-act={`action:${action.id}`}
          data-tip={action.label}
          aria-label={action.label}
          aria-pressed={action.active === true}
          onClick={() => props.onTrigger?.(action)}
        >
          <span className="ic">
            <DockActionIcon action={action} />
          </span>
        </button>
      ))}
    </>
  );
}

function OfflineHandoffPill(props: {
  handoffText: string;
  style: CSSProperties;
}): ReactElement {
  const [copied, setCopied] = useState(false);
  const [showFallback, setShowFallback] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const fallbackRef = useRef<HTMLTextAreaElement | null>(null);

  const handleCopy = (): void => {
    void copyTextSafely(props.handoffText).then((ok) => {
      if (!ok) {
        setCopied(false);
        setShowFallback(true);
        queueMicrotask(() => {
          fallbackRef.current?.focus();
          fallbackRef.current?.select();
        });
        return;
      }
      setShowFallback(false);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1800);
    });
  };

  return (
    <div className="offline-pill-wrap" style={props.style}>
      {showFallback && (
        <dialog
          open
          className="copy-fallback-box ink"
          aria-label="Manual copy handoff"
        >
          <div className="copy-fallback-hd">
            <span>Clipboard blocked · press ⌘C / Ctrl+C to copy</span>
            <button
              type="button"
              className="st-dismiss"
              aria-label="Close copy box"
              onClick={() => setShowFallback(false)}
            >
              <X size={12} />
            </button>
          </div>
          <textarea
            ref={fallbackRef}
            className="copy-fallback-area"
            readOnly
            rows={4}
            value={props.handoffText}
            onFocus={(e) => e.currentTarget.select()}
          />
        </dialog>
      )}
      <output className="status-pill ink offline-handoff" data-tone="neutral">
        <span className="st-dot" aria-hidden="true" />
        <span className="st-text">
          <span className="st-text-full">
            No live agent · notes stay as drafts
          </span>
          <span className="st-text-short">No live agent</span>
        </span>
        <span className="st-actions">
          <button type="button" className="st-btn" onClick={handleCopy}>
            <Copy size={11} aria-hidden="true" />
            <span>{copied ? "Copied" : "Copy handoff"}</span>
          </button>
        </span>
      </output>
    </div>
  );
}

function DockSelectionButtons(props: {
  onChoose: (mode: "note" | "ask") => void;
  onCancel?: () => void;
}): ReactElement {
  return (
    <>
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

function FoldChevron(props: {
  folded: boolean;
  place: DockPlace;
}): ReactElement {
  if (props.folded || props.place === "mr") return <ChevronRight size={16} />;
  if (props.place === "ml") return <ChevronLeft size={16} />;
  if (dockSide(props.place) === "top") return <ChevronUp size={16} />;
  return <ChevronDown size={16} />;
}

function DockDefaultButtons(
  props: DockProps & {
    onFoldClick: (e: MouseEvent<HTMLButtonElement>) => void;
  },
): ReactElement {
  const startActions = (props.dockActions ?? []).filter(
    (a) => a.position !== "end",
  );
  const endActions = (props.dockActions ?? []).filter(
    (a) => a.position === "end",
  );
  const bellLabel =
    props.bellUnreadCount > 0
      ? `Notifications (${props.bellUnreadCount} unread)`
      : "Notifications and threads";

  return (
    <>
      <button
        type="button"
        className="pill grip"
        data-tip={props.folded ? "Expand · H" : "Fold · H"}
        aria-label={props.folded ? "Expand dock" : "Fold dock"}
        onClick={props.onFoldClick}
      >
        <span className="ic">
          <FoldChevron folded={props.folded} place={props.place} />
        </span>
        <span className="gc">{props.reviewCount}</span>
      </button>
      <div className="dock-items" aria-hidden={props.folded || undefined}>
        <div className="dock-items-inner">
          <DockActionButtons
            actions={startActions}
            onTrigger={props.onTriggerDockAction}
          />
          <button
            type="button"
            className={
              props.commentMode ? "pill comment-btn on" : "pill comment-btn"
            }
            data-act="comment"
            data-tip="Comment · C"
            aria-pressed={props.commentMode}
            aria-label="Comment mode"
            onClick={props.onToggleComment}
          >
            <span className="ic">
              <MessageSquarePlus size={16} />
            </span>
          </button>
          <button
            type="button"
            className={
              props.captureMode ? "pill capture-btn on" : "pill capture-btn"
            }
            data-act="capture"
            data-tip="Screenshot · S"
            aria-pressed={props.captureMode === true}
            aria-label="Capture screenshot"
            onClick={props.onToggleCapture}
          >
            <span className="ic">
              <Camera size={16} />
            </span>
          </button>
          <button
            type="button"
            className="pill general-btn"
            data-act="general"
            data-tip="General note · G"
            aria-label="General note or question"
            onClick={props.onOpenGeneral}
          >
            <span className="ic">
              <Plus size={16} />
            </span>
          </button>
          <button
            type="button"
            className="pill bell-btn"
            data-act="bell"
            data-tip="Inbox · U"
            aria-label={bellLabel}
            onClick={props.onOpenBell}
          >
            <span className="ic">
              <Bell size={16} />
            </span>
          </button>
          <button
            type="button"
            className="pill review-btn"
            data-act="review"
            data-tip="Search &amp; history · ⌘K"
            aria-label="Search notes, threads, and history"
            onClick={props.onOpenSheet}
          >
            <span className="ic">
              <Search size={16} />
            </span>
          </button>
          <span className="dock-sep" />
          <button
            type="button"
            className="pill primary"
            data-act="send"
            data-tip="Send · ⌘↵"
            aria-label="Send feedback"
            onClick={props.onOpenSend}
          >
            <span className="ic">
              <ArrowUp size={16} />
            </span>
            <span className="lb">Send</span>
            {props.reviewCount > 0 && (
              <span className="send-cnt">{props.reviewCount}</span>
            )}
          </button>
          <DockActionButtons
            actions={endActions}
            onTrigger={props.onTriggerDockAction}
          />
        </div>
      </div>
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
  return {
    chooseSelection,
    effectivePlace: chooseSelection ? "bc" : props.place,
    effectiveFolded: props.folded && !chooseSelection,
  };
}

function DockAbovePills(props: {
  pill: StatusPillModel | null;
  showOfflinePill: boolean;
  handoffText: string;
  pillPos: CSSProperties;
  onStatusAction: (action: StatusPillAction) => void;
  onDismissWake?: (key: string) => void;
  onRetryWake: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}): ReactElement | null {
  if (props.pill) {
    return (
      <StatusPill
        pill={props.pill}
        style={props.pillPos}
        onStatusAction={props.onStatusAction}
        onDismissWake={props.onDismissWake}
        onRetryWake={props.onRetryWake}
      />
    );
  }
  if (props.showOfflinePill) {
    return (
      <OfflineHandoffPill
        handoffText={props.handoffText}
        style={props.pillPos}
      />
    );
  }
  return null;
}

function readNextRailY(
  place: DockPlace,
  el: HTMLDivElement | null,
): number | null {
  if (!el || (place !== "ml" && place !== "mr")) return null;
  return readDroppedTranslateY(el);
}

function isOfflineLiveness(
  liveness: "live" | "offline" | "archived" | undefined,
): boolean {
  return liveness === "offline" || liveness === "archived";
}

function resolveAbovePillState(
  props: DockProps,
  chooseSelection: unknown,
  dragging: boolean,
): { pill: StatusPillModel | null; showOfflinePill: boolean } {
  if (chooseSelection || dragging || props.hideStatusPill || props.folded) {
    return { pill: null, showOfflinePill: false };
  }
  const pill = props.statusPill;
  return {
    pill,
    showOfflinePill: pill === null && isOfflineLiveness(props.liveness),
  };
}

export function Dock(props: DockProps): ReactElement {
  const dockRef = useRef<HTMLDivElement | null>(null);
  const foldGuardUntilRef = useRef(0);
  const foldAnimTimerRef = useRef<number | null>(null);
  const tipGuardTimerRef = useRef<number | null>(null);
  const [animatingFold, setAnimatingFold] = useState(false);
  const [suppressTips, setSuppressTips] = useState(false);
  const safe = useSafeInsets();
  const compact = isCompactViewport();
  const [railY, setRailY] = useDockRailY(props.place);

  useEffect(() => {
    return (): void => {
      if (foldAnimTimerRef.current !== null) {
        window.clearTimeout(foldAnimTimerRef.current);
      }
      if (tipGuardTimerRef.current !== null) {
        window.clearTimeout(tipGuardTimerRef.current);
      }
    };
  }, []);
  const { chooseSelection, effectivePlace, effectiveFolded } =
    resolveDockPresentation(props);
  const measured = useElementSize(
    dockRef,
    estimateDockSize(effectivePlace, effectiveFolded, compact),
  );
  const { w, h, isBar } = resolvedDockSize(
    { place: effectivePlace, folded: effectiveFolded, compact },
    measured,
  );
  const size = { w, h };
  const coord = computePlaceCoord(effectivePlace, size, { ...safe, railY });
  const drag = useDockDrag({
    dockRef,
    place: effectivePlace,
    folded: effectiveFolded,
    compact,
    safe,
    size,
    coord,
    guardUntilRef: foldGuardUntilRef,
    onPlaceChange: (next) => {
      setRailY(readNextRailY(next, dockRef.current));
      props.onPlaceChange(next);
    },
  });
  useSyncDockTranslate(dockRef, coord, drag.dragging);

  const handleFoldClick = (event: MouseEvent<HTMLButtonElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    foldGuardUntilRef.current = performance.now() + FOLD_CLICK_GUARD_MS;
    setAnimatingFold(true);
    setSuppressTips(true);
    if (foldAnimTimerRef.current !== null) {
      window.clearTimeout(foldAnimTimerRef.current);
    }
    foldAnimTimerRef.current = window.setTimeout(() => {
      foldAnimTimerRef.current = null;
      setAnimatingFold(false);
    }, FOLD_ANIM_MS);
    if (tipGuardTimerRef.current !== null) {
      window.clearTimeout(tipGuardTimerRef.current);
    }
    tipGuardTimerRef.current = window.setTimeout(() => {
      tipGuardTimerRef.current = null;
      setSuppressTips(false);
    }, POST_FOLD_TIP_SUPPRESS_MS);
    props.onGuardPageClick?.(FOLD_CLICK_GUARD_MS);
    props.onToggleFold();
  };

  const { pill, showOfflinePill } = resolveAbovePillState(
    props,
    chooseSelection,
    drag.dragging,
  );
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
        barWidth={isBar ? size.w : defaultBarW}
      />
      <DockAbovePills
        pill={pill}
        showOfflinePill={showOfflinePill}
        handoffText={props.handoffText ?? ""}
        pillPos={pillPos}
        onStatusAction={props.onStatusAction}
        onDismissWake={props.onDismissWake}
        onRetryWake={props.onRetryWake}
      />
      <div
        ref={dockRef}
        className={buildDockClass(
          {
            ...props,
            effectivePlace,
            effectiveFolded,
            animatingFold,
            suppressTips,
          },
          drag.dragging,
          pill !== null || showOfflinePill,
        )}
        data-at={dockSide(effectivePlace)}
        data-place={effectivePlace}
        data-busy-tone={resolveBusyTone(props.statusPill)}
        style={{ translate: `${coord.x}px ${coord.y}px` }}
        role="toolbar"
        aria-label={
          chooseSelection ? "Annotate selection" : "Artifact feedback dock"
        }
        onPointerDown={drag.onPointerDown}
        onClickCapture={drag.onClickCapture}
      >
        {chooseSelection ? (
          <DockSelectionButtons
            onChoose={chooseSelection}
            onCancel={props.onCancelSelection}
          />
        ) : (
          <DockDefaultButtons {...props} onFoldClick={handleFoldClick} />
        )}
      </div>
    </>
  );
}
