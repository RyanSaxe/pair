/**
 * Multi-route pathname normalization, anchor route tagging, route-based
 * pin/highlight matching, cross-route navigation URLs + sessionStorage
 * pending-open handoff, and CommandSheet route-badge visibility helpers.
 */
import type { Anchor, FeedbackState } from "@pair/protocol/overlay-types";

function stripArtifactPrefix(path: string, artifactId?: string): string {
  if (artifactId) {
    const encoded = `/a/${encodeURIComponent(artifactId)}`;
    const raw = `/a/${artifactId}`;
    if (path === encoded || path === raw) return "/";
    if (path.startsWith(`${encoded}/`)) return path.slice(encoded.length);
    if (path.startsWith(`${raw}/`)) return path.slice(raw.length);
  }
  const match = /^\/a\/[^/]+(\/.*)?$/.exec(path);
  return match ? (match[1] ?? "/") : path;
}

export function normalizeRoutePath(
  pathname: string,
  artifactId?: string,
): string {
  const withoutQuery = pathname.split(/[?#]/, 1)[0] ?? "";
  let path = stripArtifactPrefix(withoutQuery || "/", artifactId);
  if (!path.startsWith("/")) path = `/${path}`;
  if (path.length > 1 && path.endsWith("/")) {
    path = path.replace(/\/+$/, "") || "/";
  }
  return path;
}

export function currentNormalizedRoute(artifactId?: string): string {
  if (typeof window === "undefined") return "/";
  return normalizeRoutePath(window.location.pathname, artifactId);
}

export function anchorMatchesRoute(
  anchor: Anchor,
  currentRoute: string,
  artifactId?: string,
): boolean {
  if (!anchor.route) return true;
  return (
    normalizeRoutePath(anchor.route, artifactId) ===
    normalizeRoutePath(currentRoute, artifactId)
  );
}

export function attachRouteToAnchor<T extends Anchor>(
  anchor: T,
  options: { currentRoute: string; isProxy: boolean },
): T {
  const route = normalizeRoutePath(options.currentRoute);
  if (!options.isProxy && route === "/") return anchor;
  return { ...anchor, route };
}

export function shouldShowRouteBadges(feedback: FeedbackState): boolean {
  const routes = new Set<string>();
  for (const note of feedback.notes) {
    if (note.anchor.route) routes.add(normalizeRoutePath(note.anchor.route));
  }
  for (const thread of feedback.threads) {
    if (thread.anchor.route) {
      routes.add(normalizeRoutePath(thread.anchor.route));
    }
  }
  if (routes.size > 1) return true;
  for (const route of routes) {
    if (route !== "/") return true;
  }
  return false;
}

export interface PendingOpenItem {
  kind: "note" | "thread";
  id: string;
}

export function buildArtifactRouteUrl(
  artifactId: string,
  route: string,
): string {
  const normalized = normalizeRoutePath(route, artifactId);
  const base = `/a/${encodeURIComponent(artifactId)}`;
  return normalized === "/" ? `${base}/` : `${base}${normalized}`;
}

export function savePendingOpen(
  artifactId: string,
  item: PendingOpenItem,
): void {
  try {
    window.sessionStorage.setItem(
      `pair-mcp:pending-open:${artifactId}`,
      JSON.stringify(item),
    );
  } catch {
    // Ignore storage-restricted frames
  }
}

export function consumePendingOpen(artifactId: string): PendingOpenItem | null {
  try {
    const key = `pair-mcp:pending-open:${artifactId}`;
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    window.sessionStorage.removeItem(key);
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const kind = Reflect.get(parsed, "kind");
    const id = Reflect.get(parsed, "id");
    if ((kind === "note" || kind === "thread") && typeof id === "string") {
      return { kind, id };
    }
    return null;
  } catch {
    return null;
  }
}
