export const SHELL_CLIENT_WORK_SCRIPT = `
  /* Live elapsed and relative timestamps on Work & in-progress page cards (calm minute steps) */
  function formatElapsedMs(ms) {
    const safe = Math.max(0, ms);
    const mins = Math.floor(safe / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return mins + " min";
    const hours = Math.floor(mins / 60);
    const remMins = mins % 60;
    return remMins === 0 ? hours + " h" : hours + " h " + remMins + " min";
  }

  function formatRelAge(iso, nowMs) {
    const parsed = Date.parse(iso);
    if (Number.isNaN(parsed)) return "";
    const mins = Math.floor(Math.max(0, nowMs - parsed) / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return mins + " min ago";
    const hours = Math.floor(mins / 60);
    if (hours < 24) return hours + " h ago";
    return Math.floor(hours / 24) + " d ago";
  }

  function formatCompactRelAge(iso, nowMs) {
    const parsed = Date.parse(iso);
    if (Number.isNaN(parsed)) return "";
    const secs = Math.floor(Math.max(0, nowMs - parsed) / 1000);
    if (secs < 60) return "Just now";
    const mins = Math.floor(secs / 60);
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
        const next = formatElapsedMs(nowMs - start);
        if (el.textContent !== next) el.textContent = next;
      }
    }
    for (const el of document.querySelectorAll("[data-rel-at]")) {
      const iso = el.getAttribute("data-rel-at");
      if (iso) {
        const next = formatRelAge(iso, nowMs);
        if (el.textContent !== next) el.textContent = next;
      }
    }
    for (const el of document.querySelectorAll("[data-rev-rel-at]")) {
      const iso = el.getAttribute("data-rev-rel-at");
      if (iso) {
        const next = formatCompactRelAge(iso, nowMs);
        if (next && el.textContent !== next) el.textContent = next;
      }
    }
  }

  if (document.querySelector("[data-started-at], [data-rel-at], [data-rev-rel-at]")) {
    tickLiveTimes();
  }

  setInterval(() => {
    if (document.querySelector("[data-started-at], [data-rel-at], [data-rev-rel-at]")) {
      tickLiveTimes();
    }
  }, 15000);

  /* Proposal split-button popover, live checkbox labels & action submission */
  const PROPOSAL_PRIMARY_LABELS = {
    here: ["Start here", "Plan here"],
    sub: ["Start sub-session", "Plan in sub-session"],
    agent: ["Start new agent", "Plan with new agent"],
  };

  const PROPOSAL_MENU_COPY = {
    here: [
      ["Start here", "This agent builds it in this session."],
      ["Plan here", "This agent writes the plan in this session."],
    ],
    sub: [
      ["Start a sub-session", "A child agent builds it separately."],
      ["Plan in a sub-session", "A child agent writes the plan separately."],
    ],
    agent: [
      ["Start a new agent", "A fresh agent builds it on its own."],
      [
        "Plan with a new agent",
        "A fresh agent writes the plan on its own.",
      ],
    ],
  };

  function syncProposalPrimaryLabel(card, planFirst) {
    const mainBtn = card.querySelector(".pair-prop-split-main");
    if (mainBtn instanceof HTMLElement) {
      const action = mainBtn.dataset.proposalAction || "here";
      const pair =
        PROPOSAL_PRIMARY_LABELS[action] || PROPOSAL_PRIMARY_LABELS.here;
      mainBtn.textContent = planFirst ? pair[1] : pair[0];
    }
    const idx = planFirst ? 1 : 0;
    for (const row of card.querySelectorAll(
      ".pair-prop-menu [data-proposal-action]",
    )) {
      if (!(row instanceof HTMLElement)) continue;
      const action = row.dataset.proposalAction;
      const copy = action ? PROPOSAL_MENU_COPY[action] : null;
      if (!copy) continue;
      const titleEl = row.querySelector(".pair-t");
      const descEl = row.querySelector(".pair-s");
      if (titleEl) titleEl.textContent = copy[idx][0];
      if (descEl) descEl.textContent = copy[idx][1];
    }
  }

  function getProposalMenuRows(menu) {
    return Array.from(
      menu.querySelectorAll('[role="menuitemradio"], [role="menuitem"]'),
    ).filter((el) => el instanceof HTMLElement);
  }

  let proposalMenuOpenScrollY = 0;

  function closeProposalMenus(returnFocus) {
    let closedAny = false;
    for (const menu of document.querySelectorAll(".pair-prop-menu:not([hidden])")) {
      closedAny = true;
      const split = menu.closest(".pair-prop-split");
      const toggle = split ? split.querySelector("[data-proposal-menu-toggle]") : null;
      menu.hidden = true;
      delete menu.dataset.flip;
      delete menu.dataset.align;
      menu.style.left = "";
      menu.style.right = "";
      if (toggle) toggle.setAttribute("aria-expanded", "false");
      if (returnFocus && toggle instanceof HTMLElement) toggle.focus();
    }
    if (closedAny) {
      syncHostDrawerPins();
      if (typeof flushDeferredSseRefresh === "function") {
        flushDeferredSseRefresh();
      }
    }
  }

  function hasOpenProposalMenu() {
    return Boolean(document.querySelector(".pair-prop-menu:not([hidden])"));
  }

  function readShellViewportBox() {
    const cs = getComputedStyle(root);
    const vv = window.visualViewport;
    const dockBottom = parseFloat(cs.getPropertyValue("--pair-dock-bottom")) || 0;
    const statusBottom =
      parseFloat(cs.getPropertyValue("--pair-status-bottom")) || 0;
    const dockTop = parseFloat(cs.getPropertyValue("--pair-dock-top")) || 0;
    const statusTop = parseFloat(cs.getPropertyValue("--pair-status-top")) || 0;
    return {
      width: vv ? vv.width : window.innerWidth,
      height: vv ? vv.height : window.innerHeight,
      left: vv ? vv.offsetLeft : 0,
      top: vv ? vv.offsetTop : 0,
      bottomClear: Math.max(12, dockBottom + statusBottom + 12),
      topClear: Math.max(12, dockTop + statusTop + 12),
    };
  }

  function openProposalMenu(toggleBtn, focusMode) {
    const split = toggleBtn.closest(".pair-prop-split");
    const menu = split ? split.querySelector(".pair-prop-menu") : null;
    if (!(menu instanceof HTMLElement)) return null;
    closeRailPops();
    closeProposalMenus(false);
    delete menu.dataset.flip;
    delete menu.dataset.align;
    menu.style.left = "";
    menu.style.right = "";
    menu.hidden = false;
    proposalMenuOpenScrollY = window.scrollY;
    const rect = toggleBtn.getBoundingClientRect();
    const splitRect = split ? split.getBoundingClientRect() : rect;
    const menuRect = menu.getBoundingClientRect();
    const menuHeight = menuRect.height || 168;
    const menuWidth = menuRect.width || 300;
    const vp = readShellViewportBox();
    const spaceBelow = vp.top + vp.height - rect.bottom;
    const spaceAbove = rect.top - vp.top;
    if (
      spaceBelow < menuHeight + vp.bottomClear &&
      spaceAbove >= menuHeight + vp.topClear
    ) {
      menu.dataset.flip = "up";
    }
    const minLeft = vp.left + 12;
    const maxLeft = Math.max(minLeft, vp.left + vp.width - menuWidth - 12);
    const clampedLeft = Math.min(maxLeft, Math.max(minLeft, splitRect.right - menuWidth));
    menu.style.left = Math.round(clampedLeft - splitRect.left) + "px";
    menu.style.right = "auto";
    if (clampedLeft <= splitRect.left + 8) {
      menu.dataset.align = "start";
    }
    toggleBtn.setAttribute("aria-expanded", "true");
    syncHostDrawerPins();
    if (focusMode) {
      const rows = getProposalMenuRows(menu);
      if (rows.length > 0) {
        if (focusMode === "last") {
          rows[rows.length - 1].focus();
        } else {
          const checked = rows.find((row) => row.getAttribute("aria-checked") === "true");
          (checked || rows[0]).focus();
        }
      }
    }
    return menu;
  }

  function toggleProposalMenu(toggleBtn) {
    const split = toggleBtn.closest(".pair-prop-split");
    const menu = split ? split.querySelector(".pair-prop-menu") : null;
    if (!(menu instanceof HTMLElement)) return;
    if (!menu.hidden) {
      closeProposalMenus(false);
      return;
    }
    openProposalMenu(toggleBtn, null);
  }

  function handleProposalKeydown(evt) {
    const key = evt.key;
    if (
      key !== "ArrowDown" &&
      key !== "ArrowUp" &&
      key !== "Home" &&
      key !== "End"
    ) {
      return false;
    }
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return false;

    const toggle = active.closest("[data-proposal-menu-toggle]");
    if (toggle instanceof HTMLElement) {
      const split = toggle.closest(".pair-prop-split");
      const menu = split ? split.querySelector(".pair-prop-menu") : null;
      if (!(menu instanceof HTMLElement)) return false;
      if (key === "ArrowDown" || key === "ArrowUp") {
        evt.preventDefault();
        evt.stopPropagation();
        if (menu.hidden) {
          openProposalMenu(toggle, key === "ArrowUp" ? "last" : "first");
        } else {
          const rows = getProposalMenuRows(menu);
          if (rows.length > 0) {
            const targetRow =
              key === "ArrowUp"
                ? rows[rows.length - 1]
                : rows.find((row) => row.getAttribute("aria-checked") === "true") ||
                  rows[0];
            targetRow.focus();
          }
        }
        return true;
      }
      return false;
    }

    const menu = active.closest(".pair-prop-menu");
    if (!(menu instanceof HTMLElement) || menu.hidden) return false;
    const rows = getProposalMenuRows(menu);
    if (rows.length === 0) return false;
    evt.preventDefault();
    evt.stopPropagation();
    const currentIndex = rows.indexOf(active);
    let nextIndex = 0;
    if (key === "Home") {
      nextIndex = 0;
    } else if (key === "End") {
      nextIndex = rows.length - 1;
    } else if (key === "ArrowDown") {
      nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % rows.length;
    } else {
      nextIndex =
        currentIndex < 0
          ? rows.length - 1
          : (currentIndex - 1 + rows.length) % rows.length;
    }
    rows[nextIndex].focus();
    return true;
  }

  function animateProposalSwap(propId, prevHeight) {
    if (!propId || !(prevHeight > 0)) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let nextCard = null;
    for (const candidate of document.querySelectorAll("[data-proposal]")) {
      if (candidate.getAttribute("data-proposal") === propId) {
        nextCard = candidate;
        break;
      }
    }
    if (!(nextCard instanceof HTMLElement)) return;
    const targetHeight = nextCard.getBoundingClientRect().height;
    if (!(targetHeight > 0)) return;
    nextCard.style.overflow = "hidden";
    nextCard.style.height = prevHeight + "px";
    nextCard.style.opacity = "0";
    nextCard.style.transition =
      "height 220ms var(--ease), opacity 160ms var(--ease)";
    void nextCard.offsetHeight;
    nextCard.style.height = targetHeight + "px";
    nextCard.style.opacity = "1";
    const clearStyles = () => {
      nextCard.style.height = "";
      nextCard.style.overflow = "";
      nextCard.style.opacity = "";
      nextCard.style.transition = "";
    };
    setTimeout(clearStyles, 250);
  }

  async function sendProposalAction(card, action, planItFirst) {
    const propId = card.dataset.proposal;
    if (!propId) return;
    const body = {};
    if (action) body.action = action;
    if (typeof planItFirst === "boolean") body.planItFirst = planItFirst;
    const prevHeight =
      action === "toggle-plan" ? 0 : card.getBoundingClientRect().height;
    const revertToggle = () => {
      if (action !== "toggle-plan" || typeof planItFirst !== "boolean") return;
      const toggle = card.querySelector("[data-proposal-plan-first]");
      if (toggle instanceof HTMLInputElement) {
        toggle.checked = !planItFirst;
        syncProposalPrimaryLabel(card, !planItFirst);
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
      markProposalStaying(propId);
      const parsed =
        parseSameSessionRoute(window.location.pathname) || { view: "work" };
      await navigateInPlace(window.location.pathname, parsed, "refresh");
      animateProposalSwap(propId, prevHeight);
    } catch {
      revertToggle();
      pushOverlayStatus("proposal-error", "warn", "Could not update proposal");
    }
  }

  function handleProposalChange(target) {
    if (!(target instanceof HTMLInputElement)) return false;
    if (!target.hasAttribute("data-proposal-plan-first")) return false;
    closeProposalMenus(false);
    const card = target.closest("[data-proposal]");
    if (card instanceof HTMLElement) {
      const nextChecked = target.checked;
      syncProposalPrimaryLabel(card, nextChecked);
      void sendProposalAction(card, "toggle-plan", nextChecked);
    }
    return true;
  }

  function handleProposalClick(target) {
    const menuToggle = target.closest("[data-proposal-menu-toggle]");
    if (menuToggle instanceof HTMLElement) {
      toggleProposalMenu(menuToggle);
      return true;
    }

    const propBtn = target.closest("[data-proposal-action]");
    if (propBtn) {
      closeProposalMenus(false);
      const card = propBtn.closest("[data-proposal]");
      const action = propBtn.dataset.proposalAction;
      if (card instanceof HTMLElement && action) {
        const toggle = card.querySelector("[data-proposal-plan-first]");
        const planFirst =
          toggle instanceof HTMLInputElement ? toggle.checked : undefined;
        void sendProposalAction(card, action, planFirst);
      }
      return true;
    }

    return false;
  }
`.trim();

