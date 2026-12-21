/**
 * Preview mode switch between Switch Hub Option A ("palette", default
 * dedicated command palette) and Option B ("workbench", Hubs tab folded into
 * the Bell/Search CommandSheet with one fewer dock icon).
 */
import {
  HUBS_SHEET_SURFACE,
  IDLE_SURFACE,
  SWITCHER_SURFACE,
  type OverlaySurface,
} from "./surface.ts";

export type HubSwitcherMode = "palette" | "workbench";

export const HUB_MODE_STORAGE_KEY = "pair:hub-mode";

function parseHubModeToken(raw: string | null): HubSwitcherMode | null {
  const token = raw?.trim().toLowerCase();
  if (token === "workbench" || token === "b") return "workbench";
  if (token === "palette" || token === "a") return "palette";
  return null;
}

export function readHubSwitcherMode(): HubSwitcherMode {
  if (typeof window === "undefined") return "workbench";
  try {
    const fromUrl = parseHubModeToken(
      new URLSearchParams(window.location.search).get("hubMode"),
    );
    if (fromUrl) return fromUrl;
    const fromStorage = parseHubModeToken(
      window.localStorage.getItem(HUB_MODE_STORAGE_KEY),
    );
    if (fromStorage) return fromStorage;
  } catch {
    // Ignore restricted storage/URL access in sandboxed frames.
  }
  return "workbench";
}

export function resolveSwitcherNextSurface(
  surface: OverlaySurface,
  mode: HubSwitcherMode,
): OverlaySurface {
  if (mode === "workbench") {
    return surface.kind === "sheet" && surface.initialTab === "hubs"
      ? IDLE_SURFACE
      : HUBS_SHEET_SURFACE;
  }
  return surface.kind === "switcher" ? IDLE_SURFACE : SWITCHER_SURFACE;
}
