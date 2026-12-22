export const SHELL_CLIENT_CHROME_SCRIPT = `
  function resolveLatestRoundHref() {
    const sid = encodeURIComponent(BOOT.sessionId);
    const agreedHref = "/s/" + sid + "/agreed";
    const parsed = parseSameSessionRoute(window.location.pathname);
    if (parsed && parsed.view === "page" && parsed.page && navEl) {
      const samePageLatest =
        "/s/" + sid + "/p/" + encodeURIComponent(parsed.page);
      for (const link of navEl.querySelectorAll(".pair-nav-ver-link")) {
        if (link.getAttribute("href") === samePageLatest) {
          return samePageLatest;
        }
      }
    }
    return agreedHref;
  }

  let lastPastRoundState = { isSnapshot: false, roundNum: 0, latestRoundNum: 0 };

  function navigateToLatestRound() {
    closeAllPops();
    const latestHref = resolveLatestRoundHref();
    const parsedLatest = parseSameSessionRoute(latestHref);
    if (parsedLatest) {
      void navigateInPlace(latestHref, parsedLatest);
    } else {
      window.location.assign(latestHref);
    }
  }

  function syncPastRoundStatus(isSnapshot, roundNum, latestRoundNum) {
    lastPastRoundState = { isSnapshot, roundNum, latestRoundNum };
    const api = window.__PAIR_OVERLAY_API__;
    const payload =
      !isSnapshot || roundNum === latestRoundNum
        ? { key: "pair-past-round", text: "" }
        : {
            key: "pair-past-round",
            kind: "state",
            tone: "warn",
            bypassSuppress: true,
            text: "Round " + roundNum + " · Read only",
            actionLabel: "Round " + latestRoundNum + " →",
            onAction: navigateToLatestRound,
          };
    if (api && typeof api.pushStatus === "function") {
      api.pushStatus(payload);
    } else {
      window.dispatchEvent(
        new CustomEvent("pair-overlay:push-status", { detail: payload }),
      );
    }
  }

  function syncSidebarUnseenBadge(count) {
    const nextBadge = typeof count === "number" && count > 0 ? count : null;
    const api = window.__PAIR_OVERLAY_API__;
    if (api && typeof api.setDockActionBadge === "function") {
      api.setDockActionBadge("pair-sidebar", nextBadge);
    } else {
      window.dispatchEvent(
        new CustomEvent("pair-overlay:set-dock-action", {
          detail: { id: "pair-sidebar", badge: nextBadge },
        }),
      );
    }
  }

  /* Hub-synced seen-page state ("new" badge clearing across desktop & mobile) */
  const serverSeenByRound = new Map();
  if (Array.isArray(BOOT.seenPages) && BOOT.latestRound) {
    serverSeenByRound.set(
      BOOT.latestRound,
      new Set(BOOT.seenPages.filter((item) => typeof item === "string")),
    );
  }

  function seenStorageKey(round) {
    return "pair:seen:" + BOOT.sessionId + ":r" + round;
  }

  function readLocalSeenPages(round) {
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

  function writeLocalSeenPages(round, seen) {
    try {
      window.localStorage.setItem(
        seenStorageKey(round),
        JSON.stringify(Array.from(seen)),
      );
    } catch {}
  }

  function readSeenPages(round) {
    const merged = readLocalSeenPages(round);
    const serverSet = serverSeenByRound.get(round);
    if (serverSet) {
      for (const id of serverSet) merged.add(id);
    }
    return merged;
  }

  function isAutomatedBrowser() {
    return typeof navigator !== "undefined" && navigator.webdriver === true;
  }

  let pendingSeenCleanup = null;

  function clearPendingSeen() {
    if (typeof pendingSeenCleanup === "function") {
      pendingSeenCleanup();
      pendingSeenCleanup = null;
    }
  }

  function persistSeenPagesToHub(round, pageIds) {
    if (isAutomatedBrowser()) return;
    if (!round || !Array.isArray(pageIds) || pageIds.length === 0) return;
    const url =
      "/api/pair/sessions/" + encodeURIComponent(BOOT.sessionId) + "/seen";
    void fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ round, pageIds }),
    })
      .then((res) => res.text())
      .catch(() => {});
  }

  function scheduleHumanSeenPersist(round, pageId) {
    clearPendingSeen();
    if (isAutomatedBrowser()) return;
    let settled = false;
    let timerId = null;

    const commit = () => {
      if (settled) return;
      if (document.visibilityState === "hidden") return;
      settled = true;
      cleanup();
      const serverSet = serverSeenByRound.get(round) || new Set();
      if (!serverSet.has(pageId)) {
        serverSet.add(pageId);
        serverSeenByRound.set(round, serverSet);
        persistSeenPagesToHub(round, [pageId]);
      }
    };

    const startDwell = () => {
      if (settled || timerId !== null) return;
      if (document.visibilityState === "hidden") return;
      timerId = window.setTimeout(commit, 800);
    };

    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        if (timerId !== null) {
          window.clearTimeout(timerId);
          timerId = null;
        }
      } else {
        startDwell();
      }
    };

    const onInteract = () => {
      commit();
    };

    const cleanup = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointerdown", onInteract, true);
      window.removeEventListener("keydown", onInteract, true);
      window.removeEventListener("wheel", onInteract, true);
      window.removeEventListener("scroll", onInteract, true);
      if (pendingSeenCleanup === cleanup) pendingSeenCleanup = null;
    };

    pendingSeenCleanup = cleanup;
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pointerdown", onInteract, { capture: true, passive: true });
    window.addEventListener("keydown", onInteract, { capture: true, passive: true });
    window.addEventListener("wheel", onInteract, { capture: true, passive: true });
    window.addEventListener("scroll", onInteract, { capture: true, passive: true });
    startDwell();
  }

  function applyServerSeenPages(round, pageIds) {
    if (!round || !Array.isArray(pageIds)) return;
    const serverSet = serverSeenByRound.get(round) || new Set();
    for (const id of pageIds) {
      if (typeof id === "string" && id) serverSet.add(id);
    }
    serverSeenByRound.set(round, serverSet);
    writeLocalSeenPages(round, readSeenPages(round));
  }

  function markPageSeen(pageId, round) {
    if (!pageId || !round) return;
    const seen = readSeenPages(round);
    const serverSet = serverSeenByRound.get(round) || new Set();
    const needsServer = !serverSet.has(pageId);
    seen.add(pageId);
    writeLocalSeenPages(round, seen);
    if (needsServer) {
      scheduleHumanSeenPersist(round, pageId);
    }
  }

  function syncLocalSeenPagesToHub(round) {
    if (isAutomatedBrowser() || document.visibilityState === "hidden") return;
    if (!round) return;
    const local = readLocalSeenPages(round);
    if (local.size === 0) return;
    const serverSet = serverSeenByRound.get(round) || new Set();
    const missing = [];
    for (const id of local) {
      if (!serverSet.has(id)) {
        missing.push(id);
        serverSet.add(id);
      }
    }
    if (missing.length > 0) {
      serverSeenByRound.set(round, serverSet);
      persistSeenPagesToHub(round, missing);
    }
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
`.trim();

