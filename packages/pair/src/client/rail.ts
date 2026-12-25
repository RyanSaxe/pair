import {
  hasPreviewQueryParam,
  parseSameSessionRoute,
} from "../shared/routes.ts";
import { isMobileViewport } from "./dom.ts";
import { morphHtml } from "./morph.ts";
import { toggleHeight, trackMotion } from "./motion.ts";
import {
  dispatchOverlayEvent,
  sendOverlayStatus,
  setOverlayDockHidden,
} from "./overlay-bridge.ts";
import type {
  MutableShellBoot,
  NavigateFn,
  RoundProgressSummary,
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
