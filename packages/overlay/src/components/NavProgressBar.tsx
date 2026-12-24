/**
 * Standardized top-edge progress hairline for overlay-initiated cross-page
 * navigations (`u` unread jumps, Bell, Search, Outline, or revision switches).
 */
import type { ReactElement } from "react";
import { useNavProgressVisible } from "../hooks/useSurfaceLifecycle.ts";

export function NavProgressBar(): ReactElement | null {
  return useNavProgressVisible() ? (
    <div className="ov-nav-progress" aria-hidden="true" />
  ) : null;
}
