import {
  hasPreviewQueryParam,
  parseSameSessionRoute,
} from "../shared/routes.ts";
import {
  dispatchOverlayEvent,
  getInnerScrollPane,
  getOverlayApi,
  hasOpenDialog,
  isEventInsideOverlayHost,
  isMobileViewport,
  tickLiveTimes,
} from "./dom.ts";
import { rememberServerMarkup } from "./morph.ts";
import { createNavigationController } from "./navigation.ts";
import { createRailController, createSeenPages } from "./rail.ts";
import type { SeenPages } from "./types.ts";
import { isRecord, parseSeenPagesPayload, parseShellBoot } from "./types.ts";
import { createWorkController } from "./work.ts";

function readBootPayload(): unknown {
  const el = document.getElementById("__pair_shell_boot__");
  if (!el?.textContent) return {};
  try {
    return JSON.parse(el.textContent);
  } catch {
    return {};
  }
}

function resolveSettingActionId(detail: unknown): string {
  if (typeof detail === "string") return detail;
  if (!isRecord(detail)) return "";
  if (typeof detail.fieldId === "string") return detail.fieldId;
  if (typeof detail.id === "string") return detail.id;
  if (typeof detail.action === "string") return detail.action;
  return "";
}

function hasModifier(evt: MouseEvent): boolean {
  return evt.metaKey || evt.ctrlKey || evt.shiftKey || evt.altKey;
}

function swallow(evt: Event): void {
  evt.preventDefault();
  evt.stopPropagation();
  evt.stopImmediatePropagation();
}

