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

  /* Proposal split-button popover & action submission */
  function closeProposalMenus(returnFocus) {
    for (const menu of document.querySelectorAll(".pair-prop-menu:not([hidden])")) {
      const split = menu.closest(".pair-prop-split");
      const toggle = split ? split.querySelector("[data-proposal-menu-toggle]") : null;
      const shouldFocus =
        Boolean(returnFocus) &&
        toggle instanceof HTMLElement &&
        (menu.contains(document.activeElement) || document.activeElement === toggle);
      menu.hidden = true;
      delete menu.dataset.flip;
      delete menu.dataset.align;
      if (toggle) toggle.setAttribute("aria-expanded", "false");
      if (shouldFocus) toggle.focus();
    }
  }

  function hasOpenProposalMenu() {
    return Boolean(document.querySelector(".pair-prop-menu:not([hidden])"));
  }

  function toggleProposalMenu(toggleBtn) {
    const split = toggleBtn.closest(".pair-prop-split");
    const menu = split ? split.querySelector(".pair-prop-menu") : null;
    if (!(menu instanceof HTMLElement)) return;
    const wasOpen = !menu.hidden;
    closeRailPops();
    closeProposalMenus(false);
    if (wasOpen) return;
    const rect = toggleBtn.getBoundingClientRect();
    if (rect.top < 180) menu.dataset.flip = "down";
    else delete menu.dataset.flip;
    const scroller = toggleBtn.closest(".pair-scroll");
    const scrollerLeft = scroller ? scroller.getBoundingClientRect().left : 0;
    if (rect.right - scrollerLeft < 292) menu.dataset.align = "start";
    else delete menu.dataset.align;
    menu.hidden = false;
    toggleBtn.setAttribute("aria-expanded", "true");
  }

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
      const parsed =
        parseSameSessionRoute(window.location.pathname) || { view: "work" };
      await navigateInPlace(window.location.pathname, parsed, false);
    } catch {
      revertToggle();
      pushOverlayStatus("proposal-error", "warn", "Could not update proposal");
    }
  }

  function handleProposalClick(target) {
    const menuToggle = target.closest("[data-proposal-menu-toggle]");
    if (menuToggle instanceof HTMLElement) {
      toggleProposalMenu(menuToggle);
      return true;
    }

    const planToggle = target.closest("[data-proposal-plan-first]");
    if (planToggle) {
      closeProposalMenus(false);
      const card = planToggle.closest("[data-proposal]");
      if (card) {
        const nextChecked = planToggle.getAttribute("aria-checked") !== "true";
        planToggle.setAttribute("aria-checked", String(nextChecked));
        planToggle.dataset.proposalPlanFirst = String(nextChecked);
        void sendProposalAction(card, "toggle-plan", nextChecked);
      }
      return true;
    }

    const propBtn = target.closest("[data-proposal-action]");
    if (propBtn) {
      closeProposalMenus(false);
      const card = propBtn.closest("[data-proposal]");
      const action = propBtn.dataset.proposalAction;
      if (card && action) {
        const toggle = card.querySelector("[data-proposal-plan-first]");
        const planFirst = toggle
          ? toggle.getAttribute("aria-checked") === "true"
          : undefined;
        void sendProposalAction(card, action, planFirst);
      }
      return true;
    }

    return false;
  }
`.trim();
