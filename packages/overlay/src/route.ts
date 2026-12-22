/**
 * Multi-route pathname normalization, anchor route tagging, route-based
 * pin/highlight matching, and cross-route navigation URLs with sessionStorage
 * pending-open handoff.
 */
import type { Anchor, Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import { OVERLAY_HOST_ID } from "./chromeIgnore.ts";

function stripLegacyRevisionSegment(rest: string): string {
  const match = /^\/rev\/\d+(\/.*)?$/.exec(rest);
  return match ? (match[1] ?? "/") : rest;
}

function stripArtifactPrefix(path: string, artifactId?: string): string {
  if (artifactId) {
    const encoded = `/a/${encodeURIComponent(artifactId)}`;
    const raw = `/a/${artifactId}`;
    if (path === encoded || path === raw) return "/";
    if (path.startsWith(`${encoded}/`)) {
      return stripLegacyRevisionSegment(path.slice(encoded.length));
    }
    if (path.startsWith(`${raw}/`)) {
      return stripLegacyRevisionSegment(path.slice(raw.length));
    }
  }
  const match = /^\/a\/[^/]+(\/.*)?$/.exec(path);
  return match ? stripLegacyRevisionSegment(match[1] ?? "/") : path;
}

function stripCollectionRevisionSegment(path: string): string {
  return path.replace(/^(\/s\/[^/]+)\/r\/\d+(\/.*)?$/, "$1$2");
}

export function normalizeRoutePath(
  pathname: string,
  artifactId?: string,
): string {
  const withoutQuery = pathname.split(/[?#]/, 1)[0] ?? "";
  let path = stripArtifactPrefix(withoutQuery || "/", artifactId);
  if (!path.startsWith("/")) path = `/${path}`;
  path = stripCollectionRevisionSegment(path);
  if (path.length > 1 && path.endsWith("/")) {
    path = path.replace(/\/+$/, "") || "/";
  }
  return path;
}

export function currentNormalizedRoute(artifactId?: string): string {
  if (typeof window === "undefined") return "/";
  return normalizeRoutePath(window.location.pathname, artifactId);
}

function extractRoutePageId(route: string): string | null {
  const clean = route.split(/[?#]/, 1)[0] ?? "";
  const match =
    /^\/s\/[^/]+(?:\/r\/\d+)?\/p\/([^/]+)$/.exec(clean) ??
    /^\/p\/([^/]+)$/.exec(clean);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

export function resolveAnchorRoute(
  anchor: Anchor,
  artifactId?: string,
): string | undefined {
  if (anchor.route) return anchor.route;
  if (!anchor.pageId) return undefined;
  const encodedPage = encodeURIComponent(anchor.pageId);
  if (artifactId) {
    return `/s/${encodeURIComponent(artifactId)}/p/${encodedPage}`;
  }
  return `/p/${encodedPage}`;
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
  const notes = opts.notes.filter(
    (note) =>
      (!note.submittedIn && !opts.readOnlyNotes) || note.revision === rev,
  );
  const threads = opts.threads.filter((thread) => thread.revision === rev);
  return { notes, threads };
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
  if (anchor.pageId) {
    return extractRoutePageId(currentRoute) === anchor.pageId;
  }
  return true;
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

export interface PendingOpenItem {
  kind: "note" | "thread";
  id: string;
}

export type OverlayHashTarget =
  | { readonly kind: "thread"; readonly id: string }
  | { readonly kind: "note"; readonly id: string }
  | { readonly kind: "find"; readonly query: string }
  | { readonly kind: "element"; readonly id: string };

function safeDecodeFragment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function parseOverlayHashTarget(
  hashOrHref: string,
): OverlayHashTarget | null {
  const hashIdx = hashOrHref.indexOf("#");
  if (hashIdx === -1) return null;
  const trimmed = hashOrHref.slice(hashIdx + 1).trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("thread=")) {
    const id = safeDecodeFragment(trimmed.slice("thread=".length)).trim();
    return id ? { kind: "thread", id } : null;
  }
  if (trimmed.startsWith("note=")) {
    const id = safeDecodeFragment(trimmed.slice("note=".length)).trim();
    return id ? { kind: "note", id } : null;
  }
  if (trimmed.startsWith("find=")) {
    const query = safeDecodeFragment(trimmed.slice("find=".length)).trim();
    return query ? { kind: "find", query } : null;
  }
  const id = safeDecodeFragment(trimmed).trim();
  return id ? { kind: "element", id } : null;
}

export function appendInboxThreadQuery(href: string, threadId: string): string {
  const [withoutHash, hash = ""] = href.split("#", 2);
  const [pathname, query = ""] = (withoutHash || "/").split("?", 2);
  const params = new URLSearchParams(query);
  params.set("inbox", "1");
  params.set("thread", threadId);
  const hashPart = hash ? `#${hash}` : "";
  return `${pathname || "/"}?${params.toString()}${hashPart}`;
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

function isCurrentCollectionPathname(encodedId: string): boolean {
  if (typeof window === "undefined") return false;
  const pathname = window.location.pathname;
  return (
    pathname === `/s/${encodedId}` || pathname.startsWith(`/s/${encodedId}/`)
  );
}

function isAlreadyTargetRooted(safeRooted: string, encodedId: string): boolean {
  return (
    safeRooted.startsWith(`/a/${encodedId}/`) ||
    safeRooted === `/a/${encodedId}` ||
    safeRooted.includes(`/${encodedId}/`) ||
    safeRooted.endsWith(`/${encodedId}`)
  );
}

export function buildArtifactRouteUrl(
  artifactId: string,
  route: string,
): string {
  const encodedId = encodeURIComponent(artifactId);
  const safeRooted = sanitizeRootedPath(route);
  if (safeRooted && isAlreadyTargetRooted(safeRooted, encodedId)) {
    return safeRooted;
  }
  const normalized = normalizeRoutePath(route, artifactId);
  const onCollectionPath = isCurrentCollectionPathname(encodedId);
  const base = onCollectionPath ? `/s/${encodedId}` : `/a/${encodedId}`;
  if (normalized === "/") return onCollectionPath ? base : `${base}/`;
  return `${base}${normalized}`;
}

export function notifyOverlayNavPending(pending: boolean): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("pair-overlay:nav-pending", { detail: { pending } }),
  );
}

export function tryHostNavigate(href: string): boolean {
  if (typeof window === "undefined") return false;
  notifyOverlayNavPending(true);
  const evt = new CustomEvent("pair-overlay:navigate", {
    detail: { href },
    cancelable: true,
  });
  return !window.dispatchEvent(evt);
}

export function navigateHostOrAssign(href: string): void {
  if (typeof window === "undefined") return;
  if (!tryHostNavigate(href)) {
    notifyOverlayNavPending(true);
    window.location.assign(href);
  }
}

function splitHrefParts(href: string): {
  readonly pathname: string;
  readonly params: URLSearchParams;
  readonly hashPart: string;
  readonly hadLegacyRev: boolean;
} {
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

function formatHrefParts(
  pathname: string,
  params: URLSearchParams,
  hashPart: string,
): string {
  const nextSearch = params.toString();
  return `${pathname}${nextSearch ? `?${nextSearch}` : ""}${hashPart}`;
}

export function stripRevisionQuery(href: string): string {
  const parts = splitHrefParts(href);
  parts.params.delete("rev");
  return formatHrefParts(parts.pathname, parts.params, parts.hashPart);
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
  return formatHrefParts(parts.pathname, parts.params, parts.hashPart);
}

export function appendPreviewParam(href: string): string {
  const [withoutHash, hash = ""] = href.split("#", 2);
  const [pathname, query = ""] = (withoutHash || "/").split("?", 2);
  const params = new URLSearchParams(query);
  params.set("__pair_preview", "1");
  const hashPart = hash ? `#${hash}` : "";
  return `${pathname || "/"}?${params.toString()}${hashPart}`;
}

export function reloadLatestRevision(): void {
  const { pathname, search } = window.location;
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
  const params = new URLSearchParams(search);
  if (params.has("rev")) {
    params.delete("rev");
    const nextSearch = params.toString();
    window.location.assign(nextSearch ? `${pathname}?${nextSearch}` : pathname);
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
  return `/a/${encodedId}?rev=${revision}`;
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

export function clearPendingOpen(artifactId: string): void {
  try {
    window.sessionStorage.removeItem(`pair-mcp:pending-open:${artifactId}`);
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

export interface PendingNewDraft {
  mode: "note" | "ask";
  anchor: Anchor;
  rect: { left: number; top: number; width: number; height: number };
  draft: { text: string; attachments: Attachment[] };
  route?: string;
}

const VALID_ANCHOR_KINDS = new Set(["text", "element", "region", "page"]);

function isValidAnchorObject(raw: unknown): raw is Anchor {
  if (typeof raw !== "object" || raw === null) return false;
  const kind: unknown = Reflect.get(raw, "kind");
  return typeof kind === "string" && VALID_ANCHOR_KINDS.has(kind);
}

function parsePendingRect(
  raw: unknown,
): { left: number; top: number; width: number; height: number } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const left: unknown = Reflect.get(raw, "left");
  const top: unknown = Reflect.get(raw, "top");
  const width: unknown = Reflect.get(raw, "width");
  const height: unknown = Reflect.get(raw, "height");
  if (
    typeof left !== "number" ||
    typeof top !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number"
  ) {
    return null;
  }
  return { left, top, width, height };
}

function readStrField(obj: object, key: string): string | null {
  const val: unknown = Reflect.get(obj, key);
  return typeof val === "string" ? val : null;
}

function readNumField(obj: object, key: string): number | undefined {
  const val: unknown = Reflect.get(obj, key);
  return typeof val === "number" ? val : undefined;
}

function parseAttachmentKind(raw: unknown): Attachment["kind"] | null {
  return raw === "image" || raw === "drawing" || raw === "file" ? raw : null;
}

function readRequiredAttachmentFields(
  raw: object,
): Pick<
  Attachment,
  "id" | "kind" | "mimeType" | "fileName" | "filePath"
> | null {
  const id = readStrField(raw, "id");
  const kind = parseAttachmentKind(Reflect.get(raw, "kind"));
  const mimeType = readStrField(raw, "mimeType");
  const fileName = readStrField(raw, "fileName");
  const filePath = readStrField(raw, "filePath");
  if (!id || !kind || !mimeType || !fileName || !filePath) return null;
  return { id, kind, mimeType, fileName, filePath };
}

function parseDraftAttachment(raw: unknown): Attachment | null {
  if (typeof raw !== "object" || raw === null) return null;
  const req = readRequiredAttachmentFields(raw);
  if (!req) return null;
  const bytes = readNumField(raw, "bytes");
  const scene: unknown = Reflect.get(raw, "scene");
  return {
    ...req,
    width: readNumField(raw, "width") ?? 0,
    height: readNumField(raw, "height") ?? 0,
    ...(bytes === undefined ? {} : { bytes }),
    ...(scene === undefined ? {} : { scene }),
  };
}

function parsePendingDraftBody(
  raw: unknown,
): { text: string; attachments: Attachment[] } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const text: unknown = Reflect.get(raw, "text");
  const rawAtts: unknown = Reflect.get(raw, "attachments");
  if (typeof text !== "string" || !Array.isArray(rawAtts)) return null;
  const attachments = rawAtts
    .map(parseDraftAttachment)
    .filter((att): att is Attachment => att !== null);
  return { text, attachments };
}

function parsePendingNewDraft(raw: unknown): PendingNewDraft | null {
  if (typeof raw !== "object" || raw === null) return null;
  const mode: unknown = Reflect.get(raw, "mode");
  const anchor: unknown = Reflect.get(raw, "anchor");
  const rect = parsePendingRect(Reflect.get(raw, "rect"));
  const draft = parsePendingDraftBody(Reflect.get(raw, "draft"));
  const route: unknown = Reflect.get(raw, "route");
  if (
    (mode !== "note" && mode !== "ask") ||
    !isValidAnchorObject(anchor) ||
    !rect ||
    !draft
  ) {
    return null;
  }
  return {
    mode,
    anchor,
    rect,
    draft,
    ...(typeof route === "string" ? { route } : {}),
  };
}

export function savePendingDraft(
  artifactId: string,
  pending: PendingNewDraft,
): void {
  try {
    window.sessionStorage.setItem(
      `pair-mcp:pending-draft:${artifactId}`,
      JSON.stringify(pending),
    );
  } catch {
    // Ignore storage-restricted frames
  }
}

export function clearPendingDraft(artifactId: string): void {
  try {
    window.sessionStorage.removeItem(`pair-mcp:pending-draft:${artifactId}`);
  } catch {
    // Ignore storage-restricted frames
  }
}

export function consumePendingDraft(
  artifactId: string,
): PendingNewDraft | null {
  try {
    const key = `pair-mcp:pending-draft:${artifactId}`;
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    window.sessionStorage.removeItem(key);
    return parsePendingNewDraft(JSON.parse(raw));
  } catch {
    return null;
  }
}

function normalizeUrlPathAndSearch(url: URL): string {
  const path =
    url.pathname.length > 1
      ? url.pathname.replace(/\/+$/, "") || "/"
      : url.pathname;
  return `${path}${url.search}`;
}

function isMatchingHostAnchor(
  el: Element,
  targetKey: string,
): el is HTMLAnchorElement {
  if (!(el instanceof HTMLAnchorElement)) return false;
  if (el.closest(`#${OVERLAY_HOST_ID}`)) return false;
  if (el.hasAttribute("download") || (el.target && el.target !== "_self")) {
    return false;
  }
  try {
    const linkUrl = new URL(el.href, window.location.origin);
    return (
      linkUrl.origin === window.location.origin &&
      normalizeUrlPathAndSearch(linkUrl) === targetKey
    );
  } catch {
    return false;
  }
}

export function findMatchingHostNavLink(
  href: string,
): HTMLAnchorElement | null {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return null;
  }
  let target: URL;
  try {
    target = new URL(href, window.location.origin);
  } catch {
    return null;
  }
  if (target.origin !== window.location.origin) return null;
  const targetKey = normalizeUrlPathAndSearch(target);
  let fallback: HTMLAnchorElement | null = null;
  for (const el of Array.from(document.querySelectorAll("a[href]"))) {
    if (!isMatchingHostAnchor(el, targetKey)) continue;
    if (el.closest('nav, aside, [role="navigation"]')) return el;
    fallback ??= el;
  }
  return fallback;
}

export function tryInPlaceHostNavigation(href: string): {
  dispatched: boolean;
  prevented: boolean;
} {
  const match = findMatchingHostNavLink(href);
  if (!match) return { dispatched: false, prevented: false };
  const clickEv = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
    view: window,
    button: 0,
  });
  const notCanceled = match.dispatchEvent(clickEv);
  return { dispatched: true, prevented: !notCanceled };
}
