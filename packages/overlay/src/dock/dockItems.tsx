/**
 * Pure Dock item builders, tucked live-summary tabs (horizontal and vertical),
 * drag snap preview ghost, and stateless dock button subcomponents.
 */
import { Fragment, type MouseEvent, type ReactElement } from "react";
import {
  Bell,
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Home,
  Layers,
  LayoutGrid,
  Menu,
  MessageSquare,
  MessageSquareText,
  Minus,
  MousePointerClick,
  PanelLeft,
  Plus,
  Send,
  Settings,
  Sparkles,
} from "lucide-react";
import type { DockActionConfig } from "@ryansaxe/pair-protocol/overlay-types";
import type { OverlayState } from "../store/overlayStore.ts";
import { formatSendBadgeCount } from "../store/reviewHelpers.ts";
import {
  DOCK_ICON_PRIORITIES,
  estimateDockSize,
  formatActionTip,
  HIGH_PRIORITY_HOST_THRESHOLD,
  resolveDockEdgeFlushState,
  resolveDockPlacement,
  resolveDockTargetCoord,
  type DockEdgeFlush,
  type DockOrientation,
  type DockSize,
  type DockSlot,
  type FrameSeamEdge,
  type FrameSeamSnapshot,
  type SafeInsets,
  type SettledExpandedSizes,
} from "./dockGeometry.ts";

export type DockItemGroup = "nav" | "tools" | "meta";

export interface DockOverflowItem {
  readonly id: string;
  readonly slot: "start" | "core" | "end";
  readonly group?: DockItemGroup;
  readonly priority: number;
  readonly neverOverflow?: boolean;
  readonly label: string;
  readonly tip: string;
  readonly ariaLabel: string;
  readonly dataAct: string;
  readonly className: string;
  readonly active?: boolean;
  readonly ariaPressed?: boolean;
  readonly ariaExpanded?: boolean;
  readonly shortcut?: string;
  readonly badge?: string;
  readonly icon: ReactElement;
  readonly onClick: () => void;
}

export interface DockItemsSource {
  readonly dockActions?: readonly DockActionConfig[];
  readonly bellUnreadCount: number;
  readonly hubsUpdateCount?: number;
  readonly pageCommentCount?: number;
  readonly showOutline?: boolean;
  readonly outlineKind?: "artifact" | "collection";
  readonly outlineIsPast?: boolean;
  readonly outlineBadgeCount?: number;
  readonly readOnlyNotes?: boolean;
  readonly onTriggerDockAction?: (action: DockActionConfig) => void;
  readonly onToggleComment: () => void;
  readonly onToggleCapture?: () => void;
  readonly onToggleOutline?: () => void;
  readonly onToggleComments?: () => void;
  readonly onToggleSwitcher?: () => void;
  readonly onOpenGeneral: () => void;
  readonly onOpenBell: () => void;
  readonly onOpenSettings: () => void;
}

export interface DockSummaryChip {
  readonly id: string;
  readonly kind: "host" | "hubs" | "bell" | "send" | "comments";
  readonly icon:
    | DockActionConfig["icon"]
    | "hubs"
    | "bell"
    | "send"
    | "comments";
  readonly badge: string;
  readonly label: string;
  readonly tone: "accent" | "send" | "muted";
}

const MAX_SUMMARY_CHIPS = 4;

function formatHostBadge(
  badge: string | number | undefined,
  ignoreZero = false,
): string | undefined {
  if (typeof badge === "number") return formatSendBadgeCount(badge);
  if (typeof badge === "string") {
    const trimmed = badge.trim();
    if (trimmed.length === 0 || (ignoreZero && trimmed === "0")) {
      return undefined;
    }
    return trimmed;
  }
  return undefined;
}

