import { parseSameSessionRoute } from "../shared/routes.ts";
import type { ParsedSessionRoute } from "../shared/routes.ts";
import { isMobileViewport } from "./dom.ts";
import {
  animateAccentWash,
  animateCollapseGhost,
  animateExpandIn,
  animateFlipY,
  animateVersionListDisclosure,
  cancelAnims,
  prefersReducedMotion,
} from "./motion.ts";
import {
  dispatchOverlayEvent,
  sendOverlayStatus,
  setOverlayDockActionBadge,
  setOverlayDockHidden,
} from "./overlay-bridge.ts";
import type {
  MutableShellBoot,
  NavMode,
  RoundProgressSummary,
} from "./types.ts";

const SIDEBAR_STORAGE_KEY = "pair:sidebar";

export type RailController = ReturnType<typeof createRailController>;

export interface RailControllerDeps {
  readonly boot: MutableShellBoot;
  readonly app: HTMLElement | null;
  readonly navEl: HTMLElement | null;
  readonly popMap: Readonly<Record<string, HTMLElement | null>>;
  readonly hasOpenProposalMenu: () => boolean;
  readonly closeProposalMenus: (returnFocus: boolean) => void;
  readonly navigate: (
    href: string,
    parsed: ParsedSessionRoute,
    mode?: NavMode,
  ) => Promise<boolean>;
}

function readStoredSidebarClosed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === "closed";
  } catch {
    return false;
  }
}

function writeStoredSidebarClosed(closed: boolean): void {
  try {
    if (closed) window.localStorage.setItem(SIDEBAR_STORAGE_KEY, "closed");
    else window.localStorage.removeItem(SIDEBAR_STORAGE_KEY);
  } catch {}
}

function isAutomatedBrowser(): boolean {
  return typeof navigator !== "undefined" && navigator.webdriver;
}

function navChildLink(el: Element): HTMLAnchorElement | null {
  if (
    el instanceof HTMLAnchorElement &&
    el.classList.contains("pair-nav-item")
  ) {
    return el;
  }
  const found = el.querySelector("a.pair-nav-item");
  return found instanceof HTMLAnchorElement ? found : null;
}

function navChildKey(el: Element): string {
  if (!(el instanceof HTMLElement)) return "";
  if (el.classList.contains("pair-nav-sep")) return "sep";
  const href = navChildLink(el)?.getAttribute("href") ?? "";
  if (!href) return "";
  try {
    return `path:${new URL(href, window.location.origin).pathname}`;
  } catch {
    return `path:${href}`;
  }
}

function navChildIsPending(el: Element): boolean {
  return Boolean(navChildLink(el)?.classList.contains("is-pending"));
}

function clearNavExitGhosts(container: Element): void {
  for (const ghost of container.querySelectorAll("[data-nav-exit-ghost]")) {
    cancelAnims(ghost);
    ghost.remove();
  }
}

function animateNavOpenSpace(el: HTMLElement, withWash: boolean): void {
  const target = el.matches("a.pair-nav-item")
    ? el
    : (el.querySelector(".pair-nav-row") ?? el);
  animateExpandIn(el, {
    duration: 200,
    withWash,
    washDuration: 850,
    washHold: 0.28,
    washTarget: target,
  });
}

function copyNonStyleAttributes(existing: Element, incoming: Element): void {
  existing.className = incoming.className;
  for (const attr of Array.from(existing.attributes)) {
    if (
      attr.name === "class" ||
      attr.name === "style" ||
      attr.name === "aria-current"
    ) {
      continue;
    }
    if (!incoming.hasAttribute(attr.name)) existing.removeAttribute(attr.name);
  }
  for (const attr of Array.from(incoming.attributes)) {
    if (attr.name === "class" || attr.name === "style") continue;
    existing.setAttribute(attr.name, attr.value);
  }
}

function readExpandedVersionState(el: HTMLElement): boolean | null {
  const btn = el.querySelector(".pair-nav-ver");
  const list = el.querySelector(".pair-nav-vers");
  if (!(btn instanceof HTMLElement) || !(list instanceof HTMLElement)) {
    return null;
  }
  return btn.getAttribute("aria-expanded") === "true" && !list.hidden;
}

