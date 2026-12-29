import { OVERLAY_HOST_ID } from "./lib/dom.ts";
import type { Anchor, Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import { VALID_ATT_KINDS } from "./overlayConfig.ts";
import {
  readEnum,
  readFiniteOr,
  readList,
  readNonEmptyString,
  readOptionalFiniteNumber,
  toRecord,
} from "./lib/decode.ts";
import {
  consumeStorageJson,
  removeStorageKey,
  writeStorageJson,
} from "./state/storeUtils.ts";

const NAV_PENDING_STORAGE_KEY = "pair:nav-pending-ts";
const NAV_TRANSITION_WINDOW_MS = 4000;

function notifyOverlayNavPending(pending: boolean, immediate = false): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("pair-overlay:nav-pending", {
      detail: { pending, immediate },
    }),
  );
}

function markCrossDocNavPending(): void {
  try {
    window.sessionStorage.setItem(NAV_PENDING_STORAGE_KEY, String(Date.now()));
  } catch {
    // Ignore restricted sessionStorage
  }
  notifyOverlayNavPending(true);
}

export function consumeCrossDocNavTransition(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = window.sessionStorage.getItem(NAV_PENDING_STORAGE_KEY);
    if (!raw) return false;
    window.sessionStorage.removeItem(NAV_PENDING_STORAGE_KEY);
    const ts = Number(raw);
    return Number.isFinite(ts) && Date.now() - ts <= NAV_TRANSITION_WINDOW_MS;
  } catch {
    return false;
  }
}

function assignWithNavPending(href: string): void {
  markCrossDocNavPending();
  window.location.assign(href);
}

export function tryHostNavigate(href: string): boolean {
  if (typeof window === "undefined") return false;
  notifyOverlayNavPending(true);
  return !window.dispatchEvent(
    new CustomEvent("pair-overlay:navigate", {
      detail: { href },
      cancelable: true,
    }),
  );
}

export function navigateHostOrAssign(href: string): void {
  if (typeof window === "undefined") return;
  if (!tryHostNavigate(href)) {
    assignWithNavPending(href);
  }
}

export function reloadLatestRevision(): void {
  const { pathname, search } = window.location;
  const artMatch = /^(\/a\/[^/]+)\/rev\/\d+(?:\/.*)?$/.exec(pathname);
  if (artMatch?.[1]) {
    assignWithNavPending(artMatch[1]);
    return;
  }
  const roundMatch = /^(\/[^/]+\/[^/]+)\/r\/\d+(\/.*)?$/.exec(pathname);
  if (roundMatch?.[1]) {
    const suffix = roundMatch[2] && roundMatch[2] !== "/" ? roundMatch[2] : "";
    assignWithNavPending(`${roundMatch[1]}${suffix}`);
    return;
  }
  const params = new URLSearchParams(search);
  if (params.has("rev")) {
    params.delete("rev");
    const qs = params.toString();
    assignWithNavPending(qs ? `${pathname}?${qs}` : pathname);
    return;
  }
  markCrossDocNavPending();
  window.location.reload();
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
  if (
    el.closest(`#${OVERLAY_HOST_ID}`) ||
    el.hasAttribute("download") ||
    (el.target && el.target !== "_self")
  ) {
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

function findMatchingHostNavLink(href: string): HTMLAnchorElement | null {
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
  const notCanceled = match.dispatchEvent(
    new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      view: window,
      button: 0,
    }),
  );
  return { dispatched: true, prevented: !notCanceled };
}

const openKey = (artifactId: string): string =>
  `pair-mcp:pending-open:${artifactId}`;
const draftKey = (artifactId: string): string =>
  `pair-mcp:pending-draft:${artifactId}`;

export interface PendingOpenItem {
  kind: "note" | "thread";
  id: string;
}

export function savePendingOpen(
  artifactId: string,
  item: PendingOpenItem,
): void {
  writeStorageJson("session", openKey(artifactId), item);
}

export function clearPendingOpen(artifactId: string): void {
  removeStorageKey("session", openKey(artifactId));
}

export function consumePendingOpen(artifactId: string): PendingOpenItem | null {
  const rec = toRecord(consumeStorageJson("session", openKey(artifactId)));
  if (!rec) return null;
  const id = readNonEmptyString(rec, "id");
  if ((rec.kind === "note" || rec.kind === "thread") && id) {
    return { kind: rec.kind, id };
  }
  return null;
}

export interface PendingNewDraft {
  mode: "note" | "ask";
  anchor: Anchor;
  rect: { left: number; top: number; width: number; height: number };
  draft: { text: string; attachments: Attachment[] };
  route?: string;
}

const VALID_ANCHOR_KINDS = new Set(["text", "element", "region", "page"]);

function isValidAnchor(raw: unknown): raw is Anchor {
  const rec = toRecord(raw);
  return Boolean(
    rec && typeof rec.kind === "string" && VALID_ANCHOR_KINDS.has(rec.kind),
  );
}

function parsePendingRect(raw: unknown) {
  const rec = toRecord(raw);
  if (
    !rec ||
    typeof rec.left !== "number" ||
    typeof rec.top !== "number" ||
    typeof rec.width !== "number" ||
    typeof rec.height !== "number"
  ) {
    return null;
  }
  return { left: rec.left, top: rec.top, width: rec.width, height: rec.height };
}

function parseDraftAttachment(raw: unknown): Attachment | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = readNonEmptyString(rec, "id");
  const kind = readEnum(rec.kind, VALID_ATT_KINDS);
  const mimeType = readNonEmptyString(rec, "mimeType");
  const fileName = readNonEmptyString(rec, "fileName");
  const filePath = readNonEmptyString(rec, "filePath");
  if (!id || !kind || !mimeType || !fileName || !filePath) return null;
  return {
    id,
    kind,
    mimeType,
    fileName,
    filePath,
    width: readFiniteOr(rec.width, 0),
    height: readFiniteOr(rec.height, 0),
    bytes: readOptionalFiniteNumber(rec.bytes),
    scene: rec.scene,
  };
}

function parsePendingNewDraft(raw: unknown): PendingNewDraft | null {
  const rec = toRecord(raw);
  if (!rec || (rec.mode !== "note" && rec.mode !== "ask")) return null;
  const rect = parsePendingRect(rec.rect);
  const draftRec = toRecord(rec.draft);
  if (
    !isValidAnchor(rec.anchor) ||
    !rect ||
    !draftRec ||
    typeof draftRec.text !== "string" ||
    !Array.isArray(draftRec.attachments)
  ) {
    return null;
  }
  return {
    mode: rec.mode,
    anchor: rec.anchor,
    rect,
    draft: {
      text: draftRec.text,
      attachments: readList(draftRec.attachments, parseDraftAttachment),
    },
    route: typeof rec.route === "string" ? rec.route : undefined,
  };
}

export function savePendingDraft(
  artifactId: string,
  pending: PendingNewDraft,
): void {
  writeStorageJson("session", draftKey(artifactId), pending);
}

export function clearPendingDraft(artifactId: string): void {
  removeStorageKey("session", draftKey(artifactId));
}

export const consumePendingDraft = (
  artifactId: string,
): PendingNewDraft | null =>
  parsePendingNewDraft(consumeStorageJson("session", draftKey(artifactId)));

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

export function isSafeLinkHref(raw: string): boolean {
  try {
    if (raw.startsWith("/")) {
      return (
        new URL(raw, "http://pair.invalid").origin === "http://pair.invalid"
      );
    }
    const { protocol } = new URL(raw);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}
