import {
  hasPreviewQueryParam,
  parseSameSessionRoute,
} from "../shared/routes.ts";
import type { ParsedSessionRoute } from "../shared/routes.ts";
import {
  PROPOSAL_MENU_OPTIONS,
  PROPOSAL_PRIMARY_LABELS,
  WORK_EMPTY_MESSAGES,
  WORK_TAB_ORDER,
  isWorkTabId,
} from "../shared/work-copy.ts";
import type { ProposalPrimaryAction, WorkTabId } from "../shared/work-copy.ts";
import { readShellViewportBox } from "./dom.ts";
import {
  animateDisclosureHeight,
  animateHeightTransition,
  cancelHeightAnim,
  prefersReducedMotion,
} from "./motion.ts";
import { pushOverlayStatus } from "./overlay-bridge.ts";
import type { MutableShellBoot, NavigateModeOrOptions } from "./types.ts";
import { isRecord, parseSeenPagesPayload } from "./types.ts";
import { applyLiveRunsToDom, tickLiveTimes } from "./work-live.ts";
import { createNewWorkModalController, isPrimaryAction } from "./work-modal.ts";

export type WorkController = ReturnType<typeof createWorkController>;

export interface WorkControllerDeps {
  readonly boot: MutableShellBoot;
  readonly closeRailPops: () => void;
  readonly closeAllPops: () => void;
  readonly syncHostDrawerPins: () => void;
  readonly navigate: (
    href: string,
    parsed: ParsedSessionRoute,
    mode?: NavigateModeOrOptions,
  ) => Promise<boolean>;
}

const PROPOSAL_MENU_BY_ACTION = new Map(
  PROPOSAL_MENU_OPTIONS.map((item) => [item.action, item] as const),
);

const closingMenuTimers = new WeakMap<HTMLElement, number>();

function cancelMenuClose(menu: HTMLElement): void {
  const timer = closingMenuTimers.get(menu);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    closingMenuTimers.delete(menu);
  }
  delete menu.dataset.closing;
}

function finishMenuClose(menu: HTMLElement): void {
  cancelMenuClose(menu);
  menu.hidden = true;
  delete menu.dataset.flip;
  delete menu.dataset.align;
  menu.style.left = "";
  menu.style.right = "";
}

function isMenuClosed(menu: HTMLElement): boolean {
  return Boolean(menu.hidden) || menu.dataset.closing === "true";
}

function closeSingleProposalMenu(
  menu: HTMLElement,
  returnFocus: boolean,
  immediate: boolean,
): boolean {
  if (menu.dataset.closing === "true") {
    if (immediate) finishMenuClose(menu);
    return false;
  }
  const toggle = menu
    .closest(".pair-prop-split")
    ?.querySelector("[data-proposal-menu-toggle]");
  toggle?.setAttribute("aria-expanded", "false");
  if (returnFocus && toggle instanceof HTMLElement) toggle.focus();
  if (immediate || prefersReducedMotion()) {
    finishMenuClose(menu);
    return true;
  }
  menu.dataset.closing = "true";
  const onEnd = (): void => {
    if (menu.dataset.closing === "true") finishMenuClose(menu);
  };
  menu.addEventListener("animationend", onEnd, { once: true });
  closingMenuTimers.set(menu, window.setTimeout(onEnd, 160));
  return true;
}

function hasOpenProposalMenu(): boolean {
  return Boolean(
    document.querySelector(
      '.pair-prop-menu:not([hidden]):not([data-closing="true"])',
    ),
  );
}

function syncProposalMenuRow(row: HTMLElement, planFirst: boolean): void {
  const action = row.dataset.proposalAction;
  const option = isPrimaryAction(action)
    ? PROPOSAL_MENU_BY_ACTION.get(action)
    : undefined;
  if (!option) return;
  const titleEl = row.querySelector(".pair-t");
  const descEl = row.querySelector(".pair-s");
  if (titleEl) {
    titleEl.textContent = planFirst ? option.planTitle : option.title;
  }
  if (descEl) {
    descEl.textContent = planFirst
      ? option.planDescription
      : option.description;
  }
}