function restoreExpandedVersionState(el: HTMLElement, expanded: boolean): void {
  const btn = el.querySelector(".pair-nav-ver");
  const list = el.querySelector(".pair-nav-vers");
  if (!(btn instanceof HTMLElement) || !(list instanceof HTMLElement)) return;
  btn.setAttribute("aria-expanded", expanded ? "true" : "false");
  list.hidden = !expanded;
}

function syncNavChildInPlace(
  existing: HTMLElement,
  incoming: HTMLElement,
): boolean {
  if (existing.tagName !== incoming.tagName) return false;
  if (existing.classList.contains("pair-nav-sep")) return true;
  const wasExpanded = readExpandedVersionState(existing);
  const becameCurrent =
    existing.querySelector(".pair-nav-row.is-current") === null &&
    incoming.querySelector(".pair-nav-row.is-current") !== null;
  copyNonStyleAttributes(existing, incoming);
  if (existing.innerHTML !== incoming.innerHTML) {
    existing.innerHTML = incoming.innerHTML;
  }
  if (wasExpanded !== null && !becameCurrent) {
    restoreExpandedVersionState(existing, wasExpanded);
  }
  return true;
}

interface PrevNavMeta {
  readonly index: number;
  readonly top: number;
  readonly height: number;
  readonly pending: boolean;
  readonly clone: HTMLElement;
}

function capturePrevNavState(navEl: HTMLElement): {
  readonly existingByKey: Map<string, HTMLElement>;
  readonly prevMeta: Map<string, PrevNavMeta>;
} {
  const existingByKey = new Map<string, HTMLElement>();
  const prevMeta = new Map<string, PrevNavMeta>();
  const children = Array.from(navEl.children).filter(
    (n): n is HTMLElement => n instanceof HTMLElement,
  );
  children.forEach((el, index) => {
    cancelAnims(el);
    const key = navChildKey(el);
    if (!key) return;
    existingByKey.set(key, el);
    const rect = el.getBoundingClientRect();
    const cloned = el.cloneNode(true);
    if (cloned instanceof HTMLElement) {
      prevMeta.set(key, {
        index,
        top: rect.top,
        height: rect.height,
        pending: navChildIsPending(el),
        clone: cloned,
      });
    }
  });
  return { existingByKey, prevMeta };
}

function applyOrderedChildren(
  navEl: HTMLElement,
  ordered: readonly HTMLElement[],
): void {
  for (let i = 0; i < ordered.length; i += 1) {
    const node = ordered[i];
    if (!node) continue;
    const current = navEl.children[i] ?? null;
    if (current !== node) navEl.insertBefore(node, current);
  }
  while (navEl.children.length > ordered.length) {
    navEl.lastElementChild?.remove();
  }
}

interface NavReconcilePlan {
  readonly addedNodes: HTMLElement[];
  readonly publishedNodes: HTMLElement[];
  readonly surviving: Array<{ node: HTMLElement; key: string }>;
  readonly orderedNodes: HTMLElement[];
}

function collectIncomingNavKeys(
  incoming: readonly HTMLElement[],
  existingByKey: ReadonlyMap<string, HTMLElement>,
): { readonly keys: Set<string>; readonly sharedPages: number } {
  const keys = new Set<string>();
  let sharedPages = 0;
  for (const inc of incoming) {
    const key = navChildKey(inc);
    if (!key) continue;
    keys.add(key);
    if (key !== "sep" && existingByKey.has(key)) sharedPages += 1;
  }
  return { keys, sharedPages };
}

function reconcileOneNavNode(
  inc: HTMLElement,
  state: {
    readonly existingByKey: ReadonlyMap<string, HTMLElement>;
    readonly prevMeta: ReadonlyMap<string, PrevNavMeta>;
    readonly plan: NavReconcilePlan;
  },
): void {
  const key = navChildKey(inc);
  const existing = state.existingByKey.get(key);
  if (existing && syncNavChildInPlace(existing, inc)) {
    if (state.prevMeta.get(key)?.pending && !navChildIsPending(existing)) {
      state.plan.publishedNodes.push(existing);
    }
    state.plan.surviving.push({ node: existing, key });
    state.plan.orderedNodes.push(existing);
    return;
  }
  const cloned = inc.cloneNode(true);
  if (!(cloned instanceof HTMLElement)) return;
  state.plan.orderedNodes.push(cloned);
  if (existing) state.plan.surviving.push({ node: cloned, key });
  else if (key && key !== "sep") state.plan.addedNodes.push(cloned);
}

