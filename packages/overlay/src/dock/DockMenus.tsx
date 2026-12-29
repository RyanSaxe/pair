import {
  Fragment,
  type CSSProperties,
  type MouseEvent,
  type ReactElement,
  type RefObject,
  useRef,
} from "react";
import {
  Bell,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Home,
  Layers,
  LayoutGrid,
  Menu,
  MessageSquare,
  Minus,
  MoreHorizontal,
  PanelLeft,
  Send,
  Sparkles,
  X,
  type LucideIcon,
} from "lucide-react";
import type { DockActionConfig } from "@ryansaxe/pair-protocol/overlay-types";
import {
  MOTION_MENU_EXIT_MS,
  useFoldPresence,
} from "../hooks/surfaceMotion.ts";
import { useOverflowMenuLifecycle } from "../hooks/useModalFocus.ts";
import { computeOverflowMenuPosition } from "../dockPanelLayout.ts";
import { formatSendBadgeCount } from "../store/presentation.ts";
import { useVisualViewport, type SafeInsets } from "../viewport.ts";
import {
  dockEdgeMargin,
  edgeOfSlot,
  formatShortcutBadge,
  isVerticalEdge,
  resolveDockEdgeFlushState,
  resolveDockPlacement,
  resolveDockTargetCoord,
  settledDockSize,
  type DockCoord,
  type DockEdgeFlush,
  type DockOrientation,
  type DockSize,
  type DockSlot,
  type FrameSeamSnapshot,
  type SettledExpandedSizes,
} from "./dockGeometry.ts";
import type { DockDragSession } from "./dockMachine.ts";

export interface DockOverflowItem {
  readonly id: string;
  readonly slot: "start" | "core" | "end";
  readonly group: "nav" | "tools" | "meta";
  readonly priority: number;
  readonly neverOverflow?: boolean;
  readonly label: string;
  readonly tip: string;
  readonly ariaLabel: string;
  readonly className: string;
  readonly active?: boolean;
  readonly ariaPressed?: boolean;
  readonly ariaExpanded?: boolean;
  readonly shortcut?: string;
  readonly badge?: string;
  readonly badgeTone?: "warn";
  readonly icon: ReactElement;
  readonly onClick: () => void;
}

const NAMED_ICONS: Readonly<Record<string, LucideIcon>> = {
  sidebar: PanelLeft,
  menu: Menu,
  home: Home,
  layers: Layers,
};

export function formatHostBadge(
  badge: DockActionConfig["badge"],
): string | undefined {
  return typeof badge === "number"
    ? formatSendBadgeCount(badge)
    : badge?.trim() || undefined;
}

export function HostActionIcon(props: {
  readonly icon: DockActionConfig["icon"];
  readonly size: number;
  readonly svgPath?: string;
}): ReactElement {
  const { icon, size, svgPath } = props;
  const Named = NAMED_ICONS[icon ?? ""] ?? (size < 16 ? Sparkles : null);
  if (Named) return <Named size={size} aria-hidden="true" />;
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={svgPath ?? "M4 6h16M4 12h16M4 18h16"} />
    </svg>
  );
}

const MAX_SUMMARY_CHIPS = 4;
const COUNT_ICONS = {
  hubs: LayoutGrid,
  bell: Bell,
  send: Send,
  comments: MessageSquare,
} as const;

interface DockSummaryChip {
  readonly id: string;
  readonly icon: keyof typeof COUNT_ICONS | { host: DockActionConfig["icon"] };
  readonly badge: string;
  readonly label: string;
  readonly tone: "accent" | "warn" | "send" | "muted";
}

type RawSummaryChip = Omit<DockSummaryChip, "badge" | "label"> & {
  readonly badge: string | undefined;
  readonly noun: string;
};

