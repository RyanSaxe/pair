export const SHELL_CLIENT_NEW_WORK_SCRIPT = `
  /* Work 3-tab view (Running / Proposed / Done), sticky cards & unified overlay HostModal for New work item */
  const WORK_TAB_ORDER = ["running", "proposed", "done"];
  const WORK_EMPTY_MESSAGES = {
    running: "No work is running in this session.",
    proposed: "No proposed work.",
    done: "No work is done yet.",
  };

  let selectedWorkTab = null;
  const stayingProposalIds = new Set();
  let newWorkPanelOpen = false;
  let newWorkUploading = false;

  function newWorkDraftKey() {
    return "pair:new-work-draft:" + BOOT.sessionId;
  }

  function defaultNewWorkDraft() {
    return {
      title: "",
      delivers: "",
      place: "here",
      planItFirst: false,
      images: [],
    };
  }

  function sanitizeDraftImages(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const item of raw) {
      if (
        item &&
        typeof item === "object" &&
        typeof item.id === "string" &&
        typeof item.name === "string" &&
        typeof item.mimeType === "string" &&
        typeof item.url === "string" &&
        item.url.startsWith("/") &&
        !item.url.startsWith("//")
      ) {
        out.push({
          id: item.id,
          name: item.name,
          mimeType: item.mimeType,
          url: item.url,
          ...(item.kind === "drawing" ? { kind: "drawing" } : {}),
          ...(item.scene !== undefined ? { scene: item.scene } : {}),
        });
      }
    }
    return out.slice(0, 12);
  }

  function readNewWorkDraft() {
    try {
      const raw = window.localStorage.getItem(newWorkDraftKey());
      if (!raw) return defaultNewWorkDraft();
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return defaultNewWorkDraft();
      const place =
        parsed.place === "sub" || parsed.place === "agent" ? parsed.place : "here";
      return {
        title: typeof parsed.title === "string" ? parsed.title : "",
        delivers: typeof parsed.delivers === "string" ? parsed.delivers : "",
        place,
        planItFirst: parsed.planItFirst === true,
        images: sanitizeDraftImages(parsed.images),
      };
    } catch {
      return defaultNewWorkDraft();
    }
  }

  function writeNewWorkDraft(draft) {
    try {
      const empty =
        !draft.title &&
        !draft.delivers &&
        draft.place === "here" &&
        !draft.planItFirst &&
        draft.images.length === 0;
      if (empty) {
        window.localStorage.removeItem(newWorkDraftKey());
      } else {
        window.localStorage.setItem(newWorkDraftKey(), JSON.stringify(draft));
      }
    } catch {}
  }

  function clearNewWorkDraft() {
    try {
      window.localStorage.removeItem(newWorkDraftKey());
    } catch {}
  }

  function modalAttachmentsToDraftImages(attachments) {
    if (!Array.isArray(attachments)) return [];
    const mapped = [];
    for (const att of attachments) {
      if (!att || typeof att !== "object" || typeof att.id !== "string") continue;
      const href =
        typeof att.url === "string" && att.url.startsWith("/")
          ? att.url
          : typeof att.filePath === "string" && att.filePath.startsWith("/")
            ? att.filePath
            : "";
      if (!href || href.startsWith("//")) continue;
      mapped.push({
        id: att.id,
        name:
          typeof att.fileName === "string" && att.fileName
            ? att.fileName
            : "image",
        mimeType:
          typeof att.mimeType === "string" && att.mimeType
            ? att.mimeType
            : "image/png",
        url: href,
        ...(att.kind === "drawing" ? { kind: "drawing" } : {}),
        ...(att.scene !== undefined ? { scene: att.scene } : {}),
      });
    }
    return mapped.slice(0, 12);
  }

  function modalStateToDraft(state) {
    const vals = state && state.values && typeof state.values === "object" ? state.values : {};
    const rawPlace = vals.place;
    const place =
      rawPlace === "sub" || rawPlace === "agent" ? rawPlace : "here";
    return {
      title: typeof vals.title === "string" ? vals.title : "",
      delivers: typeof vals.delivers === "string" ? vals.delivers : "",
      place,
      planItFirst: vals.planItFirst === true,
      images: modalAttachmentsToDraftImages(state ? state.attachments : []),
    };
  }

  function syncNewWorkToggleExpanded() {
    const toggle = document.querySelector("[data-work-new-toggle]");
    if (toggle) toggle.setAttribute("aria-expanded", String(newWorkPanelOpen));
  }

  function handleNewWorkModalClosed() {
    if (!newWorkPanelOpen) return;
    newWorkPanelOpen = false;
    syncNewWorkToggleExpanded();
    if (typeof syncHostDrawerPins === "function") syncHostDrawerPins();
    if (typeof flushDeferredSseRefresh === "function") {
      flushDeferredSseRefresh();
    }
  }

  async function submitNewWorkItem(actionId, state) {
    const mode = actionId === "start" ? "start" : "save";
    const draft = modalStateToDraft(state);
    const title = draft.title.trim();
    const delivers = draft.delivers.trim();
    if (!title) {
      return { close: false, error: "Title is required." };
    }
    if (delivers.length > 4000) {
      return {
        close: false,
        error: "Description must be 4,000 characters or fewer.",
      };
    }
    const payloadImages = draft.images.map((img) => ({
      id: img.id,
      name: img.name,
      mimeType: img.mimeType,
      url: img.url,
    }));
    try {
      const res = await fetch(
        "/api/pair/sessions/" +
          encodeURIComponent(BOOT.sessionId) +
          "/work-items",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title,
            delivers,
            place: draft.place,
            planItFirst: draft.planItFirst,
            mode,
            images: payloadImages,
          }),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          close: false,
          error:
            typeof data.error === "string"
              ? data.error
              : "Could not save work item.",
        };
      }
      clearNewWorkDraft();
      newWorkPanelOpen = false;
      syncNewWorkToggleExpanded();
      stayingProposalIds.clear();
      selectedWorkTab =
        mode === "save"
          ? "proposed"
          : draft.place === "here"
            ? "running"
            : "done";
      const parsed =
        parseSameSessionRoute(window.location.pathname) || { view: "work" };
      void navigateInPlace(window.location.pathname, parsed, "refresh");
      return { close: true };
    } catch {
      return { close: false, error: "Could not save work item." };
    }
  }

  function buildNewWorkModalSpec(draft) {
    return {
      id: "new-work-item",
      title: "New work item",
      restoreSelector: "[data-work-new-toggle]",
      fields: [
        {
          kind: "text",
          id: "title",
          label: "Title",
          placeholder: "Short title for the work",
          maxLength: 240,
          required: true,
        },
        {
          kind: "composer",
          id: "delivers",
          label: "Description",
          placeholder: "What this work should deliver",
          maxLength: 4000,
          counterThreshold: 3000,
          allowAttach: true,
          accept: "image/*",
          allowDraw: true,
          maxAttachments: 12,
        },
        {
          kind: "radio-cards",
          id: "place",
          label: "Where it runs",
          options: [
            {
              value: "here",
              title: "Here",
              description: "This agent builds it in this session.",
            },
            {
              value: "sub",
              title: "Sub-session",
              description: "A child agent builds it separately.",
            },
            {
              value: "agent",
              title: "New agent",
              description: "A fresh agent builds it on its own.",
            },
          ],
        },
      ],
      footerToggle: { id: "planItFirst", label: "Plan it first" },
      actions: [
        { id: "save", label: "Save for later" },
        { id: "start", label: "Start", primary: true, submit: true },
      ],
      initialValues: {
        title: draft.title,
        delivers: draft.delivers,
        place: draft.place,
        planItFirst: draft.planItFirst,
      },
      initialAttachments: draft.images.map((img) => ({
        id: img.id,
        kind: img.kind === "drawing" ? "drawing" : "image",
        fileName: img.name,
        mimeType: img.mimeType,
        filePath: img.url,
        ...(img.scene !== undefined ? { scene: img.scene } : {}),
      })),
      onDraftChange: (state) => {
        writeNewWorkDraft(modalStateToDraft(state));
      },
      onSubmit: (actionId, state) => submitNewWorkItem(actionId, state),
      onClose: handleNewWorkModalClosed,
    };
  }

  function setNewWorkPanelOpen(open) {
    const api = window.__PAIR_OVERLAY_API__;
    if (open) {
      if (!api || typeof api.openModal !== "function") return;
      newWorkPanelOpen = true;
      syncNewWorkToggleExpanded();
      if (typeof syncHostDrawerPins === "function") syncHostDrawerPins();
      api.openModal(buildNewWorkModalSpec(readNewWorkDraft()));
    } else {
      const wasOpen = newWorkPanelOpen;
      newWorkPanelOpen = false;
      syncNewWorkToggleExpanded();
      if (api && typeof api.closeModal === "function") {
        api.closeModal("new-work-item");
      }
      if (wasOpen) {
        if (typeof syncHostDrawerPins === "function") syncHostDrawerPins();
        if (typeof flushDeferredSseRefresh === "function") {
          flushDeferredSseRefresh();
        }
      }
    }
  }

  function syncWorkTabInk(wrap, animate) {
    const tabList = wrap.querySelector(".pair-work-tabs");
    const ink = wrap.querySelector("[data-work-tab-ink]");
    const activeBtn = wrap.querySelector('[data-work-tab-btn][aria-selected="true"]');
    if (
      !(tabList instanceof HTMLElement) ||
      !(ink instanceof HTMLElement) ||
      !(activeBtn instanceof HTMLElement)
    ) {
      return;
    }
    const reduced =
      typeof prefersReducedWorkMotion === "function" &&
      prefersReducedWorkMotion();
    if (!animate || reduced) {
      tabList.setAttribute("data-ink-snap", "1");
    } else {
      tabList.removeAttribute("data-ink-snap");
    }
    ink.style.width = activeBtn.offsetWidth + "px";
    ink.style.transform = "translateX(" + activeBtn.offsetLeft + "px)";
    tabList.setAttribute("data-ink-ready", "1");
    if (!animate || reduced) {
      ink.getBoundingClientRect();
      tabList.removeAttribute("data-ink-snap");
    }
  }

  function animateWorkTabSwitch(cardsEl) {
    if (!cardsEl || typeof cardsEl.animate !== "function") return;
    if (
      typeof prefersReducedWorkMotion === "function" &&
      prefersReducedWorkMotion()
    ) {
      return;
    }
    if (typeof cardsEl.getAnimations === "function") {
      for (const anim of cardsEl.getAnimations()) anim.cancel();
    }
    cardsEl.animate(
      [
        { opacity: 0, transform: "translateY(4px)" },
        { opacity: 1, transform: "translateY(0)" },
      ],
      { duration: 160, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
  }

  function syncWorkTabDom(opts) {
    const wrap = document.querySelector("[data-work-tabs-wrap]");
    if (!(wrap instanceof HTMLElement)) return;
    const defaultTab = wrap.getAttribute("data-work-active-tab") || "proposed";
    if (!selectedWorkTab || !WORK_TAB_ORDER.includes(selectedWorkTab)) {
      selectedWorkTab = WORK_TAB_ORDER.includes(defaultTab)
        ? defaultTab
        : "proposed";
    }
    wrap.setAttribute("data-work-active-tab", selectedWorkTab);

    for (const btn of wrap.querySelectorAll("[data-work-tab-btn]")) {
      if (!(btn instanceof HTMLButtonElement)) continue;
      const tabId = btn.getAttribute("data-work-tab-btn");
      const active = tabId === selectedWorkTab;
      btn.setAttribute("aria-selected", String(active));
      btn.tabIndex = active ? 0 : -1;
    }
    syncWorkTabInk(wrap, Boolean(opts && opts.animateInk));

    const cardsEl = wrap.querySelector("[data-work-cards]");
    if (!(cardsEl instanceof HTMLElement)) return;
    cardsEl.setAttribute("aria-labelledby", "pairWorkTab-" + selectedWorkTab);

    const presentIds = new Set();
    let visibleCount = 0;
    for (const card of cardsEl.children) {
      if (!(card instanceof HTMLElement)) continue;
      const propId = card.getAttribute("data-proposal");
      const cardTab = card.getAttribute("data-work-tab");
      if (!propId || !cardTab) continue;
      presentIds.add(propId);
      if (cardTab === selectedWorkTab) {
        stayingProposalIds.delete(propId);
      }
      const visible =
        cardTab === selectedWorkTab || stayingProposalIds.has(propId);
      card.hidden = !visible;
      if (visible) visibleCount += 1;
    }

    for (const id of Array.from(stayingProposalIds)) {
      if (!presentIds.has(id)) stayingProposalIds.delete(id);
    }

    const emptyEl = cardsEl.querySelector("[data-work-empty]");
    if (emptyEl instanceof HTMLElement) {
      emptyEl.textContent = WORK_EMPTY_MESSAGES[selectedWorkTab] || "";
      emptyEl.hidden = visibleCount > 0;
    }
  }

  function selectWorkTab(tabId, focusTab) {
    if (!WORK_TAB_ORDER.includes(tabId)) return;
    const changed = selectedWorkTab !== tabId;
    closeProposalMenus(false);
    selectedWorkTab = tabId;
    stayingProposalIds.clear();
    syncWorkTabDom({ animateInk: changed });
    if (changed) {
      const cardsEl = document.querySelector("[data-work-cards]");
      if (cardsEl instanceof HTMLElement) animateWorkTabSwitch(cardsEl);
    }
    if (focusTab) {
      const btn = document.querySelector('[data-work-tab-btn="' + tabId + '"]');
      if (btn instanceof HTMLButtonElement) btn.focus();
    }
  }

  window.addEventListener("pair:reveal-anchor", (evt) => {
    const detail = evt instanceof CustomEvent ? evt.detail : null;
    const tabId = detail && typeof detail.tabId === "string" ? detail.tabId : "";
    if (tabId && WORK_TAB_ORDER.includes(tabId)) {
      activateWorkTab(tabId, false);
    }
  });

  function markProposalStaying(propId) {
    if (!propId) return;
    if (document.querySelector("[data-work-tabs-wrap]")) {
      stayingProposalIds.add(propId);
    }
  }

  function parseProposalHashId(rawHash) {
    if (typeof rawHash !== "string" || !rawHash) return null;
    const clean = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
    if (clean.startsWith("proposal=")) {
      try {
        return decodeURIComponent(clean.slice("proposal=".length));
      } catch {
        return clean.slice("proposal=".length);
      }
    }
    if (clean.startsWith("proposal-")) {
      try {
        return decodeURIComponent(clean.slice("proposal-".length));
      } catch {
        return clean.slice("proposal-".length);
      }
    }
    return null;
  }

  function focusProposalFromHash(rawHash) {
    const propId = parseProposalHashId(rawHash);
    if (!propId) return false;
    const cardsEl = document.querySelector("[data-work-cards]");
    if (!(cardsEl instanceof HTMLElement)) return false;
    let targetCard = null;
    for (const child of cardsEl.children) {
      if (
        child instanceof HTMLElement &&
        child.getAttribute("data-proposal") === propId
      ) {
        targetCard = child;
        break;
      }
    }
    if (!targetCard) return false;
    const cardTab = targetCard.getAttribute("data-work-tab");
    if (cardTab && WORK_TAB_ORDER.includes(cardTab)) {
      selectedWorkTab = cardTab;
      syncWorkTabDom();
    }
    targetCard.scrollIntoView({ behavior: "smooth", block: "center" });
    targetCard.classList.remove("pair-prop-flash");
    targetCard.getBoundingClientRect();
    targetCard.classList.add("pair-prop-flash");
    window.setTimeout(() => {
      targetCard.classList.remove("pair-prop-flash");
    }, 2000);
    return true;
  }

  function initWorkView(opts) {
    const fresh = Boolean(opts && opts.fresh);
    const wrap = document.querySelector("[data-work-tabs-wrap]");
    if (!(wrap instanceof HTMLElement)) {
      if (fresh) {
        selectedWorkTab = null;
        stayingProposalIds.clear();
        if (newWorkPanelOpen) setNewWorkPanelOpen(false);
      }
      return;
    }
    if (fresh) {
      selectedWorkTab = wrap.getAttribute("data-work-active-tab") || "proposed";
      stayingProposalIds.clear();
      if (newWorkPanelOpen) setNewWorkPanelOpen(false);
    }
    syncWorkTabDom();
    syncNewWorkToggleExpanded();
    focusProposalFromHash(window.location.hash);
  }

  window.addEventListener("hashchange", () => {
    focusProposalFromHash(window.location.hash);
  });

  async function deleteSavedWorkItem(card) {
    const propId = card.getAttribute("data-proposal");
    if (!propId) return;
    try {
      const res = await fetch(
        "/api/pair/sessions/" +
          encodeURIComponent(BOOT.sessionId) +
          "/work-items/" +
          encodeURIComponent(propId),
        { method: "DELETE" },
      );
      if (!res.ok) {
        pushOverlayStatus("proposal-error", "warn", "Could not delete draft");
        return;
      }
      stayingProposalIds.delete(propId);
      const parsed =
        parseSameSessionRoute(window.location.pathname) || { view: "work" };
      await navigateInPlace(window.location.pathname, parsed, "refresh");
    } catch {
      pushOverlayStatus("proposal-error", "warn", "Could not delete draft");
    }
  }

  document.addEventListener("keydown", (evt) => {
    const active = document.activeElement;
    if (
      !(active instanceof HTMLButtonElement) ||
      !active.hasAttribute("data-work-tab-btn")
    ) {
      return;
    }
    const curId = active.getAttribute("data-work-tab-btn") || "";
    const curIdx = WORK_TAB_ORDER.indexOf(curId);
    if (curIdx < 0) return;
    let nextIdx = -1;
    if (evt.key === "ArrowRight") {
      nextIdx = (curIdx + 1) % WORK_TAB_ORDER.length;
    } else if (evt.key === "ArrowLeft") {
      nextIdx = (curIdx - 1 + WORK_TAB_ORDER.length) % WORK_TAB_ORDER.length;
    } else if (evt.key === "Home") {
      nextIdx = 0;
    } else if (evt.key === "End") {
      nextIdx = WORK_TAB_ORDER.length - 1;
    }
    if (nextIdx >= 0) {
      evt.preventDefault();
      selectWorkTab(WORK_TAB_ORDER[nextIdx], true);
    }
  });

  window.addEventListener("resize", () => {
    const wrap = document.querySelector("[data-work-tabs-wrap]");
    if (wrap instanceof HTMLElement) syncWorkTabInk(wrap, false);
  });

  function handleWorkUiClick(target) {
    const tabBtn = target.closest("[data-work-tab-btn]");
    if (tabBtn instanceof HTMLButtonElement) {
      const tabId = tabBtn.getAttribute("data-work-tab-btn");
      if (tabId) selectWorkTab(tabId, false);
      return true;
    }
    const newToggle = target.closest("[data-work-new-toggle]");
    if (newToggle instanceof HTMLButtonElement) {
      closeAllPops();
      setNewWorkPanelOpen(!newWorkPanelOpen);
      return true;
    }
    const deleteBtn = target.closest("[data-proposal-delete]");
    if (deleteBtn instanceof HTMLButtonElement) {
      closeProposalMenus(false);
      const card = deleteBtn.closest("[data-proposal]");
      if (card instanceof HTMLElement) {
        void deleteSavedWorkItem(card);
      }
      return true;
    }
    return false;
  }
`.trim();