function bootPairShell(): void {
  const boot = parseShellBoot(readBootPayload());
  const app = document.getElementById("pairApp");
  const navEl = document.getElementById("pairNav");
  const popMap = {
    session: document.getElementById("pairSessionPop"),
    round: document.getElementById("pairRoundPop"),
  };
  // Baseline for every later morph, taken before the client edits anything.
  rememberServerMarkup(document.querySelector(".pair-doc"));
  rememberServerMarkup(navEl);
  rememberServerMarkup(popMap.round);

  const resetLayoutWidths = installEdges(
    document.getElementById("pairAppBody"),
  );
  const seen = createSeenPages(boot, navEl);
  const nav = createNavigationController({
    boot,
    app,
    seen,
    getRail: () => rail,
    getWork: () => work,
  });
  const rail = createRailController({
    boot,
    app,
    navEl,
    popMap,
    hasOpenProposalMenu: () => work.hasOpenMenu(),
    closeProposalMenus: () => work.closeMenu(),
    navigate: nav.navigateInPlace,
  });
  const hub = installHubEvents({
    sessionId: boot.sessionId,
    refresh: () => void nav.refreshFromHub(),
    onSeenPages(round, pages) {
      seen.applyFromHub(round, pages);
      seen.syncBadges();
    },
  });
  const work = createWorkController({
    boot,
    closeRailPop: rail.closePop,
    closeAllPops: rail.closeAllPops,
    syncHostDrawerPins: rail.syncHostDrawerPins,
    scheduleRefresh: hub.scheduleRefresh,
    navigate: nav.navigateInPlace,
  });

  rail.init();
  const initial = parseSameSessionRoute(
    window.location.pathname,
    boot.sessionId,
  );
  const isInitialSnapshot =
    boot.isSnapshot ||
    boot.round !== boot.latestRound ||
    new URLSearchParams(window.location.search).has("rev");
  if (
    initial?.page &&
    !isInitialSnapshot &&
    !document.querySelector(".pair-doc .pair-loading-card")
  ) {
    seen.markSeen(initial.page, boot.latestRound, {
      rev: boot.pageRevision ?? undefined,
    });
  }
  seen.syncLocalToHub();
  work.initView({ fresh: true });
  work.focusProposal(window.location.hash);
  tickLiveTimes();
  window.setInterval(tickLiveTimes, 15_000);
  if (!document.querySelector('#__pair_tsx_root__[data-tsx-loading="1"]')) {
    document.documentElement.removeAttribute("data-pair-nav-loading");
  }

  const syncOverlay = (): void => {
    seen.syncBadges();
    rail.syncPastRoundStatus();
  };
  syncOverlay();
  window.addEventListener("pair-overlay:ready", syncOverlay);
  if (!getOverlayApi()) {
    window.addEventListener("load", rail.syncCollapsedProgress);
  }
  window.addEventListener("pair:toggle-sidebar", () =>
    rail.setCollapsed(!rail.isCollapsed(), true),
  );
  window.addEventListener("pair:setting-action", (evt) => {
    const detail: unknown = evt instanceof CustomEvent ? evt.detail : null;
    const actionId = resolveSettingActionId(detail);
    if (actionId === "reset-frame-width") resetLayoutWidths();
    else if (actionId === "export-round") rail.exportRound();
  });
  window.addEventListener("pair-overlay:navigate", (evt) =>
    nav.handleOverlayNavigate(evt),
  );
  window.addEventListener("pair-overlay:feedback-sent", () =>
    nav.handleFeedbackSent(),
  );
  window.addEventListener("popstate", () => nav.handlePopstate());
  window.addEventListener("resize", () => {
    rail.handleResize();
    work.handleResize();
  });
  window.addEventListener("scroll", work.handleScroll, { passive: true });

  const hasOpenLayer = (): boolean => rail.hasOpenPop() || work.hasOpenMenu();

  // A press outside an open layer only dismisses it, and never reaches the page.
  window.addEventListener(
    "pointerdown",
    (evt) => {
      rail.disarmClickSwallow();
      if (!hasOpenLayer() || rail.isInsideOpenPopOrTrigger(evt.target)) return;
      rail.closeAllPops();
      if (isEventInsideOverlayHost(evt)) return;
      if (evt.pointerType !== "touch") evt.preventDefault();
      evt.stopPropagation();
      evt.stopImmediatePropagation();
      rail.armClickSwallow();
    },
    true,
  );
  window.addEventListener(
    "click",
    (evt) => {
      const wasArmed = rail.disarmClickSwallow();
      if (isEventInsideOverlayHost(evt)) return;
      if (wasArmed) swallow(evt);
      else if (hasOpenLayer() && !rail.isInsideOpenPopOrTrigger(evt.target)) {
        swallow(evt);
        rail.closeAllPops();
      }
    },
    true,
  );

  /** Closes the topmost open layer. Returns false when nothing was open. */
  function dismissTopLayer(evt: KeyboardEvent): boolean {
    if (rail.hasOpenPop()) rail.closeAllPops();
    else if (work.hasOpenMenu()) work.closeMenu(true);
    else if (work.isModalOpen() && !isEventInsideOverlayHost(evt)) {
      work.closeModal();
      document.querySelector<HTMLElement>("[data-work-new-toggle]")?.focus();
    } else if (isMobileViewport() && !rail.isCollapsed() && !hasOpenDialog()) {
      rail.setCollapsed(true, false);
    } else return false;
    return true;
  }
  window.addEventListener(
    "keydown",
    (evt) => {
      if (evt.key !== "Escape") work.handleMenuKeydown(evt);
      else if (dismissTopLayer(evt)) swallow(evt);
    },
    true,
  );

  document.addEventListener("change", (evt) => work.handleChange(evt.target));
  document.addEventListener("keydown", (evt) => {
    work.handleTabKeydown(evt);
    nav.handleKeydown(evt);
  });

  function startCrossSessionNavigation(
    evt: MouseEvent,
    target: Element,
  ): boolean {
    const link = target.closest<HTMLAnchorElement>("#pairSessionPop a");
    if (!link || hasModifier(evt) || link.hasAttribute("download")) {
      return false;
    }
    rail.closeAllPops();
    try {
      window.sessionStorage.setItem("pair:nav-pending-ts", String(Date.now()));
    } catch {}
    app?.classList.add("loading-view");
    dispatchOverlayEvent("pair-overlay:nav-pending", { pending: true });
    return true;
  }

  function followShellLink(evt: MouseEvent, target: Element): boolean {
    const link = target.closest<HTMLAnchorElement>(
      ".pair-nav-item, .pair-nav-ver-link, #pairRoundPop a, a.pair-prog-link, a.pg-foot-link",
    );
    if (
      !link ||
      hasModifier(evt) ||
      link.hasAttribute("download") ||
      !nav.navigateToUrl(new URL(link.href), evt.isTrusted)
    ) {
      return false;
    }
    evt.preventDefault();
    return true;
  }

  function handleRailClick(target: Element): boolean {
    const versions = target.closest<HTMLButtonElement>(".pair-nav-ver");
    const trigger = target.closest<HTMLElement>("[data-open]");
    if (versions) {
      rail.closeAllPops();
      rail.toggleVersions(versions);
    } else if (target.closest(".pair-pop a[download]")) rail.closeAllPops();
    else if (target.closest(".pair-scrim")) rail.setCollapsed(true, false);
    else if (trigger?.dataset.open) rail.togglePop(trigger.dataset.open);
    else return false;
    return true;
  }

  document.addEventListener("click", (evt) => {
    const { target } = evt;
    if (!(target instanceof Element)) return;
    if (!hasModifier(evt)) work.handleDetailsClick(evt, target);
    if (
      startCrossSessionNavigation(evt, target) ||
      followShellLink(evt, target) ||
      handleRailClick(target)
    ) {
      return;
    }
    if (work.handleClick(target)) return;
    if (!target.closest(".pair-prop-split")) work.closeMenu();
    if (!target.closest(".pair-pop")) rail.closeAllPops();
  });
}

