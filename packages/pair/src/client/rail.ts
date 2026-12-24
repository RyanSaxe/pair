import {
  hasPreviewQueryParam,
  parseSameSessionRoute,
  preservePreviewHref,
} from "../shared/routes.ts";
import type { ParsedSessionRoute } from "../shared/routes.ts";
import { isMobileViewport } from "./dom.ts";
import { animateVersionListDisclosure } from "./motion.ts";
import {
  patchNavElementSmooth,
  patchRoundPopElementSmooth,
} from "./rail-nav-patch.ts";
import {
  dispatchOverlayEvent,
  sendOverlayStatus,
  setOverlayDockActionBadge,
  setOverlayDockHidden,
} from "./overlay-bridge.ts";
import type {
  MutableShellBoot,
  NavigateModeOrOptions,
  RoundProgressSummary,
} from "./types.ts";
import { parseSeenPagesPayload } from "./types.ts";

const SIDEBAR_STORAGE_KEY = "pair:sidebar";

export type RailController = ReturnType<typeof createRailController>;

export interface RailControllerDeps {
  readonly boot: MutableShellBoot;
  readonly app: HTMLElement | null;
  readonly navEl: HTMLElement | null;
  readonly popMap: Readonly<Record<string, HTMLElement | null>>;
  readonly hasOpenProposalMenu: () => boolean;
  readonly closeProposalMenus: (returnFocus: boolean) => void;
  readonly navigate: (
    href: string,
    parsed: ParsedSessionRoute,
    mode?: NavigateModeOrOptions,
  ) => Promise<boolean>;
}

function readStoredSidebarClosed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === "closed";
  } catch {
    return false;
  }
}

function writeStoredSidebarClosed(closed: boolean): void {
  try {
    if (closed) window.localStorage.setItem(SIDEBAR_STORAGE_KEY, "closed");
    else window.localStorage.removeItem(SIDEBAR_STORAGE_KEY);
  } catch {}
}

const AUTOMATION_UA_RE = /HeadlessChrome|Playwright/i;
const TRUSTED_SEEN_EVENTS = [
  "pointerdown",
  "scroll",
  "wheel",
  "keydown",
  "touchstart",
] as const;

function isPreviewOrAutomationClient(): boolean {
  if (hasPreviewQueryParam(window.location.search)) return true;
  if (typeof navigator === "undefined") return false;
  return (
    navigator.webdriver || AUTOMATION_UA_RE.test(navigator.userAgent ?? "")
  );
}

function readBadgeLatestRev(badge: Element): number {
  const link = badge.closest(".pair-nav-item");
  const rawRev = Number(link?.getAttribute("data-page-rev") ?? "1");
  return Number.isInteger(rawRev) && rawRev > 0 ? rawRev : 1;
}

function isHumanFocusedVisible(): boolean {
  return (
    document.visibilityState === "visible" &&
    typeof document.hasFocus === "function" &&
    document.hasFocus()
  );
}

function mergeSeenPageMaps(
  base: ReadonlyMap<string, number>,
  incoming: ReadonlyMap<string, number> | Readonly<Record<string, number>>,
): Map<string, number> {
  const merged = new Map(base);
  const entries =
    incoming instanceof Map ? incoming.entries() : Object.entries(incoming);
  for (const [id, rev] of entries) {
    if (!id || !Number.isInteger(rev) || rev < 1) continue;
    merged.set(id, Math.max(merged.get(id) ?? 0, rev));
  }
  return merged;
}