export function buildDockSummaryChips(opts: {
  readonly dockActions?: readonly DockActionConfig[];
  readonly hubsUpdateCount: number;
  readonly unreadCount: number;
  readonly bellHasWarning?: boolean;
  readonly reviewCount: number;
  readonly pageCommentCount: number;
}): readonly DockSummaryChip[] {
  const candidates: RawSummaryChip[] = [
    ...(opts.dockActions ?? []).map((a): RawSummaryChip => ({
      id: `host:${a.id}`,
      icon: { host: a.icon },
      badge: formatHostBadge(a.badge),
      noun: a.label.toLowerCase(),
      tone: "accent",
    })),
    {
      id: "hubs",
      icon: "hubs",
      badge: formatSendBadgeCount(opts.hubsUpdateCount),
      noun: "hub updates",
      tone: "accent",
    },
    {
      id: "bell",
      icon: "bell",
      badge: formatSendBadgeCount(opts.unreadCount),
      noun: opts.bellHasWarning ? "needs retry" : "unread",
      tone: opts.bellHasWarning ? "warn" : "accent",
    },
    {
      id: "send",
      icon: "send",
      badge: formatSendBadgeCount(opts.reviewCount),
      noun: "to send",
      tone: "send",
    },
    {
      id: "comments",
      icon: "comments",
      badge: formatSendBadgeCount(opts.pageCommentCount),
      noun: "comments",
      tone: "muted",
    },
  ];
  return candidates
    .flatMap(({ badge, noun, ...chip }) =>
      badge && badge !== "0"
        ? [{ ...chip, badge, label: `${badge} ${noun}` }]
        : [],
    )
    .slice(0, MAX_SUMMARY_CHIPS);
}

export const buildDockSummaryKey = (
  chips: readonly DockSummaryChip[],
): string =>
  chips.length === 0
    ? "quiet"
    : chips.map((c) => `${c.id}:${c.badge}`).join("|");

function SummaryIcon({
  icon,
}: {
  readonly icon: DockSummaryChip["icon"];
}): ReactElement {
  if (typeof icon === "object") {
    return <HostActionIcon icon={icon.host} size={11} />;
  }
  const Icon = COUNT_ICONS[icon];
  return <Icon size={11} aria-hidden="true" />;
}

const QUIET_CHEVRON: Readonly<Record<string, LucideIcon>> = {
  "horizontal:top": ChevronDown,
  "horizontal:bottom": ChevronUp,
  "vertical:left": ChevronRight,
  "vertical:right": ChevronLeft,
};

function TuckedSummary({
  orientation,
  edgeFlush,
  chips,
}: {
  readonly orientation: DockOrientation;
  readonly edgeFlush: DockEdgeFlush;
  readonly chips: readonly DockSummaryChip[];
}): ReactElement {
  if (chips.length === 0) {
    const Chevron =
      QUIET_CHEVRON[`${orientation}:${edgeFlush}`] ??
      (orientation === "horizontal" ? ChevronUp : ChevronLeft);
    return (
      <span className="dock-quiet-chev ov-center ov-fg-3" aria-hidden="true">
        <Chevron size={13} aria-hidden="true" />
      </span>
    );
  }
  const isHoriz = orientation === "horizontal";
  const cls = isHoriz
    ? "dock-sum-chip ov-inline ov-num ov-fg-2"
    : "dock-v-chip ov-row ov-num ov-fg-2 ov-gap-2";
  const content = chips.map((c, idx) => (
    <Fragment key={c.id}>
      {!isHoriz && idx > 0 && (
        <span className="dock-v-sep" aria-hidden="true" />
      )}
      <span className={cls} data-tone={c.tone} aria-hidden="true">
        <SummaryIcon icon={c.icon} />
        <span>{c.badge}</span>
      </span>
    </Fragment>
  ));
  return isHoriz ? (
    <span
      className="dock-summary-row ov-inline ov-min0 ov-nowrap ov-gap-8"
      aria-hidden="true"
    >
      {content}
    </span>
  ) : (
    <>{content}</>
  );
}

