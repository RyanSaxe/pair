export interface ShellClientBootstrap {
  readonly sessionId: string;
  readonly round: number;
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
  const popMap = {
    session: document.getElementById("pairSessionPop"),
    round: document.getElementById("pairRoundPop"),
  };

  let openPop = null;
  let swallowNextOutsideClick = false;
  let swallowResetTimer = null;
  let activeNavSeq = 0;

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

  function pushOverlayStatus(key, tone, text) {
    const detail = { key, kind: "event", tone, text };
    const api = window.__PAIR_OVERLAY_API__;
    if (api && typeof api.pushStatus === "function") {
      api.pushStatus(detail);
      return;
    }
    window.dispatchEvent(
      new CustomEvent("pair-overlay:push-status", { detail }),
    );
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
  }

  const initialCollapsed = isMobileViewport() ? true : readStoredSidebarClosed();
  setRailCollapsed(initialCollapsed, false);

  document.addEventListener("DOMContentLoaded", () => {
    const collapsed = isRailCollapsed();
    syncDockSidebarActive(!collapsed);
    syncDockHiddenForRail(collapsed);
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
  }

  installEdges();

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

  function syncRoundChrome(data) {
    BOOT.round = data.round;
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
  }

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

    syncNavChrome(data);
    syncRoundChrome(data);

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
    }
    window.dispatchEvent(
      new CustomEvent("pair-overlay:route-changed", {
        detail: { route: data.route, round: data.round },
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
        pushOverlayStatus("proposal-error", "warn", "Could not update proposal");
        return;
      }
      if (action === "toggle-plan") {
        pushOverlayStatus(
          "proposal-plan-first",
          "neutral",
          planItFirst ? "Plan it first enabled" : "Plan it first disabled",
        );
        return;
      }
      const parsed = parseSameSessionRoute(window.location.pathname) || { view: "work" };
      const ok = await navigateInPlace(window.location.pathname, parsed, false);
      if (ok) {
        pushOverlayStatus("proposal-saved", "ok", "Proposal updated");
      }
    } catch {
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

    const collapseBtn = target.closest('[data-act="collapse"]');
    if (collapseBtn && app) {
      setRailCollapsed(!isRailCollapsed(), true);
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

  document.addEventListener("keydown", (evt) => {
    if (evt.key === "Escape") {
      closeAllPops();
    }
  });
})();
</script>`;
}