export const SHELL_CLIENT_KEYS_SCRIPT = `
  function isEditableElement(el) {
    if (!(el instanceof Element)) return false;
    const tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (el instanceof HTMLElement && el.isContentEditable) return true;
    return Boolean(
      el.closest(
        'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
      ),
    );
  }

  function isInteractivePopupTarget(el) {
    if (!(el instanceof Element)) return false;
    return Boolean(
      el.closest(
        '[role="listbox"], [role="option"], [role="menu"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="combobox"][aria-expanded="true"], [data-radix-popper-content-wrapper]',
      ),
    );
  }

  function isVisibleLayerElement(el) {
    if (!(el instanceof Element)) return false;
    if (el.closest('[hidden], [aria-hidden="true"]')) return false;
    if (el.getAttribute("data-state") === "closed") return false;
    return true;
  }

  function hasOpenDialog() {
    const baseDialogSelector =
      'dialog[open], [role="dialog"]:not([hidden]), [aria-modal="true"]:not([hidden])';
    const dialogSelector =
      'dialog[open], dialog:popover-open, [popover]:popover-open, [role="dialog"]:not([hidden]), [aria-modal="true"]:not([hidden])';
    const popupSelector =
      '[data-radix-popper-content-wrapper], [role="listbox"]:not([hidden]), [role="menu"]:not([hidden]), [role="combobox"][aria-expanded="true"]';
    try {
      for (const el of document.querySelectorAll(dialogSelector + ", " + popupSelector)) {
        if (isVisibleLayerElement(el)) return true;
      }
    } catch {
      for (const el of document.querySelectorAll(baseDialogSelector + ", " + popupSelector)) {
        if (isVisibleLayerElement(el)) return true;
      }
    }
    const overlayHost = document.getElementById("__pair_overlay_host__");
    if (overlayHost && overlayHost.shadowRoot) {
      try {
        if (overlayHost.shadowRoot.querySelector(dialogSelector)) return true;
      } catch {
        if (overlayHost.shadowRoot.querySelector(baseDialogSelector)) return true;
      }
    }
    return false;
  }

  function shouldIgnorePageNavKey(evt) {
    if (evt.defaultPrevented || evt.isComposing) return true;
    if (evt.metaKey || evt.ctrlKey || evt.altKey) return true;
    if (openPop !== null || hasOpenProposalMenu()) return true;
    const path = typeof evt.composedPath === "function" ? evt.composedPath() : [];
    for (const node of path) {
      if (typeof ShadowRoot !== "undefined" && node instanceof ShadowRoot) {
        return true;
      }
      if (node instanceof Element && node.shadowRoot) return true;
      if (isEditableElement(node) || isInteractivePopupTarget(node)) return true;
    }
    const active = document.activeElement;
    if (active instanceof Element) {
      if (active.shadowRoot) return true;
      if (isEditableElement(active) || isInteractivePopupTarget(active)) {
        return true;
      }
    }
    return hasOpenDialog();
  }

  function navigatePageStrip(direction, evt) {
    const link = document.querySelector(
      '.pair-doc a.pg-foot-link[data-pg-nav="' + direction + '"]',
    );
    if (!(link instanceof HTMLAnchorElement)) return;
    const dest = new URL(link.href, window.location.origin);
    if (dest.origin !== window.location.origin) return;
    const parsed = parseSameSessionRoute(dest.pathname);
    if (!parsed) return;
    evt.preventDefault();
    closeAllPops();
    void navigateInPlace(dest.pathname + dest.search + dest.hash, parsed);
  }

  function hasNewShellVersion(nextVersion) {
    return Boolean(
      nextVersion && BOOT.shellVersion && nextVersion !== BOOT.shellVersion,
    );
  }

  document.addEventListener("keydown", (evt) => {
    if (evt.key === "Escape") {
      closeAllPops();
      return;
    }
    if (evt.key !== "[" && evt.key !== "]") return;
    if (shouldIgnorePageNavKey(evt)) return;
    navigatePageStrip(evt.key === "[" ? "prev" : "next", evt);
  });
`.trim();

