import type { ReactElement } from "react";
import {
  Bell,
  Camera,
  Home,
  Layers,
  LayoutGrid,
  Menu,
  MessageSquareText,
  MousePointerClick,
  PanelLeft,
  Plus,
  Settings,
} from "lucide-react";
import type { DockActionConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { formatSendBadgeCount } from "../store/reviewHelpers.ts";
import {
  computeFrameSeamCoordForEdge,
  computeSlotCoord,
  edgeOfSlot,
  estimateDockSize,
  frameSeamEdgeToFlush,
  frameSeamEdgeToOrientation,
  orientationOfSlot,
  type DockCoord,
  type DockEdgeFlush,
  type DockOrientation,
  type DockSlot,
  type FrameSeamEdge,
  type FrameSeamSnapshot,
  type SafeInsets,
} from "../state/dockModel.ts";
import {
  DOCK_ICON_PRIORITIES,
  formatActionTip,
  HIGH_PRIORITY_HOST_THRESHOLD,
} from "../state/dockPriority.ts";
import type { DockOverflowItem } from "./DockOverflow.tsx";

export interface DockIconItemsInput {
  readonly dockActions?: readonly DockActionConfig[];
  readonly bellUnreadCount: number;
  readonly hubsUpdateCount?: number;
  readonly pageCommentCount?: number;
  readonly commentMode: boolean;
  readonly captureMode?: boolean;
  readonly showOutline?: boolean;
  readonly outlineOpen?: boolean;
  readonly outlineKind?: "artifact" | "collection";
  readonly outlineIsPast?: boolean;
  readonly outlineBadgeCount?: number;
  readonly commentsOpen?: boolean;
  readonly switcherOpen?: boolean;
  readonly settingsOpen?: boolean;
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

function DockActionIcon(props: { action: DockActionConfig }): ReactElement {
  const { icon, svgPath } = props.action;
  if (icon === "sidebar") return <PanelLeft size={16} />;
  if (icon === "menu") return <Menu size={16} />;
  if (icon === "home") return <Home size={16} />;
  if (icon === "layers") return <Layers size={16} />;
  return (
    <svg
      viewBox="0 0 24 24"
      width={16}
      height={16}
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

function formatHostActionBadge(
  badge: string | number | undefined,
): string | undefined {
  if (typeof badge === "number") return formatSendBadgeCount(badge);
  if (typeof badge === "string") {
    const trimmed = badge.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

function buildHostIconItem(
  action: DockActionConfig,
  slot: "start" | "end",
  onTrigger?: (action: DockActionConfig) => void,
): DockOverflowItem {
  const badge = formatHostActionBadge(action.badge);
  const priority = action.priority ?? DOCK_ICON_PRIORITIES.defaultHostAction;
  const neverOverflow =
    Boolean(badge) ||
    (slot === "start" && priority >= HIGH_PRIORITY_HOST_THRESHOLD);
  return {
    id: `action:${action.id}`,
    slot,
    group: slot === "start" ? "nav" : "meta",
    priority,
    neverOverflow,
    label: action.label,
    tip: formatActionTip(action.label, action.shortcut),
    ariaLabel: badge ? `${action.label} (${badge})` : action.label,
    dataAct: `action:${action.id}`,
    className: action.active
      ? "pill dock-action-btn on"
      : "pill dock-action-btn",
    active: action.active === true,
    ariaPressed: action.active === true,
    shortcut: action.shortcut,
    badge,
    icon: <DockActionIcon action={action} />,
    onClick: () => onTrigger?.(action),
  };
}

function outlineButtonClass(open: boolean, isPast: boolean): string {
  if (open) return "pill outline-btn on";
  if (isPast) return "pill outline-btn is-past";
  return "pill outline-btn";
}

function buildOutlineIconItem(
  props: DockIconItemsInput,
): DockOverflowItem | null {
  if (!props.showOutline || !props.onToggleOutline) return null;
  const open = props.outlineOpen === true;
  const isArtifactHistory = props.outlineKind === "artifact";
  const label = isArtifactHistory ? "Revisions" : "Pages and history";
  const tip = isArtifactHistory ? "Revisions · O" : "Pages and history · O";
  const newCount = props.outlineBadgeCount ?? 0;
  const badge = formatSendBadgeCount(newCount);
  return {
    id: "outline",
    slot: "start",
    group: "nav",
    priority: DOCK_ICON_PRIORITIES.outline,
    neverOverflow: true,
    label,
    tip,
    ariaLabel: badge ? `${label} (${newCount} new)` : label,
    dataAct: "outline",
    className: outlineButtonClass(open, props.outlineIsPast === true),
    active: open,
    ariaExpanded: open,
    shortcut: "O",
    badge,
    icon: <PanelLeft size={16} />,
    onClick: props.onToggleOutline,
  };
}

function buildCommentsIconItem(props: DockIconItemsInput): DockOverflowItem {
  const pageCount = props.pageCommentCount ?? 0;
  const open = props.commentsOpen === true;
  const label =
    pageCount > 0
      ? `Comments on this page (${pageCount})`
      : "Comments on this page";
  return {
    id: "comments",
    slot: "core",
    group: "tools",
    priority: DOCK_ICON_PRIORITIES.comments,
    label: "Comments on this page",
    tip: "Page comments · M",
    ariaLabel: label,
    dataAct: "comments",
    className: open ? "pill comments-btn on" : "pill comments-btn",
    active: open,
    ariaExpanded: open,
    shortcut: "M",
    badge: formatSendBadgeCount(pageCount),
    icon: <MessageSquareText size={16} />,
    onClick: () => props.onToggleComments?.(),
  };
}

function buildSwitcherIconItems(props: DockIconItemsInput): DockOverflowItem[] {
  const open = props.switcherOpen === true;
  const updates = props.hubsUpdateCount ?? 0;
  const badge = formatSendBadgeCount(updates);
  const tip = updates > 0 ? `Hubs (${updates} updates) · J` : "Hubs · J";
  const ariaLabel = updates > 0 ? `Hubs (${updates} updates)` : "Hubs";
  return [
    {
      id: "switcher",
      slot: "core",
      group: "nav",
      priority: DOCK_ICON_PRIORITIES.switcher,
      neverOverflow: true,
      label: "Hubs",
      tip,
      ariaLabel,
      dataAct: "switcher",
      className: open ? "pill switcher-btn on" : "pill switcher-btn",
      active: open,
      ariaExpanded: open,
      shortcut: "J",
      badge,
      icon: <LayoutGrid size={16} />,
      onClick: () => props.onToggleSwitcher?.(),
    },
  ];
}

export function buildDockIconItems(
  props: DockIconItemsInput,
): DockOverflowItem[] {
  const actions = props.dockActions ?? [];
  const startItems = actions
    .filter((a) => a.position !== "end")
    .map((a) => buildHostIconItem(a, "start", props.onTriggerDockAction));
  const outlineItem = buildOutlineIconItem(props);
  if (outlineItem) startItems.push(outlineItem);
  const endItems = actions
    .filter((a) => a.position === "end")
    .map((a) => buildHostIconItem(a, "end", props.onTriggerDockAction));
  const bellTitle = "Inbox, hubs & search";
  const bellLabel =
    props.bellUnreadCount > 0
      ? `${bellTitle} (${props.bellUnreadCount} unread)`
      : bellTitle;
  const generalLabel = props.readOnlyNotes
    ? "General question"
    : "General comment";
  const coreItems: DockOverflowItem[] = [
    ...buildSwitcherIconItems(props),
    {
      id: "comment",
      slot: "core",
      group: "tools",
      priority: DOCK_ICON_PRIORITIES.comment,
      label: "Pick element",
      tip: "Pick element · C (or ⌥+Click)",
      ariaLabel: "Pick element to comment",
      dataAct: "comment",
      className: props.commentMode ? "pill comment-btn on" : "pill comment-btn",
      active: props.commentMode,
      ariaPressed: props.commentMode,
      shortcut: "C",
      icon: <MousePointerClick size={16} />,
      onClick: props.onToggleComment,
    },
    buildCommentsIconItem(props),
    {
      id: "capture",
      slot: "core",
      group: "tools",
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
      group: "tools",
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
      group: "meta",
      priority: DOCK_ICON_PRIORITIES.bell,
      neverOverflow: true,
      label: bellTitle,
      tip: `${bellTitle} · ⌘K`,
      ariaLabel: bellLabel,
      dataAct: "bell",
      className: "pill bell-btn",
      shortcut: "⌘K",
      badge: formatSendBadgeCount(props.bellUnreadCount),
      icon: <Bell size={16} />,
      onClick: props.onOpenBell,
    },
    {
      id: "settings",
      slot: "core",
      group: "meta",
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

export interface SettledExpandedSizes {
  compact: boolean;
  bar: { w: number; h: number } | null;
  railH: number | null;
}

function resolveGhostSize(opts: {
  readonly orientation: DockOrientation;
  readonly folded: boolean;
  readonly compact: boolean;
  readonly settled: SettledExpandedSizes;
}): { readonly w: number; readonly h: number } {
  const fallback = estimateDockSize(
    opts.orientation,
    opts.folded,
    opts.compact,
  );
  if (opts.folded) return fallback;
  if (opts.orientation === "vertical" && opts.settled.railH) {
    return { w: fallback.w, h: opts.settled.railH };
  }
  if (opts.orientation === "horizontal" && opts.settled.bar) {
    return opts.settled.bar;
  }
  return fallback;
}

export function DockDragPreviewGhost(props: {
  readonly dragging: boolean;
  readonly previewFrameSeamEdge: FrameSeamEdge | null;
  readonly previewSlot: DockSlot | null;
  readonly seamSnapshot: FrameSeamSnapshot | null;
  readonly folded: boolean;
  readonly compact: boolean;
  readonly viewport: { readonly w: number; readonly h: number };
  readonly safe: SafeInsets;
  readonly settled: SettledExpandedSizes;
}): ReactElement | null {
  if (!props.dragging) return null;
  let edge: DockEdgeFlush;
  let pos: DockCoord;
  let size: { readonly w: number; readonly h: number };
  if (props.previewFrameSeamEdge && props.seamSnapshot) {
    edge = frameSeamEdgeToFlush(props.previewFrameSeamEdge);
    size = resolveGhostSize({
      orientation: frameSeamEdgeToOrientation(props.previewFrameSeamEdge),
      folded: props.folded,
      compact: props.compact,
      settled: props.settled,
    });
    pos = computeFrameSeamCoordForEdge({
      edge: props.previewFrameSeamEdge,
      snapshot: props.seamSnapshot,
      size,
      viewport: props.viewport,
      safe: props.safe,
    });
  } else if (props.previewSlot) {
    edge = edgeOfSlot(props.previewSlot);
    size = resolveGhostSize({
      orientation: orientationOfSlot(props.previewSlot),
      folded: props.folded,
      compact: props.compact,
      settled: props.settled,
    });
    pos = computeSlotCoord({
      slot: props.previewSlot,
      size,
      viewport: props.viewport,
      safe: props.safe,
    });
  } else {
    return null;
  }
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