function renderHostActionIcon(
  icon: DockActionConfig["icon"],
  size: number,
  svgPath?: string,
): ReactElement {
  if (icon === "sidebar") return <PanelLeft size={size} aria-hidden="true" />;
  if (icon === "menu") return <Menu size={size} aria-hidden="true" />;
  if (icon === "home") return <Home size={size} aria-hidden="true" />;
  if (icon === "layers") return <Layers size={size} aria-hidden="true" />;
  if (size < 16) return <Sparkles size={size} aria-hidden="true" />;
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

function makeItem(spec: {
  readonly id: string;
  readonly slot?: "start" | "core" | "end";
  readonly group: DockItemGroup;
  readonly priority: number;
  readonly neverOverflow?: boolean;
  readonly label: string;
  readonly tip?: string;
  readonly ariaLabel?: string;
  readonly dataAct?: string;
  readonly btnClass: string;
  readonly extraClass?: string;
  readonly active?: boolean;
  readonly ariaMode?: "pressed" | "expanded";
  readonly shortcut?: string;
  readonly badge?: string;
  readonly icon: ReactElement;
  readonly onClick: () => void;
}): DockOverflowItem {
  const active = spec.active === true;
  const cls = ["pill", spec.btnClass, active ? "on" : spec.extraClass]
    .filter(Boolean)
    .join(" ");
  return {
    id: spec.id,
    slot: spec.slot ?? "core",
    group: spec.group,
    priority: spec.priority,
    neverOverflow: spec.neverOverflow,
    label: spec.label,
    tip: spec.tip ?? formatActionTip(spec.label, spec.shortcut),
    ariaLabel: spec.ariaLabel ?? spec.label,
    dataAct: spec.dataAct ?? spec.id,
    className: cls,
    active,
    ariaPressed: spec.ariaMode === "pressed" ? active : undefined,
    ariaExpanded: spec.ariaMode === "expanded" ? active : undefined,
    shortcut: spec.shortcut,
    badge: spec.badge,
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
    icon: renderHostActionIcon(action.icon, 16, action.svgPath),
    onClick: () => onTrigger?.(action),
  });
}

