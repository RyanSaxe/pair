/**
 * Icon and badge text for dock actions registered by the host page.
 */
import type { ReactElement } from "react";
import {
  Home,
  Layers,
  Menu,
  PanelLeft,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import type { DockActionConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { formatSendBadgeCount } from "../store/reviewHelpers.ts";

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
