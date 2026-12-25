import {
  hasPreviewQueryParam,
  parseSameSessionRoute,
} from "../shared/routes.ts";
import {
  dispatchOverlayEvent,
  isMobileViewport,
  sendOverlayStatus,
  setOverlayDockActionBadge,
  setOverlayDockHidden,
} from "./dom.ts";
import { morphHtml, toggleHeight, trackMotion } from "./morph.ts";
import { parseSeenPagesPayload } from "./types.ts";
import type {
  MutableShellBoot,
  NavigateFn,
  RoundProgressSummary,
  SeenPages,
} from "./types.ts";

const SIDEBAR_STORAGE_KEY = "pair:sidebar";

export type RailController = ReturnType<typeof createRailController>;

export interface RailControllerDeps {
  readonly boot: MutableShellBoot;
  readonly app: HTMLElement | null;
  readonly navEl: HTMLElement | null;
  readonly popMap: Readonly<Record<string, HTMLElement | null>>;
  readonly hasOpenProposalMenu: () => boolean;
  readonly closeProposalMenus: () => void;
  readonly navigate: NavigateFn;
}

interface RoundState {
  readonly round: number;
  readonly latestRound: number;
}

function isStoredClosed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === "closed";
  } catch {
    return false;
  }
}

function storeClosed(closed: boolean): void {
  try {
    if (closed) window.localStorage.setItem(SIDEBAR_STORAGE_KEY, "closed");
    else window.localStorage.removeItem(SIDEBAR_STORAGE_KEY);
  } catch {}
}