const REFRESH_DELAY_MS = 120;
const RESUME_DELAY_MS = 800;

function isLiveView(sessionId: string): boolean {
  const route = parseSameSessionRoute(window.location.pathname, sessionId);
  return (
    route?.view === "work" ||
    document.querySelector(".pair-doc .pair-loading-card") !== null
  );
}

const LIVE_REFRESH_EVENT_TYPES = new Set<unknown>([
  "progress:updated",
  "status:updated",
  "feedback:created",
]);

function isDataOnlyCollectionUpdate(payload: Record<string, unknown>): boolean {
  return (
    payload.kind === "artifact:data-updated" ||
    payload.kind === "data:updated" ||
    payload.dataOnly === true
  );
}

/** Refreshes the view when the hub reports a change it shows. */
function installHubEvents(options: {
  readonly sessionId: string;
  readonly refresh: () => void;
  readonly onSeenPages: (round: number, pages: SeenPages) => void;
}): { readonly scheduleRefresh: () => void } {
  const { sessionId } = options;
  let timer: number | undefined;
  const schedule = (delay: number): void => {
    window.clearTimeout(timer);
    timer = window.setTimeout(options.refresh, delay);
  };
  const scheduleRefresh = (): void => schedule(REFRESH_DELAY_MS);
  if (hasPreviewQueryParam(window.location.search)) {
    return { scheduleRefresh: () => {} };
  }

  function handleCollectionUpdate(payload: Record<string, unknown>): void {
    if (payload.collectionId !== sessionId) return;
    if (isDataOnlyCollectionUpdate(payload)) return;
    const pages =
      payload.kind === "pages:seen"
        ? parseSeenPagesPayload(payload.seenPages)
        : undefined;
    if (pages && typeof payload.round === "number") {
      options.onSeenPages(payload.round, pages);
    } else scheduleRefresh();
  }

  window.addEventListener("pair:hub-event", (evt) => {
    const detail: unknown = evt instanceof CustomEvent ? evt.detail : null;
    if (!isRecord(detail) || detail.type === "artifact:data-updated") return;
    if (!isRecord(detail.payload)) return;
    const { type, payload } = detail;
    if (type === "collection:updated") handleCollectionUpdate(payload);
    else if (
      payload.targetId === sessionId &&
      LIVE_REFRESH_EVENT_TYPES.has(type) &&
      isLiveView(sessionId)
    ) {
      scheduleRefresh();
    }
  });
  window.addEventListener("pair:hub-reconnected", scheduleRefresh);
  window.addEventListener("pageshow", () => schedule(RESUME_DELAY_MS));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") schedule(RESUME_DELAY_MS);
  });
  return { scheduleRefresh };
}

interface EdgeConfig {
  readonly key: string;
  readonly variable: string;
  readonly rest: number;
}

const PAGE_EDGE: EdgeConfig = {
  key: "pair:page-width",
  variable: "--page-width",
  rest: 1160,
};

const SIDEBAR_EDGE: EdgeConfig = {
  key: "pair:sidebar-width",
  variable: "--sidebar-saved",
  rest: 224,
};

const SIDEBAR_WIDEST = 400;
const SNAP_PX = 24;
const TAB_ROOM_PX = 6;

function clamped(width: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(width)));
}

function pageWidthAt(x: number, windowWidth: number): number {
  if (x <= SNAP_PX || x >= windowWidth - SNAP_PX) return windowWidth;
  return clamped(
    2 * Math.abs(x - windowWidth / 2),
    PAGE_EDGE.rest,
    windowWidth,
  );
}

function sidebarWidthAt(x: number, bodyLeft: number): number {
  return clamped(x - bodyLeft, SIDEBAR_EDGE.rest, SIDEBAR_WIDEST);
}

function savedPageWidth(): number | null {
  try {
    const value = Number(window.localStorage.getItem(PAGE_EDGE.key));
    return Number.isInteger(value) && value >= PAGE_EDGE.rest + 1
      ? value
      : null;
  } catch {
    return null;
  }
}

function saveEdgeWidth(edge: EdgeConfig, width: number): void {
  try {
    if (width === edge.rest) window.localStorage.removeItem(edge.key);
    else window.localStorage.setItem(edge.key, String(width));
  } catch {}
}

function applyEdgeWidth(edge: EdgeConfig, width: number): void {
  const root = document.documentElement;
  if (width === edge.rest) root.style.removeProperty(edge.variable);
  else root.style.setProperty(edge.variable, `${width}px`);
}

