/**
 * Shared route navigation, notification filtering, hash-target resolution,
 * and page/iframe image lightbox helpers (pure functions + `useRoutePath` via
 * `useSyncExternalStore`).
 */
import { useCallback, useSyncExternalStore } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type {
  Anchor,
  FeedbackState,
  Note,
  OverlayOutlineConfig,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { invalidateAnchorTextCache } from "../anchors.ts";
import {
  anchorMatchesRoute,
  buildArtifactRouteUrl,
  currentNormalizedRoute,
  navigateHostOrAssign,
  normalizeRoutePath,
  parseOverlayHashTarget,
  resolveAnchorRoute,
} from "../route.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import { readStorageJson, writeStorageJson } from "../state/storage.ts";
import type {
  LightboxImage,
  LightboxReturn,
  OverlaySurface,
} from "../store/overlayStore.ts";
import { readOptionalTrimmed, toRecord } from "./decode.ts";
import { isPlainPrimaryClick, OVERLAY_HOST_ID } from "./dom.ts";

// ── Notification route filtering & navigation ──

export function isSummaryOnlyNotification(item: NotificationItem): boolean {
  const href = item.href || "";
  if (href.includes("#proposal=")) return false;
  const target = parseOverlayHashTarget(href);
  return target?.kind !== "thread" && target?.kind !== "note";
}

export function navigateToNotification(item: NotificationItem): void {
  const target = isOriginRelativeHref(item.href)
    ? item.href
    : item.fallbackHref;
  if (isOriginRelativeHref(target)) navigateHostOrAssign(target);
}

export function isDifferentNotificationRoute(
  href: string,
  artifactId: string,
): boolean {
  const itemPath = href.split(/[?#]/, 1)[0] ?? "";
  return (
    Boolean(itemPath) &&
    normalizeRoutePath(itemPath, artifactId) !==
      currentNormalizedRoute(artifactId)
  );
}

function notificationTargetExistsOnRoute(
  item: NotificationItem,
  opts: {
    artifactId: string;
    currentRoute: string;
    notes: readonly Note[];
    threads: readonly Thread[];
  },
): boolean {
  const target = parseOverlayHashTarget(item.href);
  if (!target || target.kind === "element" || target.kind === "find") {
    return true;
  }
  const found =
    target.kind === "thread"
      ? opts.threads.find((t) => t.id === target.id)
      : opts.notes.find((n) => n.id === target.id);
  return (
    found !== undefined &&
    anchorMatchesRoute(found.anchor, opts.currentRoute, opts.artifactId)
  );
}

export function filterCurrentPageNotifications(
  notifications: readonly NotificationItem[],
  opts: {
    artifactId: string;
    currentRoute: string;
    notes: readonly Note[];
    threads: readonly Thread[];
  },
): NotificationItem[] {
  const curPath = normalizeRoutePath(opts.currentRoute, opts.artifactId);
  return notifications.filter((item) => {
    if (item.targetId !== opts.artifactId) return false;
    const itemPath = item.href.split(/[?#]/, 1)[0] ?? "";
    if (itemPath && normalizeRoutePath(itemPath, opts.artifactId) !== curPath) {
      return false;
    }
    return notificationTargetExistsOnRoute(item, opts);
  });
}

// ── Route path store (history.pushState / replaceState / popstate) ──

const routeListeners = new Set<() => void>();
let historyPatched = false;

function notifyRouteListeners(): void {
  for (const listener of routeListeners) listener();
}

function ensureHistoryPatched(): void {
  if (historyPatched || typeof window === "undefined") return;
  historyPatched = true;
  const origPush = window.history.pushState.bind(window.history);
  const origReplace = window.history.replaceState.bind(window.history);
  window.history.pushState = (data, unused, url): void => {
    origPush(data, unused, url);
    notifyRouteListeners();
  };
  window.history.replaceState = (data, unused, url): void => {
    origReplace(data, unused, url);
    notifyRouteListeners();
  };
}

function subscribeRoute(onChange: () => void): () => void {
  ensureHistoryPatched();
  const onRouteChanged = (): void => {
    invalidateAnchorTextCache();
    onChange();
    window.requestAnimationFrame(() => {
      window.dispatchEvent(new Event("resize"));
    });
  };
  routeListeners.add(onChange);
  window.addEventListener("popstate", onRouteChanged);
  window.addEventListener("hashchange", onChange);
  window.addEventListener("pair-overlay:route-changed", onRouteChanged);
  return (): void => {
    routeListeners.delete(onChange);
    window.removeEventListener("popstate", onRouteChanged);
    window.removeEventListener("hashchange", onChange);
    window.removeEventListener("pair-overlay:route-changed", onRouteChanged);
  };
}

export function useRoutePath(artifactId: string): string {
  const getSnapshot = useCallback(
    () => currentNormalizedRoute(artifactId),
    [artifactId],
  );
  return useSyncExternalStore(subscribeRoute, getSnapshot, getSnapshot);
}

// ── Hash deep-link helpers ──

export function clearOverlayHash(): void {
  if (typeof window === "undefined" || !window.location.hash) return;
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}${window.location.search}`,
  );
}

export function openOrRedirectAnchoredItem(options: {
  readonly kind: "note" | "thread";
  readonly id: string;
  readonly anchor: Anchor;
  readonly artifactId: string;
  readonly currentRoute: string;
  readonly onOpenItem: (
    kind: "note" | "thread",
    id: string,
    anchor: Anchor,
  ) => void;
}): void {
  const { kind, id, anchor, artifactId, currentRoute, onOpenItem } = options;
  const targetRoute = resolveAnchorRoute(anchor, artifactId);
  if (targetRoute && !anchorMatchesRoute(anchor, currentRoute, artifactId)) {
    const dest = buildArtifactRouteUrl(artifactId, targetRoute);
    navigateHostOrAssign(`${dest}#${kind}=${encodeURIComponent(id)}`);
    return;
  }
  clearOverlayHash();
  onOpenItem(kind, id, anchor);
}

export function findMatchedFeedbackItem(
  feedback: FeedbackState,
  target: { readonly kind: "note" | "thread"; readonly id: string },
): { readonly id: string; readonly anchor: Anchor } | undefined {
  return target.kind === "note"
    ? feedback.notes.find((n) => n.id === target.id)
    : feedback.threads.find((t) => t.id === target.id);
}

// ── Page & reply-iframe image lightbox helpers ──

const MIN_IMAGE_NATURAL_W = 180;
const MIN_IMAGE_RENDERED_W = 100;
const INTERACTIVE_ANCESTOR =
  'a, button, [role="button"], [data-no-zoom], [data-pair-ignore]';

function isSafeImageSrc(raw: string): boolean {
  const src = raw.trim();
  return (
    src.startsWith("/") ||
    src.startsWith("http://") ||
    src.startsWith("https://") ||
    src.startsWith("data:image/") ||
    src.startsWith("blob:")
  );
}

function isLargeEnoughImage(img: HTMLImageElement): boolean {
  if (!img.complete) return false;
  const rect = img.getBoundingClientRect();
  if (img.hasAttribute("data-pair-zoom")) {
    return rect.width > 0 && rect.height > 0;
  }
  return (
    Math.max(img.naturalWidth, rect.width) >= MIN_IMAGE_NATURAL_W &&
    rect.width >= MIN_IMAGE_RENDERED_W
  );
}

function resolveImageCaption(img: HTMLImageElement): string | undefined {
  const fig = img.closest("figure")?.querySelector("figcaption");
  const figText = fig?.textContent?.trim();
  if (figText) return figText;
  return img.getAttribute("title")?.trim() || undefined;
}

export function resolveZoomablePageImage(
  event: MouseEvent,
): LightboxImage | null {
  if (!isPlainPrimaryClick(event)) return null;
  const img = event.target;
  if (!(img instanceof HTMLImageElement)) return null;
  if (img.closest(`#${OVERLAY_HOST_ID}`) || img.closest(INTERACTIVE_ANCESTOR)) {
    return null;
  }
  if (!isLargeEnoughImage(img)) return null;
  const src = img.currentSrc || img.src;
  if (!isSafeImageSrc(src)) return null;
  return {
    src,
    alt: img.alt.trim() || undefined,
    caption: resolveImageCaption(img),
  };
}

export function buildLightboxReturnSurface(
  surface: OverlaySurface,
): LightboxReturn {
  if (surface.kind === "popover") {
    return { kind: "popover", popover: surface, editable: false };
  }
  if (surface.kind === "host-modal") {
    return { kind: "host-modal", modal: surface, editable: false };
  }
  if (surface.kind === "sheet") {
    return {
      kind: "sheet",
      initialTab: surface.initialTab,
      initialThreadId: surface.initialThreadId,
      pendingReplyDraft: surface.pendingReplyDraft,
      editable: false,
    };
  }
  return { kind: "idle" };
}

export function parseReplyZoomMessage(data: unknown): LightboxImage | null {
  const rec = toRecord(data);
  if (rec?.type !== "pair-reply-zoom") return null;
  const src = readOptionalTrimmed(rec.src);
  if (!src || !isSafeImageSrc(src)) return null;
  return {
    src,
    alt: readOptionalTrimmed(rec.alt),
    caption: readOptionalTrimmed(rec.caption),
  };
}

// ── Hub visit history & live outline helpers ──

const HUB_VISIT_STORAGE_KEY = "pair-overlay:hub-visit";

function readStoredHubVisit(): {
  readonly currentId: string;
  readonly lastVisitedId: string | null;
} | null {
  const rec = toRecord(readStorageJson("local", HUB_VISIT_STORAGE_KEY));
  const currentId = rec ? readOptionalTrimmed(rec.currentId) : undefined;
  if (!rec || !currentId) return null;
  return {
    currentId,
    lastVisitedId: readOptionalTrimmed(rec.lastVisitedId) ?? null,
  };
}

export function recordHubVisit(artifactId: string): void {
  if (!artifactId) return;
  const prev = readStoredHubVisit();
  if (prev?.currentId === artifactId) return;
  writeStorageJson("local", HUB_VISIT_STORAGE_KEY, {
    currentId: artifactId,
    lastVisitedId: prev?.currentId ?? null,
  });
}

export function readLastVisitedHubId(currentArtifactId: string): string | null {
  const stored = readStoredHubVisit();
  if (!stored) return null;
  if (stored.currentId !== currentArtifactId) return stored.currentId;
  return stored.lastVisitedId && stored.lastVisitedId !== currentArtifactId
    ? stored.lastVisitedId
    : null;
}

export function notifyLiveOutlineUpdate(
  outline: OverlayOutlineConfig | undefined,
): void {
  if (!outline || typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("pair-overlay:outline-updated", { detail: outline }),
  );
}

export function matchesActiveCollectionPage(pageId?: string): boolean {
  if (!pageId || typeof window === "undefined") return true;
  const match = /^\/s\/[^/]+\/p\/([^/?#]+)/.exec(window.location.pathname);
  if (!match?.[1]) return true;
  try {
    return decodeURIComponent(match[1]) === pageId;
  } catch {
    return match[1] === pageId;
  }
}