export function DockGripButton(props: {
  readonly folded: boolean;
  readonly orientation: DockOrientation;
  readonly edgeFlush: DockEdgeFlush;
  readonly chips: readonly DockSummaryChip[];
  readonly onFoldClick: (e: MouseEvent<HTMLButtonElement>) => void;
}): ReactElement {
  const { folded, orientation, edgeFlush, chips } = props;
  const tabClass = orientation === "horizontal" ? "is-h-tab" : "is-v-tab";
  const summary = chips.map((c) => c.label).join(", ");
  const expandLabel = summary ? `Expand tools (${summary})` : "Expand tools";
  return (
    <button
      type="button"
      className={folded ? `pill grip ${tabClass}` : "pill grip"}
      data-tip={folded ? "Expand tools · H" : "Minimize tools · H"}
      aria-label={folded ? expandLabel : "Minimize tools"}
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onFoldClick}
    >
      {folded ? (
        <TuckedSummary
          orientation={orientation}
          edgeFlush={edgeFlush}
          chips={chips}
        />
      ) : (
        <span className="ic">
          <Minus size={14} aria-hidden="true" />
        </span>
      )}
    </button>
  );
}

export function DockOverflowMenu(props: {
  readonly open: boolean;
  readonly active: boolean;
  readonly items: readonly DockOverflowItem[];
  readonly slot: DockSlot;
  readonly coord: DockCoord;
  readonly size: DockSize;
  readonly safe: SafeInsets;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
}): ReactElement {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const m = useOverflowMenuLifecycle({
    active: props.active,
    menuRef,
    triggerRef: props.triggerRef,
    itemCount: props.items.length,
    onClose: props.onClose,
  });
  const pos = computeOverflowMenuPosition({
    slot: props.slot,
    coord: props.coord,
    dockSize: props.size,
    menuSize: { w: m.menuW, h: m.menuH },
    viewport: { w: m.vw, h: m.vh },
    safe: props.safe,
    edge: dockEdgeMargin(m.vw),
    triggerTop: m.triggerTop,
  });
  return (
    <div
      ref={menuRef}
      className="dock-overflow-menu ov-col ov-gap-2 ink"
      data-side={edgeOfSlot(props.slot)}
      data-open={props.open ? "true" : "false"}
      aria-hidden={!props.open || undefined}
      inert={!props.open || undefined}
      role="menu"
      aria-label="More dock actions"
      style={pos}
    >
      {props.items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          className={`dock-overflow-item ov-row ov-block ov-fg${item.active ? " on" : ""}`}
          data-act={item.id}
          onMouseDown={preventMouseDown}
          onClick={() => {
            props.onClose();
            item.onClick();
          }}
        >
          <span className="ic" aria-hidden="true">
            {item.icon}
          </span>
          <span className="ov-truncate ov-fill">{item.label}</span>
          {item.badge && (
            <span
              className="dock-overflow-badge ov-glyph ov-num"
              aria-hidden="true"
            >
              {item.badge}
            </span>
          )}
          {item.shortcut && (
            <kbd className="dock-overflow-kbd ov-fixed ov-fg-3">
              {formatShortcutBadge(item.shortcut)}
            </kbd>
          )}
        </button>
      ))}
    </div>
  );
}

function computeDockSelectionPillPlacement(input: {
  readonly slot: DockSlot;
  readonly folded: boolean;
  readonly coord: DockCoord;
  readonly size: DockSize;
  readonly safe: SafeInsets;
  readonly viewport: DockSize;
  readonly kb: number;
}): { style: CSSProperties; direction: "above" | "below" } {
  const { slot, folded, coord, size, safe, viewport, kb } = input;
  const edge = dockEdgeMargin(viewport.w);
  const padL = edge + safe.left;
  const padR = edge + safe.right;
  const centered: CSSProperties = {
    left: `${padL}px`,
    right: `${padR}px`,
    width: "fit-content",
    marginInline: "auto",
    maxWidth: `min(460px, calc(100vw - ${padL + padR}px))`,
  };
  const above = (bottom: number, horiz = centered) => ({
    style: { bottom: `${bottom}px`, ...horiz },
    direction: "above" as const,
  });
  if (kb > 0) return above(Math.round(kb + 12));
  const floor = edge + safe.bottom;
  const overDock = Math.max(floor, viewport.h - coord.y + 8);
  const side = edgeOfSlot(slot);
  if (folded || isVerticalEdge(side)) {
    return above(folded && slot === "bc" ? overDock : floor);
  }
  let horiz = centered;
  if (slot.endsWith("r")) {
    horiz = { right: `${Math.max(padR, viewport.w - (coord.x + size.w))}px` };
  } else if (slot.endsWith("l")) {
    horiz = { left: `${Math.max(padL, coord.x)}px` };
  }
  return side === "top"
    ? {
        style: { top: `${coord.y + size.h + 8}px`, ...horiz },
        direction: "below",
      }
    : above(overDock, horiz);
}