function keepPlace(): () => void {
  const middle = window.innerHeight / 2;
  const tsxPage = document.querySelector("#__pair_tsx_root__ .pk-page");
  const blocks = tsxPage
    ? Array.from(tsxPage.children)
    : Array.from(document.querySelectorAll(".pair-doc > *"));
  const block = blocks.find(
    (child) => child.getBoundingClientRect().bottom > middle,
  );
  if (!block) return () => {};
  const top = block.getBoundingClientRect().top;
  return (): void => {
    const delta = block.getBoundingClientRect().top - top;
    const pane = getInnerScrollPane();
    if (pane) {
      pane.scrollTop += delta;
      return;
    }
    window.scrollBy(0, delta);
  };
}

interface GripOptions {
  readonly kind: "page" | "side";
  readonly edge: EdgeConfig;
  readonly widthAt: (x: number) => number;
  readonly setWidth: (width: number) => void;
}

function bindGripDrag(
  grip: HTMLElement,
  event: PointerEvent,
  options: GripOptions,
): void {
  const root = document.documentElement;
  let captured = false;
  try {
    grip.setPointerCapture(event.pointerId);
    captured = true;
  } catch {
    // Fall back to window listeners if pointer capture fails.
  }
  grip.classList.add("active");
  root.dataset.edgeDrag = options.kind;
  let width: number | null = null;
  let ended = false;
  const restore = keepPlace();

  const move = (moveEvent: PointerEvent): void => {
    if (width === null && moveEvent.clientX === event.clientX) return;
    width = options.widthAt(moveEvent.clientX);
    options.setWidth(width);
    restore();
  };

  const finish = (): void => {
    if (ended) return;
    ended = true;
    grip.removeEventListener("pointermove", move);
    grip.removeEventListener("lostpointercapture", finish);
    grip.removeEventListener("pointercancel", finish);
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", finish);
    window.removeEventListener("pointercancel", finish);
    window.removeEventListener("blur", finish);
    grip.classList.remove("active");
    delete root.dataset.edgeDrag;
    if (width !== null) saveEdgeWidth(options.edge, width);
  };

  if (captured) {
    grip.addEventListener("pointermove", move);
    grip.addEventListener("lostpointercapture", finish, { once: true });
    grip.addEventListener("pointercancel", finish, { once: true });
  } else {
    window.addEventListener("pointermove", move);
  }
  window.addEventListener("pointerup", finish, { once: true });
  window.addEventListener("pointercancel", finish, { once: true });
  window.addEventListener("blur", finish, { once: true });
}

function installGrip(grip: Element | null, options: GripOptions): void {
  if (!(grip instanceof HTMLElement)) return;
  const root = document.documentElement;
  grip.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    bindGripDrag(grip, event, options);
  });
  grip.addEventListener("dblclick", () => {
    const restore = keepPlace();
    root.dataset.edgeDrag = options.kind;
    options.setWidth(options.edge.rest);
    root.getBoundingClientRect();
    restore();
    delete root.dataset.edgeDrag;
    saveEdgeWidth(options.edge, options.edge.rest);
  });
}

function installEdges(appBody: HTMLElement | null): () => void {
  const root = document.documentElement;
  let pageWidth = savedPageWidth() ?? PAGE_EDGE.rest;
  const syncFull = (): void => {
    root.toggleAttribute(
      "data-page-full",
      window.innerWidth - pageWidth < TAB_ROOM_PX,
    );
  };
  const setPageWidth = (width: number): void => {
    pageWidth = width;
    applyEdgeWidth(PAGE_EDGE, width);
    syncFull();
  };
  syncFull();
  window.addEventListener("resize", syncFull);
  for (const side of ["left", "right"]) {
    installGrip(document.querySelector(`.pair-grip.${side}`), {
      kind: "page",
      edge: PAGE_EDGE,
      widthAt: (x) => pageWidthAt(x, window.innerWidth),
      setWidth: setPageWidth,
    });
  }
  installGrip(document.querySelector(".pair-grip.side"), {
    kind: "side",
    edge: SIDEBAR_EDGE,
    widthAt: (x) => {
      const left = appBody ? appBody.getBoundingClientRect().left : 0;
      return sidebarWidthAt(x, left);
    },
    setWidth: (width) => applyEdgeWidth(SIDEBAR_EDGE, width),
  });
  return (): void => {
    const restore = keepPlace();
    root.dataset.edgeDrag = "page";
    setPageWidth(PAGE_EDGE.rest);
    applyEdgeWidth(SIDEBAR_EDGE, SIDEBAR_EDGE.rest);
    root.getBoundingClientRect();
    restore();
    delete root.dataset.edgeDrag;
    saveEdgeWidth(PAGE_EDGE, PAGE_EDGE.rest);
    saveEdgeWidth(SIDEBAR_EDGE, SIDEBAR_EDGE.rest);
  };
}

bootPairShell();