export const SHELL_CLIENT_DISMISS_SCRIPT = `
  function isEventInsideOverlayHost(evt) {
    const host = document.getElementById("__pair_overlay_host__");
    if (!host) return false;
    if (typeof evt.composedPath === "function") {
      if (evt.composedPath().includes(host)) return true;
    }
    return evt.target instanceof Node && host.contains(evt.target);
  }

  window.addEventListener(
    "pointerdown",
    (evt) => {
      clearOutsideClickSwallow();
      if (openPop === null && !hasOpenProposalMenu()) return;
      if (isEventInsideOverlayHost(evt)) {
        closeAllPops();
        return;
      }
      if (isInsideOpenPopOrTrigger(evt.target)) return;
      if (evt.pointerType !== "touch") evt.preventDefault();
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
      if (isEventInsideOverlayHost(evt)) {
        clearOutsideClickSwallow();
        return;
      }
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
          return;
        }
        if (newWorkPanelOpen && !isEventInsideOverlayHost(evt)) {
          evt.preventDefault();
          evt.stopPropagation();
          evt.stopImmediatePropagation();
          setNewWorkPanelOpen(false, false);
          const toggle = document.querySelector("[data-work-new-toggle]");
          if (toggle instanceof HTMLButtonElement) toggle.focus();
          return;
        }
        if (isMobileViewport() && !isRailCollapsed() && !hasOpenDialog()) {
          evt.preventDefault();
          evt.stopPropagation();
          setRailCollapsed(true, false);
        }
        return;
      }
      handleProposalKeydown(evt);
    },
    true,
  );
`.trim();