const preventMouseDown = (event: MouseEvent<HTMLButtonElement>): void =>
  event.preventDefault();
const preventMousePointerDown = (e: {
  pointerType: string;
  preventDefault: () => void;
}): void => {
  if (e.pointerType === "mouse") e.preventDefault();
};

export function DockSelectionPill(props: {
  readonly open?: boolean;
  readonly slot: DockSlot;
  readonly folded: boolean;
  readonly coord: DockCoord;
  readonly size: DockSize;
  readonly safe: SafeInsets;
  readonly readOnlyNotes?: boolean;
  readonly onChoose: (mode: "note" | "ask") => void;
  readonly onCancel?: () => void;
}): ReactElement {
  const isOpen = props.open !== false;
  const vp = useVisualViewport();
  const { style, direction } = computeDockSelectionPillPlacement({
    ...props,
    viewport: { w: vp.width, h: vp.height },
    kb: vp.keyboardOpen ? vp.kb : 0,
  });
  const choice = (mode: "note" | "ask", label: string, icon: ReactElement) => (
    <>
      <button
        type="button"
        className="sel-dock-btn ov-inline ov-nowrap ov-fg ov-gap-6"
        data-act={`sel-${mode}`}
        onPointerDown={preventMousePointerDown}
        onMouseDown={preventMouseDown}
        onClick={() => props.onChoose(mode)}
      >
        <span className="ic">{icon}</span>
        <span className="lb">{label}</span>
      </button>
      <span className="sel-dock-sep ov-fixed" aria-hidden="true" />
    </>
  );

  return (
    <div
      className="sel-dock-pill ov-inline ov-gap-2 ink"
      role="toolbar"
      aria-label="Annotate selection"
      data-direction={direction}
      data-open={isOpen ? "true" : "false"}
      aria-hidden={!isOpen || undefined}
      inert={!isOpen || undefined}
      style={style}
    >
      {!props.readOnlyNotes &&
        choice("note", "Note", <MessageSquare size={14} />)}
      {choice("ask", "Ask", <Sparkles size={14} />)}
      <button
        type="button"
        className="sel-dock-x ov-glyph ov-fg-2"
        aria-label="Clear selection"
        onPointerDown={preventMousePointerDown}
        onMouseDown={preventMouseDown}
        onClick={props.onCancel}
      >
        <X size={15} />
      </button>
    </div>
  );
}

function dockGhostBox(props: {
  readonly drag: DockDragSession;
  readonly seamSnapshot: FrameSeamSnapshot | null;
  readonly folded: boolean;
  readonly compact: boolean;
  readonly viewport: DockSize;
  readonly safe: SafeInsets;
  readonly settled: SettledExpandedSizes;
}) {
  const { drag, folded, compact, seamSnapshot } = props;
  const seamEdge = seamSnapshot ? drag.previewSeamEdge : null;
  if (!drag.active || (!seamEdge && !drag.previewSlot)) return null;
  const target = { seamEdge, effectiveSlot: drag.previewSlot ?? "rm" };
  const { orientation } = resolveDockPlacement(target);
  const size = settledDockSize({ orientation, folded, compact }, props.settled);
  return {
    folded,
    edgeFlush: resolveDockEdgeFlushState({ ...target, dragging: false }),
    pos: resolveDockTargetCoord({
      ...target,
      seamSnapshot,
      size,
      viewport: props.viewport,
      safe: props.safe,
    }),
    size,
  };
}

