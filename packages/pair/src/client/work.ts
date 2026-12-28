import { parseSameSessionRoute } from "../shared/routes.ts";
import {
  PROPOSAL_MENU_OPTIONS,
  PROPOSAL_PRIMARY_LABELS,
  WORK_EMPTY_MESSAGES,
  WORK_TAB_ORDER,
  isProposalPrimaryAction,
  isWorkTabId,
} from "../shared/work-copy.ts";
import type { WorkTabId } from "../shared/work-copy.ts";
import {
  createHostLayerSlot,
  pushOverlayStatus,
  readShellViewportBox,
  setPopVisible,
} from "./dom.ts";
import { EXIT_ATTR, animateDetails, animateSwap } from "./morph.ts";
import type { MutableShellBoot, NavigateFn } from "./types.ts";
import { isRecord } from "./types.ts";
import { createNewWorkModalController } from "./work-modal.ts";

export type WorkController = ReturnType<typeof createWorkController>;

interface WorkControllerDeps {
  readonly boot: MutableShellBoot;
  readonly closeRailPop: () => void;
  readonly closeAllPops: () => void;
  readonly syncHostDrawerPins: () => void;
  readonly scheduleRefresh: () => void;
  readonly navigate: NavigateFn;
}

const queryTabs = (): HTMLElement | null =>
  document.querySelector<HTMLElement>("[data-work-tabs-wrap]");
const queryCards = (): HTMLElement | null =>
  document.querySelector<HTMLElement>("[data-work-cards]");

function readActiveTab(): WorkTabId {
  const tab = queryTabs()?.getAttribute("data-work-active-tab");
  return isWorkTabId(tab) ? tab : "proposed";
}

function syncTabInk(animate: boolean): void {
  const list = document.querySelector<HTMLElement>(".pair-work-tabs");
  const ink = list?.querySelector<HTMLElement>("[data-work-tab-ink]");
  const active = list?.querySelector<HTMLElement>('[aria-selected="true"]');
  if (!list || !ink || !active) return;
  const nextWidth = `${active.offsetWidth}px`;
  const nextTransform = `translateX(${active.offsetLeft}px)`;
  const ready = list.getAttribute("data-ink-ready") === "1";
  if (
    ready &&
    ink.style.width === nextWidth &&
    ink.style.transform === nextTransform
  ) {
    return;
  }
  list.toggleAttribute("data-ink-snap", !animate);
  ink.style.width = nextWidth;
  ink.style.transform = nextTransform;
  list.setAttribute("data-ink-ready", "1");
  if (!animate) {
    // Settle the ink before transitions come back on.
    ink.getBoundingClientRect();
    list.removeAttribute("data-ink-snap");
  }
}

