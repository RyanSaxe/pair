import {
  preservePreviewSearch,
  type ParsedSessionRoute,
} from "../shared/routes.ts";
import { getInnerScrollPane } from "./dom.ts";
import { isRecord } from "./types.ts";

export function buildViewUrl(options: {
  readonly sessionId: string;
  readonly route: ParsedSessionRoute;
  readonly search: string;
  readonly sessionSwitch?: boolean;
}): string {
  const { sessionId, route, search, sessionSwitch } = options;
  const current = new URLSearchParams(
    preservePreviewSearch(search, window.location.search),
  );
  const params = new URLSearchParams({ view: route.view });
  for (const key of ["rev", "pair_preview", "__pair_preview"]) {
    const value = current.get(key);
    if (value) params.set(key, value);
  }
  if (route.page) params.set("page", route.page);
  if (route.round !== undefined) params.set("round", String(route.round));
  if (sessionSwitch) params.set("sessionSwitch", "1");
  return `/api/pair/sessions/${encodeURIComponent(sessionId)}/view?${params.toString()}`;
}

export interface HistoryUpdateOptions {
  readonly href: string;
  readonly history: "push" | "replace" | "keep";
  readonly inPlace?: boolean;
  readonly popstate?: boolean;
}

function readHistoryEntry(): number {
  const state: unknown = window.history.state;
  return isRecord(state) && typeof state.pairEntry === "number"
    ? state.pairEntry
    : 0;
}

export function currentHref(): string {
  const { pathname, search, hash } = window.location;
  return `${pathname}${search}${hash}`;
}

/** Owns the address bar and the scroll position kept for each history entry. */
export function createViewHistory() {
  const scrollPositions = new Map<number, number>();
  let displayedEntry = readHistoryEntry();
  window.history.scrollRestoration = "manual";

  return {
    /** Moves the address to the view now shown, and returns its hash. */
    update(route: string, options: HistoryUpdateOptions): string {
      const dest = new URL(options.href, window.location.origin);
      const search = preservePreviewSearch(dest.search, window.location.search);
      const target = `${route}${search}${dest.hash}`;
      if (target === currentHref() || options.history === "keep") {
        return dest.hash;
      }
      const isPush = options.history === "push";
      if (isPush) displayedEntry = readHistoryEntry() + 1;
      const state = { route, pairEntry: displayedEntry };
      if (isPush) window.history.pushState(state, "", target);
      else window.history.replaceState(state, "", target);
      return dest.hash;
    },
    /** Remembers where the reader was, and returns how to settle the new view. */
    trackScroll(options: HistoryUpdateOptions): () => void {
      const previous = getInnerScrollPane()?.scrollTop ?? window.scrollY;
      scrollPositions.set(displayedEntry, previous);
      if (options.popstate) displayedEntry = readHistoryEntry();
      return (): void => {
        if (options.href.includes("#") && !options.inPlace) return;
        let top = 0;
        if (options.inPlace) top = previous;
        else if (options.popstate) {
          top = scrollPositions.get(displayedEntry) ?? 0;
        }
        const pane = getInnerScrollPane();
        if (pane) pane.scrollTop = top;
        else window.scrollTo(0, top);
      };
    },
  };
}

const PREFETCH_TTL_MS = 4_000;

interface CachedPrefetch<T> {
  readonly expiresAt: number;
  readonly promise: Promise<T>;
}

/** Short-lived in-memory cache for hover/touchstart view prefetches. */
export function createViewPrefetchCache<T>() {
  const entries = new Map<string, CachedPrefetch<T>>();
  const prune = (now: number): void => {
    for (const [key, item] of entries) {
      if (item.expiresAt <= now) entries.delete(key);
    }
  };
  return {
    get(key: string): Promise<T> | null {
      const now = Date.now();
      prune(now);
      return entries.get(key)?.promise ?? null;
    },
    set(key: string, promise: Promise<T>): Promise<T> {
      const now = Date.now();
      prune(now);
      entries.set(key, { expiresAt: now + PREFETCH_TTL_MS, promise });
      return promise;
    },
    clear(): void {
      entries.clear();
    },
  };
}

function appendFirstFrameFragment(el: Element): void {
  const raw = el.getAttribute("src");
  if (
    raw &&
    !raw.includes("#") &&
    !raw.startsWith("data:") &&
    !raw.startsWith("blob:")
  ) {
    el.setAttribute("src", `${raw}#t=0.001`);
  }
}

/** Ensures videos without a poster paint frame 0 on iOS Safari and WebKit. */
export function primeVideos(root: ParentNode | null): void {
  if (!root) return;
  for (const video of root.querySelectorAll("video")) {
    if (video.dataset.pairPrimed) continue;
    video.dataset.pairPrimed = "1";
    video.playsInline = true;
    if (!video.getAttribute("preload") || video.preload === "none") {
      video.preload = "metadata";
    }
    if (video.poster) continue;
    appendFirstFrameFragment(video);
    for (const srcEl of video.querySelectorAll("source[src]")) {
      appendFirstFrameFragment(srcEl);
    }
    video.addEventListener(
      "loadedmetadata",
      () => {
        if (video.paused && video.currentTime === 0 && video.duration > 0.01) {
          try {
            video.currentTime = 0.001;
          } catch {
            // Some streams disallow seeking before playback.
          }
        }
      },
      { once: true },
    );
  }
}
