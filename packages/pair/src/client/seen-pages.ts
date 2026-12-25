import { hasPreviewQueryParam } from "../shared/routes.ts";
import { setOverlayDockActionBadge } from "./overlay-bridge.ts";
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

function isPreviewOrAutomation(): boolean {
  return (
    hasPreviewQueryParam(window.location.search) ||
    navigator.webdriver ||
    AUTOMATION_UA_RE.test(navigator.userAgent)
  );
}

function isReaderPresent(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

function mergeNewest(base: SeenPages, incoming: SeenPages): SeenPages {
  const merged = { ...base };
  for (const [id, rev] of Object.entries(incoming)) {
    merged[id] = Math.max(merged[id] ?? 0, rev);
  }
  return merged;
}

/** Tracks which page revisions a person, not a preview, has actually read. */
export function createSeenPages(
  boot: MutableShellBoot,
  navEl: HTMLElement | null,
) {
  const onHub = new Map<number, SeenPages>([
    [boot.latestRound, boot.seenPages],
  ]);
  let disarm: (() => void) | null = null;

  const storageKey = (round: number): string =>
    `pair:seen:${boot.sessionId}:r${round}`;

  function readLocal(round: number): SeenPages {
    try {
      const raw = window.localStorage.getItem(storageKey(round));
      return (raw && parseSeenPagesPayload(JSON.parse(raw))) || {};
    } catch {
      return {};
    }
  }

  function writeLocal(round: number, seen: SeenPages): void {
    if (isPreviewOrAutomation()) return;
    try {
      window.localStorage.setItem(storageKey(round), JSON.stringify(seen));
    } catch {}
  }

  const readHub = (round: number): SeenPages => onHub.get(round) ?? {};

  function sendToHub(round: number, pages: SeenPages): void {
    if (Object.keys(pages).length === 0) return;
    onHub.set(round, mergeNewest(readHub(round), pages));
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
    const round = boot.latestRound;
    const seen = mergeNewest(readLocal(round), readHub(round));
    let unseen = 0;
    for (const badge of navEl.querySelectorAll("[data-new-badge]")) {
      const id = badge.getAttribute("data-new-badge") ?? "";
      const link = badge.closest("[data-page-rev]");
      const latest = Number(link?.getAttribute("data-page-rev") ?? 1);
      if ((seen[id] ?? 0) >= latest) badge.remove();
      else unseen += 1;
    }
    setOverlayDockActionBadge("pair-sidebar", unseen || null);
  }

  function commit(round: number, pageId: string, rev: number): void {
    const page = { [pageId]: rev };
    writeLocal(round, mergeNewest(readLocal(round), page));
    if ((readHub(round)[pageId] ?? 0) < rev) sendToHub(round, page);
    syncBadges();
  }

  function cancelPending(): void {
    disarm?.();
    disarm = null;
  }

  /** Waits for a real gesture, so a page opened in the background stays new. */
  function commitOnGesture(round: number, pageId: string, rev: number): void {
    const onSignal = (evt: Event): void => {
      if (!evt.isTrusted || !isReaderPresent()) return;
      cancelPending();
      commit(round, pageId, rev);
    };
    const options = { capture: true, passive: true };
    for (const name of TRUSTED_EVENTS) {
      window.addEventListener(name, onSignal, options);
    }
    disarm = () => {
      for (const name of TRUSTED_EVENTS) {
        window.removeEventListener(name, onSignal, options);
      }
    };
  }

  return {
    syncBadges,
    cancelPending,
    applyFromHub(round: number, pages: SeenPages): void {
      onHub.set(round, mergeNewest(readHub(round), pages));
      writeLocal(round, mergeNewest(readLocal(round), readHub(round)));
    },
    markSeen(
      pageId: string,
      round: number,
      options: { readonly rev?: number; readonly trustedGesture?: boolean },
    ): void {
      cancelPending();
      if (isPreviewOrAutomation()) return;
      const { rev = 1, trustedGesture } = options;
      const isSynced = [readLocal(round), readHub(round)].every(
        (seen) => (seen[pageId] ?? 0) >= rev,
      );
      if (isSynced) return;
      if (trustedGesture && isReaderPresent()) commit(round, pageId, rev);
      else commitOnGesture(round, pageId, rev);
    },
    /** Sends anything read while the hub was unreachable. */
    syncLocalToHub(): void {
      if (isPreviewOrAutomation() || !isReaderPresent()) return;
      const round = boot.latestRound;
      const hub = readHub(round);
      const missing = Object.entries(readLocal(round)).filter(
        ([id, rev]) => (hub[id] ?? 0) < rev,
      );
      sendToHub(round, Object.fromEntries(missing));
    },
  };
}
