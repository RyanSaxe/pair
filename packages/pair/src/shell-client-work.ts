export const SHELL_CLIENT_WORK_SCRIPT = `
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
    if (document.querySelector("[data-started-at], [data-rel-at]")) {
      tickLiveTimes();
    }
  }, 1000);

  /* Proposal split-button popover, live checkbox labels & action submission */
  const PROPOSAL_PRIMARY_LABELS = {
    here: ["Start here", "Plan here"],
    sub: ["Start sub-session", "Plan in sub-session"],
    agent: ["Copy handoff", "Copy plan handoff"],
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
      ["Hand off to a new agent", "Copies a prompt for a fresh agent."],
      [
        "Hand off the plan to a new agent",
        "Copies a planning prompt for a fresh agent.",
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
    const spaceBelow = window.innerHeight - rect.bottom;
    if (spaceBelow < menuHeight + 12) {
      menu.dataset.flip = "up";
    }
    const scroller = toggleBtn.closest(".pair-scroll");
    const scrollerLeft = scroller ? scroller.getBoundingClientRect().left : 0;
    if (rect.right - scrollerLeft < menuWidth + 12) {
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
      const parsed =
        parseSameSessionRoute(window.location.pathname) || { view: "work" };
      await navigateInPlace(window.location.pathname, parsed, false, true);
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
