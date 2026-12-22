import {
  SHELL_CLIENT_CHROME_SCRIPT,
  SHELL_CLIENT_DISMISS_SCRIPT,
  SHELL_CLIENT_KEYS_SCRIPT,
  SHELL_CLIENT_TSX_SCRIPT,
} from "./shell-client-chrome.ts";
import { SHELL_CLIENT_EDGES_SCRIPT } from "./shell-client-edges.ts";
import { SHELL_CLIENT_NAV_MOTION_SCRIPT } from "./shell-client-nav-motion.ts";
import { SHELL_CLIENT_NEW_WORK_SCRIPT } from "./shell-client-new-work.ts";
import { SHELL_CLIENT_WORK_MOTION_SCRIPT } from "./shell-client-work-motion.ts";
import {
  SHELL_CLIENT_LIVE_SCRIPT,
  SHELL_CLIENT_WORK_SCRIPT,
} from "./shell-client-work.ts";

export interface RoundProgressSummary {
  readonly active: boolean;
  readonly title: string;
  readonly done: number;
  readonly total: number;
}

export interface ShellClientBootstrap {
  readonly sessionId: string;
  readonly round: number;
  readonly latestRound?: number;
  readonly tsxModuleUrl?: string | null;
  readonly roundProgress?: RoundProgressSummary | null;
  readonly shellVersion?: string;
}

function escapeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

