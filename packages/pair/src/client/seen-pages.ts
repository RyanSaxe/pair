import { hasPreviewQueryParam } from "../shared/routes.ts";
import { setOverlayDockActionBadge } from "./dom.ts";
import { EXIT_ATTR, prefersReducedMotion } from "./morph.ts";
import { parseSeenPagesPayload } from "./types.ts";
import type { MutableShellBoot, SeenPages } from "./types.ts";

const AUTOMATION_UA_RE = /HeadlessChrome|Playwright/i;
const TRUSTED_EVENTS = [
  "pointerdown",
  "scroll",
  "wheel",
  "keydown",
  "touchstart",
] as const;

export type SeenPagesController = ReturnType<typeof createSeenPages>;

function fadeOutNewBadge(badge: Element): void {
  if (!(badge instanceof HTMLElement) || prefersReducedMotion()) {
    badge.remove();
    return;
  }
  if (badge.dataset.fading === "1") return;
  badge.dataset.fading = "1";
  let done = false;
  const remove = (): void => {
    if (done) return;
    done = true;
    badge.remove();
  };
  badge.addEventListener("transitionend", remove, { once: true });
  window.setTimeout(remove, 260);
}

function isPreviewOrAutomation(): boolean {
  return (
    hasPreviewQueryParam(window.location.search) ||
    navigator.webdriver ||
    AUTOMATION_UA_RE.test(navigator.userAgent)
  );
}

const SEEN_DWELL_MS = 250;

function isReaderVisible(): boolean {
  return document.visibilityState === "visible";
}

function mergeNewest(base: SeenPages, incoming: SeenPages): SeenPages {
  const merged = { ...base };
  for (const [id, rev] of Object.entries(incoming)) {
    merged[id] = Math.max(merged[id] ?? 0, rev);
  }
  return merged;
}

interface PendingSeen {
  readonly round: number;
  readonly pageId: string;
  readonly rev: number;
  visibleSince: number | null;
  timer: number | null;
  readonly disarm: () => void;
}

/** Tracks which page revisions a person, not a preview, has actually read. */
export function createSeenPages(
  boot: MutableShellBoot,
  navEl: HTMLElement | null,
) {
  let hubSeen: SeenPages = { ...boot.seenPages };
  let pending: PendingSeen | null = null;

  const storageKey = (): string => `pair:seen:${boot.sessionId}`;

  function readLocal(): SeenPages {
    try {
      const raw = window.localStorage.getItem(storageKey());
      return (raw && parseSeenPagesPayload(JSON.parse(raw))) || {};
    } catch {
      return {};
    }
  }

  function writeLocal(seen: SeenPages): void {
    if (isPreviewOrAutomation()) return;
    try {
      window.localStorage.setItem(storageKey(), JSON.stringify(seen));
    } catch {}
  }

  function sendToHub(round: number, pages: SeenPages): void {
    if (Object.keys(pages).length === 0) return;
    hubSeen = mergeNewest(hubSeen, pages);
    void fetch(
      `/api/pair/sessions/${encodeURIComponent(boot.sessionId)}/seen`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ round, pages }),
      },
    ).catch(() => {});
  }

  function syncBadges(): void {
    if (!navEl) return;
    const seen = mergeNewest(readLocal(), hubSeen);
    let unseen = 0;
    for (const badge of navEl.querySelectorAll("[data-new-badge]")) {
      if (badge.closest(`[${EXIT_ATTR}]`)) continue;
      const id = badge.getAttribute("data-new-badge") ?? "";
      const link = badge.closest("[data-page-rev]");
      const latest = Number(link?.getAttribute("data-page-rev") ?? 1);
      if ((seen[id] ?? 0) >= latest) fadeOutNewBadge(badge);
      else unseen += 1;
    }
    setOverlayDockActionBadge("pair-sidebar", unseen || null);
  }

  function commit(round: number, pageId: string, rev: number): void {
    const page = { [pageId]: rev };
    writeLocal(mergeNewest(readLocal(), page));
    if ((hubSeen[pageId] ?? 0) < rev) sendToHub(round, page);
    syncBadges();
  }

  function cancelPending(): void {
    if (!pending) return;
    if (pending.timer !== null) window.clearTimeout(pending.timer);
    pending.disarm();
    pending = null;
  }

  function flushPending(): void {
    if (!pending) return;
    const { round, pageId, rev, visibleSince } = pending;
    const dwelled =
      visibleSince !== null && Date.now() - visibleSince >= SEEN_DWELL_MS;
    cancelPending();
    if (dwelled && isReaderVisible()) commit(round, pageId, rev);
  }

  /** Commits once visible for SEEN_DWELL_MS or on the first trusted gesture. */
  function scheduleWhenVisible(
    round: number,
    pageId: string,
    rev: number,
  ): void {
    const finish = (): void => {
      cancelPending();
      commit(round, pageId, rev);
    };
    const onSignal = (evt: Event): void => {
      if (evt.isTrusted && isReaderVisible()) finish();
    };
    const armTimer = (entry: PendingSeen): void => {
      if (entry.timer !== null) window.clearTimeout(entry.timer);
      entry.visibleSince = Date.now();
      entry.timer = window.setTimeout(() => {
        if (pending === entry && isReaderVisible()) finish();
      }, SEEN_DWELL_MS);
    };
    const onVisibility = (): void => {
      if (!pending) return;
      if (isReaderVisible()) armTimer(pending);
      else if (pending.timer !== null) {
        window.clearTimeout(pending.timer);
        pending.timer = null;
        pending.visibleSince = null;
      }
    };
    const options = { capture: true, passive: true };
    for (const name of TRUSTED_EVENTS) {
      window.addEventListener(name, onSignal, options);
    }
    document.addEventListener("visibilitychange", onVisibility);
    const entry: PendingSeen = {
      round,
      pageId,
      rev,
      visibleSince: null,
      timer: null,
      disarm: () => {
        for (const name of TRUSTED_EVENTS) {
          window.removeEventListener(name, onSignal, options);
        }
        document.removeEventListener("visibilitychange", onVisibility);
      },
    };
    pending = entry;
    if (isReaderVisible()) armTimer(entry);
  }

  return {
    syncBadges,
    cancelPending,
    flushPending,
    applyFromHub(_round: number, pages: SeenPages): void {
      hubSeen = mergeNewest(hubSeen, pages);
      writeLocal(mergeNewest(readLocal(), hubSeen));
    },
    resetForSession(pages: SeenPages): void {
      cancelPending();
      hubSeen = { ...pages };
      syncBadges();
    },
    markSeen(
      pageId: string,
      round: number,
      options: { readonly rev?: number; readonly trustedGesture?: boolean },
    ): void {
      flushPending();
      if (isPreviewOrAutomation()) return;
      const { rev = 1, trustedGesture } = options;
      if ((readLocal()[pageId] ?? 0) >= rev && (hubSeen[pageId] ?? 0) >= rev) {
        syncBadges();
        return;
      }
      if (trustedGesture && isReaderVisible()) commit(round, pageId, rev);
      else scheduleWhenVisible(round, pageId, rev);
    },
    /** Sends anything read while the hub was unreachable. */
    syncLocalToHub(): void {
      if (isPreviewOrAutomation() || !isReaderVisible()) return;
      const missing = Object.entries(readLocal()).filter(
        ([id, rev]) => (hubSeen[id] ?? 0) < rev,
      );
      sendToHub(boot.latestRound, Object.fromEntries(missing));
    },
  };
}
