/**
 * Route navigation, hash-target resolution, page and iframe image lightbox
 * helpers, and hub visit history.
 */
import { useCallback, useSyncExternalStore } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type {
  Anchor,
  FeedbackState,
  OverlayOutlineConfig,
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
import {
  createListenerSet,
  readStorageJson,
  removeStorageKey,
  writeStorageJson,
} from "../state/storeUtils.ts";
import type {
  LightboxImage,
  LightboxReturn,
  OverlaySurface,
} from "../store/overlayStore.ts";
import { readOptionalTrimmed, toRecord } from "./decode.ts";
import { isPlainPrimaryClick, OVERLAY_HOST_ID } from "./dom.ts";

// ── Notification route filtering & navigation ──

/** True when a notification has no thread, note, or page section to open. */
export function isSummaryOnlyNotification(item: NotificationItem): boolean {
  const target = parseOverlayHashTarget(item.href || "");
  // `#name=value` is the host page's own deep link, so the page handles it.
  if (target?.kind === "element") return !target.id.includes("=");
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

// ── Route path store (history.pushState / replaceState / popstate) ──

const routeListeners = createListenerSet();
let historyPatched = false;

function ensureHistoryPatched(): void {
  if (historyPatched || typeof window === "undefined") return;
  historyPatched = true;
  const origPush = window.history.pushState.bind(window.history);
  const origReplace = window.history.replaceState.bind(window.history);
  window.history.pushState = (data, unused, url): void => {
    origPush(data, unused, url);
    routeListeners.emit();
  };
  window.history.replaceState = (data, unused, url): void => {
    origReplace(data, unused, url);
    routeListeners.emit();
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
  const unsubscribe = routeListeners.subscribe(onChange);
  window.addEventListener("popstate", onRouteChanged);
  window.addEventListener("hashchange", onChange);
  window.addEventListener("pair-overlay:route-changed", onRouteChanged);
  return (): void => {
    unsubscribe();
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

const ANCHORED_REDIRECT_STORAGE_KEY = "pair-overlay:anchored-redirect";
const ANCHORED_REDIRECT_TTL_MS = 15_000;
let lastAnchoredRedirectKey: string | null = null;

interface AnchoredRedirectTarget {
  readonly artifactId: string;
  readonly kind: "note" | "thread";
  readonly id: string;
  readonly targetRoute: string;
}

function formatAnchoredRedirectKey(target: AnchoredRedirectTarget): string {
  const { artifactId, kind, id, targetRoute } = target;
  return `${artifactId}|${kind}|${id}|${normalizeRoutePath(targetRoute, artifactId)}`;
}

function readRecentAnchoredRedirectKey(): string | null {
  if (lastAnchoredRedirectKey) return lastAnchoredRedirectKey;
  const stored = toRecord(
    readStorageJson("session", ANCHORED_REDIRECT_STORAGE_KEY),
  );
  const key = stored ? readOptionalTrimmed(stored.key) : undefined;
  const at = typeof stored?.at === "number" ? stored.at : 0;
  if (!key || Date.now() - at > ANCHORED_REDIRECT_TTL_MS) return null;
  return key;
}

function writeAnchoredRedirectKey(key: string | null): void {
  lastAnchoredRedirectKey = key;
  if (key === null) removeStorageKey("session", ANCHORED_REDIRECT_STORAGE_KEY);
  else {
    writeStorageJson("session", ANCHORED_REDIRECT_STORAGE_KEY, {
      key,
      at: Date.now(),
    });
  }
}

export function recordAnchoredRedirectAttempt(
  target: AnchoredRedirectTarget,
): void {
  writeAnchoredRedirectKey(formatAnchoredRedirectKey(target));
}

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
  const redirectKey = targetRoute
    ? formatAnchoredRedirectKey({ artifactId, kind, id, targetRoute })
    : null;
  if (
    targetRoute &&
    redirectKey &&
    !anchorMatchesRoute(anchor, currentRoute, artifactId) &&
    readRecentAnchoredRedirectKey() !== redirectKey
  ) {
    writeAnchoredRedirectKey(redirectKey);
    const dest = buildArtifactRouteUrl(artifactId, targetRoute);
    navigateHostOrAssign(`${dest}#${kind}=${encodeURIComponent(id)}`);
    return;
  }
  writeAnchoredRedirectKey(null);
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

const isSafeImageSrc = (src: string): boolean =>
  /^(?:\/|https?:\/\/|data:image\/|blob:)/.test(src.trim());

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
  const editable = false;
  if (surface.kind === "popover") {
    return { kind: "popover", popover: surface, editable };
  }
  if (surface.kind === "host-modal") {
    return { kind: "host-modal", modal: surface, editable };
  }
  if (surface.kind !== "sheet") return { kind: "idle" };
  const { initialTab, initialThreadId, pendingReplyDraft } = surface;
  return {
    kind: "sheet",
    initialTab,
    initialThreadId,
    pendingReplyDraft,
    editable,
  };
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
  if (
    typeof document !== "undefined" &&
    "prerendering" in document &&
    document.prerendering === true
  ) {
    return;
  }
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

/** Whether an event for `pageId` belongs on the collection page being viewed. */
export function matchesActiveCollectionPage(pageId?: string): boolean {
  if (!pageId || typeof window === "undefined") return true;
  const match = /^\/s\/[^/]+\/p\/([^/]+)/.exec(window.location.pathname);
  if (!match?.[1]) return true;
  try {
    return decodeURIComponent(match[1]) === pageId;
  } catch {
    return match[1] === pageId;
  }
}

let lastPrewarmedUrl: string | null = null;

function isPrewarmableUrl(parsed: URL): boolean {
  const isHubPath =
    parsed.pathname.startsWith("/s/") || parsed.pathname.startsWith("/a/");
  return (
    parsed.origin === window.location.origin &&
    isHubPath &&
    !parsed.search.includes("__pair_preview=1") &&
    !parsed.search.includes("pair_preview=1") &&
    parsed.pathname !== window.location.pathname
  );
}

function resolvePrewarmPath(rawHref: string): string | null {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return null;
  }
  const trimmed = rawHref.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  try {
    const parsed = new URL(trimmed, window.location.origin);
    return isPrewarmableUrl(parsed)
      ? `${parsed.pathname}${parsed.search}`
      : null;
  } catch {
    return null;
  }
}

/** Pre-warms a same-origin read-only hub document before navigation lands. */
export function prewarmHubHref(rawHref: string): void {
  const target = resolvePrewarmPath(rawHref);
  if (!target || target === lastPrewarmedUrl) return;
  lastPrewarmedUrl = target;
  const supportsSpec =
    typeof HTMLScriptElement !== "undefined" &&
    typeof HTMLScriptElement.supports === "function" &&
    HTMLScriptElement.supports("speculationrules");
  if (supportsSpec) {
    document.getElementById("__pair_speculation__")?.remove();
    const script = document.createElement("script");
    script.id = "__pair_speculation__";
    script.type = "speculationrules";
    script.textContent = JSON.stringify({
      prerender: [{ source: "list", urls: [target] }],
    });
    document.head.append(script);
    return;
  }
  const existing = document.getElementById("__pair_prefetch__");
  const link =
    existing instanceof HTMLLinkElement
      ? existing
      : document.createElement("link");
  if (link !== existing) {
    Object.assign(link, {
      id: "__pair_prefetch__",
      rel: "prefetch",
      as: "document",
    });
    document.head.append(link);
  }
  if (link.getAttribute("href") !== target) link.setAttribute("href", target);
}