function syncProposalPrimaryLabel(card: HTMLElement, planFirst: boolean): void {
  const mainBtn = card.querySelector(".pair-prop-split-main");
  if (mainBtn instanceof HTMLElement) {
    const raw = mainBtn.dataset.proposalAction;
    const action: ProposalPrimaryAction = isPrimaryAction(raw) ? raw : "here";
    const [startLabel, planLabel] = PROPOSAL_PRIMARY_LABELS[action];
    mainBtn.textContent = planFirst ? planLabel : startLabel;
  }
  for (const row of card.querySelectorAll(
    ".pair-prop-menu [data-proposal-action]",
  )) {
    if (row instanceof HTMLElement) syncProposalMenuRow(row, planFirst);
  }
}

function getProposalMenuRows(menu: HTMLElement): HTMLElement[] {
  return Array.from(
    menu.querySelectorAll('[role="menuitemradio"], [role="menuitem"]'),
  ).filter((el): el is HTMLElement => el instanceof HTMLElement);
}

function focusProposalMenuRow(
  rows: readonly HTMLElement[],
  mode: "first" | "last",
): void {
  if (rows.length === 0) return;
  if (mode === "last") {
    rows.at(-1)?.focus();
    return;
  }
  const checked = rows.find(
    (row) => row.getAttribute("aria-checked") === "true",
  );
  (checked ?? rows[0])?.focus();
}