function parseProposalHash(hash: string): string | null {
  const raw = /^#?proposal[=-](.+)$/.exec(hash)?.[1];
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function parseTabHash(hash: string): WorkTabId | null {
  const raw = /^#?(?:tab=)?([a-z]+)$/.exec(hash)?.[1];
  return isWorkTabId(raw) ? raw : null;
}

export function createWorkController(deps: WorkControllerDeps) {
  const { boot } = deps;
  let selectedTab: WorkTabId = readActiveTab();
  // Cards just acted on stay in view even once they belong to another tab.
  const staying = new Set<string>();
  const inFlightProposals = new Set<string>();
  let isRefreshDeferred = false;

  const menu = createProposalMenu({
    onToggle() {
      deps.syncHostDrawerPins();
      if (!isRefreshDeferred || menu.isOpen()) return;
      isRefreshDeferred = false;
      deps.scheduleRefresh();
    },
  });

  const newWorkModal = createNewWorkModalController({
    getSessionId: () => boot.sessionId,
    onSaved(nextTab) {
      staying.clear();
      selectedTab = nextTab;
      void refresh();
    },
    onStateChange: deps.syncHostDrawerPins,
  });

  function refresh(): Promise<boolean> {
    const { pathname, search } = window.location;
    const route = parseSameSessionRoute(pathname, boot.sessionId);
    return deps.navigate(
      `${pathname}${search}`,
      route ?? { view: "work" },
      "refresh",
    );
  }

  function syncCards(cards: HTMLElement): void {
    cards.setAttribute("aria-labelledby", `pairWorkTab-${selectedTab}`);
    const isActivityTab = selectedTab === "activity";
    const activityPanel = cards.querySelector<HTMLElement>(
      "[data-work-activity-panel]",
    );
    if (activityPanel) activityPanel.hidden = !isActivityTab;
    let isEmpty = true;
    for (const card of cards.querySelectorAll<HTMLElement>(
      `:scope > [data-proposal]:not([${EXIT_ATTR}])`,
    )) {
      const isInTab = !isActivityTab && card.dataset.workTab === selectedTab;
      card.hidden = !isInTab && !staying.has(card.dataset.proposal ?? "");
      if (!card.hidden) isEmpty = false;
    }
    const empty = cards.querySelector<HTMLElement>("[data-work-empty]");
    if (!empty) return;
    empty.textContent = WORK_EMPTY_MESSAGES[selectedTab];
    empty.hidden = isActivityTab || !isEmpty;
  }

  function syncTabs(animateInk = false): void {
    const wrap = queryTabs();
    if (!wrap) return;
    wrap.setAttribute("data-work-active-tab", selectedTab);
    for (const tab of wrap.querySelectorAll<HTMLElement>(
      "[data-work-tab-btn]",
    )) {
      const isActive = tab.dataset.workTabBtn === selectedTab;
      tab.setAttribute("aria-selected", String(isActive));
      tab.tabIndex = isActive ? 0 : -1;
      const label =
        tab.querySelector<HTMLElement>(".pair-work-tab-label") ??
        tab.firstElementChild;
      if (label instanceof HTMLElement && !label.dataset.label) {
        label.dataset.label = label.textContent ?? "";
      }
    }
    syncTabInk(animateInk);
    const cards = queryCards();
    if (cards) syncCards(cards);
  }

  function selectTab(tab: WorkTabId, focus = false): void {
    menu.close();
    const cards = queryCards();
    const isNew = tab !== selectedTab;
    const prevScrollY = window.scrollY;
    const prevCardsTop = cards ? cards.getBoundingClientRect().top : 0;
    selectedTab = tab;
    staying.clear();
    if (parseTabHash(window.location.hash) !== null) {
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${window.location.search}`,
      );
    }
    syncTabs(isNew);
    if (isNew && cards) {
      if (prevScrollY > 0) {
        const needed = Math.ceil(window.innerHeight - prevCardsTop);
        cards.style.minHeight = needed > 0 ? `${needed}px` : "";
      } else {
        cards.style.minHeight = "";
      }
      animateSwap(cards);
    }
    if (focus) {
      document
        .querySelector<HTMLElement>(`[data-work-tab-btn="${tab}"]`)
        ?.focus();
    }
  }

  function focusProposal(hash: string): boolean {
    const id = parseProposalHash(hash);
    const card = id
      ? queryCards()?.querySelector<HTMLElement>(
          `:scope > [data-proposal="${CSS.escape(id)}"]`,
        )
      : null;
    if (!card) return false;
    const tab = card.dataset.workTab;
    if (isWorkTabId(tab)) {
      selectedTab = tab;
      syncTabs();
    }
    card.scrollIntoView({ behavior: "smooth", block: "center" });
    card.classList.remove("pair-prop-flash");
    card.getBoundingClientRect();
    card.classList.add("pair-prop-flash");
    window.setTimeout(() => card.classList.remove("pair-prop-flash"), 2000);
    return true;
  }

  /** Sends one change to the hub, and reports a refusal in the status bar. */
  async function send(
    path: string,
    init: RequestInit,
    failure: string,
  ): Promise<boolean> {
    const sid = encodeURIComponent(boot.sessionId);
    const ok = await fetch(`/api/pair/sessions/${sid}/${path}`, init).then(
      (res) => res.ok,
      () => false,
    );
    if (!ok) pushOverlayStatus("proposal-error", "warn", failure);
    return ok;
  }

  async function withProposalBusy(
    card: HTMLElement,
    action: string,
    run: (id: string) => Promise<void>,
  ): Promise<void> {
    const id = card.dataset.proposal ?? "";
    if (!id || inFlightProposals.has(id)) return;
    inFlightProposals.add(id);
    setCardActionBusy(card, action, true);
    try {
      await run(id);
    } finally {
      inFlightProposals.delete(id);
      if (card.isConnected) setCardActionBusy(card, action, false);
    }
  }

  async function sendTogglePlan(
    card: HTMLElement,
    id: string,
    toggle: HTMLInputElement | null,
  ): Promise<void> {
    const planItFirst = toggle?.checked;
    const ok = await send(
      `proposals/${encodeURIComponent(id)}/action`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "toggle-plan", planItFirst }),
      },
      "Could not update proposal",
    );
    if (!ok && toggle) {
      toggle.checked = !planItFirst;
      syncStartLabels(card, !planItFirst);
    }
  }

  async function sendAction(
    card: HTMLElement,
    action: string,
    toggle: HTMLInputElement | null,
  ): Promise<void> {
    const id = card.dataset.proposal ?? "";
    if (!id) return;
    if (action === "toggle-plan") {
      await sendTogglePlan(card, id, toggle);
      return;
    }
    await withProposalBusy(card, action, async (propId) => {
      const ok = await send(
        `proposals/${encodeURIComponent(propId)}/action`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, planItFirst: toggle?.checked }),
        },
        "Could not update proposal",
      );
      if (!ok) return;
      staying.add(propId);
      await refresh();
    });
  }

  async function deleteDraft(card: HTMLElement): Promise<void> {
    await withProposalBusy(card, "delete", async (propId) => {
      const ok = await send(
        `work-items/${encodeURIComponent(propId)}`,
        { method: "DELETE" },
        "Could not delete draft",
      );
      if (ok) await refresh();
    });
  }

  function handleCardClick(target: Element, card: HTMLElement): boolean {
    const toggle = target.closest<HTMLElement>("[data-proposal-menu-toggle]");
    if (toggle) {
      deps.closeRailPop();
      menu.toggle(toggle);
      return true;
    }
    if (target.closest("[data-proposal-delete]")) {
      void deleteDraft(card);
      return true;
    }
    const button = target.closest<HTMLElement>("[data-proposal-action]");
    if (!button) return false;
    menu.close();
    void sendAction(
      card,
      button.dataset.proposalAction ?? "",
      card.querySelector<HTMLInputElement>("[data-proposal-plan-first]"),
    );
    return true;
  }

  function selectTabFromHash(hash: string): boolean {
    const tab = parseTabHash(hash);
    if (!tab) return false;
    selectTab(tab);
    return true;
  }

  window.addEventListener("pair:reveal-anchor", (evt) => {
    const detail: unknown = evt instanceof CustomEvent ? evt.detail : null;
    const tab = isRecord(detail) ? detail.tabId : null;
    if (typeof tab === "string" && isWorkTabId(tab)) selectTab(tab);
  });
  window.addEventListener("hashchange", () => {
    if (!selectTabFromHash(window.location.hash)) {
      focusProposal(window.location.hash);
    }
  });

  return {
    hasOpenMenu: menu.isOpen,
    closeMenu: menu.close,
    handleMenuKeydown: (evt: KeyboardEvent) => menu.handleKeydown(evt),
    handleScroll: () => menu.handleScroll(),
    handleResize: () => syncTabInk(false),
    selectTab,
    selectTabFromHash,
    focusProposal,
    isModalOpen: newWorkModal.isOpen,
    closeModal: () => newWorkModal.setOpen(false),
    deferRefresh(): void {
      isRefreshDeferred = true;
    },
    initView({
      fresh,
      hash,
    }: {
      readonly fresh: boolean;
      readonly hash?: string;
    }): void {
      const hashTab = hash ? parseTabHash(hash) : null;
      if (fresh) {
        selectedTab = hashTab ?? readActiveTab();
        staying.clear();
        if (newWorkModal.isOpen()) newWorkModal.setOpen(false);
      } else if (hashTab) {
        selectedTab = hashTab;
      }
      syncTabs();
      newWorkModal.syncToggleExpanded();
    },
    handleChange(target: EventTarget | null): void {
      if (
        !(target instanceof HTMLInputElement) ||
        !target.hasAttribute("data-proposal-plan-first")
      ) {
        return;
      }
      const card = target.closest<HTMLElement>("[data-proposal]");
      if (!card) return;
      syncStartLabels(card, target.checked);
      void sendAction(card, "toggle-plan", target);
    },
    handleClick(target: Element): boolean {
      const tab = target.closest<HTMLElement>("[data-work-tab-btn]")?.dataset
        .workTabBtn;
      if (isWorkTabId(tab)) {
        selectTab(tab);
        return true;
      }
      if (target.closest("[data-work-new-toggle]")) {
        deps.closeAllPops();
        newWorkModal.setOpen(!newWorkModal.isOpen());
        return true;
      }
      const card = target.closest<HTMLElement>("[data-proposal]");
      return card !== null && handleCardClick(target, card);
    },
    handleTabKeydown(evt: KeyboardEvent): void {
      const tab = document.activeElement?.getAttribute("data-work-tab-btn");
      if (!isWorkTabId(tab)) return;
      const index = WORK_TAB_ORDER.indexOf(tab);
      const last = WORK_TAB_ORDER.length - 1;
      const targets: Readonly<Record<string, number>> = {
        ArrowRight: index === last ? 0 : index + 1,
        ArrowLeft: index === 0 ? last : index - 1,
        Home: 0,
        End: last,
      };
      const next = WORK_TAB_ORDER[targets[evt.key] ?? -1];
      if (!next) return;
      evt.preventDefault();
      selectTab(next, true);
    },
    handleDetailsClick(evt: MouseEvent, target: Element): void {
      if (evt.defaultPrevented) return;
      if (target.closest("a[href], button, input, select, textarea")) return;
      const summary = target.closest<HTMLElement>("summary");
      const details = summary?.parentElement;
      if (
        !summary ||
        !(details instanceof HTMLDetailsElement) ||
        details.hasAttribute("data-no-motion")
      ) {
        return;
      }
      const isSupported =
        summary.matches(
          ".pair-round-progress-head, .pair-round-summary-head, .pair-work-activity-head",
        ) || details.closest(".pair-doc") !== null;
      if (isSupported && animateDetails(details, summary)) evt.preventDefault();
    },
  };
}

const MENU_TOGGLE = "[data-proposal-menu-toggle]";
const OPEN_MENU = '.pair-prop-menu:not([hidden]):not([data-closing="true"])';
const MENU_EDGE_PX = 12;

type RowFocus = "first" | "last";

const menuFor = (toggle: Element): HTMLElement | null =>
  toggle
    .closest(".pair-prop-split")
    ?.querySelector<HTMLElement>(".pair-prop-menu") ?? null;

const menuRows = (menu: HTMLElement): HTMLElement[] =>
  Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));

function focusRow(menu: HTMLElement, which: RowFocus): void {
  const rows = menuRows(menu);
  const checked = rows.find((row) => row.ariaChecked === "true");
  (which === "last" ? rows.at(-1) : (checked ?? rows[0]))?.focus();
}

const openMenu = (): HTMLElement | null =>
  document.querySelector<HTMLElement>(OPEN_MENU);

function placeMenu(menu: HTMLElement, toggle: HTMLElement): void {
  delete menu.dataset.flip;
  delete menu.dataset.align;
  const anchor = toggle.getBoundingClientRect();
  const { left, right } = (
    toggle.closest(".pair-prop-split") ?? toggle
  ).getBoundingClientRect();
  const { width, height } = menu.getBoundingClientRect();
  const vp = readShellViewportBox();
  if (
    vp.top + vp.height - anchor.bottom < height + vp.bottomClear &&
    anchor.top - vp.top >= height + vp.topClear
  ) {
    menu.dataset.flip = "up";
  }
  const min = vp.left + MENU_EDGE_PX;
  const max = Math.max(min, vp.left + vp.width - width - MENU_EDGE_PX);
  const x = Math.min(max, Math.max(min, right - width));
  menu.style.left = `${Math.round(x - left)}px`;
  menu.style.right = "auto";
  if (x <= left + 8) menu.dataset.align = "start";
}

const CARD_ACTION_CONTROLS =
  "button[data-proposal-action], button[data-proposal-menu-toggle], button[data-proposal-delete], input[data-proposal-plan-first]";

function syncMainButtonBusy(
  main: HTMLElement,
  action: string,
  busy: boolean,
): void {
  if (busy && isProposalPrimaryAction(action)) {
    main.dataset.prevLabel ??= main.textContent ?? "";
    if (!main.style.minWidth) {
      main.style.minWidth = `${main.getBoundingClientRect().width}px`;
    }
    main.textContent = "Starting…";
    return;
  }
  if (!busy && main.dataset.prevLabel !== undefined) {
    main.textContent = main.dataset.prevLabel;
    delete main.dataset.prevLabel;
    main.style.minWidth = "";
  }
}

function setCardActionBusy(
  card: HTMLElement,
  action: string,
  busy: boolean,
): void {
  if (busy) card.setAttribute("aria-busy", "true");
  else card.removeAttribute("aria-busy");
  for (const el of card.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
    CARD_ACTION_CONTROLS,
  )) {
    el.disabled = busy;
  }
  const main = card.querySelector<HTMLElement>(
    `:scope > :not([${EXIT_ATTR}]) .pair-prop-split-main`,
  );
  if (main) syncMainButtonBusy(main, action, busy);
}

/** Renames the start button and menu rows when "Plan first" is toggled. */
function syncStartLabels(card: Element, planFirst: boolean): void {
  const main = card.querySelector<HTMLElement>(".pair-prop-split-main");
  const action = main?.dataset.proposalAction;
  if (main && isProposalPrimaryAction(action)) {
    main.textContent = PROPOSAL_PRIMARY_LABELS[action][planFirst ? 1 : 0];
  }
  for (const option of PROPOSAL_MENU_OPTIONS) {
    const row = `.pair-prop-menu [data-proposal-action="${option.action}"]`;
    card
      .querySelector(`${row} .pair-t`)
      ?.replaceChildren(planFirst ? option.planTitle : option.title);
    card
      .querySelector(`${row} .pair-s`)
      ?.replaceChildren(
        planFirst ? option.planDescription : option.description,
      );
  }
}

function handleRowKey(key: string, active: Element): boolean {
  const menu = openMenu();
  if (!menu?.contains(active)) return false;
  const rows = menuRows(menu);
  const index = rows.findIndex((row) => row === active);
  const last = rows.length - 1;
  const targets: Readonly<Record<string, number>> = {
    Home: 0,
    End: last,
    ArrowDown: index === last ? 0 : index + 1,
    ArrowUp: index <= 0 ? last : index - 1,
  };
  const target = targets[key];
  if (target === undefined) return false;
  rows[target]?.focus();
  return true;
}

/** The menu of other ways to start a proposal. At most one is open. */
function createProposalMenu(deps: { readonly onToggle: () => void }) {
  let openedAtY = 0;
  const menuLayer = createHostLayerSlot({
    id: "pair-proposal-menu",
    onClose: () => close(true),
  });

  function close(returnFocus = false): void {
    const menu = openMenu();
    if (!menu) {
      menuLayer.sync(false);
      return;
    }
    const toggle = menu
      .closest(".pair-prop-split")
      ?.querySelector<HTMLElement>(MENU_TOGGLE);
    toggle?.setAttribute("aria-expanded", "false");
    if (returnFocus) toggle?.focus();
    setPopVisible(menu, false);
    menuLayer.sync(false);
    deps.onToggle();
  }

  function open(toggle: HTMLElement, focus?: RowFocus): void {
    const menu = menuFor(toggle);
    if (!menu) return;
    close();
    setPopVisible(menu, true);
    openedAtY = window.scrollY;
    placeMenu(menu, toggle);
    toggle.setAttribute("aria-expanded", "true");
    menuLayer.sync(true);
    deps.onToggle();
    if (focus) focusRow(menu, focus);
  }

  function handleToggleKey(evt: KeyboardEvent, toggle: HTMLElement): boolean {
    if (evt.key !== "ArrowDown" && evt.key !== "ArrowUp") return false;
    const which = evt.key === "ArrowUp" ? "last" : "first";
    const menu = openMenu();
    if (menu && menu === menuFor(toggle)) focusRow(menu, which);
    else open(toggle, which);
    return true;
  }

  return {
    isOpen: () => openMenu() !== null,
    close,
    toggle(toggle: HTMLElement): void {
      if (openMenu() === menuFor(toggle)) close();
      else open(toggle);
    },
    handleKeydown(evt: KeyboardEvent): void {
      const active = document.activeElement;
      if (!active) return;
      const toggle = active.closest<HTMLElement>(MENU_TOGGLE);
      const handled = toggle
        ? handleToggleKey(evt, toggle)
        : handleRowKey(evt.key, active);
      if (!handled) return;
      evt.preventDefault();
      evt.stopPropagation();
    },
    handleScroll(): void {
      if (Math.abs(window.scrollY - openedAtY) >= 12) close();
    },
  };
}