export function createRailController(deps: RailControllerDeps) {
  const { boot, app, navEl, popMap } = deps;
  const root = document.documentElement;
  let openPop: string | null = null;
  let swallowTimer: number | null = null;
  let roundProgress: RoundProgressSummary | null = boot.roundProgress;
  let roundProgressPushed = false;
  let wasMobile = isMobileViewport();
  let resizeTimer: number | undefined;
  let roundState: RoundState = boot;

  function isCollapsed(): boolean {
    return isMobileViewport()
      ? root.dataset.sidebar !== "open"
      : root.dataset.sidebar === "closed";
  }

  /** Overlay pins step aside while any shell layer covers the page. */
  function syncHostDrawerPins(): void {
    const open =
      (isMobileViewport() && !isCollapsed()) ||
      openPop !== null ||
      deps.hasOpenProposalMenu();
    root.dataset.pairHostDrawerOpen = String(open);
    dispatchOverlayEvent("pair:host-drawer", { open });
  }

  function isProgressVisibleOnPage(): boolean {
    const route = parseSameSessionRoute(
      window.location.pathname,
      boot.sessionId,
    );
    return (
      route?.view === "work" ||
      document.querySelector(".pair-doc .pair-loading-card") !== null
    );
  }

  function syncCollapsedProgress(): void {
    const key = "pair-round-progress";
    if (isCollapsed() && roundProgress?.active && !isProgressVisibleOnPage()) {
      const { title, done, total } = roundProgress;
      sendOverlayStatus({
        key,
        kind: "activity",
        tone: "neutral",
        text: `Building ${title}, ${done} of ${total}`,
      });
      roundProgressPushed = true;
    } else if (roundProgressPushed) {
      sendOverlayStatus({ key, text: "", clear: true });
      roundProgressPushed = false;
    }
  }

  /** Publishes the sidebar's open state to the page, dock, and status bar. */
  function syncChrome(): void {
    const open = isMobileViewport() && !isCollapsed();
    app?.classList.toggle("collapsed", isCollapsed());
    root.toggleAttribute("data-pair-sidebar-open", open);
    syncHostDrawerPins();
    dispatchOverlayEvent("pair-overlay:sidebar-toggled", { open });
    setOverlayDockHidden(open);
    syncCollapsedProgress();
  }

  function showPop(key: string | null): void {
    if (openPop === key) return;
    openPop = key;
    for (const [name, el] of Object.entries(popMap)) {
      if (el) el.hidden = name !== key;
    }
    syncHostDrawerPins();
  }

  function closeAllPops(): void {
    showPop(null);
    deps.closeProposalMenus();
  }

  function setCollapsed(collapsed: boolean, persist: boolean): void {
    if (!app) return;
    const isMobile = isMobileViewport();
    if (!isMobile && persist) storeClosed(collapsed);
    const staysClosed = collapsed && (!isMobile || isStoredClosed());
    if (staysClosed) root.dataset.sidebar = "closed";
    else if (isMobile && !collapsed) root.dataset.sidebar = "open";
    else delete root.dataset.sidebar;
    closeAllPops();
    syncChrome();
  }

  function navigateToLatestRound(): void {
    closeAllPops();
    const base = `/s/${encodeURIComponent(boot.sessionId)}`;
    const { page } =
      parseSameSessionRoute(window.location.pathname, boot.sessionId) ?? {};
    const samePage = page ? `${base}/p/${encodeURIComponent(page)}` : "";
    const hasSamePage = Array.from(
      navEl?.querySelectorAll(".pair-nav-ver-link") ?? [],
    ).some((link) => link.getAttribute("href") === samePage);
    void (page && hasSamePage
      ? deps.navigate(samePage, { view: "page", page })
      : deps.navigate(`${base}/agreed`, { view: "agreed" }));
  }

  function syncPastRoundStatus(): void {
    const { round, latestRound } = roundState;
    const key = "pair-past-round";
    if (round === latestRound) {
      sendOverlayStatus({ key, text: "" });
      return;
    }
    sendOverlayStatus({
      key,
      kind: "state",
      tone: "warn",
      bypassSuppress: true,
      text: `Round ${round} · Read only`,
      actionLabel: `Round ${latestRound} →`,
      onAction: navigateToLatestRound,
    });
  }

  function disarmClickSwallow(): boolean {
    const wasArmed = swallowTimer !== null;
    if (swallowTimer !== null) window.clearTimeout(swallowTimer);
    swallowTimer = null;
    return wasArmed;
  }

  return {
    init(): void {
      const isPreviewEmbed =
        window.self !== window.top &&
        hasPreviewQueryParam(window.location.search);
      setCollapsed(
        isPreviewEmbed || isMobileViewport() || isStoredClosed(),
        false,
      );
    },
    isCollapsed,
    setCollapsed,
    syncChrome,
    syncHostDrawerPins,
    syncCollapsedProgress,
    closeAllPops,
    closePop: () => showPop(null),
    hasOpenPop: () => openPop !== null,
    togglePop(key: string): void {
      deps.closeProposalMenus();
      showPop(openPop === key ? null : key);
    },
    isInsideOpenPopOrTrigger: (target: EventTarget | null): boolean =>
      target instanceof Element &&
      target.closest(".pair-pop, [data-open], [data-proposal-menu-toggle]") !==
        null,
    /** The click that follows a dismissing pointerdown must not land. */
    armClickSwallow(): void {
      disarmClickSwallow();
      swallowTimer = window.setTimeout(disarmClickSwallow, 400);
    },
    disarmClickSwallow,
    setRoundProgress(next: RoundProgressSummary | null): void {
      roundProgress = next;
      syncCollapsedProgress();
    },
    setRound(next: RoundState): void {
      roundState = next;
      syncPastRoundStatus();
    },
    syncPastRoundStatus,
    patchNav(html: string): void {
      if (!navEl) return;
      const motion = trackMotion(navEl, ".pair-nav-group");
      morphHtml(navEl, html, {
        ...motion.hooks,
        // A version list the reader opened stays open when they leave the page.
        keepAttribute: (name, next) =>
          (name === "hidden" && next !== null) ||
          (name === "aria-expanded" && next === "false"),
      });
      motion.play();
    },
    patchRoundPop(html: string): void {
      const pop = popMap.round;
      if (!pop) return;
      const motion = trackMotion(pop, "[data-round]");
      morphHtml(pop, html, motion.hooks);
      motion.play();
    },
    toggleVersions(button: HTMLButtonElement): void {
      const list = document.getElementById(
        button.getAttribute("aria-controls") ?? "",
      );
      if (!list) return;
      const open = button.getAttribute("aria-expanded") !== "true";
      button.setAttribute("aria-expanded", String(open));
      toggleHeight(list, open);
    },
    exportRound(): void {
      document.getElementById("pairExportRound")?.click();
    },
    handleResize(): void {
      deps.closeProposalMenus();
      const isMobile = isMobileViewport();
      if (isMobile !== wasMobile) {
        wasMobile = isMobile;
        // Crossing the drawer breakpoint must not slide the sidebar.
        root.setAttribute("data-resizing", "1");
        window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(
          () => root.removeAttribute("data-resizing"),
          60,
        );
      }
      if (!isMobile && root.dataset.sidebar === "open") {
        setCollapsed(isStoredClosed(), false);
      } else {
        syncChrome();
      }
    },
  };
}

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
