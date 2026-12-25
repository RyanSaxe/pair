/**
 * Builds the dock's icon items from host actions and overlay state.
 */
import type { ReactElement } from "react";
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
import type { OverlayState } from "../store/overlayStore.ts";
import { formatSendBadgeCount } from "../store/reviewHelpers.ts";
import {
  DOCK_ICON_PRIORITIES,
  formatActionTip,
  HIGH_PRIORITY_HOST_THRESHOLD,
} from "./dockPacking.ts";
import { formatHostBadge, HostActionIcon } from "./hostActionIcon.tsx";

type DockItemGroup = "nav" | "tools" | "meta";

export interface DockOverflowItem {
  readonly id: string;
  readonly slot: "start" | "core" | "end";
  readonly group: DockItemGroup;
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

function makeItem(spec: {
  readonly id: string;
  readonly slot?: "start" | "core" | "end";
  readonly group: DockItemGroup;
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
    icon: (
      <HostActionIcon icon={action.icon} size={16} svgPath={action.svgPath} />
    ),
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
