export const SHELL_CLIENT_NEW_WORK_SCRIPT = `
  /* Work 3-tab view (Running / Proposed / Done), sticky cards & New work item form */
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

  function updateNewWorkCounter(panel, text) {
    const counter = panel.querySelector("[data-new-work-counter]");
    if (counter) {
      counter.textContent = text.length.toLocaleString() + " / 4,000";
    }
  }

  function renderNewWorkThumbs(panel, images) {
    const box = panel.querySelector("[data-new-work-thumbs]");
    if (!(box instanceof HTMLElement)) return;
    box.replaceChildren();
    if (!images || images.length === 0) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    for (const img of images) {
      const item = document.createElement("div");
      item.className = "pair-new-work-thumb";
      const imageEl = document.createElement("img");
      imageEl.src = img.url;
      imageEl.alt = img.name;
      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "pair-new-work-thumb-remove";
      removeBtn.setAttribute("data-new-work-remove-img", img.id);
      removeBtn.setAttribute("aria-label", "Remove " + img.name);
      removeBtn.textContent = "×";
      item.append(imageEl, removeBtn);
      box.appendChild(item);
    }
  }

  function applyDraftToNewWorkForm(panel, draft) {
    const titleEl = panel.querySelector("[data-new-work-title]");
    if (titleEl instanceof HTMLInputElement) titleEl.value = draft.title;
    const descEl = panel.querySelector("[data-new-work-desc]");
    if (descEl instanceof HTMLTextAreaElement) descEl.value = draft.delivers;
    updateNewWorkCounter(panel, draft.delivers);
    for (const radio of panel.querySelectorAll("[data-new-work-place]")) {
      if (radio instanceof HTMLInputElement) {
        radio.checked = radio.value === draft.place;
      }
    }
    const planEl = panel.querySelector("[data-new-work-plan-first]");
    if (planEl instanceof HTMLInputElement) planEl.checked = draft.planItFirst;
    renderNewWorkThumbs(panel, draft.images);
  }

  function readDraftFromNewWorkForm(panel) {
    const saved = readNewWorkDraft();
    const titleEl = panel.querySelector("[data-new-work-title]");
    const descEl = panel.querySelector("[data-new-work-desc]");
    const planEl = panel.querySelector("[data-new-work-plan-first]");
    const checkedPlace = panel.querySelector("[data-new-work-place]:checked");
    const place =
      checkedPlace instanceof HTMLInputElement &&
      (checkedPlace.value === "sub" || checkedPlace.value === "agent")
        ? checkedPlace.value
        : "here";
    return {
      title: titleEl instanceof HTMLInputElement ? titleEl.value : "",
      delivers: descEl instanceof HTMLTextAreaElement ? descEl.value : "",
      place,
      planItFirst: planEl instanceof HTMLInputElement ? planEl.checked : false,
      images: saved.images,
    };
  }

  function setNewWorkError(panel, message) {
    const errEl = panel.querySelector("[data-new-work-error]");
    if (!(errEl instanceof HTMLElement)) return;
    errEl.textContent = message || "";
    errEl.hidden = !message;
  }

  function setNewWorkPanelOpen(open, focusTitle) {
    const panel = document.querySelector("[data-new-work-panel]");
    const toggle = document.querySelector("[data-work-new-toggle]");
    if (!(panel instanceof HTMLElement)) {
      newWorkPanelOpen = false;
      return;
    }
    newWorkPanelOpen = open;
    if (panel instanceof HTMLDialogElement) {
      if (open) {
        if (!panel.open) {
          if (typeof panel.showModal === "function") panel.showModal();
          else panel.setAttribute("open", "");
        }
      } else if (panel.open) {
        panel.close();
      }
    } else {
      panel.hidden = !open;
    }
    if (toggle) toggle.setAttribute("aria-expanded", String(open));
    if (typeof syncHostDrawerPins === "function") syncHostDrawerPins();
    if (open) {
      applyDraftToNewWorkForm(panel, readNewWorkDraft());
      setNewWorkError(panel, "");
      const isCoarsePointer =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(pointer: coarse)").matches;
      if (focusTitle && !isCoarsePointer) {
        const titleEl = panel.querySelector("[data-new-work-title]");
        if (titleEl instanceof HTMLInputElement) titleEl.focus();
      }
    } else if (typeof flushDeferredSseRefresh === "function") {
      flushDeferredSseRefresh();
    }
  }

  function syncWorkTabDom() {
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
    closeProposalMenus(false);
    selectedWorkTab = tabId;
    stayingProposalIds.clear();
    syncWorkTabDom();
    if (focusTab) {
      const btn = document.querySelector('[data-work-tab-btn="' + tabId + '"]');
      if (btn instanceof HTMLButtonElement) btn.focus();
    }
  }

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

  function bindNewWorkDialogEvents() {
    const panel = document.querySelector("[data-new-work-panel]");
    if (!(panel instanceof HTMLDialogElement)) return;
    if (panel.dataset.pairDialogBound === "1") return;
    panel.dataset.pairDialogBound = "1";
    panel.addEventListener("close", () => {
      if (!newWorkPanelOpen) return;
      newWorkPanelOpen = false;
      const toggle = document.querySelector("[data-work-new-toggle]");
      if (toggle) toggle.setAttribute("aria-expanded", "false");
      if (typeof syncHostDrawerPins === "function") syncHostDrawerPins();
      if (typeof flushDeferredSseRefresh === "function") {
        flushDeferredSseRefresh();
      }
    });
    panel.addEventListener("click", (ev) => {
      if (ev.target === panel) {
        setNewWorkPanelOpen(false, false);
      }
    });
  }

  function initWorkView(opts) {
    const fresh = Boolean(opts && opts.fresh);
    const wrap = document.querySelector("[data-work-tabs-wrap]");
    if (!(wrap instanceof HTMLElement)) {
      if (fresh) {
        selectedWorkTab = null;
        stayingProposalIds.clear();
        newWorkPanelOpen = false;
      }
      return;
    }
    bindNewWorkDialogEvents();
    if (fresh) {
      selectedWorkTab = wrap.getAttribute("data-work-active-tab") || "proposed";
      stayingProposalIds.clear();
      newWorkPanelOpen = false;
    }
    syncWorkTabDom();
    if (newWorkPanelOpen) {
      setNewWorkPanelOpen(true, false);
    }
    focusProposalFromHash(window.location.hash);
  }

  window.addEventListener("hashchange", () => {
    focusProposalFromHash(window.location.hash);
  });

  async function uploadNewWorkImages(panel, files) {
    if (!files || files.length === 0) return;
    const statusEl = panel.querySelector("[data-new-work-upload-status]");
    const draft = readDraftFromNewWorkForm(panel);
    const remaining = Math.max(0, 12 - draft.images.length);
    const queue = Array.from(files).slice(0, remaining);
    if (queue.length === 0) {
      setNewWorkError(panel, "Up to 12 images can be attached to a work item.");
      return;
    }
    newWorkUploading = true;
    setNewWorkError(panel, "");
    if (statusEl instanceof HTMLElement) {
      statusEl.textContent = "Uploading images...";
      statusEl.hidden = false;
    }
    try {
      for (const file of queue) {
        const res = await fetch(
          "/api/targets/" + encodeURIComponent(BOOT.sessionId) + "/uploads",
          {
            method: "POST",
            headers: {
              "Content-Type": file.type || "image/png",
              "X-Filename": encodeURIComponent(file.name || "image.png"),
            },
            body: file,
          },
        );
        if (!res.ok) throw new Error("Upload failed");
        const data = await res.json();
        const att = data && data.attachment;
        const url = data && typeof data.url === "string" ? data.url : "";
        if (att && typeof att.id === "string" && url) {
          draft.images.push({
            id: att.id,
            name: att.name || file.name || "image",
            mimeType: att.mimeType || file.type || "image/png",
            url,
          });
        }
      }
      writeNewWorkDraft(draft);
      renderNewWorkThumbs(panel, draft.images);
    } catch {
      setNewWorkError(panel, "Could not upload image. Try again.");
    } finally {
      newWorkUploading = false;
      if (statusEl instanceof HTMLElement) {
        statusEl.textContent = "";
        statusEl.hidden = true;
      }
    }
  }

  async function submitNewWorkItem(panel, mode) {
    if (newWorkUploading) return;
    const draft = readDraftFromNewWorkForm(panel);
    const title = draft.title.trim();
    const delivers = draft.delivers.trim();
    if (!title) {
      setNewWorkError(panel, "Title is required.");
      const titleEl = panel.querySelector("[data-new-work-title]");
      if (titleEl instanceof HTMLInputElement) titleEl.focus();
      return;
    }
    if (delivers.length > 4000) {
      setNewWorkError(panel, "Description must be 4,000 characters or fewer.");
      return;
    }
    setNewWorkError(panel, "");
    const buttons = Array.from(
      panel.querySelectorAll("[data-new-work-submit]"),
    ).filter((el) => el instanceof HTMLButtonElement);
    for (const btn of buttons) btn.disabled = true;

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
            images: draft.images,
          }),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNewWorkError(
          panel,
          typeof data.error === "string"
            ? data.error
            : "Could not save work item.",
        );
        return;
      }
      clearNewWorkDraft();
      newWorkPanelOpen = false;
      stayingProposalIds.clear();
      selectedWorkTab =
        mode === "save"
          ? "proposed"
          : draft.place === "here"
            ? "running"
            : "done";
      const parsed =
        parseSameSessionRoute(window.location.pathname) || { view: "work" };
      await navigateInPlace(window.location.pathname, parsed, "refresh");
    } catch {
      setNewWorkError(panel, "Could not save work item.");
    } finally {
      for (const btn of buttons) btn.disabled = false;
    }
  }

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

  document.addEventListener("input", (evt) => {
    const target = evt.target;
    if (!(target instanceof Element)) return;
    const panel = target.closest("[data-new-work-panel]");
    if (!(panel instanceof HTMLElement)) return;
    const draft = readDraftFromNewWorkForm(panel);
    updateNewWorkCounter(panel, draft.delivers);
    writeNewWorkDraft(draft);
    if (draft.title.trim()) setNewWorkError(panel, "");
  });

  document.addEventListener("change", (evt) => {
    const target = evt.target;
    if (!(target instanceof Element)) return;
    const panel = target.closest("[data-new-work-panel]");
    if (!(panel instanceof HTMLElement)) return;
    if (target.hasAttribute("data-new-work-file-input")) {
      if (target instanceof HTMLInputElement && target.files) {
        void uploadNewWorkImages(panel, target.files);
        target.value = "";
      }
      return;
    }
    writeNewWorkDraft(readDraftFromNewWorkForm(panel));
  });

  document.addEventListener("submit", (evt) => {
    const form = evt.target;
    if (
      !(form instanceof HTMLFormElement) ||
      !form.hasAttribute("data-new-work-form")
    ) {
      return;
    }
    evt.preventDefault();
    const panel = form.closest("[data-new-work-panel]");
    if (panel instanceof HTMLElement) {
      void submitNewWorkItem(panel, "start");
    }
  });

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
      setNewWorkPanelOpen(!newWorkPanelOpen, !newWorkPanelOpen);
      return true;
    }
    const cancelBtn = target.closest("[data-new-work-cancel]");
    if (cancelBtn instanceof HTMLButtonElement) {
      setNewWorkPanelOpen(false, false);
      return true;
    }
    const attachBtn = target.closest("[data-new-work-attach]");
    if (attachBtn instanceof HTMLButtonElement) {
      const panel = attachBtn.closest("[data-new-work-panel]");
      const fileInput = panel
        ? panel.querySelector("[data-new-work-file-input]")
        : null;
      if (fileInput instanceof HTMLInputElement) fileInput.click();
      return true;
    }
    const removeImgBtn = target.closest("[data-new-work-remove-img]");
    if (removeImgBtn instanceof HTMLButtonElement) {
      const panel = removeImgBtn.closest("[data-new-work-panel]");
      const imgId = removeImgBtn.getAttribute("data-new-work-remove-img");
      if (panel instanceof HTMLElement && imgId) {
        const draft = readDraftFromNewWorkForm(panel);
        draft.images = draft.images.filter((item) => item.id !== imgId);
        writeNewWorkDraft(draft);
        renderNewWorkThumbs(panel, draft.images);
      }
      return true;
    }
    const saveBtn = target.closest('[data-new-work-submit="save"]');
    if (saveBtn instanceof HTMLButtonElement) {
      const panel = saveBtn.closest("[data-new-work-panel]");
      if (panel instanceof HTMLElement) {
        void submitNewWorkItem(panel, "save");
      }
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