export const SHELL_CLIENT_TSX_SCRIPT = `
  let pendingTsxStage = null;

  function clearPendingTsxStage() {
    if (!pendingTsxStage) return;
    const prev = pendingTsxStage;
    pendingTsxStage = null;
    if (prev.root && typeof prev.root.unmount === "function") {
      try {
        prev.root.unmount();
      } catch {}
    }
    if (prev.stage && prev.stage.parentNode) prev.stage.remove();
  }

  function unmountTsxRoot() {
    clearPendingTsxStage();
    const existing = window.__PAIR_TSX_ROOT__;
    if (existing && typeof existing.unmount === "function") {
      try {
        existing.unmount();
      } catch {}
    }
    window.__PAIR_TSX_ROOT__ = null;
  }

  function buildTsxErrorCallout(err) {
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
    return box;
  }

  function stageTsxFragment(opts) {
    const { docEl, html, pageId, modules, navSeq, pageData, onCommitted } = opts;
    clearPendingTsxStage();
    const stage = document.createElement("div");
    stage.setAttribute("data-pair-tsx-stage", "1");
    stage.setAttribute("aria-hidden", "true");
    stage.style.cssText =
      "position:fixed;inset:0;visibility:hidden;pointer-events:none;z-index:-1;overflow:hidden";
    stage.innerHTML = html;
    let tsxRoot = stage.querySelector("#__pair_tsx_root__");
    if (!tsxRoot) {
      tsxRoot = document.createElement("div");
      tsxRoot.dataset.tsxPage = "1";
      stage.replaceChildren(tsxRoot);
    } else {
      // Avoid duplicate #__pair_tsx_root__ while staging offscreen alongside
      // the currently visible page; commitStage restores the id on swap.
      tsxRoot.removeAttribute("id");
    }
    if (pageId) tsxRoot.setAttribute("data-pair-page-id", pageId);
    document.body.appendChild(stage);

    const entry = { stage, root: null };
    pendingTsxStage = entry;

    const commitStage = (reactRoot) => {
      if (pendingTsxStage === entry) pendingTsxStage = null;
      if (navSeq !== activeNavSeq || !docEl.isConnected) {
        if (reactRoot && typeof reactRoot.unmount === "function") {
          try {
            reactRoot.unmount();
          } catch {}
        }
        if (stage.parentNode) stage.remove();
        return;
      }
      const prevRoot = window.__PAIR_TSX_ROOT__;
      if (prevRoot && prevRoot !== reactRoot && typeof prevRoot.unmount === "function") {
        try {
          prevRoot.unmount();
        } catch {}
      }
      window.__PAIR_TSX_ROOT__ = reactRoot || null;
      tsxRoot.id = "__pair_tsx_root__";
      docEl.replaceChildren(...Array.from(stage.childNodes));
      if (stage.parentNode) stage.remove();
      onCommitted();
    };

    try {
      if (modules.error) throw modules.error;
      const [reactMod, domMod, pageMod] = modules;
      const View = pageMod.default || pageMod.Artifact || pageMod.App;
      if (typeof View !== "function") {
        throw new Error("TSX page must export a default React component.");
      }
      const { Component: ReactComponent, createElement } = reactMod;
      const reactRoot = domMod.createRoot(tsxRoot);
      entry.root = reactRoot;
      class PageErrorBoundary extends ReactComponent {
        constructor(props) {
          super(props);
          this.state = { error: null };
        }
        componentDidMount() {
          commitStage(reactRoot);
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
      tsxRoot.replaceChildren(buildTsxErrorCallout(err));
      commitStage(null);
    }
  }
`.trim();