export function buildShellClientScript(
  bootstrap: ShellClientBootstrap,
): string {
  const payload = escapeJsonForScript({
    sessionId: bootstrap.sessionId,
    round: bootstrap.round,
    latestRound: bootstrap.latestRound ?? bootstrap.round,
    tsxModuleUrl: bootstrap.tsxModuleUrl ?? null,
    roundProgress: bootstrap.roundProgress ?? null,
    shellVersion: bootstrap.shellVersion ?? "",
  });

  return `<script>
(() => {
  const BOOT = ${payload};
  const SIDEBAR_STORAGE_KEY = "pair:sidebar";
  const MOBILE_BREAKPOINT = 820;
  const root = document.documentElement;
  const app = document.getElementById("pairApp");
  const appBody = document.getElementById("pairAppBody");
  const navEl = document.getElementById("pairNav");
  const roundBtn = document.getElementById("pairRoundBtn");
  const roundNumEl = document.getElementById("pairRoundNum");
  const roundMetaEl = document.getElementById("pairRoundMeta");
  const snapshotBadgeEl = document.getElementById("pairSnapshotBadge");
  const popMap = {
    session: document.getElementById("pairSessionPop"),
    round: document.getElementById("pairRoundPop"),
  };

  let openPop = null;
  let swallowNextOutsideClick = false;
  let swallowResetTimer = null;
  let activeNavSeq = 0;
  let pendingNavigation = null;
  // Repeated visits to one page have independent reading positions.
  let displayedEntry = window.history.state?.pairEntry ?? 0;
  const scrollPositions = new Map();
  window.history.scrollRestoration = "manual";
  let roundProgress = BOOT.roundProgress || null;
  let roundProgressPushed = false;
  let currentTsxModuleUrl = BOOT.tsxModuleUrl || null;
  let currentPageDataJson = (() => {
    const el = document.getElementById("__pair_data__");
    return el && el.textContent ? el.textContent : "{}";
  })();
  let lastFragmentHtml = (() => {
    const el = document.querySelector(".pair-doc");
    return el ? el.innerHTML : null;
  })();

  function isMobileViewport() {
    if (window.innerWidth <= MOBILE_BREAKPOINT) return true;
    return (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(pointer: coarse) and (max-height: 500px)").matches
    );
  }

  function isInsideOpenPopOrTrigger(target) {
    if (!(target instanceof Element)) return false;
    return Boolean(
      target.closest(".pair-pop") ||
        target.closest("[data-open]") ||
        target.closest("[data-proposal-menu-toggle]"),
    );
  }

  function armOutsideClickSwallow() {
    swallowNextOutsideClick = true;
    if (swallowResetTimer) clearTimeout(swallowResetTimer);
    swallowResetTimer = setTimeout(() => {
      swallowNextOutsideClick = false;
      swallowResetTimer = null;
    }, 400);
  }

  function clearOutsideClickSwallow() {
    swallowNextOutsideClick = false;
    if (swallowResetTimer) {
      clearTimeout(swallowResetTimer);
      swallowResetTimer = null;
    }
  }

  function sendOverlayStatus(detail) {
    const api = window.__PAIR_OVERLAY_API__;
    if (api && typeof api.pushStatus === "function") {
      api.pushStatus(detail);
      return;
    }
    window.dispatchEvent(
      new CustomEvent("pair-overlay:push-status", { detail }),
    );
  }

  function pushOverlayStatus(key, tone, text) {
    sendOverlayStatus({ key, kind: "event", tone, text });
  }

  function isProgressVisibleOnPage() {
    const route = parseSameSessionRoute(window.location.pathname);
    if (route && route.view === "work") return true;
    return Boolean(document.querySelector(".pair-doc .pair-loading-card"));
  }

  function syncCollapsedRailProgress(collapsed) {
    if (
      collapsed &&
      !isProgressVisibleOnPage() &&
      roundProgress &&
      roundProgress.active &&
      roundProgress.total > 0
    ) {
      const text =
        "Building " +
        roundProgress.title +
        ", " +
        roundProgress.done +
        " of " +
        roundProgress.total;
      sendOverlayStatus({
        key: "pair-round-progress",
        kind: "activity",
        tone: "neutral",
        text,
      });
      roundProgressPushed = true;
      return;
    }
    if (roundProgressPushed) {
      sendOverlayStatus({
        key: "pair-round-progress",
        text: "",
        clear: true,
      });
      roundProgressPushed = false;
    }
  }

  function hasAnyOpenHostPopover() {
    return openPop !== null || hasOpenProposalMenu();
  }

  function syncHostDrawerPins() {
    const isDrawerOpen = isMobileViewport() && !isRailCollapsed();
    const maskPins = isDrawerOpen || hasAnyOpenHostPopover();
    document.documentElement.dataset.pairHostDrawerOpen = maskPins
      ? "true"
      : "false";
    window.dispatchEvent(
      new CustomEvent("pair:host-drawer", {
        detail: { open: maskPins },
      }),
    );
  }

  function syncDockHiddenForRail(collapsed) {
    const isOpen = isMobileViewport() && !collapsed;
    document.documentElement.toggleAttribute("data-pair-sidebar-open", isOpen);
    syncHostDrawerPins();
    window.dispatchEvent(
      new CustomEvent("pair-overlay:sidebar-toggled", {
        detail: { open: isOpen },
      }),
    );
    const api = window.__PAIR_OVERLAY_API__;
    if (api && typeof api.setDockHidden === "function") {
      api.setDockHidden(isOpen);
      return;
    }
    window.dispatchEvent(
      new CustomEvent("pair-overlay:set-dock-hidden", {
        detail: { hidden: isOpen },
      }),
    );
  }

  function readStoredSidebarClosed() {
    try {
      return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === "closed";
    } catch {
      return false;
    }
  }

  function writeStoredSidebarClosed(closed) {
    try {
      if (closed) window.localStorage.setItem(SIDEBAR_STORAGE_KEY, "closed");
      else window.localStorage.removeItem(SIDEBAR_STORAGE_KEY);
    } catch {}
  }

  function isRailCollapsed() {
    if (isMobileViewport()) return root.dataset.sidebar !== "open";
    return root.dataset.sidebar === "closed";
  }

  function closeRailPops() {
    const hadOpen = openPop !== null;
    openPop = null;
    for (const el of Object.values(popMap)) {
      if (el && !el.hidden) el.hidden = true;
    }
    if (hadOpen) syncHostDrawerPins();
  }

  function closeAllPops() {
    closeRailPops();
    closeProposalMenus(false);
  }

  function setOpenPop(key) {
    closeProposalMenus(false);
    openPop = openPop === key ? null : key;
    for (const [k, el] of Object.entries(popMap)) {
      const nextHidden = openPop !== k;
      if (el && el.hidden !== nextHidden) el.hidden = nextHidden;
    }
    syncHostDrawerPins();
  }

  function setRailCollapsed(collapsed, persist) {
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

  const isPreviewEmbed =
    window.self !== window.top &&
    new URLSearchParams(window.location.search).get("__pair_preview") === "1";
  const initialCollapsed =
    isPreviewEmbed || isMobileViewport() ? true : readStoredSidebarClosed();
  setRailCollapsed(initialCollapsed, false);

  document.addEventListener("DOMContentLoaded", () => {
    const collapsed = isRailCollapsed();
    syncDockHiddenForRail(collapsed);
    syncCollapsedRailProgress(collapsed);
  });

  window.addEventListener("load", () => {
    syncCollapsedRailProgress(isRailCollapsed());
  });

  window.addEventListener("pair:toggle-sidebar", () => {
    if (!app) return;
    setRailCollapsed(!isRailCollapsed(), true);
  });

  let lastMobileViewport = isMobileViewport();
  let resizeModeTimer = null;

  window.addEventListener("resize", () => {
    closeProposalMenus(false);
    if (!app) return;
    const nowMobile = isMobileViewport();
    if (nowMobile !== lastMobileViewport) {
      lastMobileViewport = nowMobile;
      root.setAttribute("data-resizing", "1");
      if (resizeModeTimer) clearTimeout(resizeModeTimer);
      resizeModeTimer = setTimeout(() => {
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
  });

  if ("scrollRestoration" in window.history) {
    window.history.scrollRestoration = "manual";
  }
  window.addEventListener(
    "scroll",
    () => {
      if (!hasOpenProposalMenu()) return;
      if (Math.abs(window.scrollY - proposalMenuOpenScrollY) < 12) return;
      closeProposalMenus(false);
    },
    { passive: true },
  );

  ${SHELL_CLIENT_EDGES_SCRIPT}

  function triggerRoundExport() {
    const exportRoundEl = document.getElementById("pairExportRound");
    const fallbackHref =
      "/api/pair/sessions/" +
      encodeURIComponent(BOOT.sessionId) +
      "/export?round=" +
      BOOT.round;
    const fallbackFile = BOOT.sessionId + "-round-" + BOOT.round + ".html";
    const href =
      exportRoundEl instanceof HTMLAnchorElement &&
      exportRoundEl.getAttribute("href")
        ? exportRoundEl.href
        : fallbackHref;
    const filename =
      exportRoundEl instanceof HTMLAnchorElement &&
      exportRoundEl.getAttribute("download")
        ? exportRoundEl.getAttribute("download")
        : fallbackFile;
    const link = document.createElement("a");
    link.href = href;
    link.download = filename || fallbackFile;
    link.rel = "noopener";
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  window.addEventListener("pair:setting-action", (evt) => {
    const detail = evt instanceof CustomEvent ? evt.detail : null;
    const actionId =
      detail && typeof detail === "object"
        ? detail.fieldId || detail.id || detail.action || ""
        : typeof detail === "string"
          ? detail
          : "";
    if (actionId === "reset-frame-width") {
      resetLayoutWidths();
      return;
    }
    if (actionId === "export-round") {
      triggerRoundExport();
    }
  });

  /* Instant in-place SPA navigation for same-session routes */
  function decodePathPart(raw) {
    try {
      return decodeURIComponent(raw);
    } catch {
      return null;
    }
  }

  function parseSameSessionRoute(pathname) {
    const baseMatch = /^\\/s\\/([^/]+)(?:\\/(agreed|work))?$/.exec(pathname);
    if (baseMatch) {
      if (decodePathPart(baseMatch[1]) !== BOOT.sessionId) return null;
      return { view: baseMatch[2] === "work" ? "work" : "agreed" };
    }
    const pageMatch = /^\\/s\\/([^/]+)\\/p\\/([^/]+)$/.exec(pathname);
    if (pageMatch) {
      if (decodePathPart(pageMatch[1]) !== BOOT.sessionId) return null;
      const page = decodePathPart(pageMatch[2]);
      return page ? { view: "page", page } : null;
    }
    const roundAgreedMatch = /^\\/s\\/([^/]+)\\/r\\/(\\d+)\\/agreed$/.exec(pathname);
    if (roundAgreedMatch) {
      if (decodePathPart(roundAgreedMatch[1]) !== BOOT.sessionId) return null;
      const round = Number(roundAgreedMatch[2]);
      return Number.isInteger(round) && round > 0
        ? { view: "agreed", round }
        : null;
    }
    const roundMatch = /^\\/s\\/([^/]+)\\/r\\/(\\d+)\\/p\\/([^/]+)$/.exec(pathname);
    if (roundMatch) {
      if (decodePathPart(roundMatch[1]) !== BOOT.sessionId) return null;
      const page = decodePathPart(roundMatch[3]);
      const round = Number(roundMatch[2]);
      return page && Number.isInteger(round) && round > 0
        ? { view: "page", page, round }
        : null;
    }
    return null;
  }

  ${SHELL_CLIENT_TSX_SCRIPT}

  /* Seen-page persistence ("new" badge clearing per session & round) */
  function seenStorageKey(round) {
    return "pair:seen:" + BOOT.sessionId + ":r" + round;
  }

  function readSeenPages(round) {
    try {
      const raw = window.localStorage.getItem(seenStorageKey(round));
      if (!raw) return new Set();
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? new Set(parsed.filter((item) => typeof item === "string"))
        : new Set();
    } catch {
      return new Set();
    }
  }

  function markPageSeen(pageId, round) {
    if (!pageId || !round) return;
    const seen = readSeenPages(round);
    if (seen.has(pageId)) return;
    seen.add(pageId);
    try {
      window.localStorage.setItem(
        seenStorageKey(round),
        JSON.stringify(Array.from(seen)),
      );
    } catch {}
  }

  function syncNavNewBadges() {
    if (!navEl) return;
    const seen = readSeenPages(BOOT.latestRound);
    let unseenCount = 0;
    for (const badge of navEl.querySelectorAll("[data-new-badge]")) {
      const pageId = badge.getAttribute("data-new-badge");
      const link = badge.closest(".pair-nav-item");
      if (
        (pageId && seen.has(pageId)) ||
        (link && link.getAttribute("aria-current") === "page")
      ) {
        badge.remove();
      } else {
        unseenCount += 1;
      }
    }
    syncSidebarUnseenBadge(unseenCount);
  }

  ${SHELL_CLIENT_WORK_SCRIPT}

  ${SHELL_CLIENT_NEW_WORK_SCRIPT}
  ${SHELL_CLIENT_WORK_MOTION_SCRIPT}
  ${SHELL_CLIENT_NAV_MOTION_SCRIPT}

  ${SHELL_CLIENT_CHROME_SCRIPT}

  function syncReadonlyState(isSnapshot) {
    const mainEl = document.querySelector(".pair-main");
    if (isSnapshot) {
      root.setAttribute("data-pair-readonly", "1");
      if (mainEl) mainEl.setAttribute("data-pair-readonly", "1");
    } else {
      root.removeAttribute("data-pair-readonly");
      if (mainEl) mainEl.removeAttribute("data-pair-readonly");
    }
  }

  function syncPairJsonScript(id, value) {
    let el = document.getElementById(id);
    if (value === null) {
      if (el) el.remove();
      return;
    }
    if (!el) {
      el = document.createElement("script");
      el.id = id;
      el.type = "application/json";
      document.body.appendChild(el);
    }
    el.textContent = JSON.stringify(value);
  }

  function syncRoundChrome(data) {
    BOOT.round = data.round;
    BOOT.latestRound = data.latestRound;
    const isSnapshot = Boolean(data.isSnapshot);
    if (roundNumEl) roundNumEl.textContent = "Round " + data.round;
    if (roundMetaEl && typeof data.roundLabel === "string") {
      roundMetaEl.textContent = data.roundLabel;
      roundMetaEl.hidden = data.roundLabel.trim().length === 0;
    }
    if (roundBtn) roundBtn.classList.toggle("is-snapshot", isSnapshot);
    if (snapshotBadgeEl) snapshotBadgeEl.hidden = !isSnapshot;
    const roundPop = popMap.round;
    if (roundPop && typeof data.roundPopHtml === "string") {
      patchRoundPopSmooth(roundPop, data.roundPopHtml);
    }
    syncPastRoundStatus(isSnapshot, data.round, data.latestRound);
  }

  function syncNavChrome(data) {
    if (!navEl) return;
    if (typeof data.navHtml === "string") {
      patchNavChromeSmooth(navEl, data.navHtml);
    }
    for (const item of navEl.querySelectorAll(".pair-nav-item")) {
      const itemPath = new URL(
        item.getAttribute("href") || "",
        window.location.origin,
      ).pathname;
      const isCurrent = itemPath === data.route;
      if (isCurrent) item.setAttribute("aria-current", "page");
      else item.removeAttribute("aria-current");
      const row = item.closest(".pair-nav-row");
      if (row) row.classList.toggle("is-current", isCurrent);
    }
    syncNavNewBadges();
  }

  const initialRoute = parseSameSessionRoute(window.location.pathname);
  if (
    initialRoute &&
    initialRoute.view === "page" &&
    (!initialRoute.round || initialRoute.round === BOOT.latestRound) &&
    !document.querySelector(".pair-doc .pair-loading-card")
  ) {
    markPageSeen(initialRoute.page, BOOT.latestRound);
  }
  syncNavNewBadges();
  syncPastRoundStatus(
    BOOT.round !== BOOT.latestRound,
    BOOT.round,
    BOOT.latestRound,
  );
  window.addEventListener("pair-overlay:ready", () => {
    syncNavNewBadges();
    syncPastRoundStatus(
      lastPastRoundState.isSnapshot,
      lastPastRoundState.roundNum,
      lastPastRoundState.latestRoundNum,
    );
  });
  initWorkView({ fresh: true });

  function syncOverlayIntents(data) {
    if (!Array.isArray(data.sendIntents)) return;
    const cfg = window.__PAIR_OVERLAY_CONFIG__;
    const prevJson =
      cfg && Array.isArray(cfg.sendIntents)
        ? JSON.stringify(cfg.sendIntents)
        : "";
    const nextJson = JSON.stringify(data.sendIntents);
    if (cfg && typeof cfg === "object") {
      cfg.sendIntents = data.sendIntents;
    }
    if (prevJson !== nextJson) {
      window.dispatchEvent(
        new CustomEvent("pair-overlay:route-changed", {
          detail: {
            route: data.route,
            round: data.round,
            sendIntents: data.sendIntents,
          },
        }),
      );
    }
  }

  function syncTailwindCss(css) {
    let el = document.getElementById("__pair_tw__");
    if (!css) {
      if (el) el.textContent = "";
      return;
    }
    if (!el) {
      el = document.createElement("style");
      el.id = "__pair_tw__";
      document.head.appendChild(el);
    }
    el.textContent = css;
  }

  async function applyViewFragment(data, parsed, opts) {
    if (opts.pushState && hasNewShellVersion(data.shellVersion)) {
      window.location.assign(opts.href);
      return true;
    }
    let modules;
    if (data.tsxModuleUrl && !data.tsxCompileError) {
      modules = await Promise.all([
        import("react"), import("react-dom/client"), import(data.tsxModuleUrl),
      ]).catch(error => ({ error }));
    }
    if (opts.navSeq !== activeNavSeq) return false;
    const docEl = document.querySelector(".pair-doc");
    if (!docEl) return false;

    const isSnapshot = Boolean(data.isSnapshot);
    const isPastRev = Boolean(
      data.outline &&
        typeof data.outline.currentRevision === "number" &&
        typeof data.outline.latestRevision === "number" &&
        data.outline.currentRevision < data.outline.latestRevision,
    );
    const isReadOnly = isSnapshot || isPastRev;
    const pageId = data.pageId || parsed.page || "";
    const pageData =
      data.data !== undefined && data.data !== null ? data.data : {};

    function getInnerScrollPane() {
      const pane = document.querySelector(".pair-scroll");
      if (!(pane instanceof HTMLElement)) return null;
      const oy = window.getComputedStyle(pane).overflowY;
      return oy === "auto" || oy === "scroll" ? pane : null;
    }

    const innerScroll = getInnerScrollPane();
    const previousTop = innerScroll ? innerScroll.scrollTop : window.scrollY;
    scrollPositions.set(displayedEntry, previousTop);
    if (opts.popstate) displayedEntry = window.history.state?.pairEntry ?? 0;
    function restoreScroll() {
      if (opts.href.includes("#")) return;
      const nextTop = opts.preserveScroll
        ? previousTop
        : opts.popstate
          ? (scrollPositions.get(displayedEntry) ?? 0)
          : 0;
      const pane = getInnerScrollPane();
      if (pane) pane.scrollTop = nextTop;
      else window.scrollTo(0, nextTop);
    }

    if (!modules) unmountTsxRoot();
    syncReadonlyState(isReadOnly);
    syncPairJsonScript(
      "__pair_snapshot_inputs__",
      isSnapshot ? data.snapshotInputs || {} : null,
    );
    syncPairJsonScript("__pair_data__", pageData);
    currentPageDataJson = JSON.stringify(pageData);
    currentTsxModuleUrl =
      data.tsxModuleUrl && !data.tsxCompileError ? data.tsxModuleUrl : null;

    const nextTailwindCss =
      typeof data.tailwindCss === "string" ? data.tailwindCss : "";
    if (!modules) syncTailwindCss(nextTailwindCss);
    if (pageId) docEl.setAttribute("data-pair-page-id", pageId);
    else docEl.removeAttribute("data-pair-page-id");

    function snapshotOpenDetails(root) {
      const openKeys = new Set();
      let idx = 0;
      for (const el of root.querySelectorAll("details")) {
        const key =
          el.getAttribute("data-round-progress") ||
          el.closest("[data-proposal]")?.getAttribute("data-proposal") ||
          "idx:" + String(idx);
        if (el.open) openKeys.add(key);
        idx += 1;
      }
      return openKeys;
    }

    function restoreOpenDetails(root, openKeys) {
      if (!openKeys || openKeys.size === 0) return;
      let idx = 0;
      for (const el of root.querySelectorAll("details")) {
        const key =
          el.getAttribute("data-round-progress") ||
          el.closest("[data-proposal]")?.getAttribute("data-proposal") ||
          "idx:" + String(idx);
        if (openKeys.has(key)) el.open = true;
        idx += 1;
      }
    }

    const preservedDetails =
      opts.fromSse || opts.preserveScroll ? snapshotOpenDetails(docEl) : null;
    const workMotionSnap = opts.fromSse ? snapshotWorkLiveMotion(docEl) : null;
    lastFragmentHtml = typeof data.html === "string" ? data.html : null;
    pendingDeferredSseRefresh = false;
    if (modules) {
      stageTsxFragment({
        docEl,
        html: data.html,
        pageId,
        modules,
        navSeq: opts.navSeq,
        pageData,
        onCommitted: () => {
          syncTailwindCss(nextTailwindCss);
          restoreOpenDetails(docEl, preservedDetails);
          syncHostDrawerPins();
          restoreScroll();
          tickLiveTimes();
        },
      });
    } else {
      docEl.innerHTML = data.html;
      restoreOpenDetails(docEl, preservedDetails);
      syncHostDrawerPins();
    }

    if (
      !isSnapshot &&
      parsed.view === "page" &&
      pageId &&
      !docEl.querySelector(".pair-loading-card")
    ) {
      markPageSeen(pageId, data.latestRound);
    }
    syncRoundChrome(data);
    syncNavChrome(data);
    roundProgress = data.roundProgress || null;
    syncCollapsedRailProgress(isRailCollapsed());
    tickLiveTimes();
    initWorkView({ fresh: !opts.preserveScroll && !opts.fromSse });
    if (workMotionSnap) animateWorkLiveMotion(docEl, workMotionSnap);

    if (typeof data.documentTitle === "string") {
      document.title = data.documentTitle;
    }
    const href = opts.href || "";
    const parsedDestUrl =
      typeof href === "string" && href
        ? new URL(href, window.location.origin)
        : null;
    const destSearch = parsedDestUrl ? parsedDestUrl.search : "";
    const destHash = parsedDestUrl ? parsedDestUrl.hash : "";
    const targetUrl = data.route + destSearch + destHash;
    if (
      opts.pushState &&
      (window.location.pathname !== data.route ||
        window.location.search !== destSearch ||
        window.location.hash !== destHash)
    ) {
      displayedEntry = (window.history.state?.pairEntry ?? 0) + 1;
      window.history.pushState({ route: data.route, pairEntry: displayedEntry }, "", targetUrl);
    } else if (
      opts.replaceState &&
      (window.location.pathname !== data.route ||
        window.location.search !== destSearch ||
        window.location.hash !== destHash)
    ) {
      window.history.replaceState({ route: data.route, pairEntry: displayedEntry }, "", targetUrl);
    }

    const focusedProposal = destHash ? focusProposalFromHash(destHash) : false;
    if (!modules && !focusedProposal) restoreScroll();

    if (!opts.fromSse && isMobileViewport() && !isRailCollapsed()) {
      setRailCollapsed(true, false);
    }

    const isWorkRoute =
      typeof data.route === "string" &&
      (data.route.endsWith("/work") || data.route.includes("/work?"));
    const cfg = window.__PAIR_OVERLAY_CONFIG__;
    if (cfg && typeof cfg === "object") {
      cfg.revision = data.round;
      cfg.readOnlyNotes = isReadOnly;
      cfg.suppressStatusPill = false;
      cfg.outline = data.outline || undefined;
      if (Array.isArray(data.sendIntents)) {
        cfg.sendIntents = data.sendIntents;
      }
    }
    const routeDetail = {
      route: data.route,
      round: data.round,
      isSnapshot,
      readOnlyNotes: isReadOnly,
      suppressStatusPill: false,
      outline: data.outline || null,
    };
    if (Array.isArray(data.sendIntents)) {
      routeDetail.sendIntents = data.sendIntents;
    }
    window.dispatchEvent(
      new CustomEvent("pair-overlay:route-changed", {
        detail: routeDetail,
      }),
    );
    return true;
  }

  async function navigateInPlace(href, parsed, mode = "push") {
    const pushState = mode === "push";
    const navSeq = ++activeNavSeq;
    pendingNavigation?.abort();
    const controller = new AbortController();
    pendingNavigation = controller;
    app.classList.remove("loading-view");
    const timer = setTimeout(() => {
      if (navSeq === activeNavSeq) app.classList.add("loading-view");
    }, 80);
    const params = new URLSearchParams();
    params.set("view", parsed.view);
    if (parsed.page) params.set("page", parsed.page);
    if (parsed.round) params.set("round", String(parsed.round));
    const revParam = new URL(href, window.location.origin).searchParams.get("rev");
    if (revParam) params.set("rev", revParam);
    const apiUrl =
      "/api/pair/sessions/" +
      encodeURIComponent(BOOT.sessionId) +
      "/view?" +
      params.toString();

    try {
      const res = await fetch(apiUrl, {
        headers: { Accept: "application/json" },
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      if (controller.signal.aborted) return false;
      const applied = await applyViewFragment(data, parsed, {
        navSeq, href, pushState,
        preserveScroll: mode === "refresh",
        popstate: mode === "popstate",
      });
      if (applied) return true;
    } catch {
      // Fall back to document navigation only for the current request.
    } finally {
      clearTimeout(timer);
      if (pendingNavigation === controller) {
        pendingNavigation = null;
        app.classList.remove("loading-view");
        window.dispatchEvent(new CustomEvent("pair-overlay:nav-pending", { detail: { pending: false } }));
      }
    }
    if (controller.signal.aborted) return false;
    if (mode === "refresh") return false;
    if (pushState) window.location.assign(href);
    else window.location.reload();
    return false;
  }

  window.addEventListener("pair-overlay:navigate", (evt) => {
    const href = evt?.detail?.href;
    if (typeof href !== "string" || !href) return;
    const dest = new URL(href, window.location.origin);
    if (dest.origin !== window.location.origin) return;
    const parsed = parseSameSessionRoute(dest.pathname);
    if (!parsed) return;
    evt.preventDefault();
    closeAllPops();
    const samePage =
      dest.pathname === window.location.pathname &&
      dest.search === window.location.search;
    if (samePage && dest.hash && focusProposalFromHash(dest.hash)) {
      window.history.replaceState(window.history.state, "", dest.pathname + dest.search + dest.hash);
      window.dispatchEvent(new CustomEvent("pair-overlay:nav-pending", { detail: { pending: false } }));
      return;
    }
    void navigateInPlace(dest.pathname + dest.search + dest.hash, parsed);
  });

  window.addEventListener("popstate", () => {
    const parsed = parseSameSessionRoute(window.location.pathname);
    if (parsed) {
      void navigateInPlace(
        window.location.pathname + window.location.search + window.location.hash,
        parsed,
        "popstate",
      );
      return;
    }
    window.location.reload();
  });

  ${SHELL_CLIENT_DISMISS_SCRIPT}

  document.addEventListener("change", (evt) => {
    handleProposalChange(evt.target);
  });

  document.addEventListener("click", (evt) => {
    const target = evt.target instanceof Element ? evt.target : null;
    if (!target) return;

    const verBtn = target.closest(".pair-nav-ver");
    if (verBtn instanceof HTMLButtonElement) {
      evt.preventDefault();
      closeAllPops();
      toggleNavVersionList(verBtn);
      return;
    }

    const navLink = target.closest(
      ".pair-nav-item, .pair-nav-ver-link, #pairRoundPop a, a.pair-prog-link, a.pg-foot-link",
    );
    if (
      navLink instanceof HTMLAnchorElement &&
      evt.button === 0 &&
      !evt.metaKey &&
      !evt.ctrlKey &&
      !evt.shiftKey &&
      !evt.altKey &&
      (!navLink.target || navLink.target === "_self") &&
      !navLink.hasAttribute("download")
    ) {
      const dest = new URL(navLink.href, window.location.origin);
      if (dest.origin === window.location.origin) {
        const parsed = parseSameSessionRoute(dest.pathname);
        if (parsed) {
          evt.preventDefault();
          closeAllPops();
          void navigateInPlace(dest.pathname + dest.search + dest.hash, parsed);
          return;
        }
      }
    }

    const downloadLink = target.closest(".pair-pop a[download]");
    if (downloadLink) {
      closeAllPops();
      return;
    }

    if (target.closest(".pair-scrim") && app) {
      setRailCollapsed(true, false);
      return;
    }

    const openBtn = target.closest("[data-open]");
    if (openBtn) {
      const key = openBtn.dataset.open;
      if (key) setOpenPop(key);
      return;
    }

    if (handleWorkUiClick(target)) {
      return;
    }

    if (handleProposalClick(target)) {
      return;
    }

    if (!target.closest(".pair-prop-split")) {
      closeProposalMenus(false);
    }

    if (!target.closest(".pair-pop")) {
      closeAllPops();
    }
  });

  window.addEventListener("pair-overlay:feedback-sent", () => {
    const workPath = "/s/" + encodeURIComponent(BOOT.sessionId) + "/work";
    if (window.location.pathname !== workPath) {
      void navigateInPlace(workPath, { view: "work" });
    } else {
      void navigateInPlace(workPath, { view: "work" }, "refresh");
    }
  });

  ${SHELL_CLIENT_KEYS_SCRIPT}

  ${SHELL_CLIENT_LIVE_SCRIPT}
})();
</script>`;
}
