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
  }

  if (document.querySelector("[data-started-at], [data-rel-at]")) {
    tickLiveTimes();
  }

  setInterval(() => {
    if (document.querySelector("[data-started-at], [data-rel-at]")) {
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

  function closeProposalMenus(returnFocus) {
    for (const menu of document.querySelectorAll(".pair-prop-menu:not([hidden])")) {
      const split = menu.closest(".pair-prop-split");
      const toggle = split ? split.querySelector("[data-proposal-menu-toggle]") : null;
      menu.hidden = true;
      delete menu.dataset.flip;
      delete menu.dataset.align;
      if (toggle) toggle.setAttribute("aria-expanded", "false");
      if (returnFocus && toggle instanceof HTMLElement) toggle.focus();
    }
  }

  function hasOpenProposalMenu() {
    return Boolean(document.querySelector(".pair-prop-menu:not([hidden])"));
  }

  function openProposalMenu(toggleBtn, focusMode) {
    const split = toggleBtn.closest(".pair-prop-split");
    const menu = split ? split.querySelector(".pair-prop-menu") : null;
    if (!(menu instanceof HTMLElement)) return null;
    closeRailPops();
    closeProposalMenus(false);
    delete menu.dataset.flip;
    delete menu.dataset.align;
    menu.hidden = false;
    const rect = toggleBtn.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const menuHeight = menuRect.height || 168;
    const menuWidth = menuRect.width || 300;
    const isCompactDock =
      window.innerWidth <= 720 ||
      window.innerHeight <= 500 ||
      (typeof window.matchMedia === "function" &&
        window.matchMedia("(pointer: coarse)").matches);
    const bottomDockClear = isCompactDock ? 72 : 12;
    const spaceBelow = window.innerHeight - rect.bottom;
    if (spaceBelow < menuHeight + bottomDockClear && rect.top >= menuHeight + 12) {
      menu.dataset.flip = "up";
    }
    const canvas =
      toggleBtn.closest(".pair-main") || toggleBtn.closest(".pair-scroll");
    const canvasLeft = canvas ? canvas.getBoundingClientRect().left : 0;
    if (rect.right - canvasLeft < menuWidth + 12) {
      menu.dataset.align = "start";
    }
    toggleBtn.setAttribute("aria-expanded", "true");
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

  /* Live SSE updates for rounds, Agreed, Work, and page mutations */
  function installLiveSessionEvents() {
    if (typeof EventSource !== "function") return;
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
          docEl &&
          docEl.innerHTML === data.html &&
          data.round === BOOT.round,
      );
      const typingInDoc = Boolean(
        docEl &&
          document.activeElement instanceof Element &&
          docEl.contains(document.activeElement) &&
          isEditableElement(document.activeElement),
      );

      if (
        sameTsx ||
        sameHtml ||
        newWorkUploading ||
        (typingInDoc && data.round === BOOT.round)
      ) {
        syncPageStrips(docEl, data.html);
        syncRoundChrome(data);
        syncNavChrome(data);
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

  installLiveSessionEvents();
`.trim();

export const SHELL_CLIENT_CHROME_SCRIPT = `
  function ensureMobileRailCloseButton() {
    const railTop = document.querySelector(".pair-rail-top");
    if (!railTop || document.getElementById("pairRailClose")) return;
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.id = "pairRailClose";
    closeBtn.className = "pair-rail-close";
    closeBtn.setAttribute("aria-label", "Close sidebar");
    closeBtn.innerHTML =
      '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
    const sessionPop = document.getElementById("pairSessionPop");
    if (sessionPop && sessionPop.parentElement === railTop) {
      railTop.insertBefore(closeBtn, sessionPop);
    } else {
      railTop.appendChild(closeBtn);
    }
  }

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

  function syncPastRoundBanner(isSnapshot, roundNum, latestRoundNum) {
    const docEl = document.querySelector(".pair-doc");
    if (!docEl) return;
    let banner = document.getElementById("pairPastRoundBanner");
    if (!isSnapshot || roundNum === latestRoundNum) {
      if (banner) banner.remove();
      return;
    }
    if (!banner) {
      banner = document.createElement("div");
      banner.id = "pairPastRoundBanner";
      banner.className = "pair-past-round-banner";
      banner.setAttribute("data-pair-ignore", "1");
      banner.setAttribute("role", "status");
      const textEl = document.createElement("span");
      textEl.className = "pair-past-round-text";
      const btnEl = document.createElement("button");
      btnEl.type = "button";
      btnEl.className = "pair-past-round-btn";
      btnEl.setAttribute("data-pair-back-latest", "1");
      banner.append(textEl, btnEl);
    }
    const textEl = banner.querySelector(".pair-past-round-text");
    const btnEl = banner.querySelector(".pair-past-round-btn");
    if (textEl) {
      textEl.textContent = "Viewing Round " + roundNum + " · Read only";
    }
    if (btnEl) {
      btnEl.textContent = "Back to Round " + latestRoundNum;
    }
    if (docEl.firstElementChild !== banner) {
      docEl.prepend(banner);
    }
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
    const dialogSelector =
      'dialog[open], [role="dialog"]:not([hidden]), [aria-modal="true"]:not([hidden])';
    const popupSelector =
      '[data-radix-popper-content-wrapper], [role="listbox"]:not([hidden]), [role="menu"]:not([hidden]), [role="combobox"][aria-expanded="true"]';
    for (const el of document.querySelectorAll(
      dialogSelector + ", " + popupSelector,
    )) {
      if (isVisibleLayerElement(el)) return true;
    }
    const overlayHost = document.getElementById("__pair_overlay_host__");
    if (overlayHost && overlayHost.shadowRoot) {
      if (overlayHost.shadowRoot.querySelector(dialogSelector)) return true;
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

  function shouldReloadForShellVersion(nextVersion) {
    if (!nextVersion || !BOOT.shellVersion || nextVersion === BOOT.shellVersion) {
      return false;
    }
    const active = document.activeElement;
    if (isEditableElement(active)) return false;
    const host = document.getElementById("__pair_overlay_host__");
    if (isEditableElement(host && host.shadowRoot ? host.shadowRoot.activeElement : null)) {
      return false;
    }
    window.location.reload();
    return true;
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