function reconcileIncomingNavNodes(
  incoming: readonly HTMLElement[],
  existingByKey: ReadonlyMap<string, HTMLElement>,
  prevMeta: ReadonlyMap<string, PrevNavMeta>,
): NavReconcilePlan {
  const plan: NavReconcilePlan = {
    addedNodes: [],
    publishedNodes: [],
    surviving: [],
    orderedNodes: [],
  };
  for (const inc of incoming) {
    reconcileOneNavNode(inc, { existingByKey, prevMeta, plan });
  }
  return plan;
}

function animateRemovedNavGhosts(
  navEl: HTMLElement,
  prevMeta: ReadonlyMap<string, PrevNavMeta>,
  opts: {
    readonly incomingKeys: ReadonlySet<string>;
    readonly orderedNodes: readonly HTMLElement[];
  },
): boolean {
  let usedExitGhost = false;
  for (const [key, meta] of prevMeta.entries()) {
    if (opts.incomingKeys.has(key) || key === "sep") continue;
    const beforeNode = opts.orderedNodes[meta.index] ?? null;
    if (
      animateCollapseGhost({
        clone: meta.clone,
        parent: navEl,
        beforeNode,
        prevHeight: meta.height,
        ghostAttr: "data-nav-exit-ghost",
        duration: 180,
      })
    ) {
      usedExitGhost = true;
    }
  }
  return usedExitGhost;
}

function animateNavReconcileMotion(
  plan: NavReconcilePlan,
  prevMeta: ReadonlyMap<string, PrevNavMeta>,
  usedExitGhost: boolean,
): void {
  for (const node of plan.addedNodes) animateNavOpenSpace(node, true);
  for (const node of plan.publishedNodes) {
    const target = node.matches("a.pair-nav-item")
      ? node
      : (node.querySelector(".pair-nav-row") ?? node);
    animateAccentWash(target, 850, 0.28);
  }
  if (usedExitGhost || plan.addedNodes.length > 0) return;
  for (const entry of plan.surviving) {
    const meta = prevMeta.get(entry.key);
    if (meta) {
      animateFlipY(entry.node, meta.top, {
        duration: 200,
        minDelta: 0.5,
        cancelPrior: true,
      });
    }
  }
}

function patchNavElementSmooth(navEl: HTMLElement, nextHtml: string): void {
  clearNavExitGhosts(navEl);
  if (prefersReducedMotion() || navEl.children.length === 0) {
    navEl.innerHTML = nextHtml;
    return;
  }
  const tpl = document.createElement("template");
  tpl.innerHTML = nextHtml;
  const incoming = Array.from(tpl.content.children).filter(
    (n): n is HTMLElement => n instanceof HTMLElement,
  );
  const { existingByKey, prevMeta } = capturePrevNavState(navEl);
  const { keys: incomingKeys, sharedPages } = collectIncomingNavKeys(
    incoming,
    existingByKey,
  );
  if (sharedPages === 0) {
    navEl.innerHTML = nextHtml;
    return;
  }
  const plan = reconcileIncomingNavNodes(incoming, existingByKey, prevMeta);
  applyOrderedChildren(navEl, plan.orderedNodes);
  const usedExitGhost = animateRemovedNavGhosts(navEl, prevMeta, {
    incomingKeys,
    orderedNodes: plan.orderedNodes,
  });
  animateNavReconcileMotion(plan, prevMeta, usedExitGhost);
}

function collectHrefTops(container: HTMLElement): Map<string, number> {
  const prevTops = new Map<string, number>();
  for (const row of container.querySelectorAll("a[href]")) {
    const href = row.getAttribute("href");
    if (href) prevTops.set(href, row.getBoundingClientRect().top);
  }
  return prevTops;
}

