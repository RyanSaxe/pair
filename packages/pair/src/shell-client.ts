import { SHELL_CLIENT_EDGES_SCRIPT } from "./shell-client-edges.ts";
import { SHELL_CLIENT_NEW_WORK_SCRIPT } from "./shell-client-new-work.ts";
import {
  SHELL_CLIENT_CHROME_SCRIPT,
  SHELL_CLIENT_KEYS_SCRIPT,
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

  function isMobileViewport() {
    return window.innerWidth <= MOBILE_BREAKPOINT;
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

  function syncDockHiddenForRail(collapsed) {
    const isOpen = isMobileViewport() && !collapsed;
    document.documentElement.toggleAttribute("data-pair-sidebar-open", isOpen);
    document.documentElement.dataset.pairHostDrawerOpen = isOpen
      ? "true"
      : "false";
    window.dispatchEvent(
      new CustomEvent("pair:host-drawer", {
        detail: { open: isOpen },
      }),
    );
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
    openPop = null;
    for (const el of Object.values(popMap)) {
      if (el && !el.hidden) el.hidden = true;
    }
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

  const initialCollapsed = isMobileViewport() ? true : readStoredSidebarClosed();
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

  window.addEventListener("resize", () => {
    closeProposalMenus(false);
    if (!app) return;
    if (!isMobileViewport() && root.dataset.sidebar === "open") {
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

  function unmountTsxRoot() {
    const existing = window.__PAIR_TSX_ROOT__;
    if (existing && typeof existing.unmount === "function") {
      try {
        existing.unmount();
      } catch {}
    }
    window.__PAIR_TSX_ROOT__ = null;
  }

  function mountTsxModule(opts) {
    const { rootEl, modules, navSeq, pageData } = opts;
    try {
      if (modules.error) throw modules.error;
      const [reactMod, domMod, pageMod] = modules;
      const View = pageMod.default || pageMod.Artifact || pageMod.App;
      if (typeof View !== "function") {
        throw new Error("TSX page must export a default React component.");
      }
      const { Component: ReactComponent, createElement } = reactMod;
      class PageErrorBoundary extends ReactComponent {
        constructor(props) {
          super(props);
          this.state = { error: null };
        }
        componentDidMount() {
          if (navSeq === activeNavSeq) opts.restoreScroll();
        }
        static getDerivedStateFromError(error) {
          return { error };
        }
        render() {
          if (this.state.error) {
            const msg =
              this.state.error instanceof Error
                ? this.state.error.stack || this.state.error.message
                : String(this.state.error);
            return createElement(
              "section",
              { className: "pk-callout", "data-tone": "danger" },
              createElement("div", { className: "pk-callout-title" }, "Page runtime error"),
              createElement("pre", { className: "pk-error-pre" }, msg),
            );
          }
          return this.props.children;
        }
      }
      const reactRoot = domMod.createRoot(rootEl);
      window.__PAIR_TSX_ROOT__ = reactRoot;
      const resolvedData =
        pageData !== undefined && pageData !== null ? pageData : {};
      reactRoot.render(
        createElement(
          PageErrorBoundary,
          null,
          createElement(View, { data: resolvedData }),
        ),
      );
    } catch (err) {
      if (navSeq !== activeNavSeq || !rootEl.isConnected) return;
      const msg = err instanceof Error ? err.stack || err.message : String(err);
      const box = document.createElement("section");
      box.className = "pk-callout";
      box.dataset.tone = "danger";
      const title = document.createElement("div");
      title.className = "pk-callout-title";
      title.textContent = "Page runtime error";
      const pre = document.createElement("pre");
      pre.className = "pk-error-pre";
      pre.textContent = msg;
      box.append(title, pre);
      rootEl.replaceChildren(box);
    }
  }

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
    for (const badge of navEl.querySelectorAll("[data-new-badge]")) {
      const pageId = badge.getAttribute("data-new-badge");
      const link = badge.closest(".pair-nav-item");
      if (
        (pageId && seen.has(pageId)) ||
        (link && link.getAttribute("aria-current") === "page")
      ) {
        badge.remove();
      }
    }
  }

  ${SHELL_CLIENT_WORK_SCRIPT}

  ${SHELL_CLIENT_NEW_WORK_SCRIPT}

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
      roundPop.innerHTML = data.roundPopHtml;
    }
    syncPastRoundBanner(isSnapshot, data.round, data.latestRound);
  }

  function syncNavChrome(data) {
    if (!navEl) return;
    if (typeof data.navHtml === "string") {
      navEl.innerHTML = data.navHtml;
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
  ensureMobileRailCloseButton();
  syncPastRoundBanner(
    BOOT.round !== BOOT.latestRound,
    BOOT.round,
    BOOT.latestRound,
  );
  initWorkView({ fresh: true });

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
    const pageId = data.pageId || parsed.page || "";
    const pageData =
      data.data !== undefined && data.data !== null ? data.data : {};

    const previousTop = window.scrollY;
    scrollPositions.set(displayedEntry, previousTop);
    if (opts.popstate) displayedEntry = window.history.state?.pairEntry ?? 0;
    function restoreScroll() {
      if (opts.href.includes("#")) return;
      const nextTop = opts.preserveScroll
        ? previousTop
        : opts.popstate
          ? (scrollPositions.get(displayedEntry) ?? 0)
          : 0;
      window.scrollTo(0, nextTop);
    }

    unmountTsxRoot();
    syncReadonlyState(isSnapshot);
    syncPairJsonScript(
      "__pair_snapshot_inputs__",
      isSnapshot ? data.snapshotInputs || {} : null,
    );
    syncPairJsonScript("__pair_data__", pageData);
    currentPageDataJson = JSON.stringify(pageData);
    currentTsxModuleUrl =
      data.tsxModuleUrl && !data.tsxCompileError ? data.tsxModuleUrl : null;

    syncTailwindCss(
      typeof data.tailwindCss === "string" ? data.tailwindCss : "",
    );
    if (pageId) docEl.setAttribute("data-pair-page-id", pageId);
    else docEl.removeAttribute("data-pair-page-id");

    docEl.innerHTML = data.html;
    if (modules) {
      let tsxRoot = docEl.querySelector("#__pair_tsx_root__");
      if (!tsxRoot) {
        tsxRoot = document.createElement("div");
        tsxRoot.id = "__pair_tsx_root__";
        tsxRoot.dataset.tsxPage = "1";
        docEl.replaceChildren(tsxRoot);
      }
      if (pageId) tsxRoot.setAttribute("data-pair-page-id", pageId);
      mountTsxModule({
        rootEl: tsxRoot,
        modules,
        restoreScroll,
        navSeq: opts.navSeq,
        pageData,
      });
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

    if (!modules) restoreScroll();

    if (!opts.fromSse && isMobileViewport() && !isRailCollapsed()) {
      setRailCollapsed(true, false);
    }

    const isPastRev = Boolean(
      data.outline &&
        typeof data.outline.currentRevision === "number" &&
        typeof data.outline.latestRevision === "number" &&
        data.outline.currentRevision < data.outline.latestRevision,
    );
    const isReadOnly = isSnapshot || isPastRev;
    const isWorkRoute =
      typeof data.route === "string" &&
      (data.route.endsWith("/work") || data.route.includes("/work?"));
    const cfg = window.__PAIR_OVERLAY_CONFIG__;
    if (cfg && typeof cfg === "object") {
      cfg.revision = data.round;
      cfg.readOnlyNotes = isReadOnly;
      cfg.suppressStatusPill = isWorkRoute;
      cfg.outline = data.outline || undefined;
    }
    window.dispatchEvent(
      new CustomEvent("pair-overlay:route-changed", {
        detail: {
          route: data.route,
          round: data.round,
          isSnapshot,
          readOnlyNotes: isReadOnly,
          suppressStatusPill: isWorkRoute,
          outline: data.outline || null,
        },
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
    }, 120);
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
      }
    }
    if (controller.signal.aborted) return false;
    if (mode === "refresh") return false;
    if (pushState) window.location.assign(href);
    else window.location.reload();
    return false;
  }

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

  window.addEventListener(
    "pointerdown",
    (evt) => {
      if (openPop === null && !hasOpenProposalMenu()) return;
      if (isInsideOpenPopOrTrigger(evt.target)) return;
      evt.preventDefault();
      evt.stopPropagation();
      evt.stopImmediatePropagation();
      closeAllPops();
      armOutsideClickSwallow();
    },
    true,
  );

  window.addEventListener(
    "click",
    (evt) => {
      if (swallowNextOutsideClick) {
        clearOutsideClickSwallow();
        evt.preventDefault();
        evt.stopPropagation();
        evt.stopImmediatePropagation();
        return;
      }
      if (openPop === null && !hasOpenProposalMenu()) return;
      if (isInsideOpenPopOrTrigger(evt.target)) return;
      evt.preventDefault();
      evt.stopPropagation();
      evt.stopImmediatePropagation();
      closeAllPops();
    },
    true,
  );

  window.addEventListener(
    "keydown",
    (evt) => {
      if (evt.key === "Escape") {
        if (openPop !== null) {
          evt.preventDefault();
          evt.stopPropagation();
          evt.stopImmediatePropagation();
          closeAllPops();
          return;
        }
        if (hasOpenProposalMenu()) {
          evt.preventDefault();
          evt.stopPropagation();
          evt.stopImmediatePropagation();
          closeProposalMenus(true);
        }
        return;
      }
      handleProposalKeydown(evt);
    },
    true,
  );

  document.addEventListener("change", (evt) => {
    handleProposalChange(evt.target);
  });

  function toggleNavVersionList(verBtn) {
    if (!navEl) return;
    const controlsId = verBtn.getAttribute("aria-controls") || "";
    const group = verBtn.closest(".pair-nav-group");
    const list =
      (controlsId ? document.getElementById(controlsId) : null) ||
      (group ? group.querySelector(".pair-nav-vers") : null);
    if (!list) return;
    const nextExpanded = verBtn.getAttribute("aria-expanded") !== "true";
    for (const btn of navEl.querySelectorAll(".pair-nav-ver")) {
      btn.setAttribute("aria-expanded", "false");
    }
    for (const ol of navEl.querySelectorAll(".pair-nav-vers")) {
      ol.hidden = true;
    }
    if (nextExpanded) {
      verBtn.setAttribute("aria-expanded", "true");
      list.hidden = false;
    }
  }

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

    const backLatestBtn = target.closest("[data-pair-back-latest]");
    if (backLatestBtn instanceof HTMLButtonElement) {
      evt.preventDefault();
      closeAllPops();
      const latestHref = resolveLatestRoundHref();
      const parsedLatest = parseSameSessionRoute(latestHref);
      if (parsedLatest) {
        void navigateInPlace(latestHref, parsedLatest);
      } else {
        window.location.assign(latestHref);
      }
      return;
    }

    if (
      (target.closest(".pair-scrim") || target.closest(".pair-rail-close")) &&
      app
    ) {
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
