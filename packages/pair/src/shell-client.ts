export interface ShellClientBootstrap {
  readonly sessionId: string;
  readonly round: number;
  readonly planPrompt?: string;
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
    planPrompt: bootstrap.planPrompt ?? "",
  });

  return `<script>
(() => {
  const BOOT = ${payload};
  const RAIL_STORAGE_KEY = "pair:rail-collapsed";
  const MOBILE_BREAKPOINT = 820;
  const app = document.getElementById("pairApp");
  const toastEl = document.getElementById("pairToast");
  const popMap = {
    session: document.getElementById("pairSessionPop"),
    round: document.getElementById("pairRoundPop"),
  };

  let openPop = null;
  let toastTimer = null;
  let copyModalEl = null;
  let swallowNextOutsideClick = false;
  let swallowResetTimer = null;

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

  function syncDockHiddenForRail(collapsed) {
    const hidden = isMobileViewport() && !collapsed;
    const api = window.__PAIR_OVERLAY_API__;
    if (api && typeof api.setDockHidden === "function") {
      api.setDockHidden(hidden);
    }
    window.dispatchEvent(
      new CustomEvent("pair-overlay:set-dock-hidden", {
        detail: { hidden },
      }),
    );
  }

  function readStoredCollapsed() {
    try {
      return window.localStorage.getItem(RAIL_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  }

  function writeStoredCollapsed(collapsed) {
    try {
      window.localStorage.setItem(RAIL_STORAGE_KEY, collapsed ? "1" : "0");
    } catch {}
  }

  function syncDockSidebarActive(active) {
    const cfg = window.__PAIR_OVERLAY_CONFIG__;
    if (cfg && Array.isArray(cfg.dockActions)) {
      for (const action of cfg.dockActions) {
        if (action && action.id === "pair-sidebar") {
          action.active = active;
        }
      }
    }
    const cfgEl = document.getElementById("__pair_config__");
    if (cfgEl && cfg) {
      cfgEl.textContent = JSON.stringify(cfg);
    }
    window.dispatchEvent(
      new CustomEvent("pair-overlay:set-dock-action", {
        detail: { id: "pair-sidebar", active },
      }),
    );
  }

  function showToast(text) {
    if (!toastEl) return;
    toastEl.textContent = text;
    toastEl.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, 2400);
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
    app.classList.toggle("collapsed", collapsed);
    closeAllPops();
    if (persist && !isMobileViewport()) {
      writeStoredCollapsed(collapsed);
    }
    syncDockSidebarActive(!collapsed);
    syncDockHiddenForRail(collapsed);
  }

  const initialCollapsed = isMobileViewport() ? true : readStoredCollapsed();
  setRailCollapsed(initialCollapsed, false);

  window.addEventListener("pair:toggle-sidebar", () => {
    if (!app) return;
    setRailCollapsed(!app.classList.contains("collapsed"), true);
  });

  window.addEventListener("resize", () => {
    if (!app) return;
    syncDockHiddenForRail(app.classList.contains("collapsed"));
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

  function closeCopyModal() {
    if (copyModalEl) {
      copyModalEl.remove();
      copyModalEl = null;
    }
  }

  function openCopyFallbackModal(text, title) {
    closeCopyModal();
    const backdrop = document.createElement("div");
    backdrop.className = "pair-copy-backdrop";
    backdrop.setAttribute("data-pair-ignore", "1");
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-label", title || "Copy text");

    const modal = document.createElement("div");
    modal.className = "pair-copy-modal";

    const heading = document.createElement("h3");
    heading.textContent = title || "Copy prompt";

    const hint = document.createElement("p");
    hint.textContent = "Clipboard access is unavailable on this connection. Select and copy the text below.";

    const area = document.createElement("textarea");
    area.value = text;
    area.readOnly = true;

    const actions = document.createElement("div");
    actions.className = "pair-copy-modal-acts";

    const selectBtn = document.createElement("button");
    selectBtn.type = "button";
    selectBtn.className = "pk-btn";
    selectBtn.textContent = "Select all";
    selectBtn.addEventListener("click", () => {
      area.focus();
      area.select();
    });

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "pk-btn primary";
    closeBtn.textContent = "Close";
    closeBtn.addEventListener("click", closeCopyModal);

    actions.append(selectBtn, closeBtn);
    modal.append(heading, hint, area, actions);
    backdrop.append(modal);
    backdrop.addEventListener("click", (evt) => {
      if (evt.target === backdrop) closeCopyModal();
    });

    document.body.append(backdrop);
    copyModalEl = backdrop;
    area.focus();
    area.select();
  }

  async function copyTextSafely(text, fallbackTitle) {
    if (
      window.isSecureContext !== false &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {}
    }
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.setAttribute("data-pair-ignore", "1");
      area.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0;";
      document.body.append(area);
      area.focus();
      area.select();
      const copied = document.execCommand("copy") === true;
      area.remove();
      if (copied) return true;
    } catch {}
    openCopyFallbackModal(text, fallbackTitle);
    return false;
  }

  async function sendProposalAction(card, action, planItFirst) {
    const propId = card.dataset.proposal;
    if (!propId) return;
    const body = {};
    if (action) body.action = action;
    if (typeof planItFirst === "boolean") body.planItFirst = planItFirst;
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
      showToast("Could not update proposal");
      return;
    }
    if (action === "toggle-plan") {
      showToast(planItFirst ? "Plan it first enabled" : "Plan it first disabled");
      return;
    }
    window.location.reload();
  }

  document.addEventListener("click", (evt) => {
    const target = evt.target instanceof Element ? evt.target : null;
    if (!target) return;

    const collapseBtn = target.closest('[data-act="collapse"]');
    if (collapseBtn && app) {
      setRailCollapsed(!app.classList.contains("collapsed"), true);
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

    const planActionBtn = target.closest("[data-plan-action]");
    if (planActionBtn) {
      const kind = planActionBtn.dataset.planAction;
      if (kind === "copy-prompt" || kind === "spawn-builder") {
        const title =
          kind === "spawn-builder" ? "Fresh builder prompt" : "Plan prompt";
        void copyTextSafely(BOOT.planPrompt, title).then((ok) => {
          if (ok) {
            showToast(
              kind === "spawn-builder"
                ? "Fresh builder prompt copied"
                : "Plan prompt copied",
            );
          }
        });
      } else if (kind === "build-here") {
        fetch(
          "/api/targets/" + encodeURIComponent(BOOT.sessionId) + "/feedback",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              revision: BOOT.round,
              intent: "build-from-plan",
              summary: "Approved Plan snapshot. Start building in this session.",
              items: [],
            }),
          },
        )
          .then(() => showToast("Sent build request to this session"))
          .catch(() => showToast("Could not send build request"));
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
      closeCopyModal();
    }
  });

  if (typeof EventSource === "function") {
    try {
      const sse = new EventSource("/api/events");
      const maybeReload = (evt) => {
        try {
          const data = JSON.parse(evt.data);
          const id = data.sessionId || (data.collection && data.collection.id);
          if (id === BOOT.sessionId) {
            window.location.reload();
          }
        } catch {}
      };
      sse.addEventListener("progress:updated", maybeReload);
      sse.addEventListener("collection:updated", maybeReload);
    } catch {}
  }
})();
</script>`;
}