function parseProposalHashId(rawHash: string): string | null {
  if (!rawHash) return null;
  const clean = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
  let prefix: string | null = null;
  if (clean.startsWith("proposal=")) prefix = "proposal=";
  else if (clean.startsWith("proposal-")) prefix = "proposal-";
  if (!prefix) return null;
  const value = clean.slice(prefix.length);
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function syncWorkTabInk(wrap: HTMLElement, animate: boolean): void {
  const tabList = wrap.querySelector(".pair-work-tabs");
  const ink = wrap.querySelector("[data-work-tab-ink]");
  const activeBtn = wrap.querySelector(
    '[data-work-tab-btn][aria-selected="true"]',
  );
  if (
    !(tabList instanceof HTMLElement) ||
    !(ink instanceof HTMLElement) ||
    !(activeBtn instanceof HTMLElement)
  ) {
    return;
  }
  const snap = !animate || prefersReducedMotion();
  if (snap) tabList.setAttribute("data-ink-snap", "1");
  else tabList.removeAttribute("data-ink-snap");
  ink.style.width = `${activeBtn.offsetWidth}px`;
  ink.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
  tabList.setAttribute("data-ink-ready", "1");
  if (snap) {
    ink.getBoundingClientRect();
    tabList.removeAttribute("data-ink-snap");
  }
}

function syncWorkCardsVisibility(
  cardsEl: HTMLElement,
  activeTab: WorkTabId,
  stayingProposalIds: Set<string>,
): void {
  cardsEl.setAttribute("aria-labelledby", `pairWorkTab-${activeTab}`);
  const presentIds = new Set<string>();
  let visibleCount = 0;
  for (const card of cardsEl.querySelectorAll<HTMLElement>(
    ":scope > [data-proposal][data-work-tab]",
  )) {
    const propId = card.getAttribute("data-proposal") ?? "";
    const cardTab = card.getAttribute("data-work-tab") ?? "";
    presentIds.add(propId);
    if (cardTab === activeTab) stayingProposalIds.delete(propId);
    const visible = cardTab === activeTab || stayingProposalIds.has(propId);
    card.hidden = !visible;
    if (visible) visibleCount += 1;
  }
  for (const id of Array.from(stayingProposalIds)) {
    if (!presentIds.has(id)) stayingProposalIds.delete(id);
  }
  const emptyEl = cardsEl.querySelector("[data-work-empty]");
  if (emptyEl instanceof HTMLElement) {
    emptyEl.textContent = WORK_EMPTY_MESSAGES[activeTab];
    emptyEl.hidden = visibleCount > 0;
  }
}

function resolveMenuKeyNextIndex(
  key: string,
  idx: number,
  length: number,
): number {
  if (key === "Home") return 0;
  if (key === "End") return length - 1;
  if (key === "ArrowDown") return idx < 0 ? 0 : (idx + 1) % length;
  return idx < 0 ? length - 1 : (idx - 1 + length) % length;
}

interface HubEventContext {
  readonly sessionId: string;
  readonly scheduleRefresh: () => void;
  readonly onSeenPages: (
    round: number,
    seenPages: Readonly<Record<string, number>>,
  ) => void;
}

function handleCollectionUpdatedEvent(
  payload: Record<string, unknown>,
  ctx: HubEventContext,
): void {
  const col = isRecord(payload.collection) ? payload.collection : null;
  const targetId = payload.sessionId ?? payload.collectionId ?? col?.id;
  if (targetId !== ctx.sessionId) return;
  const roundNum = payload.round;
  if (payload.kind === "pages:seen" && typeof roundNum === "number") {
    const parsedSeen = parseSeenPagesPayload(payload.seenPages);
    if (parsedSeen) {
      ctx.onSeenPages(roundNum, parsedSeen);
      return;
    }
  }
  ctx.scheduleRefresh();
}

function handleTargetHubEvent(
  type: unknown,
  payload: Record<string, unknown>,
  ctx: HubEventContext,
): void {
  if (payload.targetId !== ctx.sessionId) return;
  const isWorkView =
    parseSameSessionRoute(window.location.pathname, ctx.sessionId)?.view ===
    "work";
  if (type === "progress:updated" || type === "status:updated") {
    applyLiveRunsToDom(payload.runs);
    if (isWorkView || document.querySelector(".pair-doc .pair-loading-card")) {
      ctx.scheduleRefresh();
    }
    return;
  }
  if (type === "feedback:created" && isWorkView) ctx.scheduleRefresh();
}

function dispatchHubEvent(evt: Event, ctx: HubEventContext): void {
  const detail = evt instanceof CustomEvent ? evt.detail : null;
  if (!isRecord(detail) || !isRecord(detail.payload)) return;
  if (detail.type === "collection:updated") {
    handleCollectionUpdatedEvent(detail.payload, ctx);
    return;
  }
  handleTargetHubEvent(detail.type, detail.payload, ctx);
}

const MENU_NAV_KEYS = new Set(["ArrowDown", "ArrowUp", "Home", "End"]);

export interface WorkFocusSnapshot {
  readonly kind:
    | "proposal-menu-toggle"
    | "proposal-split-main"
    | "proposal-action"
    | "proposal-plan-first"
    | "proposal-delete"
    | "work-tab"
    | "work-new-toggle";
  readonly proposalId?: string;
  readonly value?: string;
}

function snapshotProposalControlFocus(
  active: HTMLElement,
  proposalId: string,
): WorkFocusSnapshot | null {
  if (active.hasAttribute("data-proposal-menu-toggle")) {
    return { kind: "proposal-menu-toggle", proposalId };
  }
  if (active.classList.contains("pair-prop-split-main")) {
    return { kind: "proposal-split-main", proposalId };
  }
  if (active.hasAttribute("data-proposal-action")) {
    return {
      kind: "proposal-action",
      proposalId,
      value: active.getAttribute("data-proposal-action") ?? "",
    };
  }
  if (active.hasAttribute("data-proposal-plan-first")) {
    return { kind: "proposal-plan-first", proposalId };
  }
  if (active.hasAttribute("data-proposal-delete")) {
    return { kind: "proposal-delete", proposalId };
  }
  return null;
}

function snapshotWorkFocus(docEl: Element): WorkFocusSnapshot | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !docEl.contains(active)) return null;
  if (active.hasAttribute("data-work-new-toggle")) {
    return { kind: "work-new-toggle" };
  }
  if (active.hasAttribute("data-work-tab-btn")) {
    const value = active.getAttribute("data-work-tab-btn") ?? "";
    return value ? { kind: "work-tab", value } : null;
  }
  const proposalId =
    active.closest("[data-proposal]")?.getAttribute("data-proposal") ?? "";
  return proposalId ? snapshotProposalControlFocus(active, proposalId) : null;
}

