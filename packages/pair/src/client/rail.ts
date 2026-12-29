import {
  hasPreviewQueryParam,
  parseSameSessionRoute,
} from "../shared/routes.ts";
import type { ParsedSessionRoute } from "../shared/routes.ts";
import {
  createHostLayerSlot,
  dispatchOverlayEvent,
  isEventInsideOverlayHost,
  isMobileViewport,
  sendOverlayStatus,
  setOverlayDockActionActive,
  setOverlayDockHidden,
  setPopVisible,
} from "./dom.ts";
import {
  morphHtml,
  prefersReducedMotion,
  toggleHeight,
  trackMotion,
} from "./morph.ts";
import type {
  MutableShellBoot,
  NavigateFn,
  RoundProgressSummary,
} from "./types.ts";

const SIDEBAR_STORAGE_KEY = "pair:sidebar";
const SCROLL_LOCK_OPTS = { capture: true, passive: false } as const;
const TOUCH_TRACK_OPTS = { capture: true, passive: true } as const;
const SCROLL_LOCK_EVENTS = ["touchmove", "wheel"] as const;
const TOUCH_TAP_SLOP_PX = 16;

export type RailController = ReturnType<typeof createRailController>;

interface RailControllerDeps {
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

interface RoundNavTarget {
  readonly href: string;
  readonly route: ParsedSessionRoute;
  readonly label: string;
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

interface SidebarTouchOrigin {
  readonly x: number;
  readonly y: number;
  readonly inDrawer: boolean;
}

function isDrawerTapWithinSlop(
  evt: Event,
  origin: SidebarTouchOrigin | null,
): boolean {
  if (
    !origin?.inDrawer ||
    evt.type !== "touchmove" ||
    typeof TouchEvent === "undefined" ||
    !(evt instanceof TouchEvent)
  ) {
    return false;
  }
  const first = evt.touches[0];
  return (
    first !== undefined &&
    Math.hypot(first.clientX - origin.x, first.clientY - origin.y) <
      TOUCH_TAP_SLOP_PX
  );
}

function createSidebarScrollGuard() {
  let origin: SidebarTouchOrigin | null = null;

  const onTouchStart = (evt: TouchEvent): void => {
    const first = evt.touches[0];
    if (evt.touches.length !== 1 || !first) {
      origin = null;
      return;
    }
    const inDrawer =
      evt.target instanceof Element &&
      evt.target.closest(".pair-rail, .pair-pop, .pair-scrim") !== null;
    origin = { x: first.clientX, y: first.clientY, inDrawer };
  };

  const clearTouch = (): void => {
    origin = null;
  };

  const preventBackgroundScroll = (evt: Event): void => {
    if (isEventInsideOverlayHost(evt) || isDrawerTapWithinSlop(evt, origin)) {
      return;
    }
    const scroller =
      evt.target instanceof Element
        ? evt.target.closest<HTMLElement>(".pair-nav, .pair-pop")
        : null;
    const scrollable =
      scroller !== null && scroller.scrollHeight > scroller.clientHeight + 1;
    if (!scrollable && evt.cancelable) evt.preventDefault();
  };

  return { onTouchStart, clearTouch, preventBackgroundScroll };
}

function measureNavIndicator(navEl: HTMLElement): {
  readonly indicator: HTMLElement;
  readonly transform: string;
  readonly height: string;
} | null {
  const indicator = navEl.querySelector<HTMLElement>(".pair-nav-indicator");
  const current = navEl.querySelector<HTMLElement>('[aria-current="page"]');
  const target = current?.closest<HTMLElement>(".pair-nav-row") ?? current;
  if (!indicator || !target) return null;
  const navRect = navEl.getBoundingClientRect();
  const rowRect = target.getBoundingClientRect();
  if (rowRect.height <= 0 || navRect.height <= 0) return null;
  const top =
    Math.round((rowRect.top - navRect.top + navEl.scrollTop) * 100) / 100;
  return {
    indicator,
    transform: `translateY(${top}px)`,
    height: `${Math.round(rowRect.height * 100) / 100}px`,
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
  const scrollGuard = createSidebarScrollGuard();
  const sidebarLayer = createHostLayerSlot({
    id: "pair-sidebar",
    onClose: () => setCollapsed(true, false),
    lockScroll: true,
  });
  const popLayer = createHostLayerSlot({
    id: "pair-rail-pop",
    onClose: () => showPop(null),
  });

  function syncScrollLock(locked: boolean): void {
    if (locked === scrollLocked) return;
    scrollLocked = locked;
    if (locked) {
      window.addEventListener(
        "touchstart",
        scrollGuard.onTouchStart,
        TOUCH_TRACK_OPTS,
      );
      window.addEventListener(
        "touchend",
        scrollGuard.clearTouch,
        TOUCH_TRACK_OPTS,
      );
      window.addEventListener(
        "touchcancel",
        scrollGuard.clearTouch,
        TOUCH_TRACK_OPTS,
      );
    } else {
      scrollGuard.clearTouch();
      window.removeEventListener(
        "touchstart",
        scrollGuard.onTouchStart,
        TOUCH_TRACK_OPTS,
      );
      window.removeEventListener(
        "touchend",
        scrollGuard.clearTouch,
        TOUCH_TRACK_OPTS,
      );
      window.removeEventListener(
        "touchcancel",
        scrollGuard.clearTouch,
        TOUCH_TRACK_OPTS,
      );
    }
    for (const type of SCROLL_LOCK_EVENTS) {
      if (locked) {
        window.addEventListener(
          type,
          scrollGuard.preventBackgroundScroll,
          SCROLL_LOCK_OPTS,
        );
      } else {
        window.removeEventListener(
          type,
          scrollGuard.preventBackgroundScroll,
          SCROLL_LOCK_OPTS,
        );
      }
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
    sidebarLayer.sync(open);
    syncScrollLock(open);
    syncHostDrawerPins();
    dispatchOverlayEvent("pair-overlay:sidebar-toggled", { open });
    setOverlayDockActionActive("pair-sidebar", !isCollapsed());
    setOverlayDockHidden(open);
    syncCollapsedProgress();
  }

  function showPop(key: string | null): void {
    if (openPop === key) return;
    openPop = key;
    for (const [name, el] of Object.entries(popMap)) {
      if (el) setPopVisible(el, name === key);
    }
    popLayer.sync(key !== null);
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

  function findNewerPageTarget(
    links: readonly HTMLAnchorElement[],
    page: string,
    afterRound: number,
  ): RoundNavTarget | null {
    for (const link of links) {
      const href = link.getAttribute("href");
      if (!href) continue;
      const parsed = parseSameSessionRoute(
        new URL(href, window.location.origin).pathname,
        boot.sessionId,
      );
      if (
        parsed?.view === "page" &&
        parsed.page === page &&
        parsed.round !== undefined &&
        parsed.round > afterRound
      ) {
        return { href, route: parsed, label: `Round ${parsed.round} →` };
      }
    }
    return null;
  }

  function resolveLatestRoundTarget(): RoundNavTarget {
    const base = `/s/${encodeURIComponent(boot.sessionId)}`;
    const { round, latestRound } = roundState;
    const { page } =
      parseSameSessionRoute(window.location.pathname, boot.sessionId) ?? {};
    if (page && navEl) {
      const samePage = `${base}/p/${encodeURIComponent(page)}`;
      const links = Array.from(
        navEl.querySelectorAll<HTMLAnchorElement>(
          `[data-nav-vers="${CSS.escape(page)}"] .pair-nav-ver-link`,
        ),
      );
      if (links.some((link) => link.getAttribute("href") === samePage)) {
        return {
          href: samePage,
          route: { view: "page", page },
          label: `Round ${latestRound} →`,
        };
      }
      const newer = findNewerPageTarget(links, page, round);
      if (newer) return newer;
    }
    return {
      href: `${base}/agreed`,
      route: { view: "agreed" },
      label: page ? `Round ${latestRound} Agreed →` : `Round ${latestRound} →`,
    };
  }

  function syncPastRoundStatus(): void {
    const { round, latestRound } = roundState;
    const key = "pair-past-round";
    if (round === latestRound) {
      sendOverlayStatus({ key, text: "" });
      return;
    }
    const target = resolveLatestRoundTarget();
    sendOverlayStatus({
      key,
      kind: "state",
      tone: "warn",
      bypassSuppress: true,
      text: `Round ${round} · Read only`,
      actionLabel: target.label,
      onAction: () => {
        closeAllPops();
        const latest = resolveLatestRoundTarget();
        void deps.navigate(latest.href, latest.route);
      },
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
    syncDockActionState(): void {
      setOverlayDockActionActive("pair-sidebar", !isCollapsed());
    },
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