export function DockDragPreviewGhost(
  props: Parameters<typeof dockGhostBox>[0],
): ReactElement | null {
  const presence = useFoldPresence(dockGhostBox(props), MOTION_MENU_EXIT_MS, {
    animateOnMount: true,
  });
  if (!presence.mounted || !presence.value) return null;
  const { value } = presence;
  return (
    <div
      className={value.folded ? "dock-snap-ghost is-min" : "dock-snap-ghost"}
      data-edge-flush={value.edgeFlush}
      data-open={presence.open ? "true" : "false"}
      aria-hidden="true"
      style={{
        left: value.pos.x,
        top: value.pos.y,
        width: value.size.w,
        height: value.size.h,
      }}
    />
  );
}

function DockIconButton({
  item,
  folded,
}: {
  readonly item: DockOverflowItem;
  readonly folded: boolean;
}): ReactElement {
  return (
    <button
      type="button"
      className={item.className}
      data-act={item.id}
      data-tip={item.tip}
      aria-label={item.ariaLabel}
      aria-pressed={item.ariaPressed}
      aria-expanded={item.ariaExpanded}
      onMouseDown={preventMouseDown}
      onClick={item.onClick}
    >
      <span className="ic">
        {item.icon}
        {!folded && item.badge && (
          <span
            className="bell-cnt"
            data-wide={item.badge.length > 1 ? "true" : undefined}
            data-tone={item.badgeTone}
          >
            {item.badge}
          </span>
        )}
      </span>
    </button>
  );
}

function DockSendButton(props: {
  readonly reviewCount: number;
  readonly folded: boolean;
  readonly readOnlyNotes?: boolean;
  readonly onOpenSend: () => void;
}): ReactElement {
  const readonly = props.readOnlyNotes === true;
  const badge = readonly ? undefined : formatSendBadgeCount(props.reviewCount);
  return (
    <button
      type="button"
      className={badge ? "pill primary has-drafts" : "pill primary"}
      data-act="send"
      data-tip={readonly ? "Read-only snapshot" : "Send · ⌘↵"}
      aria-label={
        badge ? `Send feedback (${props.reviewCount})` : "Send feedback"
      }
      disabled={readonly}
      onMouseDown={preventMouseDown}
      onClick={props.onOpenSend}
    >
      <span className="ic">
        <Send size={15} />
        {!props.folded && badge && (
          <span
            className="bell-cnt"
            data-wide={badge.length > 1 ? "true" : undefined}
          >
            {badge}
          </span>
        )}
      </span>
    </button>
  );
}

export function DockItemsStrip(props: {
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
  const { folded, visibleItems, showOverflowMenu } = props;
  const startAndCore = visibleItems.filter((item) => item.slot !== "end");
  const endItems = visibleItems.filter((item) => item.slot === "end");
  return (
    <div
      className="dock-items ov-row"
      aria-hidden={folded || undefined}
      inert={folded || undefined}
    >
      <div className="dock-items-inner ov-row ov-min0 ov-gap-2">
        {startAndCore.map((item, idx) => (
          <Fragment key={item.id}>
            {idx > 0 && startAndCore[idx - 1]?.group !== item.group && (
              <span className="dock-group-sep ov-fixed" aria-hidden="true" />
            )}
            <DockIconButton item={item} folded={folded} />
          </Fragment>
        ))}
        {props.hasOverflow && (
          <button
            ref={props.overflowTriggerRef}
            type="button"
            className={
              showOverflowMenu ? "pill overflow-btn on" : "pill overflow-btn"
            }
            data-act="more"
            data-tip="More actions"
            aria-label="More dock actions"
            aria-haspopup="menu"
            aria-expanded={showOverflowMenu}
            onMouseDown={preventMouseDown}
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
          folded={folded}
          readOnlyNotes={props.readOnlyNotes}
          onOpenSend={props.onOpenSend}
        />
        {endItems.map((item) => (
          <DockIconButton key={item.id} item={item} folded={folded} />
        ))}
      </div>
    </div>
  );
}
