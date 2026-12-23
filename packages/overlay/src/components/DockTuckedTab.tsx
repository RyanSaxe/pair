/**
 * Live-summary minimized dock tabs (horizontal and vertical) for Pair Bezel.
 * Summarizes generic host dockAction badges (such as unread pages), unread Bell
 * notifications, Send queue count, and current-page comment count with zero
 * host-specific coupling and no static "Tools" filler label.
 */
import { Fragment, type MouseEvent, type ReactElement } from "react";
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
  PanelLeft,
  Send,
  Sparkles,
} from "lucide-react";
import type { DockActionConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { formatSendBadgeCount } from "../actions.ts";
import type { DockOrientation } from "../hooks/useDockPosition.ts";
import type { DockEdgeFlush } from "../state/dockSlots.ts";
import { useVisualViewportSelect } from "../viewport.ts";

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

function formatHostBadge(badge: string | number | undefined): string | null {
  if (typeof badge === "number") {
    return formatSendBadgeCount(badge) ?? null;
  }
  if (typeof badge === "string") {
    const trimmed = badge.trim();
    return trimmed.length > 0 && trimmed !== "0" ? trimmed : null;
  }
  return null;
}

export function buildDockSummaryChips(opts: {
  readonly dockActions?: readonly DockActionConfig[];
  readonly hubsUpdateCount?: number;
  readonly unreadCount: number;
  readonly reviewCount: number;
  readonly pageCommentCount: number;
}): readonly DockSummaryChip[] {
  const chips: DockSummaryChip[] = [];
  for (const action of opts.dockActions ?? []) {
    const badge = formatHostBadge(action.badge);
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
  const hubsBadge = formatSendBadgeCount(opts.hubsUpdateCount ?? 0);
  if (hubsBadge) {
    chips.push({
      id: "hubs",
      kind: "hubs",
      icon: "hubs",
      badge: hubsBadge,
      label: `${hubsBadge} hub updates`,
      tone: "accent",
    });
  }
  const bellBadge = formatSendBadgeCount(opts.unreadCount);
  if (bellBadge) {
    chips.push({
      id: "bell",
      kind: "bell",
      icon: "bell",
      badge: bellBadge,
      label: `${bellBadge} unread`,
      tone: "accent",
    });
  }
  const sendBadge = formatSendBadgeCount(opts.reviewCount);
  if (sendBadge) {
    chips.push({
      id: "send",
      kind: "send",
      icon: "send",
      badge: sendBadge,
      label: `${sendBadge} to send`,
      tone: "send",
    });
  }
  const pageBadge = formatSendBadgeCount(opts.pageCommentCount);
  if (pageBadge && chips.length < 3) {
    chips.push({
      id: "comments",
      kind: "comments",
      icon: "comments",
      badge: pageBadge,
      label: `${pageBadge} comments`,
      tone: "muted",
    });
  }
  return chips.slice(0, 3);
}

export function buildDockSummaryKey(chips: readonly DockSummaryChip[]): string {
  if (chips.length === 0) return "quiet";
  return chips.map((c) => `${c.id}:${c.badge}`).join("|");
}

function renderSummaryIcon(icon: DockSummaryChip["icon"]): ReactElement {
  switch (icon) {
    case "hubs":
      return <LayoutGrid size={11} aria-hidden="true" />;
    case "bell":
      return <Bell size={11} aria-hidden="true" />;
    case "send":
      return <Send size={11} aria-hidden="true" />;
    case "comments":
      return <MessageSquare size={11} aria-hidden="true" />;
    case "sidebar":
      return <PanelLeft size={11} aria-hidden="true" />;
    case "menu":
      return <Menu size={11} aria-hidden="true" />;
    case "home":
      return <Home size={11} aria-hidden="true" />;
    case "layers":
      return <Layers size={11} aria-hidden="true" />;
    default:
      return <Sparkles size={11} aria-hidden="true" />;
  }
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

function resolveExpandAriaLabel(chips: readonly DockSummaryChip[]): string {
  if (chips.length === 0) return "Expand tools";
  return `Expand tools (${chips.map((c) => c.label).join(", ")})`;
}

export function DockTuckedTab(props: {
  readonly orientation: DockOrientation;
  readonly edgeFlush: DockEdgeFlush;
  readonly chips: readonly DockSummaryChip[];
  readonly onFoldClick: (e: MouseEvent<HTMLButtonElement>) => void;
}): ReactElement {
  const { orientation, edgeFlush, chips, onFoldClick } = props;
  const narrow = useVisualViewportSelect((snap) => snap.narrow);
  const ariaLabel = resolveExpandAriaLabel(chips);

  if (orientation === "horizontal") {
    const showMinimal = narrow || chips.length === 0;
    return (
      <button
        type="button"
        className="pill grip is-h-tab"
        data-tip="Expand tools · H"
        aria-label={ariaLabel}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onFoldClick}
      >
        {showMinimal ? (
          <>
            <span className="dock-quiet-chev" aria-hidden="true">
              {renderQuietChevron(orientation, edgeFlush)}
            </span>
            {narrow && chips.length > 0 && (
              <span className="dock-min-dot" aria-hidden="true" />
            )}
          </>
        ) : (
          <span className="dock-summary-row" aria-hidden="true">
            {chips.map((chip) => (
              <span
                key={chip.id}
                className="dock-sum-chip"
                data-tone={chip.tone}
              >
                {renderSummaryIcon(chip.icon)}
                <span>{chip.badge}</span>
              </span>
            ))}
          </span>
        )}
      </button>
    );
  }

  return (
    <button
      type="button"
      className="pill grip is-v-tab"
      data-tip="Expand tools · H"
      aria-label={ariaLabel}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onFoldClick}
    >
      {chips.length === 0 ? (
        <span className="dock-quiet-chev" aria-hidden="true">
          {renderQuietChevron(orientation, edgeFlush)}
        </span>
      ) : (
        chips.map((chip, idx) => (
          <Fragment key={chip.id}>
            {idx > 0 && <span className="dock-v-sep" aria-hidden="true" />}
            <span
              className="dock-v-chip"
              data-tone={chip.tone}
              aria-hidden="true"
            >
              {renderSummaryIcon(chip.icon)}
              <span>{chip.badge}</span>
            </span>
          </Fragment>
        ))
      )}
    </button>
  );
}
