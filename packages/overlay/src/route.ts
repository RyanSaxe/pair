/**
 * Multi-route pathname normalization, anchor route tagging, route-based
 * pin/highlight matching, cross-route navigation URLs + sessionStorage
 * pending-open handoff, and CommandSheet route-badge visibility helpers.
 */
import type {
  Anchor,
  FeedbackState,
} from "@ryansaxe/pair-protocol/overlay-types";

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

export interface RouteGroup<T> {
  route: string;
  items: T[];
}

export function countDistinctItemRoutes(
  notes: ReadonlyArray<{ anchor: Anchor }>,
  threads: ReadonlyArray<{ anchor: Anchor }>,
): number {
  const routes = new Set<string>();
  for (const note of notes) {
    routes.add(normalizeRoutePath(note.anchor.route ?? "/"));
  }
  for (const thread of threads) {
    routes.add(normalizeRoutePath(thread.anchor.route ?? "/"));
  }
  return routes.size;
}

export function groupItemsByRoute<T>(
  items: readonly T[],
  getRoute: (item: T) => string | undefined,
): RouteGroup<T>[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const route = normalizeRoutePath(getRoute(item) ?? "/");
    const bucket = groups.get(route);
    if (bucket) bucket.push(item);
    else groups.set(route, [item]);
  }
  return Array.from(groups, ([route, grouped]) => ({ route, items: grouped }));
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

function sanitizeRootedPath(raw: string): string | null {
  const withoutHash = raw.split("#")[0] ?? "";
  const withoutQuery = withoutHash.split("?")[0] ?? "";
  if (
    !withoutQuery.startsWith("/") ||
    withoutQuery.startsWith("//") ||
    withoutQuery.startsWith("/\\")
  ) {
    return null;
  }
  const segments = withoutQuery.split("/").filter((s) => s.length > 0);
  if (segments.some((s) => s === "." || s === "..")) return null;
  return `/${segments.join("/")}`;
}

export function buildArtifactRouteUrl(
  artifactId: string,
  route: string,
): string {
  const encodedId = encodeURIComponent(artifactId);
  const safeRooted = sanitizeRootedPath(route);
  if (
    safeRooted &&
    (safeRooted.startsWith(`/a/${encodedId}/`) ||
      safeRooted === `/a/${encodedId}` ||
      safeRooted.includes(`/${encodedId}/`) ||
      safeRooted.endsWith(`/${encodedId}`))
  ) {
    return safeRooted;
  }
  const normalized = normalizeRoutePath(route, artifactId);
  const base = `/a/${encodedId}`;
  return normalized === "/" ? `${base}/` : `${base}${normalized}`;
}

export function reloadLatestRevision(): void {
  const { pathname } = window.location;
  const artMatch = /^(\/a\/[^/]+)\/rev\/\d+(?:\/.*)?$/.exec(pathname);
  if (artMatch?.[1]) {
    window.location.assign(artMatch[1]);
    return;
  }
  const roundMatch = /^(\/[^/]+\/[^/]+)\/r\/\d+(\/.*)?$/.exec(pathname);
  if (roundMatch?.[1]) {
    const suffix = roundMatch[2] && roundMatch[2] !== "/" ? roundMatch[2] : "";
    window.location.assign(`${roundMatch[1]}${suffix}`);
    return;
  }
  window.location.reload();
}

export function buildRevisionHref(
  artifactId: string,
  revision: number,
  template?: string,
): string {
  const encodedId = encodeURIComponent(artifactId);
  if (template) {
    const href = template
      .replaceAll("{id}", encodedId)
      .replaceAll("{artifactId}", encodedId)
      .replaceAll("{revision}", String(revision));
    if (
      href.startsWith("/") &&
      !href.startsWith("//") &&
      !href.startsWith("/\\")
    ) {
      return href;
    }
  }
  return `/a/${encodedId}/rev/${revision}`;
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
