import { type ReactElement, Fragment, type RefObject } from "react";
import {
  Home,
  Layers,
  Menu,
  PanelLeft,
  Sparkles,
  type LucideIcon,
  Bell,
  Camera,
  LayoutGrid,
  MessageSquareText,
  MousePointerClick,
  Plus,
  Settings,
  MoreHorizontal,
  Send,
} from "lucide-react";
import type { DockActionConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { formatSendBadgeCount } from "../store/presentation.ts";
import type { OverlayState } from "../store/overlayStore.ts";
import {
  DOCK_ICON_PRIORITIES,
  formatActionTip,
  HIGH_PRIORITY_HOST_THRESHOLD,
  resolveDockIconPriorities,
} from "./dockGeometry.ts";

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
  // A custom path is illegible at summary-chip size.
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
  readonly badgeTone?: "warn";
  readonly icon: ReactElement;
  readonly onClick: () => void;
}

export interface DockItemsSource {
  readonly dockActions?: readonly DockActionConfig[];
  readonly bellUnreadCount: number;
  readonly bellHasWarning?: boolean;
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
  readonly badgeTone?: "warn";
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
    badgeTone: spec.badgeTone,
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

function formatBellAriaLabel(
  bellTitle: string,
  count: number,
  hasWarning?: boolean,
): string {
  if (count <= 0) return bellTitle;
  return `${bellTitle} (${count}${hasWarning ? ", needs retry" : " unread"})`;
}

function buildCoreItems(
  props: DockItemsSource,
  overlay: OverlayState,
  compact: boolean,
): DockOverflowItem[] {
  const priorities = resolveDockIconPriorities(compact);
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
      priority: priorities.switcher,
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
      priority: priorities.comment,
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
      priority: priorities.comments,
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
      priority: priorities.capture,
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
      priority: priorities.general,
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
      priority: priorities.bell,
      neverOverflow: true,
      label: bellTitle,
      ariaLabel: formatBellAriaLabel(
        bellTitle,
        props.bellUnreadCount,
        props.bellHasWarning,
      ),
      btnClass: "bell-btn",
      shortcut: "⌘K",
      badge: formatSendBadgeCount(props.bellUnreadCount),
      badgeTone: props.bellHasWarning ? "warn" : undefined,
      icon: <Bell size={16} />,
      onClick: props.onOpenBell,
    }),
    makeItem({
      id: "settings",
      group: "meta",
      priority: priorities.settings,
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
  compact = false,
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
  return [
    ...startItems,
    ...buildCoreItems(props, overlay, compact),
    ...endItems,
  ];
}

function DockIconButton(props: {
  readonly item: DockOverflowItem;
  readonly folded: boolean;
}): ReactElement {
  const { item, folded } = props;
  return (
    <button
      type="button"
      className={item.className}
      data-act={item.id}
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
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onOpenSend}
    >
      <span className="ic">
        <Send size={15} />
        {!props.folded && badge && (
          <span
            className="send-cnt"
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
  const startAndCore = props.visibleItems.filter((item) => item.slot !== "end");
  const endItems = props.visibleItems.filter((item) => item.slot === "end");
  return (
    <div
      className="dock-items ov-row"
      aria-hidden={props.folded || undefined}
      inert={props.folded || undefined}
    >
      <div className="dock-items-inner ov-row ov-min0 ov-gap-2">
        {startAndCore.map((item, idx) => {
          const prev = idx > 0 ? startAndCore[idx - 1] : undefined;
          const showSep = prev !== undefined && prev.group !== item.group;
          return (
            <Fragment key={item.id}>
              {showSep && (
                <span className="dock-group-sep ov-fixed" aria-hidden="true" />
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
              props.showOverflowMenu
                ? "pill overflow-btn on"
                : "pill overflow-btn"
            }
            data-act="more"
            data-tip="More actions"
            aria-label="More dock actions"
            aria-haspopup="menu"
            aria-expanded={props.showOverflowMenu}
            onMouseDown={(event) => event.preventDefault()}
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
  );
}