function patchRoundPopElementSmooth(
  roundPop: HTMLElement,
  nextHtml: string,
): void {
  clearNavExitGhosts(roundPop);
  if (
    roundPop.hidden ||
    prefersReducedMotion() ||
    roundPop.children.length === 0
  ) {
    roundPop.innerHTML = nextHtml;
    return;
  }
  const prevTops = collectHrefTops(roundPop);
  roundPop.innerHTML = nextHtml;
  for (const row of roundPop.querySelectorAll("a[href]")) {
    if (!(row instanceof HTMLElement)) continue;
    const href = row.getAttribute("href");
    if (!href) continue;
    const prevTop = prevTops.get(href);
    if (prevTop === undefined) {
      animateNavOpenSpace(row, true);
    } else {
      animateFlipY(row, prevTop, {
        duration: 200,
        minDelta: 0.5,
        cancelPrior: true,
      });
    }
  }
}

export function createRailController(deps: RailControllerDeps) {
  const { boot, app, navEl, popMap } = deps;
  const root = document.documentElement;
  let openPop: string | null = null;
  let swallowNextOutsideClick = false;
  let swallowResetTimer: number | null = null;
  let roundProgress: RoundProgressSummary | null = boot.roundProgress;
  let roundProgressPushed = false;
  let lastMobileViewport = isMobileViewport();
  let resizeModeTimer: number | null = null;
  let lastPastRoundState = {
    isSnapshot: false,
    roundNum: 0,
    latestRoundNum: 0,
  };
  let pendingSeenCleanup: (() => void) | null = null;

  const serverSeenByRound = new Map<number, Set<string>>();
  if (boot.seenPages.length > 0 && boot.latestRound) {
    serverSeenByRound.set(boot.latestRound, new Set(boot.seenPages));
  }

  function seenStorageKey(round: number): string {
    return `pair:seen:${boot.sessionId}:r${round}`;
  }

  function readLocalSeenPages(round: number): Set<string> {
    try {
      const raw = window.localStorage.getItem(seenStorageKey(round));
      if (!raw) return new Set();
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed)
        ? new Set(
            parsed.filter((item): item is string => typeof item === "string"),
          )
        : new Set();
    } catch {
      return new Set();
    }
  }

  function writeLocalSeenPages(round: number, seen: Set<string>): void {
    try {
      window.localStorage.setItem(
        seenStorageKey(round),
        JSON.stringify(Array.from(seen)),
      );
    } catch {}
  }

  function readSeenPages(round: number): Set<string> {
    const merged = readLocalSeenPages(round);
    const serverSet = serverSeenByRound.get(round);
    if (serverSet) {
      for (const id of serverSet) merged.add(id);
    }
    return merged;
  }

  function persistSeenPagesToHub(
    round: number,
    pageIds: readonly string[],
  ): void {
    if (isAutomatedBrowser() || !round || pageIds.length === 0) return;
    const url = `/api/pair/sessions/${encodeURIComponent(boot.sessionId)}/seen`;
    void fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ round, pageIds }),
    })
      .then((res) => res.text())
      .catch(() => {});
  }

  function scheduleHumanSeenPersist(round: number, pageId: string): void {
    pendingSeenCleanup?.();
    pendingSeenCleanup = null;
    if (isAutomatedBrowser()) return;
    let settled = false;
    let timerId: number | null = null;

    const seenEvents = ["pointerdown", "keydown", "wheel", "scroll"] as const;
    const cleanup = (): void => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
      document.removeEventListener("visibilitychange", onVisibility);
      for (const name of seenEvents) {
        window.removeEventListener(name, commit, true);
      }
      if (pendingSeenCleanup === cleanup) pendingSeenCleanup = null;
    };

    const commit = (): void => {
      if (settled || document.visibilityState === "hidden") return;
      settled = true;
      cleanup();
      const serverSet = serverSeenByRound.get(round) ?? new Set<string>();
      if (!serverSet.has(pageId)) {
        serverSet.add(pageId);
        serverSeenByRound.set(round, serverSet);
        persistSeenPagesToHub(round, [pageId]);
      }
    };

    const startDwell = (): void => {
      if (
        settled ||
        timerId !== null ||
        document.visibilityState === "hidden"
      ) {
        return;
      }
      timerId = window.setTimeout(commit, 800);
    };

    const onVisibility = (): void => {
      if (document.visibilityState === "hidden") {
        if (timerId !== null) {
          window.clearTimeout(timerId);
          timerId = null;
        }
      } else {
        startDwell();
      }
    };

    pendingSeenCleanup = cleanup;
    document.addEventListener("visibilitychange", onVisibility);
    const passiveCap = { capture: true, passive: true } as const;
    for (const name of seenEvents) {
      window.addEventListener(name, commit, passiveCap);
    }
    startDwell();
  }

  function isRailCollapsed(): boolean {
    if (isMobileViewport()) return root.dataset.sidebar !== "open";
    return root.dataset.sidebar === "closed";
  }

  function syncHostDrawerPins(): void {
    const isDrawerOpen = isMobileViewport() && !isRailCollapsed();
    const maskPins =
      isDrawerOpen || openPop !== null || deps.hasOpenProposalMenu();
    root.dataset.pairHostDrawerOpen = maskPins ? "true" : "false";
    dispatchOverlayEvent("pair:host-drawer", { open: maskPins });
  }

  function syncDockHiddenForRail(collapsed: boolean): void {
    const isOpen = isMobileViewport() && !collapsed;
    root.toggleAttribute("data-pair-sidebar-open", isOpen);
    syncHostDrawerPins();
    dispatchOverlayEvent("pair-overlay:sidebar-toggled", { open: isOpen });
    setOverlayDockHidden(isOpen);
  }

  function isProgressVisibleOnPage(): boolean {
    const route = parseSameSessionRoute(
      window.location.pathname,
      boot.sessionId,
    );
    if (route?.view === "work") return true;
    return Boolean(document.querySelector(".pair-doc .pair-loading-card"));
  }

  function syncCollapsedRailProgress(collapsed: boolean): void {
    if (
      collapsed &&
      !isProgressVisibleOnPage() &&
      roundProgress?.active &&
      roundProgress.total > 0
    ) {
      sendOverlayStatus({
        key: "pair-round-progress",
        kind: "activity",
        tone: "neutral",
        text: `Building ${roundProgress.title}, ${roundProgress.done} of ${roundProgress.total}`,
      });
      roundProgressPushed = true;
      return;
    }
    if (roundProgressPushed) {
      sendOverlayStatus({ key: "pair-round-progress", text: "", clear: true });
      roundProgressPushed = false;
    }
  }

  function closeRailPops(): void {
    const hadOpen = openPop !== null;
    openPop = null;
    for (const el of Object.values(popMap)) {
      if (el && !el.hidden) el.hidden = true;
    }
    if (hadOpen) syncHostDrawerPins();
  }

  function closeAllPops(): void {
    closeRailPops();
    deps.closeProposalMenus(false);
  }

  function setOpenPop(key: string): void {
    deps.closeProposalMenus(false);
    openPop = openPop === key ? null : key;
    for (const [k, el] of Object.entries(popMap)) {
      const nextHidden = openPop !== k;
      if (el && el.hidden !== nextHidden) el.hidden = nextHidden;
    }
    syncHostDrawerPins();
  }

  function setRailCollapsed(collapsed: boolean, persist: boolean): void {
    if (!app) return;
    if (isMobileViewport()) {
      if (collapsed) {
        if (readStoredSidebarClosed()) root.dataset.sidebar = "closed";
        else delete root.dataset.sidebar;
      } else {
        root.dataset.sidebar = "open";
      }
    } else {
      if (collapsed) root.dataset.sidebar = "closed";
      else delete root.dataset.sidebar;
      if (persist) writeStoredSidebarClosed(collapsed);
    }
    app.classList.toggle("collapsed", collapsed);
    closeAllPops();
    syncDockHiddenForRail(collapsed);
    syncCollapsedRailProgress(collapsed);
  }

  function resolveLatestRoundHref(): string {
    const sid = encodeURIComponent(boot.sessionId);
    const agreedHref = `/s/${sid}/agreed`;
    const parsed = parseSameSessionRoute(
      window.location.pathname,
      boot.sessionId,
    );
    if (parsed?.view === "page" && parsed.page && navEl) {
      const samePageLatest = `/s/${sid}/p/${encodeURIComponent(parsed.page)}`;
      for (const link of navEl.querySelectorAll(".pair-nav-ver-link")) {
        if (link.getAttribute("href") === samePageLatest) return samePageLatest;
      }
    }
    return agreedHref;
  }

  function navigateToLatestRound(): void {
    closeAllPops();
    const latestHref = resolveLatestRoundHref();
    const parsedLatest = parseSameSessionRoute(latestHref, boot.sessionId);
    if (parsedLatest) void deps.navigate(latestHref, parsedLatest);
    else window.location.assign(latestHref);
  }

  function syncPastRoundStatus(opts: {
    readonly isSnapshot: boolean;
    readonly roundNum: number;
    readonly latestRoundNum: number;
  }): void {
    lastPastRoundState = opts;
    if (!opts.isSnapshot || opts.roundNum === opts.latestRoundNum) {
      sendOverlayStatus({ key: "pair-past-round", text: "" });
      return;
    }
    sendOverlayStatus({
      key: "pair-past-round",
      kind: "state",
      tone: "warn",
      bypassSuppress: true,
      text: `Round ${opts.roundNum} · Read only`,
      actionLabel: `Round ${opts.latestRoundNum} →`,
      onAction: navigateToLatestRound,
    });
  }

  function syncNavNewBadges(): void {
    if (!navEl) return;
    const seen = readSeenPages(boot.latestRound);
    let unseenCount = 0;
    for (const badge of navEl.querySelectorAll("[data-new-badge]")) {
      const pageId = badge.getAttribute("data-new-badge");
      const link = badge.closest(".pair-nav-item");
      if (
        (pageId && seen.has(pageId)) ||
        link?.getAttribute("aria-current") === "page"
      ) {
        badge.remove();
      } else {
        unseenCount += 1;
      }
    }
    setOverlayDockActionBadge(
      "pair-sidebar",
      unseenCount > 0 ? unseenCount : null,
    );
  }

  function clearOutsideClickSwallow(): void {
    swallowNextOutsideClick = false;
    if (swallowResetTimer !== null) {
      window.clearTimeout(swallowResetTimer);
      swallowResetTimer = null;
    }
  }

  function initRail(): void {
    const isPreviewEmbed =
      window.self !== window.top &&
      new URLSearchParams(window.location.search).get("__pair_preview") === "1";
    const initialCollapsed =
      isPreviewEmbed || isMobileViewport() ? true : readStoredSidebarClosed();
    setRailCollapsed(initialCollapsed, false);
  }

  return {
    initRail,
    isRailCollapsed,
    setRailCollapsed,
    hasOpenRailPop: () => openPop !== null,
    setOpenPop,
    closeRailPops,
    closeAllPops,
    isInsideOpenPopOrTrigger(target: EventTarget | null): boolean {
      if (!(target instanceof Element)) return false;
      return Boolean(
        target.closest(".pair-pop, [data-open], [data-proposal-menu-toggle]"),
      );
    },
    armOutsideClickSwallow() {
      swallowNextOutsideClick = true;
      if (swallowResetTimer !== null) window.clearTimeout(swallowResetTimer);
      swallowResetTimer = window.setTimeout(() => {
        swallowNextOutsideClick = false;
        swallowResetTimer = null;
      }, 400);
    },
    consumeOutsideClickSwallow() {
      if (!swallowNextOutsideClick) return false;
      clearOutsideClickSwallow();
      return true;
    },
    clearOutsideClickSwallow,
    syncHostDrawerPins,
    syncDockHiddenForRail,
    setRoundProgress(next: RoundProgressSummary | null): void {
      roundProgress = next;
    },
    syncCollapsedRailProgress,
    syncPastRoundStatus,
    applyServerSeenPages(round: number, pageIds: readonly string[]): void {
      if (!round) return;
      const serverSet = serverSeenByRound.get(round) ?? new Set<string>();
      for (const id of pageIds) {
        if (id) serverSet.add(id);
      }
      serverSeenByRound.set(round, serverSet);
      writeLocalSeenPages(round, readSeenPages(round));
    },
    markPageSeen(pageId: string, round: number): void {
      if (!pageId || !round) return;
      const seen = readSeenPages(round);
      const needsServer = !(serverSeenByRound.get(round)?.has(pageId) ?? false);
      seen.add(pageId);
      writeLocalSeenPages(round, seen);
      if (needsServer) scheduleHumanSeenPersist(round, pageId);
    },
    syncLocalSeenPagesToHub(round: number): void {
      if (
        isAutomatedBrowser() ||
        document.visibilityState === "hidden" ||
        !round
      ) {
        return;
      }
      const local = readLocalSeenPages(round);
      if (local.size === 0) return;
      const serverSet = serverSeenByRound.get(round) ?? new Set<string>();
      const missing: string[] = [];
      for (const id of local) {
        if (!serverSet.has(id)) {
          missing.push(id);
          serverSet.add(id);
        }
      }
      if (missing.length > 0) {
        serverSeenByRound.set(round, serverSet);
        persistSeenPagesToHub(round, missing);
      }
    },
    syncNavNewBadges,
    patchNavChromeSmooth(nextHtml: string): void {
      if (navEl) patchNavElementSmooth(navEl, nextHtml);
    },
    patchRoundPopSmooth(nextHtml: string): void {
      if (popMap.round) patchRoundPopElementSmooth(popMap.round, nextHtml);
    },
    toggleNavVersionList(verBtn: HTMLButtonElement): void {
      if (!navEl) return;
      const controlsId = verBtn.getAttribute("aria-controls") ?? "";
      const group = verBtn.closest(".pair-nav-group");
      const list =
        (controlsId ? document.getElementById(controlsId) : null) ??
        group?.querySelector(".pair-nav-vers") ??
        null;
      if (!(list instanceof HTMLElement)) return;
      const nextExpanded = verBtn.getAttribute("aria-expanded") !== "true";
      verBtn.setAttribute("aria-expanded", nextExpanded ? "true" : "false");
      animateVersionListDisclosure(list, nextExpanded);
    },
    triggerRoundExport() {
      const exportRoundEl = document.getElementById("pairExportRound");
      const fallbackHref = `/api/pair/sessions/${encodeURIComponent(boot.sessionId)}/export?round=${boot.round}`;
      const fallbackFile = `${boot.sessionId}-round-${boot.round}.html`;
      const href =
        exportRoundEl instanceof HTMLAnchorElement &&
        exportRoundEl.getAttribute("href")
          ? exportRoundEl.href
          : fallbackHref;
      const filename =
        exportRoundEl instanceof HTMLAnchorElement &&
        exportRoundEl.getAttribute("download")
          ? (exportRoundEl.getAttribute("download") ?? fallbackFile)
          : fallbackFile;
      const link = document.createElement("a");
      link.href = href;
      link.download = filename;
      link.rel = "noopener";
      link.style.display = "none";
      document.body.append(link);
      link.click();
      link.remove();
    },
    handleResize() {
      deps.closeProposalMenus(false);
      if (!app) return;
      const nowMobile = isMobileViewport();
      if (nowMobile !== lastMobileViewport) {
        lastMobileViewport = nowMobile;
        root.setAttribute("data-resizing", "1");
        if (resizeModeTimer !== null) window.clearTimeout(resizeModeTimer);
        resizeModeTimer = window.setTimeout(() => {
          root.removeAttribute("data-resizing");
          resizeModeTimer = null;
        }, 60);
      }
      if (!nowMobile && root.dataset.sidebar === "open") {
        setRailCollapsed(readStoredSidebarClosed(), false);
        return;
      }
      const collapsed = isRailCollapsed();
      app.classList.toggle("collapsed", collapsed);
      syncDockHiddenForRail(collapsed);
      syncCollapsedRailProgress(collapsed);
    },
    handleOverlayReady() {
      syncNavNewBadges();
      syncPastRoundStatus(lastPastRoundState);
    },
  };
}
