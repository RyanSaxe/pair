import type { ReactElement } from "react";
import {
  ArrowLeftRight,
  Bell,
  Camera,
  History,
  Home,
  Layers,
  Menu,
  MessageSquareText,
  MousePointerClick,
  PanelLeft,
  Plus,
  Settings,
} from "lucide-react";
import type { DockActionConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { formatSendBadgeCount } from "../actions.ts";
import {
  DOCK_ICON_PRIORITIES,
  formatActionTip,
} from "../state/dockPriority.ts";
import type { DockOverflowItem } from "./DockOverflow.tsx";

export interface DockIconItemsInput {
  readonly dockActions?: readonly DockActionConfig[];
  readonly bellUnreadCount: number;
  readonly pageCommentCount?: number;
  readonly commentMode: boolean;
  readonly captureMode?: boolean;
  readonly showOutline?: boolean;
  readonly outlineOpen?: boolean;
  readonly outlineKind?: "artifact" | "collection";
  readonly outlineIsPast?: boolean;
  readonly commentsOpen?: boolean;
  readonly switcherOpen?: boolean;
  readonly hideSwitcherButton?: boolean;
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
  return {
    id: `action:${action.id}`,
    slot,
    group: slot === "start" ? "nav" : "meta",
    priority: action.priority ?? DOCK_ICON_PRIORITIES.defaultHostAction,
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

function OutlineTreeIcon(): ReactElement {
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
      <path d="M21 12h-8" />
      <path d="M21 6H8" />
      <path d="M21 18h-8" />
      <path d="M3 6v4c0 1.1.9 2 2 2h3" />
      <path d="M3 10v6c0 1.1.9 2 2 2h3" />
    </svg>
  );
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
  return {
    id: "outline",
    slot: "start",
    group: "nav",
    priority: DOCK_ICON_PRIORITIES.outline,
    label,
    tip,
    ariaLabel: label,
    dataAct: "outline",
    className: outlineButtonClass(open, props.outlineIsPast === true),
    active: open,
    ariaExpanded: open,
    shortcut: "O",
    icon: isArtifactHistory ? <History size={16} /> : <OutlineTreeIcon />,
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
  if (props.hideSwitcherButton) return [];
  const open = props.switcherOpen === true;
  return [
    {
      id: "switcher",
      slot: "core",
      group: "nav",
      priority: DOCK_ICON_PRIORITIES.switcher,
      label: "Switch hub",
      tip: "Switch hub · J",
      ariaLabel: "Switch hub",
      dataAct: "switcher",
      className: open ? "pill switcher-btn on" : "pill switcher-btn",
      active: open,
      ariaExpanded: open,
      shortcut: "J",
      icon: <ArrowLeftRight size={16} />,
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
  const bellTitle = props.hideSwitcherButton
    ? "Inbox, hubs & search"
    : "Inbox & search";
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