export function createRailController(deps: RailControllerDeps) {
  const { boot, app, navEl, popMap } = deps;
  const root = document.documentElement;
  let openPop: string | null = null;
  let swallowNextOutsideClick = false;
  let swallowResetTimer: number | null = null;
  let roundProgress: RoundProgressSummary | null = boot.roundProgress;
  let roundProgressPushed = false;
  let lastMobileViewport = isMobileViewport();
  let resizeModeTimer: number | null = null;
  let lastPastRoundState = {
    isSnapshot: false,
    roundNum: 0,
    latestRoundNum: 0,
  };
  let pendingSeenCleanup: (() => void) | null = null;

  const serverSeenByRound = new Map<number, Map<string, number>>();
  const initialSeen = Object.entries(boot.seenPages);
  if (initialSeen.length > 0 && boot.latestRound) {
    serverSeenByRound.set(boot.latestRound, new Map(initialSeen));
  }

  function seenStorageKey(round: number): string {
    return `pair:seen:${boot.sessionId}:r${round}`;
  }

  function readLocalSeenPages(round: number): Map<string, number> {
    try {
      const raw = window.localStorage.getItem(seenStorageKey(round));
      if (!raw) return new Map();
      const parsed = parseSeenPagesPayload(JSON.parse(raw));
      return parsed ? new Map(Object.entries(parsed)) : new Map();
    } catch {
      return new Map();
    }
  }

  function writeLocalSeenPages(
    round: number,
    seen: ReadonlyMap<string, number>,
  ): void {
    if (isPreviewOrAutomationClient()) return;
    try {
      window.localStorage.setItem(
        seenStorageKey(round),
        JSON.stringify(Object.fromEntries(seen)),
      );
    } catch {}
  }

  function readSeenPages(round: number): Map<string, number> {
    const local = readLocalSeenPages(round);
    const serverMap = serverSeenByRound.get(round);
    return serverMap ? mergeSeenPageMaps(local, serverMap) : local;
  }

  function resolveNavPageRev(pageId: string): number {
    if (!navEl) return 1;
    for (const item of navEl.querySelectorAll(".pair-nav-item[data-page-id]")) {
      if (item.getAttribute("data-page-id") !== pageId) continue;
      const parsed = Number(item.getAttribute("data-page-rev") ?? "1");
      if (Number.isInteger(parsed) && parsed > 0) return parsed;
    }
    return 1;
  }

  function persistSeenPagesToHub(
    round: number,
    pages: Readonly<Record<string, number>>,
  ): void {
    if (
      isPreviewOrAutomationClient() ||
      !round ||
      Object.keys(pages).length === 0
    ) {
      return;
    }
    const url = `/api/pair/sessions/${encodeURIComponent(boot.sessionId)}/seen`;
    void fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ round, pages }),
    })
      .then((res) => res.text())
      .catch(() => {});
  }

  function cancelPendingPageSeen(): void {
    pendingSeenCleanup?.();
    pendingSeenCleanup = null;
  }

  function commitPageSeen(round: number, pageId: string, rev: number): void {
    if (isPreviewOrAutomationClient() || !isHumanFocusedVisible()) return;
    const local = readSeenPages(round);
    const mergedRev = Math.max(local.get(pageId) ?? 0, rev);
    local.set(pageId, mergedRev);
    writeLocalSeenPages(round, local);
    const serverMap = serverSeenByRound.get(round) ?? new Map<string, number>();
    if ((serverMap.get(pageId) ?? 0) < mergedRev) {
      serverMap.set(pageId, mergedRev);
      serverSeenByRound.set(round, serverMap);
      persistSeenPagesToHub(round, { [pageId]: mergedRev });
    }
    syncNavNewBadges();
  }

  function armHumanSeenGate(round: number, pageId: string, rev: number): void {
    cancelPendingPageSeen();
    if (isPreviewOrAutomationClient()) return;
    let settled = false;
    const cleanup = (): void => {
      for (const name of TRUSTED_SEEN_EVENTS) {
        window.removeEventListener(name, onSignal, true);
      }
      if (pendingSeenCleanup === cleanup) pendingSeenCleanup = null;
    };
    const onSignal = (evt: Event): void => {
      if (settled || !evt.isTrusted || !isHumanFocusedVisible()) return;
      settled = true;
      cleanup();
      commitPageSeen(round, pageId, rev);
    };
    pendingSeenCleanup = cleanup;
    const passiveCap = { capture: true, passive: true } as const;
    for (const name of TRUSTED_SEEN_EVENTS) {
      window.addEventListener(name, onSignal, passiveCap);
    }
  }

  function isRailCollapsed(): boolean {
    if (isMobileViewport()) return root.dataset.sidebar !== "open";
    return root.dataset.sidebar === "closed";
  }

  function syncHostDrawerPins(): void {
    const isDrawerOpen = isMobileViewport() && !isRailCollapsed();
    const maskPins =
      isDrawerOpen || openPop !== null || deps.hasOpenProposalMenu();
    root.dataset.pairHostDrawerOpen = maskPins ? "true" : "false";
    dispatchOverlayEvent("pair:host-drawer", { open: maskPins });
  }

  function syncDockHiddenForRail(collapsed: boolean): void {
    const isOpen = isMobileViewport() && !collapsed;
    root.toggleAttribute("data-pair-sidebar-open", isOpen);
    syncHostDrawerPins();
    dispatchOverlayEvent("pair-overlay:sidebar-toggled", { open: isOpen });
    setOverlayDockHidden(isOpen);
  }

  function isProgressVisibleOnPage(): boolean {
    const route = parseSameSessionRoute(
      window.location.pathname,
      boot.sessionId,
    );
    if (route?.view === "work") return true;
    return Boolean(document.querySelector(".pair-doc .pair-loading-card"));
  }

  function syncCollapsedRailProgress(collapsed: boolean): void {
    if (
      collapsed &&
      !isProgressVisibleOnPage() &&
      roundProgress?.active &&
      roundProgress.total > 0
    ) {
      sendOverlayStatus({
        key: "pair-round-progress",
        kind: "activity",
        tone: "neutral",
        text: `Building ${roundProgress.title}, ${roundProgress.done} of ${roundProgress.total}`,
      });
      roundProgressPushed = true;
      return;
    }
    if (roundProgressPushed) {
      sendOverlayStatus({ key: "pair-round-progress", text: "", clear: true });
      roundProgressPushed = false;
    }
  }

  function closeRailPops(): void {
    const hadOpen = openPop !== null;
    openPop = null;
    for (const el of Object.values(popMap)) {
      if (el && !el.hidden) el.hidden = true;
    }
    if (hadOpen) syncHostDrawerPins();
  }

  function closeAllPops(): void {
    closeRailPops();
    deps.closeProposalMenus(false);
  }

  function setOpenPop(key: string): void {
    deps.closeProposalMenus(false);
    openPop = openPop === key ? null : key;
    for (const [k, el] of Object.entries(popMap)) {
      const nextHidden = openPop !== k;
      if (el && el.hidden !== nextHidden) el.hidden = nextHidden;
    }
    syncHostDrawerPins();
  }

  function setRailCollapsed(collapsed: boolean, persist: boolean): void {
    if (!app) return;
    if (isMobileViewport()) {
      if (collapsed) {
        if (readStoredSidebarClosed()) root.dataset.sidebar = "closed";
        else delete root.dataset.sidebar;
      } else {
        root.dataset.sidebar = "open";
      }
    } else {
      if (collapsed) root.dataset.sidebar = "closed";
      else delete root.dataset.sidebar;
      if (persist) writeStoredSidebarClosed(collapsed);
    }
    app.classList.toggle("collapsed", collapsed);
    closeAllPops();
    syncDockHiddenForRail(collapsed);
    syncCollapsedRailProgress(collapsed);
  }

  function resolveLatestRoundHref(): string {
    const sid = encodeURIComponent(boot.sessionId);
    const agreedHref = `/s/${sid}/agreed`;
    const parsed = parseSameSessionRoute(
      window.location.pathname,
      boot.sessionId,
    );
    if (parsed?.view === "page" && parsed.page && navEl) {
      const samePageLatest = `/s/${sid}/p/${encodeURIComponent(parsed.page)}`;
      for (const link of navEl.querySelectorAll(".pair-nav-ver-link")) {
        if (link.getAttribute("href") === samePageLatest) return samePageLatest;
      }
    }
    return agreedHref;
  }

  function navigateToLatestRound(): void {
    closeAllPops();
    const latestHref = resolveLatestRoundHref();
    const parsedLatest = parseSameSessionRoute(latestHref, boot.sessionId);
    if (parsedLatest) void deps.navigate(latestHref, parsedLatest);
    else {
      window.location.assign(
        preservePreviewHref(latestHref, window.location.search),
      );
    }
  }

  function syncPastRoundStatus(opts: {
    readonly isSnapshot: boolean;
    readonly roundNum: number;
    readonly latestRoundNum: number;
  }): void {
    lastPastRoundState = opts;
    if (!opts.isSnapshot || opts.roundNum === opts.latestRoundNum) {
      sendOverlayStatus({ key: "pair-past-round", text: "" });
      return;
    }
    sendOverlayStatus({
      key: "pair-past-round",
      kind: "state",
      tone: "warn",
      bypassSuppress: true,
      text: `Round ${opts.roundNum} · Read only`,
      actionLabel: `Round ${opts.latestRoundNum} →`,
      onAction: navigateToLatestRound,
    });
  }

  function isPageRevAlreadySynced(
    round: number,
    pageId: string,
    rev: number,
  ): boolean {
    const localRev = readLocalSeenPages(round).get(pageId) ?? 0;
    const serverRev = serverSeenByRound.get(round)?.get(pageId) ?? 0;
    return localRev >= rev && serverRev >= rev;
  }

  function syncNavNewBadges(): void {
    if (!navEl) return;
    const seen = readSeenPages(boot.latestRound);
    let unseenCount = 0;
    for (const badge of navEl.querySelectorAll("[data-new-badge]")) {
      const pageId = badge.getAttribute("data-new-badge");
      const latestRev = readBadgeLatestRev(badge);
      if (pageId && (seen.get(pageId) ?? 0) >= latestRev) {
        badge.remove();
      } else {
        unseenCount += 1;
      }
    }
    setOverlayDockActionBadge(
      "pair-sidebar",
      unseenCount > 0 ? unseenCount : null,
    );
  }

  function clearOutsideClickSwallow(): void {
    swallowNextOutsideClick = false;
    if (swallowResetTimer !== null) {
      window.clearTimeout(swallowResetTimer);
      swallowResetTimer = null;
    }
  }

  function initRail(): void {
    const isPreviewEmbed =
      window.self !== window.top &&
      hasPreviewQueryParam(window.location.search);
    const initialCollapsed =
      isPreviewEmbed || isMobileViewport() ? true : readStoredSidebarClosed();
    setRailCollapsed(initialCollapsed, false);
  }

  return {
    initRail,
    isRailCollapsed,
    setRailCollapsed,
    hasOpenRailPop: () => openPop !== null,
    setOpenPop,
    closeRailPops,
    closeAllPops,
    isInsideOpenPopOrTrigger(target: EventTarget | null): boolean {
      if (!(target instanceof Element)) return false;
      return Boolean(
        target.closest(".pair-pop, [data-open], [data-proposal-menu-toggle]"),
      );
    },
    armOutsideClickSwallow() {
      swallowNextOutsideClick = true;
      if (swallowResetTimer !== null) window.clearTimeout(swallowResetTimer);
      swallowResetTimer = window.setTimeout(() => {
        swallowNextOutsideClick = false;
        swallowResetTimer = null;
      }, 400);
    },
    consumeOutsideClickSwallow() {
      if (!swallowNextOutsideClick) return false;
      clearOutsideClickSwallow();
      return true;
    },
    clearOutsideClickSwallow,
    syncHostDrawerPins,
    syncDockHiddenForRail,
    setRoundProgress(next: RoundProgressSummary | null): void {
      roundProgress = next;
    },
    syncCollapsedRailProgress,
    syncPastRoundStatus,
    cancelPendingPageSeen,
    applyServerSeenPages(
      round: number,
      seenPages: Readonly<Record<string, number>>,
    ): void {
      if (!round) return;
      const existing =
        serverSeenByRound.get(round) ?? new Map<string, number>();
      serverSeenByRound.set(round, mergeSeenPageMaps(existing, seenPages));
      writeLocalSeenPages(round, readSeenPages(round));
    },
    markPageSeen(
      pageId: string,
      round: number,
      options?: { readonly rev?: number; readonly trustedGesture?: boolean },
    ): void {
      cancelPendingPageSeen();
      if (isPreviewOrAutomationClient() || !pageId || !round) return;
      const rev = options?.rev ?? resolveNavPageRev(pageId);
      if (isPageRevAlreadySynced(round, pageId, rev)) return;
      if (options?.trustedGesture && isHumanFocusedVisible()) {
        commitPageSeen(round, pageId, rev);
      } else {
        armHumanSeenGate(round, pageId, rev);
      }
    },
    syncLocalSeenPagesToHub(round: number): void {
      if (isPreviewOrAutomationClient() || !isHumanFocusedVisible() || !round) {
        return;
      }
      const local = readLocalSeenPages(round);
      if (local.size === 0) return;
      const serverMap =
        serverSeenByRound.get(round) ?? new Map<string, number>();
      const missing: Record<string, number> = {};
      for (const [id, rev] of local.entries()) {
        if ((serverMap.get(id) ?? 0) < rev) {
          missing[id] = rev;
          serverMap.set(id, rev);
        }
      }
      if (Object.keys(missing).length > 0) {
        serverSeenByRound.set(round, serverMap);
        persistSeenPagesToHub(round, missing);
      }
    },
    syncNavNewBadges,
    patchNavChromeSmooth(nextHtml: string): void {
      if (navEl) patchNavElementSmooth(navEl, nextHtml);
    },
    patchRoundPopSmooth(nextHtml: string): void {
      if (popMap.round) patchRoundPopElementSmooth(popMap.round, nextHtml);
    },
    toggleNavVersionList(verBtn: HTMLButtonElement): void {
      if (!navEl) return;
      const controlsId = verBtn.getAttribute("aria-controls") ?? "";
      const group = verBtn.closest(".pair-nav-group");
      const list =
        (controlsId ? document.getElementById(controlsId) : null) ??
        group?.querySelector(".pair-nav-vers") ??
        null;
      if (!(list instanceof HTMLElement)) return;
      const nextExpanded = verBtn.getAttribute("aria-expanded") !== "true";
      verBtn.setAttribute("aria-expanded", nextExpanded ? "true" : "false");
      animateVersionListDisclosure(list, nextExpanded);
    },
    triggerRoundExport() {
      const exportRoundEl = document.getElementById("pairExportRound");
      const fallbackHref = `/api/pair/sessions/${encodeURIComponent(boot.sessionId)}/export?round=${boot.round}`;
      const fallbackFile = `${boot.sessionId}-round-${boot.round}.html`;
      const href =
        exportRoundEl instanceof HTMLAnchorElement &&
        exportRoundEl.getAttribute("href")
          ? exportRoundEl.href
          : fallbackHref;
      const filename =
        exportRoundEl instanceof HTMLAnchorElement &&
        exportRoundEl.getAttribute("download")
          ? (exportRoundEl.getAttribute("download") ?? fallbackFile)
          : fallbackFile;
      const link = document.createElement("a");
      link.href = href;
      link.download = filename;
      link.rel = "noopener";
      link.style.display = "none";
      document.body.append(link);
      link.click();
      link.remove();
    },
    handleResize() {
      deps.closeProposalMenus(false);
      if (!app) return;
      const nowMobile = isMobileViewport();
      if (nowMobile !== lastMobileViewport) {
        lastMobileViewport = nowMobile;
        root.setAttribute("data-resizing", "1");
        if (resizeModeTimer !== null) window.clearTimeout(resizeModeTimer);
        resizeModeTimer = window.setTimeout(() => {
          root.removeAttribute("data-resizing");
          resizeModeTimer = null;
        }, 60);
      }
      if (!nowMobile && root.dataset.sidebar === "open") {
        setRailCollapsed(readStoredSidebarClosed(), false);
        return;
      }
      const collapsed = isRailCollapsed();
      app.classList.toggle("collapsed", collapsed);
      syncDockHiddenForRail(collapsed);
      syncCollapsedRailProgress(collapsed);
    },
    handleOverlayReady() {
      syncNavNewBadges();
      syncPastRoundStatus(lastPastRoundState);
    },
  };
}
