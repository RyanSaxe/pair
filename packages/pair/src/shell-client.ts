import { THEME_PRESETS, THEME_TOKEN_KEYS } from "@pair/protocol";
import type { ThemeMode, ThemePresetId } from "@pair/protocol";

export interface ShellClientBootstrap {
  readonly sessionId: string;
  readonly round: number;
  readonly preset: ThemePresetId;
  readonly mode: ThemeMode;
  readonly planPrompt?: string;
}

function escapeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/<\/(script)/gi, "<\\/$1");
}

export function buildShellClientScript(
  bootstrap: ShellClientBootstrap,
): string {
  const payload = escapeJsonForScript({
    sessionId: bootstrap.sessionId,
    round: bootstrap.round,
    preset: bootstrap.preset,
    mode: bootstrap.mode,
    planPrompt: bootstrap.planPrompt ?? "",
    keys: THEME_TOKEN_KEYS,
    presets: THEME_PRESETS,
  });

  return `<script>
(() => {
  const BOOT = ${payload};
  const app = document.getElementById("pairApp");
  const toastEl = document.getElementById("pairToast");
  const popMap = {
    session: document.getElementById("pairSessionPop"),
    round: document.getElementById("pairRoundPop"),
    preset: document.getElementById("pairPresetPop"),
    progress: document.getElementById("pairProgressPop"),
  };

  let activePreset = BOOT.preset;
  let activeMode = BOOT.mode;
  let openPop = null;
  let toastTimer = null;

  if (app && window.innerWidth <= 820) {
    app.classList.add("collapsed");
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

  function setOpenPop(key) {
    openPop = openPop === key ? null : key;
    for (const [k, el] of Object.entries(popMap)) {
      if (el) el.hidden = openPop !== k;
    }
  }

  function closeAllPops() {
    openPop = null;
    for (const el of Object.values(popMap)) {
      if (el) el.hidden = true;
    }
  }

  function resolveEffectiveMode(mode) {
    if (mode === "light" || mode === "dark") return mode;
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }

  function applyTheme(preset, mode, persist) {
    const def = BOOT.presets[preset] || BOOT.presets.catppuccin;
    const effective = resolveEffectiveMode(mode);
    const tokens = def[effective];
    const root = document.documentElement;
    for (const key of BOOT.keys) {
      if (tokens[key]) root.style.setProperty("--" + key, tokens[key]);
    }
    root.dataset.themePreset = preset;
    root.dataset.themeMode = mode;
    root.dataset.theme = effective;
    root.dataset.mode = effective;
    root.style.colorScheme = effective;

    const nameEl = document.getElementById("pairPresetName");
    if (nameEl) nameEl.textContent = def.label;
    const swEl = document.getElementById("pairPresetSw");
    if (swEl) {
      swEl.innerHTML =
        '<i style="background:' + tokens.page + '"></i>' +
        '<i style="background:' + tokens.accent + '"></i>' +
        '<i style="background:' + tokens.fg + '"></i>';
    }
    document.querySelectorAll("[data-theme-mode-opt]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.themeModeOpt === effective));
    });
    document.querySelectorAll("[data-theme-preset-opt]").forEach((btn) => {
      const chk = btn.querySelector("[data-preset-chk]");
      if (chk) chk.hidden = btn.dataset.themePresetOpt !== preset;
    });

    activePreset = preset;
    activeMode = mode;

    window.dispatchEvent(
      new CustomEvent("pair:theme", { detail: { preset, mode } }),
    );

    if (persist) {
      fetch("/api/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ theme: { preset, mode } }),
      }).catch(() => {});
    }
  }

  async function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {}
    }
    return false;
  }

  async function sendProposalAction(card, action, planItFirst) {
    const propId = card.dataset.proposal;
    if (!propId) return;
    const payload = {};
    if (action) payload.action = action;
    if (typeof planItFirst === "boolean") payload.planItFirst = planItFirst;
    const res = await fetch(
      "/api/pair/sessions/" +
        encodeURIComponent(BOOT.sessionId) +
        "/proposals/" +
        encodeURIComponent(propId) +
        "/action",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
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
      app.classList.toggle("collapsed");
      closeAllPops();
      return;
    }

    const openBtn = target.closest("[data-open]");
    if (openBtn) {
      const key = openBtn.dataset.open;
      if (key) setOpenPop(key);
      return;
    }

    const presetBtn = target.closest("[data-theme-preset-opt]");
    if (presetBtn) {
      const nextPreset = presetBtn.dataset.themePresetOpt;
      if (nextPreset) {
        applyTheme(nextPreset, activeMode, true);
        closeAllPops();
      }
      return;
    }

    const modeBtn = target.closest("[data-theme-mode-opt]");
    if (modeBtn) {
      const nextMode = modeBtn.dataset.themeModeOpt;
      if (nextMode) applyTheme(activePreset, nextMode, true);
      return;
    }

    const planToggle = target.closest("[data-proposal-plan-first]");
    if (planToggle) {
      const card = planToggle.closest("[data-proposal]");
      if (card) {
        const nextChecked = planToggle.getAttribute("aria-checked") !== "true";
        planToggle.setAttribute("aria-checked", String(nextChecked));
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
        void copyText(BOOT.planPrompt).then(() => {
          showToast(
            kind === "spawn-builder"
              ? "Fresh builder prompt copied"
              : "Plan prompt copied",
          );
        });
      } else if (kind === "build-here") {
        fetch(
          "/api/targets/" + encodeURIComponent(BOOT.sessionId) + "/feedback",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              revision: BOOT.round,
              phase: "plan",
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
    if (evt.key === "Escape") closeAllPops();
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
