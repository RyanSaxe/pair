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
import {
  morphHtml,
  prefersReducedMotion,
  toggleHeight,
  trackMotion,
} from "./morph.ts";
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

const POP_CLOSE_MS = 160;
const popCloseTimers = new WeakMap<HTMLElement, number>();
const SCROLL_LOCK_LISTENER_OPTS = { capture: true, passive: false } as const;

function isScrollableRailTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const scroller = target.closest<HTMLElement>(".pair-nav, .pair-pop");
  return scroller !== null && scroller.scrollHeight > scroller.clientHeight + 1;
}

function preventBackgroundScroll(evt: Event): void {
  if (!isScrollableRailTarget(evt.target) && evt.cancelable) {
    evt.preventDefault();
  }
}

function finishClosePop(el: HTMLElement): void {
  popCloseTimers.delete(el);
  if (el.dataset.closing === "true") el.hidden = true;
  delete el.dataset.closing;
}

function setPopVisible(el: HTMLElement, visible: boolean): void {
  const prev = popCloseTimers.get(el);
  if (prev !== undefined) {
    window.clearTimeout(prev);
    popCloseTimers.delete(el);
  }
  if (visible) {
    delete el.dataset.closing;
    el.hidden = false;
    return;
  }
  if (el.hidden || prefersReducedMotion()) {
    el.hidden = true;
    delete el.dataset.closing;
    return;
  }
  el.dataset.closing = "true";
  popCloseTimers.set(
    el,
    window.setTimeout(() => finishClosePop(el), POP_CLOSE_MS),
  );
}

function activeNavTarget(navEl: HTMLElement): HTMLElement | null {
  const current = navEl.querySelector<HTMLElement>('[aria-current="page"]');
  if (!current) return null;
  return current.closest<HTMLElement>(".pair-nav-row") ?? current;
}

function measureNavIndicator(navEl: HTMLElement): {
  readonly indicator: HTMLElement;
  readonly transform: string;
  readonly height: string;
} | null {
  const indicator = navEl.querySelector<HTMLElement>(".pair-nav-indicator");
  const target = activeNavTarget(navEl);
  if (!indicator || !target) return null;
  const navRect = navEl.getBoundingClientRect();
  const rowRect = target.getBoundingClientRect();
  if (rowRect.height <= 0 || navRect.height <= 0) return null;
  const top =
    Math.round((rowRect.top - navRect.top + navEl.scrollTop) * 100) / 100;
  const height = Math.round(rowRect.height * 100) / 100;
  return {
    indicator,
    transform: `translateY(${top}px)`,
    height: `${height}px`,
  };
}

function positionNavIndicator(
  navEl: HTMLElement | null,
  animate: boolean,
): void {
  if (!navEl) return;
  const measured = measureNavIndicator(navEl);
  if (!measured) return;
  const { indicator, transform, height } = measured;
  const ready = navEl.getAttribute("data-indicator-ready") === "1";
  if (
    ready &&
    indicator.style.transform === transform &&
    indicator.style.height === height
  ) {
    return;
  }
  const snap = !animate || !ready || prefersReducedMotion();
  navEl.toggleAttribute("data-indicator-snap", snap);
  indicator.style.transform = transform;
  indicator.style.height = height;
  navEl.setAttribute("data-indicator-ready", "1");
  if (snap) {
    indicator.getBoundingClientRect();
    navEl.removeAttribute("data-indicator-snap");
  }
}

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

function syncSessionOfflineDot(live: boolean | undefined): void {
  if (live === undefined) return;
  const btn = document.querySelector(".pair-ses-btn");
  const dot = btn?.querySelector(".pair-dot");
  if (live) {
    dot?.remove();
    return;
  }
  if (btn && !dot) {
    const span = document.createElement("span");
    span.className = "pair-dot";
    span.title = "Offline";
    btn.prepend(span);
  }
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
  let scrollLocked = false;

  function syncScrollLock(locked: boolean): void {
    if (locked === scrollLocked) return;
    scrollLocked = locked;
    if (locked) {
      window.addEventListener(
        "touchmove",
        preventBackgroundScroll,
        SCROLL_LOCK_LISTENER_OPTS,
      );
      window.addEventListener(
        "wheel",
        preventBackgroundScroll,
        SCROLL_LOCK_LISTENER_OPTS,
      );
    } else {
      window.removeEventListener(
        "touchmove",
        preventBackgroundScroll,
        SCROLL_LOCK_LISTENER_OPTS,
      );
      window.removeEventListener(
        "wheel",
        preventBackgroundScroll,
        SCROLL_LOCK_LISTENER_OPTS,
      );
    }
  }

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
    syncScrollLock(open);
    syncHostDrawerPins();
    dispatchOverlayEvent("pair-overlay:sidebar-toggled", { open });
    setOverlayDockHidden(open);
    syncCollapsedProgress();
  }

  function showPop(key: string | null): void {
    if (openPop === key) return;
    openPop = key;
    for (const [name, el] of Object.entries(popMap)) {
      if (el) setPopVisible(el, name === key);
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
    if (!collapsed) positionNavIndicator(navEl, false);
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
      positionNavIndicator(navEl, false);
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
      positionNavIndicator(navEl, true);
    },
    patchRoundPop(html: string): void {
      const pop = popMap.round;
      if (!pop) return;
      const motion = trackMotion(pop, "[data-round]");
      morphHtml(pop, html, motion.hooks);
      motion.play();
      positionNavIndicator(navEl, true);
    },
    patchSessionHeader(update: {
      readonly title?: string;
      readonly live?: boolean;
      readonly sessionPopHtml?: string;
    }): void {
      if (update.title !== undefined) {
        const nameEl = document.querySelector(".pair-ses-name");
        if (nameEl) nameEl.textContent = update.title;
      }
      syncSessionOfflineDot(update.live);
      if (update.sessionPopHtml !== undefined && popMap.session) {
        popMap.session.innerHTML = update.sessionPopHtml;
      }
    },
    toggleVersions(button: HTMLButtonElement): void {
      const list = document.getElementById(
        button.getAttribute("aria-controls") ?? "",
      );
      if (!list) return;
      const open = button.getAttribute("aria-expanded") !== "true";
      button.setAttribute("aria-expanded", String(open));
      toggleHeight(list, open, () => positionNavIndicator(navEl, true));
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
      positionNavIndicator(navEl, false);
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
