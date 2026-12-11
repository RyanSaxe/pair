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
  readonly roundProgress?: RoundProgressSummary | null;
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
    roundProgress: bootstrap.roundProgress ?? null,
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
  const goLatestEl = document.getElementById("pairGoLatest");
  const goLatestSepEl = document.getElementById("pairGoLatestSep");
  const exportRoundEl = document.getElementById("pairExportRound");
  const popMap = {
    session: document.getElementById("pairSessionPop"),
    round: document.getElementById("pairRoundPop"),
  };

  let openPop = null;
  let swallowNextOutsideClick = false;
  let swallowResetTimer = null;
  let activeNavSeq = 0;
  let roundProgress = BOOT.roundProgress || null;
  let roundProgressPushed = false;

  function isMobileViewport() {
    return window.innerWidth <= MOBILE_BREAKPOINT;
  }

  function isInsideOpenPopOrTrigger(target) {
    if (!(target instanceof Element)) return false;
    return Boolean(target.closest(".pair-pop") || target.closest("[data-open]"));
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
    const hidden = isMobileViewport() && !collapsed;
    const api = window.__PAIR_OVERLAY_API__;
    if (api && typeof api.setDockHidden === "function") {
      api.setDockHidden(hidden);
      return;
    }
    window.dispatchEvent(
      new CustomEvent("pair-overlay:set-dock-hidden", {
        detail: { hidden },
      }),
    );
  }

  function syncDockSidebarActive(active) {
    const api = window.__PAIR_OVERLAY_API__;
    if (api && typeof api.setDockActionActive === "function") {
      api.setDockActionActive("pair-sidebar", active);
      return;
    }
    window.dispatchEvent(
      new CustomEvent("pair-overlay:set-dock-action", {
        detail: { id: "pair-sidebar", active },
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

  function closeAllPops() {
    openPop = null;
    for (const el of Object.values(popMap)) {
      if (el) el.hidden = true;
    }
  }

  function setOpenPop(key) {
    openPop = openPop === key ? null : key;
    for (const [k, el] of Object.entries(popMap)) {
      if (el) el.hidden = openPop !== k;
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
    syncDockSidebarActive(!collapsed);
    syncDockHiddenForRail(collapsed);
    syncCollapsedRailProgress(collapsed);
  }

  const initialCollapsed = isMobileViewport() ? true : readStoredSidebarClosed();
  setRailCollapsed(initialCollapsed, false);

  document.addEventListener("DOMContentLoaded", () => {
    const collapsed = isRailCollapsed();
    syncDockSidebarActive(!collapsed);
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
    if (!app) return;
    if (!isMobileViewport() && root.dataset.sidebar === "open") {
      setRailCollapsed(readStoredSidebarClosed(), false);
      return;
    }
    const collapsed = isRailCollapsed();
    app.classList.toggle("collapsed", collapsed);
    syncDockSidebarActive(!collapsed);
    syncDockHiddenForRail(collapsed);
    syncCollapsedRailProgress(collapsed);
  });

  /* Bounded centered frame draggable edge grips (pair 0.6.3) */
  const pageEdge = {
    key: "pair:page-width",
    variable: "--page-width",
    rest: 1160,
  };
  const sidebarEdge = {
    key: "pair:sidebar-width",
    variable: "--sidebar-saved",
    rest: 224,
  };
  const SIDEBAR_WIDEST = 400;
  const SNAP_PX = 24;
  const TAB_ROOM_PX = 6;

  function clamped(width, min, max) {
    return Math.min(max, Math.max(min, Math.round(width)));
  }

  function pageWidthAt(x, windowWidth) {
    if (x <= SNAP_PX || x >= windowWidth - SNAP_PX) return windowWidth;
    return clamped(2 * Math.abs(x - windowWidth / 2), pageEdge.rest, windowWidth);
  }

  function sidebarWidthAt(x, bodyLeft) {
    return clamped(x - bodyLeft, sidebarEdge.rest, SIDEBAR_WIDEST);
  }

  function savedPageWidth() {
    try {
      const value = Number(window.localStorage.getItem(pageEdge.key));
      return Number.isInteger(value) && value >= pageEdge.rest + 1 ? value : null;
    } catch {
      return null;
    }
  }

  function saveEdgeWidth(edge, width) {
    try {
      if (width === edge.rest) window.localStorage.removeItem(edge.key);
      else window.localStorage.setItem(edge.key, String(width));
    } catch {}
  }

  function applyEdgeWidth(edge, width) {
    if (width === edge.rest) root.style.removeProperty(edge.variable);
    else root.style.setProperty(edge.variable, width + "px");
  }

  function keepPlace() {
    const pane = document.querySelector(".pair-scroll");
    if (!pane) return () => {};
    const middle = pane.getBoundingClientRect().top + pane.clientHeight / 2;
    const tsxPage = document.querySelector("#__pair_tsx_root__ .pk-page");
    const blocks = tsxPage
      ? Array.from(tsxPage.children)
      : Array.from(document.querySelectorAll(".pair-doc > *"));
    const block = blocks.find(
      (child) => child.getBoundingClientRect().bottom > middle,
    );
    if (!block) return () => {};
    const top = block.getBoundingClientRect().top;
    return () => {
      pane.scrollTop += block.getBoundingClientRect().top - top;
    };
  }

  function installGrip(grip, options) {
    if (!grip) return;
    const { kind, edge, widthAt, setWidth } = options;
    grip.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      grip.setPointerCapture(event.pointerId);
      grip.classList.add("active");
      root.dataset.edgeDrag = kind;
      let width = null;
      const restore = keepPlace();
      const move = (moveEvent) => {
        if (width === null && moveEvent.clientX === event.clientX) return;
        width = widthAt(moveEvent.clientX);
        setWidth(width);
        restore();
      };
      grip.addEventListener("pointermove", move);
      grip.addEventListener(
        "lostpointercapture",
        () => {
          grip.removeEventListener("pointermove", move);
          grip.classList.remove("active");
          delete root.dataset.edgeDrag;
          if (width !== null) saveEdgeWidth(edge, width);
        },
        { once: true },
      );
    });
    grip.addEventListener("dblclick", () => {
      const restore = keepPlace();
      root.dataset.edgeDrag = kind;
      setWidth(edge.rest);
      root.getBoundingClientRect();
      restore();
      delete root.dataset.edgeDrag;
      saveEdgeWidth(edge, edge.rest);
    });
  }

  function installEdges() {
    let pageWidth = savedPageWidth() ?? pageEdge.rest;
    const syncFull = () => {
      root.toggleAttribute(
        "data-page-full",
        window.innerWidth - pageWidth < TAB_ROOM_PX,
      );
    };
    const setPageWidth = (width) => {
      pageWidth = width;
      applyEdgeWidth(pageEdge, width);
      syncFull();
    };
    syncFull();
    window.addEventListener("resize", syncFull);
    for (const side of ["left", "right"]) {
      installGrip(document.querySelector(".pair-grip." + side), {
        kind: "page",
        edge: pageEdge,
        widthAt: (x) => pageWidthAt(x, window.innerWidth),
        setWidth: setPageWidth,
      });
    }
    installGrip(document.querySelector(".pair-grip.side"), {
      kind: "side",
      edge: sidebarEdge,
      widthAt: (x) => {
        const left = appBody ? appBody.getBoundingClientRect().left : 0;
        return sidebarWidthAt(x, left);
      },
      setWidth: (width) => applyEdgeWidth(sidebarEdge, width),
    });
    return () => {
      const restore = keepPlace();
      root.dataset.edgeDrag = "page";
      setPageWidth(pageEdge.rest);
      applyEdgeWidth(sidebarEdge, sidebarEdge.rest);
      root.getBoundingClientRect();
      restore();
      delete root.dataset.edgeDrag;
      saveEdgeWidth(pageEdge, pageEdge.rest);
      saveEdgeWidth(sidebarEdge, sidebarEdge.rest);
    };
  }

  const resetLayoutWidths = installEdges();

  function triggerRoundExport() {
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

  async function mountTsxModule(rootEl, moduleUrl, navSeq) {
    try {
      const [reactMod, domMod, pageMod] = await Promise.all([
        import("react"),
        import("react-dom/client"),
        import(moduleUrl),
      ]);
      if (navSeq !== activeNavSeq || !rootEl.isConnected) return;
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
      reactRoot.render(
        createElement(PageErrorBoundary, null, createElement(View, { data: {} })),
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

  /* Live elapsed and relative timestamps on Work & in-progress page cards */
  function formatElapsedMs(ms) {
    const safe = Math.max(0, ms);
    if (safe < 1000) return "< 1s";
    const totalSec = Math.round(safe / 1000);
    if (totalSec < 60) return totalSec + "s";
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    if (mins < 60) return secs === 0 ? mins + "m" : mins + "m " + secs + "s";
    const hours = Math.floor(mins / 60);
    const remMins = mins % 60;
    return remMins === 0 ? hours + "h" : hours + "h " + remMins + "m";
  }

  function formatRelAge(iso, nowMs) {
    const parsed = Date.parse(iso);
    if (Number.isNaN(parsed)) return "";
    const deltaSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
    if (deltaSec < 5) return "just now";
    if (deltaSec < 60) return deltaSec + "s ago";
    const mins = Math.floor(deltaSec / 60);
    if (mins < 60) return mins + "m ago";
    const hours = Math.floor(mins / 60);
    if (hours < 24) return hours + "h ago";
    return Math.floor(hours / 24) + "d ago";
  }

  function tickLiveTimes() {
    const nowMs = Date.now();
    for (const el of document.querySelectorAll("[data-started-at]")) {
      const iso = el.getAttribute("data-started-at");
      const start = iso ? Date.parse(iso) : NaN;
      if (!Number.isNaN(start)) {
        el.textContent = formatElapsedMs(nowMs - start);
      }
    }
    for (const el of document.querySelectorAll("[data-rel-at]")) {
      const iso = el.getAttribute("data-rel-at");
      if (iso) {
        el.textContent = formatRelAge(iso, nowMs);
      }
    }
  }

  setInterval(() => {
    if (
      document.querySelector("[data-started-at], [data-rel-at]")
    ) {
      tickLiveTimes();
    }
  }, 1000);

  function syncRoundChrome(data) {
    BOOT.round = data.round;
    BOOT.latestRound = data.latestRound;
    const isSnapshot = Boolean(data.isSnapshot);
    if (roundNumEl) roundNumEl.textContent = "Round " + data.round;
    if (roundMetaEl && typeof data.roundLabel === "string") {
      roundMetaEl.textContent = data.roundLabel;
    }
    if (roundBtn) roundBtn.classList.toggle("is-snapshot", isSnapshot);
    if (snapshotBadgeEl) snapshotBadgeEl.hidden = !isSnapshot;
    if (goLatestEl) {
      goLatestEl.hidden = !isSnapshot;
      const titleEl = goLatestEl.querySelector(".pair-t");
      if (titleEl) {
        titleEl.textContent = "Go to Latest (Round " + data.latestRound + ")";
      }
    }
    if (goLatestSepEl) goLatestSepEl.hidden = !isSnapshot;
    if (exportRoundEl) {
      exportRoundEl.href =
        "/api/pair/sessions/" +
        encodeURIComponent(BOOT.sessionId) +
        "/export?round=" +
        data.round;
      exportRoundEl.setAttribute(
        "download",
        BOOT.sessionId + "-round-" + data.round + ".html",
      );
    }
    const roundPop = popMap.round;
    if (roundPop) {
      for (const row of roundPop.querySelectorAll("[data-round]")) {
        const chk = row.querySelector(".chk");
        if (chk) chk.hidden = Number(row.dataset.round) !== data.round;
      }
    }
  }

  function syncNavChrome(data) {
    if (!navEl) return;
    if (typeof data.navHtml === "string") {
      navEl.innerHTML = data.navHtml;
    }
    for (const item of navEl.querySelectorAll(".pair-nav-item")) {
      const itemPath = new URL(item.getAttribute("href") || "", window.location.origin).pathname;
      if (itemPath === data.route) item.setAttribute("aria-current", "page");
      else item.removeAttribute("aria-current");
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

  async function navigateInPlace(href, parsed, pushState) {
    const navSeq = ++activeNavSeq;
    const params = new URLSearchParams();
    params.set("view", parsed.view);
    if (parsed.page) params.set("page", parsed.page);
    if (parsed.round) params.set("round", String(parsed.round));
    const apiUrl =
      "/api/pair/sessions/" +
      encodeURIComponent(BOOT.sessionId) +
      "/view?" +
      params.toString();

    let data;
    try {
      const res = await fetch(apiUrl, {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      data = await res.json();
    } catch {
      if (navSeq !== activeNavSeq) return false;
      if (pushState) window.location.assign(href);
      else window.location.reload();
      return false;
    }

    if (navSeq !== activeNavSeq) return false;
    const docEl = document.querySelector(".pair-doc");
    if (!docEl) {
      if (pushState) window.location.assign(href);
      else window.location.reload();
      return false;
    }

    unmountTsxRoot();
    docEl.innerHTML = data.html;
    if (data.tsxModuleUrl && !data.tsxCompileError) {
      let tsxRoot = docEl.querySelector("#__pair_tsx_root__");
      if (!tsxRoot) {
        tsxRoot = document.createElement("div");
        tsxRoot.id = "__pair_tsx_root__";
        tsxRoot.dataset.tsxPage = "1";
        docEl.replaceChildren(tsxRoot);
      }
      void mountTsxModule(tsxRoot, data.tsxModuleUrl, navSeq);
    }

    if (
      !data.isSnapshot &&
      parsed.view === "page" &&
      parsed.page &&
      !docEl.querySelector(".pair-loading-card")
    ) {
      markPageSeen(parsed.page, data.latestRound);
    }
    syncRoundChrome(data);
    syncNavChrome(data);
    roundProgress = data.roundProgress || null;
    syncCollapsedRailProgress(isRailCollapsed());
    tickLiveTimes();

    if (typeof data.documentTitle === "string") {
      document.title = data.documentTitle;
    }
    if (pushState && window.location.pathname !== data.route) {
      window.history.pushState({ route: data.route }, "", data.route);
    }

    const scrollEl = document.querySelector(".pair-scroll");
    if (scrollEl) scrollEl.scrollTop = 0;

    if (isMobileViewport() && !isRailCollapsed()) {
      setRailCollapsed(true, false);
    }

    const cfg = window.__PAIR_OVERLAY_CONFIG__;
    if (cfg && typeof cfg === "object") {
      cfg.revision = data.round;
      cfg.readOnlyNotes = Boolean(data.isSnapshot);
    }
    window.dispatchEvent(
      new CustomEvent("pair-overlay:route-changed", {
        detail: {
          route: data.route,
          round: data.round,
          isSnapshot: Boolean(data.isSnapshot),
          readOnlyNotes: Boolean(data.isSnapshot),
        },
      }),
    );
    return true;
  }

  window.addEventListener("popstate", () => {
    const parsed = parseSameSessionRoute(window.location.pathname);
    if (parsed) {
      void navigateInPlace(window.location.pathname, parsed, false);
      return;
    }
    window.location.reload();
  });

  window.addEventListener(
    "pointerdown",
    (evt) => {
      if (openPop === null) return;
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
      if (openPop === null) return;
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
      if (evt.key === "Escape" && openPop !== null) {
        evt.preventDefault();
        evt.stopPropagation();
        evt.stopImmediatePropagation();
        closeAllPops();
      }
    },
    true,
  );

  async function sendProposalAction(card, action, planItFirst) {
    const propId = card.dataset.proposal;
    if (!propId) return;
    const body = {};
    if (action) body.action = action;
    if (typeof planItFirst === "boolean") body.planItFirst = planItFirst;
    const revertToggle = () => {
      if (action !== "toggle-plan" || typeof planItFirst !== "boolean") return;
      const toggle = card.querySelector("[data-proposal-plan-first]");
      if (toggle) {
        toggle.setAttribute("aria-checked", String(!planItFirst));
        toggle.dataset.proposalPlanFirst = String(!planItFirst);
      }
    };
    try {
      const res = await fetch(
        "/api/pair/sessions/" +
          encodeURIComponent(BOOT.sessionId) +
          "/proposals/" +
          encodeURIComponent(propId) +
          "/action",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      if (!res.ok) {
        revertToggle();
        pushOverlayStatus("proposal-error", "warn", "Could not update proposal");
        return;
      }
      if (action === "toggle-plan") {
        return;
      }
      const parsed = parseSameSessionRoute(window.location.pathname) || { view: "work" };
      await navigateInPlace(window.location.pathname, parsed, false);
    } catch {
      revertToggle();
      pushOverlayStatus("proposal-error", "warn", "Could not update proposal");
    }
  }

  document.addEventListener("click", (evt) => {
    const target = evt.target instanceof Element ? evt.target : null;
    if (!target) return;

    const navLink = target.closest(".pair-nav-item, #pairRoundPop a");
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
          void navigateInPlace(dest.pathname, parsed, true);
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

    const planToggle = target.closest("[data-proposal-plan-first]");
    if (planToggle) {
      const card = planToggle.closest("[data-proposal]");
      if (card) {
        const nextChecked = planToggle.getAttribute("aria-checked") !== "true";
        planToggle.setAttribute("aria-checked", String(nextChecked));
        planToggle.dataset.proposalPlanFirst = String(nextChecked);
        void sendProposalAction(card, "toggle-plan", nextChecked);
      }
      return;
    }

    const propBtn = target.closest("[data-proposal-action]");
    if (propBtn) {
      const card = propBtn.closest("[data-proposal]");
      const action = propBtn.dataset.proposalAction;
      if (card && action) {
        const toggle = card.querySelector("[data-proposal-plan-first]");
        const planFirst = toggle
          ? toggle.getAttribute("aria-checked") === "true"
          : undefined;
        void sendProposalAction(card, action, planFirst);
      }
      return;
    }

    if (!target.closest(".pair-pop")) {
      closeAllPops();
    }
  });

  window.addEventListener("pair-overlay:feedback-sent", () => {
    const workPath = "/s/" + encodeURIComponent(BOOT.sessionId) + "/work";
    if (window.location.pathname !== workPath) {
      void navigateInPlace(workPath, { view: "work" }, true);
    }
  });

  document.addEventListener("keydown", (evt) => {
    if (evt.key === "Escape") {
      closeAllPops();
    }
  });
})();
</script>`;
}