function buildCoreItems(
  props: DockItemsSource,
  overlay: OverlayState,
): DockOverflowItem[] {
  const updates = props.hubsUpdateCount ?? 0;
  const pageCount = props.pageCommentCount ?? 0;
  const bellTitle = "Inbox, hubs & search";
  const generalLabel = props.readOnlyNotes
    ? "General question"
    : "General comment";
  return [
    makeItem({
      id: "switcher",
      group: "nav",
      priority: DOCK_ICON_PRIORITIES.switcher,
      neverOverflow: true,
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
      label: bellTitle,
      ariaLabel:
        props.bellUnreadCount > 0
          ? `${bellTitle} (${props.bellUnreadCount} unread)`
          : bellTitle,
      btnClass: "bell-btn",
      shortcut: "⌘K",
      badge: formatSendBadgeCount(props.bellUnreadCount),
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

export function buildDockIconItems(
  props: DockItemsSource,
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

// ── Tucked summary chips & buttons ──

export function buildDockSummaryChips(opts: {
  readonly dockActions?: readonly DockActionConfig[];
  readonly hubsUpdateCount?: number;
  readonly unreadCount: number;
  readonly reviewCount: number;
  readonly pageCommentCount: number;
}): readonly DockSummaryChip[] {
  const chips: DockSummaryChip[] = [];
  for (const action of opts.dockActions ?? []) {
    const badge = formatHostBadge(action.badge, true);
    if (!badge) continue;
    chips.push({
      id: `host:${action.id}`,
      kind: "host",
      icon: action.icon,
      badge,
      label: `${badge} ${action.label.toLowerCase()}`,
      tone: "accent",
    });
  }
  const counts: readonly [
    number,
    "hubs" | "bell" | "send" | "comments",
    DockSummaryChip["tone"],
    string,
  ][] = [
    [opts.hubsUpdateCount ?? 0, "hubs", "accent", "hub updates"],
    [opts.unreadCount, "bell", "accent", "unread"],
    [opts.reviewCount, "send", "send", "to send"],
    [opts.pageCommentCount, "comments", "muted", "comments"],
  ];
  for (const [count, kind, tone, suffix] of counts) {
    if (chips.length >= MAX_SUMMARY_CHIPS) break;
    const badge = formatSendBadgeCount(count);
    if (!badge) continue;
    chips.push({
      id: kind,
      kind,
      icon: kind,
      badge,
      label: `${badge} ${suffix}`,
      tone,
    });
  }
  return chips.slice(0, MAX_SUMMARY_CHIPS);
}

export const buildDockSummaryKey = (
  chips: readonly DockSummaryChip[],
): string =>
  chips.length === 0
    ? "quiet"
    : chips.map((c) => `${c.id}:${c.badge}`).join("|");

function renderSummaryIcon(icon: DockSummaryChip["icon"]): ReactElement {
  if (icon === "hubs") return <LayoutGrid size={11} aria-hidden="true" />;
  if (icon === "bell") return <Bell size={11} aria-hidden="true" />;
  if (icon === "send") return <Send size={11} aria-hidden="true" />;
  if (icon === "comments") {
    return <MessageSquare size={11} aria-hidden="true" />;
  }
  return renderHostActionIcon(icon, 11);
}

function renderQuietChevron(
  orientation: DockOrientation,
  edgeFlush: DockEdgeFlush,
): ReactElement {
  if (orientation === "horizontal") {
    return edgeFlush === "top" ? (
      <ChevronDown size={13} aria-hidden="true" />
    ) : (
      <ChevronUp size={13} aria-hidden="true" />
    );
  }
  return edgeFlush === "left" ? (
    <ChevronRight size={13} aria-hidden="true" />
  ) : (
    <ChevronLeft size={13} aria-hidden="true" />
  );
}

function renderTuckedBody(
  orientation: DockOrientation,
  edgeFlush: DockEdgeFlush,
  chips: readonly DockSummaryChip[],
): ReactElement | ReactElement[] {
  if (chips.length === 0) {
    return (
      <span className="dock-quiet-chev" aria-hidden="true">
        {renderQuietChevron(orientation, edgeFlush)}
      </span>
    );
  }
  if (orientation === "horizontal") {
    return (
      <span className="dock-summary-row" aria-hidden="true">
        {chips.map((chip) => (
          <span key={chip.id} className="dock-sum-chip" data-tone={chip.tone}>
            {renderSummaryIcon(chip.icon)}
            <span>{chip.badge}</span>
          </span>
        ))}
      </span>
    );
  }
  return chips.map((chip, idx) => (
    <Fragment key={chip.id}>
      {idx > 0 && <span className="dock-v-sep" aria-hidden="true" />}
      <span className="dock-v-chip" data-tone={chip.tone} aria-hidden="true">
        {renderSummaryIcon(chip.icon)}
        <span>{chip.badge}</span>
      </span>
    </Fragment>
  ));
}

export function DockGripButton(props: {
  readonly folded: boolean;
  readonly orientation: DockOrientation;
  readonly edgeFlush: DockEdgeFlush;
  readonly chips: readonly DockSummaryChip[];
  readonly onFoldClick: (e: MouseEvent<HTMLButtonElement>) => void;
}): ReactElement {
  if (!props.folded) {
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
  const { orientation, edgeFlush, chips, onFoldClick } = props;
  return (
    <button
      type="button"
      className={
        orientation === "horizontal"
          ? "pill grip is-h-tab"
          : "pill grip is-v-tab"
      }
      data-tip="Expand tools · H"
      aria-label={
        chips.length === 0
          ? "Expand tools"
          : `Expand tools (${chips.map((c) => c.label).join(", ")})`
      }
      onMouseDown={(event) => event.preventDefault()}
      onClick={onFoldClick}
    >
      {renderTuckedBody(orientation, edgeFlush, chips)}
    </button>
  );
}

export function DockIconButton(props: {
  readonly item: DockOverflowItem;
  readonly folded: boolean;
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

export function DockSendButton(props: {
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

function resolveGhostSize(
  orientation: DockOrientation,
  folded: boolean,
  opts: { readonly compact: boolean; readonly settled: SettledExpandedSizes },
): DockSize {
  const fallback = estimateDockSize(orientation, folded, opts.compact);
  if (folded) return fallback;
  if (orientation === "vertical" && opts.settled.railH) {
    return { w: fallback.w, h: opts.settled.railH };
  }
  return orientation === "horizontal" && opts.settled.bar
    ? opts.settled.bar
    : fallback;
}

export function DockDragPreviewGhost(props: {
  readonly dragging: boolean;
  readonly previewSeamEdge: FrameSeamEdge | null;
  readonly previewSlot: DockSlot | null;
  readonly seamSnapshot: FrameSeamSnapshot | null;
  readonly folded: boolean;
  readonly compact: boolean;
  readonly viewport: DockSize;
  readonly safe: SafeInsets;
  readonly settled: SettledExpandedSizes;
}): ReactElement | null {
  if (!props.dragging) return null;
  const seamEdge =
    props.previewSeamEdge && props.seamSnapshot ? props.previewSeamEdge : null;
  if (!seamEdge && !props.previewSlot) return null;
  const effectiveSlot = props.previewSlot ?? "rm";
  const placement = resolveDockPlacement({ seamEdge, effectiveSlot });
  const size = resolveGhostSize(placement.orientation, props.folded, {
    compact: props.compact,
    settled: props.settled,
  });
  const pos = resolveDockTargetCoord({
    seamEdge,
    seamSnapshot: props.seamSnapshot,
    effectiveSlot,
    size,
    viewport: props.viewport,
    safe: props.safe,
  });
  const edge = resolveDockEdgeFlushState({
    dragging: false,
    seamEdge,
    effectiveSlot,
  });
  return (
    <div
      className={props.folded ? "dock-snap-ghost is-min" : "dock-snap-ghost"}
      data-edge-flush={edge}
      aria-hidden="true"
      style={{
        left: `${pos.x}px`,
        top: `${pos.y}px`,
        width: `${size.w}px`,
        height: `${size.h}px`,
      }}
    />
  );
}