function findProposalCard(docEl: Element, proposalId: string): Element | null {
  for (const el of docEl.querySelectorAll("[data-proposal]")) {
    if (el.getAttribute("data-proposal") === proposalId) return el;
  }
  return null;
}

function findProposalFocusTarget(
  card: Element,
  snap: WorkFocusSnapshot,
): Element | null {
  if (snap.kind === "proposal-menu-toggle") {
    return card.querySelector("[data-proposal-menu-toggle]");
  }
  if (snap.kind === "proposal-split-main") {
    return card.querySelector(".pair-prop-split-main");
  }
  if (snap.kind === "proposal-plan-first") {
    return card.querySelector("[data-proposal-plan-first]");
  }
  if (snap.kind === "proposal-delete") {
    return card.querySelector("[data-proposal-delete]");
  }
  if (snap.kind === "proposal-action" && snap.value) {
    for (const el of card.querySelectorAll("[data-proposal-action]")) {
      if (el.getAttribute("data-proposal-action") === snap.value) return el;
    }
  }
  return null;
}

function findWorkFocusTarget(
  docEl: Element,
  snap: WorkFocusSnapshot,
): HTMLElement | null {
  let target: Element | null = null;
  if (snap.kind === "work-new-toggle") {
    target = docEl.querySelector("[data-work-new-toggle]");
  } else if (snap.kind === "work-tab" && snap.value) {
    for (const el of docEl.querySelectorAll("[data-work-tab-btn]")) {
      if (el.getAttribute("data-work-tab-btn") === snap.value) {
        target = el;
        break;
      }
    }
  } else if (snap.proposalId) {
    const card = findProposalCard(docEl, snap.proposalId);
    target = card ? findProposalFocusTarget(card, snap) : null;
  }
  if (!(target instanceof HTMLElement) || target.closest("[hidden]")) {
    return null;
  }
  return target;
}

function restoreWorkFocus(
  docEl: Element,
  snap: WorkFocusSnapshot | null,
): void {
  if (!snap) return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && docEl.contains(active)) return;
  findWorkFocusTarget(docEl, snap)?.focus({ preventScroll: true });
}

