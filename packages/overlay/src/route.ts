/**
 * Multi-route pathname normalization, anchor route tagging, route-based
 * pin/highlight matching, preview/read-only environment detection, and
 * cross-route URLs.
 */
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";

export { navigateHostOrAssign } from "./hostNavigation.ts";

function stripLegacyRev(rest: string): string {
  const match = /^\/rev\/\d+(\/.*)?$/.exec(rest);
  return match ? (match[1] ?? "/") : rest;
}

function stripArtifactPrefix(path: string, artifactId?: string): string {
  if (artifactId) {
    for (const prefix of [
      `/a/${encodeURIComponent(artifactId)}`,
      `/a/${artifactId}`,
    ]) {
      if (path === prefix) return "/";
      if (path.startsWith(`${prefix}/`)) {
        return stripLegacyRev(path.slice(prefix.length));
      }
    }
  }
  const match = /^\/a\/[^/]+(\/.*)?$/.exec(path);
  return match ? stripLegacyRev(match[1] ?? "/") : path;
}

export function normalizeRoutePath(
  pathname: string,
  artifactId?: string,
): string {
  const withoutQuery = pathname.split(/[?#]/, 1)[0] ?? "";
  let path = stripArtifactPrefix(withoutQuery || "/", artifactId);
  if (!path.startsWith("/")) path = `/${path}`;
  path = path.replace(/^(\/s\/[^/]+)\/r\/\d+(\/.*)?$/, "$1$2");
  if (path.length > 1 && path.endsWith("/")) {
    path = path.replace(/\/+$/, "") || "/";
  }
  return path;
}

export function currentNormalizedRoute(artifactId?: string): string {
  return typeof window === "undefined"
    ? "/"
    : normalizeRoutePath(window.location.pathname, artifactId);
}

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function extractRoutePageId(route: string): string | null {
  const clean = route.split(/[?#]/, 1)[0] ?? "";
  const match =
    /^\/s\/[^/]+(?:\/r\/\d+)?\/p\/([^/]+)$/.exec(clean) ??
    /^\/p\/([^/]+)$/.exec(clean);
  return match?.[1] ? safeDecode(match[1]) : null;
}

export function resolveAnchorRoute(
  anchor: Anchor,
  artifactId?: string,
): string | undefined {
  if (anchor.route) return anchor.route;
  if (!anchor.pageId) return undefined;
  const page = encodeURIComponent(anchor.pageId);
  return artifactId
    ? `/s/${encodeURIComponent(artifactId)}/p/${page}`
    : `/p/${page}`;
}

export function filterItemsByRevision<
  TNote extends { readonly revision?: number; readonly submittedIn?: string },
  TThread extends { readonly revision?: number },
>(opts: {
  readonly notes: readonly TNote[];
  readonly threads: readonly TThread[];
  readonly revision: number | undefined;
  readonly scopeByRevision: boolean;
  readonly readOnlyNotes: boolean;
}): { readonly notes: TNote[]; readonly threads: TThread[] } {
  if (!opts.scopeByRevision || opts.revision === undefined) {
    return { notes: [...opts.notes], threads: [...opts.threads] };
  }
  const rev = opts.revision;
  return {
    notes: opts.notes.filter(
      (n) => (!n.submittedIn && !opts.readOnlyNotes) || n.revision === rev,
    ),
    threads: opts.threads.filter((t) => t.revision === rev),
  };
}

export function anchorMatchesRoute(
  anchor: Anchor,
  currentRoute: string,
  artifactId?: string,
): boolean {
  if (anchor.route) {
    return (
      normalizeRoutePath(anchor.route, artifactId) ===
      normalizeRoutePath(currentRoute, artifactId)
    );
  }
  if (anchor.pageId) return extractRoutePageId(currentRoute) === anchor.pageId;
  return true;
}

export function attachRouteToAnchor<T extends Anchor>(
  anchor: T,
  options: { currentRoute: string; isProxy: boolean },
): T {
  const route = normalizeRoutePath(options.currentRoute);
  return !options.isProxy && route === "/" ? anchor : { ...anchor, route };
}

interface RouteGroup<T> {
  route: string;
  items: T[];
}

export function countDistinctItemRoutes(
  notes: ReadonlyArray<{ anchor: Anchor }>,
  threads: ReadonlyArray<{ anchor: Anchor }>,
): number {
  const routes = new Set<string>();
  for (const item of [...notes, ...threads]) {
    routes.add(normalizeRoutePath(item.anchor.route ?? "/"));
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

type OverlayHashTarget =
  | { readonly kind: "thread"; readonly id: string }
  | { readonly kind: "note"; readonly id: string }
  | { readonly kind: "find"; readonly query: string }
  | { readonly kind: "element"; readonly id: string };

export function parseOverlayHashTarget(
  hashOrHref: string,
): OverlayHashTarget | null {
  const hashIdx = hashOrHref.indexOf("#");
  if (hashIdx === -1) return null;
  const trimmed = hashOrHref.slice(hashIdx + 1).trim();
  if (!trimmed) return null;
  for (const prefix of ["thread=", "note=", "find="] as const) {
    if (!trimmed.startsWith(prefix)) continue;
    const value = safeDecode(trimmed.slice(prefix.length)).trim();
    if (!value) return null;
    if (prefix === "find=") return { kind: "find", query: value };
    return { kind: prefix === "thread=" ? "thread" : "note", id: value };
  }
  const id = safeDecode(trimmed).trim();
  return id ? { kind: "element", id } : null;
}

function splitHrefParts(href: string) {
  const [withoutHash, hash = ""] = href.split("#", 2);
  const [rawPath, query = ""] = (withoutHash || "/").split("?", 2);
  const legacyArt = /^(\/a\/[^/]+)\/rev\/\d+(?:\/.*)?$/.exec(rawPath || "/");
  return {
    pathname: legacyArt?.[1] ?? (rawPath || "/"),
    params: new URLSearchParams(query),
    hashPart: hash ? `#${hash}` : "",
    hadLegacyRev: Boolean(legacyArt),
  };
}

function formatHref(p: {
  pathname: string;
  params: URLSearchParams;
  hashPart: string;
}): string {
  const qs = p.params.toString();
  return `${p.pathname}${qs ? `?${qs}` : ""}${p.hashPart}`;
}

export function appendInboxThreadQuery(href: string, threadId: string): string {
  const parts = splitHrefParts(href);
  parts.params.set("inbox", "1");
  parts.params.set("thread", threadId);
  return formatHref(parts);
}

export function appendPreviewParam(href: string): string {
  const parts = splitHrefParts(href);
  parts.params.set("__pair_preview", "1");
  return formatHref(parts);
}

export function stripRevisionQuery(href: string): string {
  const parts = splitHrefParts(href);
  parts.params.delete("rev");
  return formatHref(parts);
}

export function canonicalizeRevisionHref(
  href: string,
  options: { readonly revision: number; readonly isLatest: boolean },
): string {
  const parts = splitHrefParts(href);
  if (options.isLatest) {
    parts.params.delete("rev");
  } else if (
    parts.hadLegacyRev ||
    parts.params.has("rev") ||
    parts.pathname.startsWith("/a/")
  ) {
    parts.params.set("rev", String(options.revision));
  }
  return formatHref(parts);
}

function sanitizeRootedPath(raw: string): string | null {
  const path = (raw.split("#")[0] ?? "").split("?")[0] ?? "";
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.startsWith("/\\")
  ) {
    return null;
  }
  const segs = path.split("/").filter(Boolean);
  return segs.some((s) => s === "." || s === "..")
    ? null
    : `/${segs.join("/")}`;
}

function isAlreadyTargetRooted(safe: string, enc: string): boolean {
  return (
    safe === `/a/${enc}` ||
    safe.startsWith(`/a/${enc}/`) ||
    safe.includes(`/${enc}/`) ||
    safe.endsWith(`/${enc}`)
  );
}

export function buildArtifactRouteUrl(
  artifactId: string,
  route: string,
): string {
  const enc = encodeURIComponent(artifactId);
  const safe = sanitizeRootedPath(route);
  if (safe && isAlreadyTargetRooted(safe, enc)) return safe;
  const normalized = normalizeRoutePath(route, artifactId);
  const pathname =
    typeof window === "undefined" ? "" : window.location.pathname;
  const onCollection =
    pathname === `/s/${enc}` || pathname.startsWith(`/s/${enc}/`);
  const base = onCollection ? `/s/${enc}` : `/a/${enc}`;
  if (normalized === "/") return onCollection ? base : `${base}/`;
  return `${base}${normalized}`;
}

const AUTOMATED_BROWSER_UA_RE = /HeadlessChrome|Playwright/i;

export function isExplicitPreviewUrl(): boolean {
  if (typeof window === "undefined") return false;
  const params = new URLSearchParams(window.location.search);
  return (
    params.get("pair_preview") === "1" || params.get("__pair_preview") === "1"
  );
}

export function isReadOnlyPreviewEnvironment(): boolean {
  if (typeof window === "undefined") return false;
  if (isExplicitPreviewUrl()) return true;
  if (typeof navigator !== "undefined") {
    if (
      navigator.webdriver ||
      AUTOMATED_BROWSER_UA_RE.test(navigator.userAgent)
    ) {
      return true;
    }
  }
  return false;
}