export const SHELL_CLIENT_LIVE_SCRIPT = `
  function findDirectPageStrip(container, isEnd) {
    for (const child of container.children) {
      if (
        child.tagName === "NAV" &&
        child.classList.contains("pg-strip") &&
        child.classList.contains("end") === isEnd
      ) {
        return child;
      }
    }
    return null;
  }

  function syncPageStrips(docEl, nextHtml) {
    if (!docEl || typeof nextHtml !== "string") return;
    const tpl = document.createElement("template");
    tpl.innerHTML = nextHtml;
    const nextTop = findDirectPageStrip(tpl.content, false);
    const nextBottom = findDirectPageStrip(tpl.content, true);
    const curTop = findDirectPageStrip(docEl, false);
    const curBottom = findDirectPageStrip(docEl, true);
    if (nextTop) {
      if (curTop) curTop.replaceWith(nextTop);
      else docEl.prepend(nextTop);
    } else if (curTop) {
      curTop.remove();
    }
    if (nextBottom) {
      if (curBottom) curBottom.replaceWith(nextBottom);
      else docEl.append(nextBottom);
    } else if (curBottom) {
      curBottom.remove();
    }
  }

  function applyLiveRunToLoadingCard(card, run) {
    if (!run || typeof run !== "object") return;
    const steps = Array.isArray(run.steps) ? run.steps : [];
    const lastStep = steps.length > 0 ? steps[steps.length - 1] : null;
    const noteText =
      lastStep && typeof lastStep.text === "string" ? lastStep.text.trim() : "";
    if (run.state === "running") {
      card.setAttribute("data-page-status", "started");
      const head = card.querySelector(".pair-loading-head");
      if (head) {
        const clockIcon = head.querySelector(".pair-step-ic.clock");
        if (clockIcon) {
          const pulse = document.createElement("span");
          pulse.className = "pk-pulse";
          pulse.setAttribute("aria-hidden", "true");
          clockIcon.replaceWith(pulse);
        }
        const queuedEl = head.querySelector(".pair-loading-state");
        if (queuedEl && typeof run.startedAt === "string") {
          const timeEl = document.createElement("time");
          timeEl.className = "pair-loading-elapsed";
          timeEl.setAttribute("data-started-at", run.startedAt);
          queuedEl.replaceWith(timeEl);
        }
      }
    }
    if (noteText) {
      const noteEl = card.querySelector(".pair-loading-note");
      if (noteEl) noteEl.textContent = noteText;
    }
    if (steps.length > 0) {
      let logEl = card.querySelector(".pair-loading-log");
      if (!logEl) {
        logEl = document.createElement("ul");
        logEl.className = "pair-loading-log";
        card.appendChild(logEl);
      }
      const recent = steps.slice(-8);
      logEl.replaceChildren();
      for (const step of recent) {
        if (!step || typeof step.text !== "string") continue;
        const li = document.createElement("li");
        li.className = "pair-loading-log-row";
        const timeEl = document.createElement("time");
        timeEl.className = "pair-loading-log-time";
        if (typeof step.at === "string") {
          timeEl.setAttribute("data-rel-at", step.at);
        }
        const span = document.createElement("span");
        span.className = "pair-loading-log-note";
        span.textContent = step.text;
        li.append(timeEl, span);
        logEl.appendChild(li);
      }
    }
  }

  function applyLiveRunToWorkRow(row, run) {
    if (!run || typeof run !== "object") return;
    if (row.getAttribute("data-state") === "done") return;
    const steps = Array.isArray(run.steps) ? run.steps : [];
    const lastStep = steps.length > 0 ? steps[steps.length - 1] : null;
    const noteText =
      lastStep && typeof lastStep.text === "string" ? lastStep.text.trim() : "";
    if (run.state === "running") {
      row.setAttribute("data-state", "now");
      const queuedIcon = row.querySelector(".pair-prog-ic.queued");
      if (queuedIcon) {
        const pulse = document.createElement("span");
        pulse.className = "pk-pulse";
        pulse.setAttribute("aria-hidden", "true");
        queuedIcon.replaceWith(pulse);
      }
      const metaEl = row.querySelector(".pair-prog-meta");
      if (metaEl && typeof run.startedAt === "string") {
        const timeEl = document.createElement("time");
        timeEl.className = "pair-prog-meta";
        timeEl.setAttribute("data-started-at", run.startedAt);
        metaEl.replaceWith(timeEl);
      }
    }
    if (noteText) {
      let noteEl = row.querySelector(".pair-prog-note");
      if (!noteEl) {
        noteEl = document.createElement("p");
        noteEl.className = "pair-prog-note";
        row.appendChild(noteEl);
      }
      noteEl.textContent = noteText;
    }
  }

  function applyLiveRunsToDom(runs) {
    if (!runs || typeof runs !== "object") return;
    const loadingCard = document.querySelector(".pair-doc .pair-loading-card");
    if (loadingCard instanceof Element) {
      const pageId =
        loadingCard.getAttribute("data-page-id") ||
        document.querySelector(".pair-doc")?.getAttribute("data-pair-page-id");
      if (pageId && runs[pageId]) {
        applyLiveRunToLoadingCard(loadingCard, runs[pageId]);
      }
    }
    for (const row of document.querySelectorAll(
      ".pair-doc .pair-round-progress .pair-prog-row[data-page-id]",
    )) {
      const pageId = row.getAttribute("data-page-id");
      if (pageId && runs[pageId]) {
        applyLiveRunToWorkRow(row, runs[pageId]);
      }
    }
    tickLiveTimes();
  }

  let pendingDeferredSseRefresh = false;
  let scheduleSseRefreshFn = null;

  function flushDeferredSseRefresh() {
    if (!pendingDeferredSseRefresh) return;
    if (hasOpenProposalMenu() || newWorkPanelOpen || newWorkUploading) return;
    pendingDeferredSseRefresh = false;
    if (typeof scheduleSseRefreshFn === "function") scheduleSseRefreshFn();
  }

  /* Live SSE updates for rounds, Agreed, Work, and page mutations */
  function installLiveSessionEvents() {
    if (
      typeof EventSource !== "function" ||
      new URLSearchParams(window.location.search).get("__pair_preview") === "1"
    ) {
      return;
    }
    let source = null;
    let refreshTimer = null;
    let resumeTimer = null;
    let hasConnectedOnce = false;
    let disconnected = false;

    async function refreshFromSse() {
      if (pendingNavigation) {
        scheduleRefresh();
        return;
      }
      const seq = activeNavSeq;
      const parsed =
        parseSameSessionRoute(window.location.pathname) || { view: "agreed" };
      const params = new URLSearchParams();
      params.set("view", parsed.view);
      if (parsed.page) params.set("page", parsed.page);
      if (parsed.round) params.set("round", String(parsed.round));
      const curRev = new URLSearchParams(window.location.search).get("rev");
      if (curRev) params.set("rev", curRev);
      const apiUrl =
        "/api/pair/sessions/" +
        encodeURIComponent(BOOT.sessionId) +
        "/view?" +
        params.toString();

      let res;
      try {
        res = await fetch(apiUrl, {
          headers: { Accept: "application/json" },
          cache: "no-store",
        });
      } catch {
        return;
      }
      if (seq !== activeNavSeq) return;

      if (res.status === 404 && parsed.view === "page" && !parsed.round) {
        try {
          const fallbackRes = await fetch(
            "/api/pair/sessions/" +
              encodeURIComponent(BOOT.sessionId) +
              "/view?view=agreed",
            { headers: { Accept: "application/json" }, cache: "no-store" },
          );
          if (!fallbackRes.ok || seq !== activeNavSeq) return;
          const fallbackData = await fallbackRes.json();
          if (seq !== activeNavSeq) return;
          await applyViewFragment(
            fallbackData,
            { view: "agreed" },
            {
              navSeq: seq,
              href: fallbackData.route,
              pushState: false,
              replaceState: true,
              preserveScroll: false,
              fromSse: true,
            },
          );
        } catch {}
        return;
      }

      if (!res.ok) return;
      let data;
      try {
        data = await res.json();
      } catch {
        return;
      }
      if (seq !== activeNavSeq) return;

      if (data.isSnapshot) {
        syncRoundChrome(data);
        roundProgress = data.roundProgress || null;
        syncCollapsedRailProgress(isRailCollapsed());
        return;
      }

      const docEl = document.querySelector(".pair-doc");
      const nextDataJson = JSON.stringify(
        data.data !== undefined && data.data !== null ? data.data : {},
      );
      const sameTsx = Boolean(
        data.tsxModuleUrl &&
          !data.tsxCompileError &&
          data.tsxModuleUrl === currentTsxModuleUrl &&
          nextDataJson === currentPageDataJson &&
          data.round === BOOT.round,
      );
      const sameHtml = Boolean(
        !data.tsxModuleUrl &&
          !data.tsxCompileError &&
          lastFragmentHtml !== null &&
          data.html === lastFragmentHtml &&
          data.round === BOOT.round,
      );
      const typingInDoc = Boolean(
        docEl &&
          document.activeElement instanceof Element &&
          docEl.contains(document.activeElement) &&
          isEditableElement(document.activeElement),
      );
      const newWorkOpen = Boolean(newWorkPanelOpen);
      const deferDomReplace =
        newWorkUploading ||
        newWorkOpen ||
        hasOpenProposalMenu() ||
        (typingInDoc && data.round === BOOT.round);

      if (sameTsx || sameHtml || deferDomReplace) {
        if (deferDomReplace && !sameTsx && !sameHtml) {
          pendingDeferredSseRefresh = true;
        }
        syncPageStrips(docEl, data.html);
        syncRoundChrome(data);
        syncNavChrome(data);
        syncOverlayIntents(data);
        roundProgress = data.roundProgress || null;
        syncCollapsedRailProgress(isRailCollapsed());
        tickLiveTimes();
        return;
      }

      await applyViewFragment(data, parsed, {
        navSeq: seq,
        href:
          window.location.pathname +
          window.location.search +
          window.location.hash,
        pushState: false,
        replaceState: false,
        preserveScroll: true,
        fromSse: true,
      });
    }

    function scheduleRefresh() {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        void refreshFromSse();
      }, 120);
    }
    scheduleSseRefreshFn = scheduleRefresh;

    function scheduleResumeRefresh() {
      if (resumeTimer) clearTimeout(resumeTimer);
      resumeTimer = setTimeout(() => {
        resumeTimer = null;
        scheduleRefresh();
      }, 800);
    }

    function connectEventSource() {
      if (source) {
        try {
          source.close();
        } catch {}
        source = null;
      }
      try {
        const nextSource = new EventSource("/api/events");
        source = nextSource;
        nextSource.addEventListener("open", () => {
          if (nextSource !== source) return;
          if (hasConnectedOnce && disconnected) {
            disconnected = false;
            scheduleRefresh();
          } else {
            hasConnectedOnce = true;
            disconnected = false;
          }
        });
        nextSource.addEventListener("error", () => {
          if (nextSource !== source) return;
          if (hasConnectedOnce) disconnected = true;
        });
        nextSource.addEventListener("collection:updated", (evt) => {
          if (nextSource !== source) return;
          if (!(evt instanceof MessageEvent) || typeof evt.data !== "string") {
            return;
          }
          try {
            const payload = JSON.parse(evt.data);
            if (!payload || typeof payload !== "object") return;
            const targetId =
              payload.sessionId ||
              payload.collectionId ||
              (payload.collection && payload.collection.id);
            if (targetId !== BOOT.sessionId) return;
            if (payload.kind === "pages:seen") {
              applyServerSeenPages(payload.round, payload.seenPages);
              syncNavNewBadges();
              return;
            }
            scheduleRefresh();
          } catch {}
        });
        nextSource.addEventListener("progress:updated", (evt) => {
          if (nextSource !== source) return;
          if (!(evt instanceof MessageEvent) || typeof evt.data !== "string") {
            return;
          }
          try {
            const payload = JSON.parse(evt.data);
            if (!payload || typeof payload !== "object") return;
            if (payload.targetId !== BOOT.sessionId) return;
            applyLiveRunsToDom(payload.runs);
            const route = parseSameSessionRoute(window.location.pathname);
            if (
              (route && route.view === "work") ||
              document.querySelector(".pair-doc .pair-loading-card")
            ) {
              scheduleRefresh();
            }
          } catch {}
        });
        nextSource.addEventListener("feedback:created", (evt) => {
          if (nextSource !== source) return;
          if (!(evt instanceof MessageEvent) || typeof evt.data !== "string") {
            return;
          }
          try {
            const payload = JSON.parse(evt.data);
            if (!payload || typeof payload !== "object") return;
            if (payload.targetId !== BOOT.sessionId) return;
            const route = parseSameSessionRoute(window.location.pathname);
            if (route && route.view === "work") {
              scheduleRefresh();
            }
          } catch {}
        });
      } catch {}
    }

    function handleResume() {
      if (!source || source.readyState === EventSource.CLOSED) {
        disconnected = hasConnectedOnce;
        connectEventSource();
      }
      scheduleResumeRefresh();
    }

    connectEventSource();
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        handleResume();
      }
    });
    window.addEventListener("pageshow", () => {
      handleResume();
    });
    window.addEventListener("beforeunload", () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      if (resumeTimer) clearTimeout(resumeTimer);
      if (source) source.close();
    });
  }

  /* Smooth disclosure height animation for sidebar page version lists */
  const navVersionAnims = new WeakMap();
  function animateNavVersionList(list, open) {
    const prev = navVersionAnims.get(list);
    if (prev) {
      prev.onfinish = null;
      prev.cancel();
      navVersionAnims.delete(list);
    }
    const reduced =
      typeof list.animate !== "function" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      list.hidden = !open;
      list.style.overflow = "";
      return;
    }
    if (open) {
      list.hidden = false;
      const endH = list.scrollHeight;
      list.style.overflow = "hidden";
      const anim = list.animate(
        [
          { height: "0px", opacity: 0 },
          { height: endH + "px", opacity: 1 },
        ],
        { duration: 200, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
      navVersionAnims.set(list, anim);
      anim.onfinish = () => {
        if (navVersionAnims.get(list) !== anim) return;
        navVersionAnims.delete(list);
        list.style.overflow = "";
      };
      return;
    }
    if (list.hidden) return;
    const startH = list.getBoundingClientRect().height;
    list.style.overflow = "hidden";
    const anim = list.animate(
      [
        { height: startH + "px", opacity: 1 },
        { height: "0px", opacity: 0 },
      ],
      { duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
    navVersionAnims.set(list, anim);
    anim.onfinish = () => {
      if (navVersionAnims.get(list) !== anim) return;
      navVersionAnims.delete(list);
      list.hidden = true;
      list.style.overflow = "";
    };
  }

  function toggleNavVersionList(verBtn) {
    if (!navEl) return;
    const controlsId = verBtn.getAttribute("aria-controls") || "";
    const group = verBtn.closest(".pair-nav-group");
    const list =
      (controlsId ? document.getElementById(controlsId) : null) ||
      (group ? group.querySelector(".pair-nav-vers") : null);
    if (!(list instanceof HTMLElement)) return;
    const nextExpanded = verBtn.getAttribute("aria-expanded") !== "true";
    for (const btn of navEl.querySelectorAll(".pair-nav-ver")) {
      btn.setAttribute("aria-expanded", "false");
    }
    for (const ol of navEl.querySelectorAll(".pair-nav-vers")) {
      if (ol instanceof HTMLElement && ol !== list) {
        animateNavVersionList(ol, false);
      }
    }
    verBtn.setAttribute("aria-expanded", nextExpanded ? "true" : "false");
    animateNavVersionList(list, nextExpanded);
  }

  /* Smooth disclosure height animation for Work activity and round summary cards */
  const workDetailsAnims = new WeakMap();
  document.addEventListener("click", (evt) => {
    if (evt.defaultPrevented || evt.metaKey || evt.ctrlKey || evt.shiftKey || evt.altKey) {
      return;
    }
    const target = evt.target;
    if (!(target instanceof Element)) return;
    const summary = target.closest(".pair-round-progress-head, .pair-round-summary-head");
    if (!(summary instanceof HTMLElement)) return;
    const details = summary.parentElement;
    if (!(details instanceof HTMLDetailsElement)) return;
    if (
      typeof details.animate !== "function" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    evt.preventDefault();
    const prev = workDetailsAnims.get(details);
    const startH = details.getBoundingClientRect().height;
    const wasClosing = details.dataset.animating === "closing";
    const wasOpening = details.dataset.animating === "opening";
    if (prev) {
      prev.onfinish = null;
      prev.cancel();
      workDetailsAnims.delete(details);
    }
    const shouldOpen = wasClosing ? true : wasOpening ? false : !details.open;
    const cs = getComputedStyle(details);
    const borderY = (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
    if (shouldOpen) {
      details.style.overflow = "hidden";
      details.open = true;
      details.dataset.animating = "opening";
      const endH = details.getBoundingClientRect().height;
      const anim = details.animate(
        [{ height: startH + "px" }, { height: endH + "px" }],
        { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
      workDetailsAnims.set(details, anim);
      anim.onfinish = () => {
        if (workDetailsAnims.get(details) !== anim) return;
        workDetailsAnims.delete(details);
        details.style.overflow = "";
        delete details.dataset.animating;
      };
      return;
    }
    const endH = summary.getBoundingClientRect().height + borderY;
    details.style.overflow = "hidden";
    details.dataset.animating = "closing";
    const anim = details.animate(
      [{ height: startH + "px" }, { height: endH + "px" }],
      { duration: 200, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
    workDetailsAnims.set(details, anim);
    anim.onfinish = () => {
      if (workDetailsAnims.get(details) !== anim) return;
      workDetailsAnims.delete(details);
      details.open = false;
      details.style.overflow = "";
      delete details.dataset.animating;
    };
  });

  installLiveSessionEvents();
`.trim();