export function createWorkController(deps: WorkControllerDeps) {
  const { boot } = deps;
  let selectedWorkTab: WorkTabId | null = null;
  const stayingProposalIds = new Set<string>();
  let proposalMenuOpenScrollY = 0;
  let pendingDeferredSseRefresh = false;
  let scheduleSseRefreshFn: (() => void) | null = null;

  const newWorkModal = createNewWorkModalController({
    sessionId: boot.sessionId,
    onSaved(nextTab) {
      stayingProposalIds.clear();
      selectedWorkTab = nextTab;
      const parsed = parseSameSessionRoute(
        window.location.pathname,
        boot.sessionId,
      ) ?? { view: "work" };
      void deps.navigate(
        `${window.location.pathname}${window.location.search}`,
        parsed,
        "refresh",
      );
    },
    onStateChange() {
      deps.syncHostDrawerPins();
      flushDeferredSseRefresh();
    },
  });

  function flushDeferredSseRefresh(): void {
    if (
      !pendingDeferredSseRefresh ||
      hasOpenProposalMenu() ||
      newWorkModal.isOpen()
    ) {
      return;
    }
    pendingDeferredSseRefresh = false;
    scheduleSseRefreshFn?.();
  }

  function closeProposalMenus(returnFocus: boolean, immediate = false): void {
    let closedAny = false;
    for (const menu of document.querySelectorAll(
      ".pair-prop-menu:not([hidden])",
    )) {
      if (!(menu instanceof HTMLElement)) continue;
      if (closeSingleProposalMenu(menu, returnFocus, immediate)) {
        closedAny = true;
      }
    }
    if (closedAny) {
      deps.syncHostDrawerPins();
      flushDeferredSseRefresh();
    }
  }

  function openProposalMenu(
    toggleBtn: HTMLElement,
    focusMode: "first" | "last" | null,
  ): HTMLElement | null {
    const split = toggleBtn.closest(".pair-prop-split");
    const menu = split?.querySelector(".pair-prop-menu");
    if (!(menu instanceof HTMLElement)) return null;
    deps.closeRailPops();
    closeProposalMenus(false, true);
    cancelMenuClose(menu);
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
    if (
      vp.top + vp.height - rect.bottom < menuHeight + vp.bottomClear &&
      rect.top - vp.top >= menuHeight + vp.topClear
    ) {
      menu.dataset.flip = "up";
    }
    const minLeft = vp.left + 12;
    const maxLeft = Math.max(minLeft, vp.left + vp.width - menuWidth - 12);
    const clampedLeft = Math.min(
      maxLeft,
      Math.max(minLeft, splitRect.right - menuWidth),
    );
    menu.style.left = `${Math.round(clampedLeft - splitRect.left)}px`;
    menu.style.right = "auto";
    if (clampedLeft <= splitRect.left + 8) menu.dataset.align = "start";
    toggleBtn.setAttribute("aria-expanded", "true");
    deps.syncHostDrawerPins();
    if (focusMode) focusProposalMenuRow(getProposalMenuRows(menu), focusMode);
    return menu;
  }

  function syncWorkTabDom(animateInk = false): void {
    const wrap = document.querySelector("[data-work-tabs-wrap]");
    if (!(wrap instanceof HTMLElement)) return;
    if (!selectedWorkTab) {
      const attr = wrap.getAttribute("data-work-active-tab");
      selectedWorkTab = isWorkTabId(attr) ? attr : "proposed";
    }
    wrap.setAttribute("data-work-active-tab", selectedWorkTab);
    for (const btn of wrap.querySelectorAll("[data-work-tab-btn]")) {
      if (!(btn instanceof HTMLButtonElement)) continue;
      const active = btn.getAttribute("data-work-tab-btn") === selectedWorkTab;
      btn.setAttribute("aria-selected", String(active));
      btn.tabIndex = active ? 0 : -1;
    }
    syncWorkTabInk(wrap, animateInk);
    const cardsEl = wrap.querySelector("[data-work-cards]");
    if (cardsEl instanceof HTMLElement) {
      syncWorkCardsVisibility(cardsEl, selectedWorkTab, stayingProposalIds);
    }
  }

  function selectWorkTab(tabId: WorkTabId, focusTab: boolean): void {
    const changed = selectedWorkTab !== tabId;
    const cardsEl = document.querySelector("[data-work-cards]");
    const prevHeight =
      changed && cardsEl instanceof HTMLElement
        ? cardsEl.getBoundingClientRect().height
        : 0;
    closeProposalMenus(false);
    selectedWorkTab = tabId;
    stayingProposalIds.clear();
    syncWorkTabDom(changed);
    if (changed && !prefersReducedMotion() && cardsEl instanceof HTMLElement) {
      cancelHeightAnim(cardsEl);
      const nextHeight = cardsEl.getBoundingClientRect().height;
      if (prevHeight > 0 && nextHeight > 0) {
        animateHeightTransition(cardsEl, {
          fromH: prevHeight,
          toH: nextHeight,
          fadeIn: true,
          translateY: 4,
          duration: 200,
        });
      }
    }
    if (focusTab) {
      const btn = document.querySelector(`[data-work-tab-btn="${tabId}"]`);
      if (btn instanceof HTMLButtonElement) btn.focus();
    }
  }

  function focusProposalFromHash(rawHash: string): boolean {
    const propId = parseProposalHashId(rawHash);
    if (!propId) return false;
    const cardsEl = document.querySelector("[data-work-cards]");
    if (!(cardsEl instanceof HTMLElement)) return false;
    const targetCard = Array.from(cardsEl.children).find(
      (child): child is HTMLElement =>
        child instanceof HTMLElement &&
        child.getAttribute("data-proposal") === propId,
    );
    if (!targetCard) return false;
    const cardTab = targetCard.getAttribute("data-work-tab");
    if (isWorkTabId(cardTab)) {
      selectedWorkTab = cardTab;
      syncWorkTabDom(false);
    }
    targetCard.scrollIntoView({ behavior: "smooth", block: "center" });
    targetCard.classList.remove("pair-prop-flash");
    targetCard.getBoundingClientRect();
    targetCard.classList.add("pair-prop-flash");
    window.setTimeout(
      () => targetCard.classList.remove("pair-prop-flash"),
      2000,
    );
    return true;
  }

  async function sendProposalAction(
    card: HTMLElement,
    action: string,
    planItFirst?: boolean,
  ): Promise<void> {
    const propId = card.dataset.proposal;
    if (!propId) return;
    const body: Record<string, unknown> = { action };
    if (typeof planItFirst === "boolean") body.planItFirst = planItFirst;
    const revertToggle = (): void => {
      if (action !== "toggle-plan" || typeof planItFirst !== "boolean") return;
      const toggle = card.querySelector("[data-proposal-plan-first]");
      if (toggle instanceof HTMLInputElement) {
        toggle.checked = !planItFirst;
        syncProposalPrimaryLabel(card, !planItFirst);
      }
    };
    try {
      const res = await fetch(
        `/api/pair/sessions/${encodeURIComponent(boot.sessionId)}/proposals/${encodeURIComponent(propId)}/action`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      if (!res.ok) {
        revertToggle();
        pushOverlayStatus(
          "proposal-error",
          "warn",
          "Could not update proposal",
        );
        return;
      }
      if (action === "toggle-plan") return;
      if (document.querySelector("[data-work-tabs-wrap]")) {
        stayingProposalIds.add(propId);
      }
      const parsed = parseSameSessionRoute(
        window.location.pathname,
        boot.sessionId,
      ) ?? { view: "work" };
      await deps.navigate(
        `${window.location.pathname}${window.location.search}`,
        parsed,
        "refresh",
      );
    } catch {
      revertToggle();
      pushOverlayStatus("proposal-error", "warn", "Could not update proposal");
    }
  }

  async function deleteSavedWorkItem(card: HTMLElement): Promise<void> {
    const propId = card.getAttribute("data-proposal");
    if (!propId) return;
    try {
      const res = await fetch(
        `/api/pair/sessions/${encodeURIComponent(boot.sessionId)}/work-items/${encodeURIComponent(propId)}`,
        { method: "DELETE" },
      );
      if (!res.ok) {
        pushOverlayStatus("proposal-error", "warn", "Could not delete draft");
        return;
      }
      stayingProposalIds.delete(propId);
      const parsed = parseSameSessionRoute(
        window.location.pathname,
        boot.sessionId,
      ) ?? { view: "work" };
      await deps.navigate(
        `${window.location.pathname}${window.location.search}`,
        parsed,
        "refresh",
      );
    } catch {
      pushOverlayStatus("proposal-error", "warn", "Could not delete draft");
    }
  }

  function handleProposalToggleKeydown(
    evt: KeyboardEvent,
    toggle: HTMLElement,
  ): boolean {
    if (evt.key !== "ArrowDown" && evt.key !== "ArrowUp") return false;
    const menu = toggle
      .closest(".pair-prop-split")
      ?.querySelector(".pair-prop-menu");
    if (!(menu instanceof HTMLElement)) return false;
    evt.preventDefault();
    evt.stopPropagation();
    const mode = evt.key === "ArrowUp" ? "last" : "first";
    if (isMenuClosed(menu)) openProposalMenu(toggle, mode);
    else focusProposalMenuRow(getProposalMenuRows(menu), mode);
    return true;
  }

  if (
    document.querySelector(
      "[data-started-at], [data-rel-at], [data-rev-rel-at]",
    )
  ) {
    tickLiveTimes();
  }
  window.setInterval(() => {
    if (
      document.querySelector(
        "[data-started-at], [data-rel-at], [data-rev-rel-at]",
      )
    ) {
      tickLiveTimes();
    }
  }, 15_000);

  window.addEventListener("pair:reveal-anchor", (evt) => {
    const detail = evt instanceof CustomEvent ? evt.detail : null;
    const tabId =
      isRecord(detail) && typeof detail.tabId === "string" ? detail.tabId : "";
    if (isWorkTabId(tabId)) selectWorkTab(tabId, false);
  });

  window.addEventListener("hashchange", () => {
    focusProposalFromHash(window.location.hash);
  });

  return {
    hasOpenProposalMenu,
    isNewWorkPanelOpen: () => newWorkModal.isOpen(),
    closeProposalMenus,
    setNewWorkPanelOpen: (open: boolean): void => newWorkModal.setOpen(open),
    selectWorkTab,
    initWorkView(opts?: { readonly fresh?: boolean }): void {
      const fresh = Boolean(opts?.fresh);
      const wrap = document.querySelector("[data-work-tabs-wrap]");
      if (!(wrap instanceof HTMLElement)) {
        if (fresh) {
          selectedWorkTab = null;
          stayingProposalIds.clear();
          if (newWorkModal.isOpen()) newWorkModal.setOpen(false);
        }
        return;
      }
      if (fresh) {
        const attr = wrap.getAttribute("data-work-active-tab");
        selectedWorkTab = isWorkTabId(attr) ? attr : "proposed";
        stayingProposalIds.clear();
        if (newWorkModal.isOpen()) newWorkModal.setOpen(false);
      }
      syncWorkTabDom(false);
      newWorkModal.syncToggleExpanded();
      focusProposalFromHash(window.location.hash);
    },
    focusProposalFromHash,
    handleProposalKeydown(evt: KeyboardEvent): boolean {
      if (!MENU_NAV_KEYS.has(evt.key)) return false;
      const active = document.activeElement;
      if (!(active instanceof HTMLElement)) return false;
      const toggle = active.closest("[data-proposal-menu-toggle]");
      if (toggle instanceof HTMLElement) {
        return handleProposalToggleKeydown(evt, toggle);
      }
      const menu = active.closest(".pair-prop-menu");
      if (!(menu instanceof HTMLElement) || isMenuClosed(menu)) return false;
      const rows = getProposalMenuRows(menu);
      if (rows.length === 0) return false;
      evt.preventDefault();
      evt.stopPropagation();
      rows[
        resolveMenuKeyNextIndex(evt.key, rows.indexOf(active), rows.length)
      ]?.focus();
      return true;
    },
    handleProposalChange(target: EventTarget | null): boolean {
      if (!(target instanceof HTMLInputElement)) return false;
      if (!target.hasAttribute("data-proposal-plan-first")) return false;
      closeProposalMenus(false);
      const card = target.closest("[data-proposal]");
      if (card instanceof HTMLElement) {
        syncProposalPrimaryLabel(card, target.checked);
        void sendProposalAction(card, "toggle-plan", target.checked);
      }
      return true;
    },
    handleWorkUiClick(target: Element): boolean {
      const tabBtn = target.closest("[data-work-tab-btn]");
      if (tabBtn instanceof HTMLButtonElement) {
        const tabId = tabBtn.getAttribute("data-work-tab-btn");
        if (isWorkTabId(tabId)) selectWorkTab(tabId, false);
        return true;
      }
      if (
        target.closest("[data-work-new-toggle]") instanceof HTMLButtonElement
      ) {
        deps.closeAllPops();
        newWorkModal.setOpen(!newWorkModal.isOpen());
        return true;
      }
      const deleteBtn = target.closest("[data-proposal-delete]");
      if (deleteBtn instanceof HTMLButtonElement) {
        closeProposalMenus(false);
        const card = deleteBtn.closest("[data-proposal]");
        if (card instanceof HTMLElement) void deleteSavedWorkItem(card);
        return true;
      }
      return false;
    },
    handleProposalClick(target: Element): boolean {
      const menuToggle = target.closest("[data-proposal-menu-toggle]");
      if (menuToggle instanceof HTMLElement) {
        const menu = menuToggle
          .closest(".pair-prop-split")
          ?.querySelector(".pair-prop-menu");
        if (menu instanceof HTMLElement) {
          if (isMenuClosed(menu)) openProposalMenu(menuToggle, null);
          else closeProposalMenus(false);
        }
        return true;
      }
      const propBtn = target.closest("[data-proposal-action]");
      if (propBtn instanceof HTMLElement) {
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
    },
    handleWorkTabKeydown(evt: KeyboardEvent): void {
      const active = document.activeElement;
      if (
        !(active instanceof HTMLButtonElement) ||
        !active.hasAttribute("data-work-tab-btn")
      ) {
        return;
      }
      const curId = active.getAttribute("data-work-tab-btn");
      if (!isWorkTabId(curId)) return;
      const curIdx = WORK_TAB_ORDER.indexOf(curId);
      let nextIdx = -1;
      if (evt.key === "ArrowRight") {
        nextIdx = (curIdx + 1) % WORK_TAB_ORDER.length;
      } else if (evt.key === "ArrowLeft") {
        nextIdx = (curIdx - 1 + WORK_TAB_ORDER.length) % WORK_TAB_ORDER.length;
      } else if (evt.key === "Home") nextIdx = 0;
      else if (evt.key === "End") nextIdx = WORK_TAB_ORDER.length - 1;
      const nextTab = nextIdx >= 0 ? WORK_TAB_ORDER[nextIdx] : undefined;
      if (nextTab) {
        evt.preventDefault();
        selectWorkTab(nextTab, true);
      }
    },
    handleDetailsClick(evt: MouseEvent): void {
      if (
        evt.defaultPrevented ||
        evt.metaKey ||
        evt.ctrlKey ||
        evt.shiftKey ||
        evt.altKey
      ) {
        return;
      }
      const target = evt.target;
      if (!(target instanceof Element)) return;
      const summary = target.closest(
        ".pair-round-progress-head, .pair-round-summary-head, .pair-work-activity-head",
      );
      if (!(summary instanceof HTMLElement)) return;
      const details = summary.parentElement;
      if (!(details instanceof HTMLDetailsElement)) return;
      if (animateDisclosureHeight(details, summary)) evt.preventDefault();
    },
    handleWindowScroll() {
      if (!hasOpenProposalMenu()) return;
      if (Math.abs(window.scrollY - proposalMenuOpenScrollY) < 12) return;
      closeProposalMenus(false);
    },
    handleWindowResize() {
      const wrap = document.querySelector("[data-work-tabs-wrap]");
      if (wrap instanceof HTMLElement) syncWorkTabInk(wrap, false);
    },
    markDeferredSseRefresh() {
      pendingDeferredSseRefresh = true;
    },
    flushDeferredSseRefresh,
    snapshotWorkFocus,
    restoreWorkFocus,
    installLiveSessionEvents(
      onRefresh: () => Promise<void>,
      onSeenPages: (
        round: number,
        seenPages: Readonly<Record<string, number>>,
      ) => void,
    ): void {
      if (hasPreviewQueryParam(window.location.search)) {
        return;
      }
      let refreshTimer: number | null = null;
      let resumeTimer: number | null = null;
      const scheduleRefresh = (): void => {
        if (refreshTimer !== null) window.clearTimeout(refreshTimer);
        refreshTimer = window.setTimeout(() => {
          refreshTimer = null;
          void onRefresh();
        }, 120);
      };
      scheduleSseRefreshFn = scheduleRefresh;
      const scheduleResume = (): void => {
        if (resumeTimer !== null) window.clearTimeout(resumeTimer);
        resumeTimer = window.setTimeout(() => {
          resumeTimer = null;
          scheduleRefresh();
        }, 800);
      };
      window.addEventListener("pair:hub-event", (evt) => {
        dispatchHubEvent(evt, {
          sessionId: boot.sessionId,
          scheduleRefresh,
          onSeenPages,
        });
      });
      window.addEventListener("pair:hub-reconnected", scheduleRefresh);
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") scheduleResume();
      });
      window.addEventListener("pageshow", scheduleResume);
      window.addEventListener("beforeunload", () => {
        if (refreshTimer !== null) window.clearTimeout(refreshTimer);
        if (resumeTimer !== null) window.clearTimeout(resumeTimer);
      });
    },
  };
}
