import {
  hasPreviewQueryParam,
  parseSameSessionRoute,
} from "../shared/routes.ts";
import {
  getInnerScrollPane,
  getOverlayApi,
  hasOpenDialog,
  hasOverlayHostLayerApi,
  isEventInsideOverlayHost,
  isMobileViewport,
  rebindOverlayHostLayers,
  tickLiveTimes,
} from "./dom.ts";
import { rememberServerMarkup } from "./morph.ts";
import { createNavigationController } from "./navigation.ts";
import { createRailController } from "./rail.ts";
import { createSeenPages } from "./seen-pages.ts";
import { primeVideos } from "./view-history.ts";
import type { SeenPages } from "./types.ts";
import { isRecord, parseSeenPagesPayload, parseShellBoot } from "./types.ts";
import { createWorkController } from "./work.ts";

function readBootPayload(): unknown {
  const text = document.getElementById("__pair_shell_boot__")?.textContent;
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function resolveSettingActionId(detail: unknown): string {
  if (typeof detail === "string") return detail;
  if (!isRecord(detail)) return "";
  for (const key of ["fieldId", "id", "action"] as const) {
    if (typeof detail[key] === "string") return detail[key];
  }
  return "";
}

const hasModifier = (evt: MouseEvent): boolean =>
  evt.metaKey || evt.ctrlKey || evt.shiftKey || evt.altKey;

function swallow(evt: Event): void {
  evt.preventDefault();
  evt.stopPropagation();
  evt.stopImmediatePropagation();
}

function bindNavPrefetch(
  navEl: HTMLElement | null,
  prefetchUrl: (url: URL) => void,
): void {
  if (!navEl) return;
  const warmNavLink = (evt: Event): void => {
    const link =
      evt.target instanceof Element ? evt.target.closest("a[href]") : null;
    if (link instanceof HTMLAnchorElement) {
      prefetchUrl(new URL(link.href, window.location.origin));
    }
  };
  for (const type of ["pointerover", "touchstart", "focusin"] as const) {
    navEl.addEventListener(type, warmNavLink, { passive: true });
  }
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
    getSessionId: () => boot.sessionId,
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
  work.initView({ fresh: true, hash: window.location.hash });
  primeVideos(document.querySelector(".pair-doc"));
  bindNavPrefetch(navEl, nav.prefetchUrl);
  work.focusProposal(window.location.hash);
  tickLiveTimes();
  window.setInterval(tickLiveTimes, 15_000);

  const syncOverlay = (): void => {
    rebindOverlayHostLayers();
    seen.syncBadges();
    rail.syncPastRoundStatus();
    rail.syncDockActionState();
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
      else if (!hasOverlayHostLayerApi() && dismissTopLayer(evt)) swallow(evt);
    },
    true,
  );

  document.addEventListener("change", (evt) => work.handleChange(evt.target));
  document.addEventListener("keydown", (evt) => {
    work.handleTabKeydown(evt);
    nav.handleKeydown(evt);
  });

  function followShellLink(evt: MouseEvent, target: Element): boolean {
    const link = target.closest<HTMLAnchorElement>(
      ".pair-nav-item, .pair-nav-ver-link, #pairRoundPop a, #pairSessionPop a, a.pair-prog-link, a.pg-foot-link",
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
    else if (trigger?.dataset.open) rail.togglePop(trigger.dataset.open);
    else return false;
    return true;
  }

  // Direct listener on .pair-scrim ensures iOS Safari synthesizes touch clicks
  // on the backdrop instead of dropping delegated document clicks on plain divs.
  document.querySelector(".pair-scrim")?.addEventListener("click", () => {
    rail.setCollapsed(true, false);
  });

  document.addEventListener("click", (evt) => {
    const { target } = evt;
    if (!(target instanceof Element)) return;
    if (!hasModifier(evt)) work.handleDetailsClick(evt, target);
    if (followShellLink(evt, target) || handleRailClick(target)) return;
    if (work.handleClick(target)) return;
    if (!target.closest(".pair-prop-split")) work.closeMenu();
    if (!target.closest(".pair-pop")) rail.closeAllPops();
  });
}

const REFRESH_DELAY_MS = 120;
const RESUME_DELAY_MS = 800;
const LIVE_REFRESH_EVENT_TYPES = new Set<unknown>([
  "progress:updated",
  "status:updated",
  "feedback:created",
]);

function isLiveView(sessionId: string): boolean {
  const route = parseSameSessionRoute(window.location.pathname, sessionId);
  return (
    route?.view === "work" ||
    document.querySelector(".pair-doc .pair-loading-card") !== null
  );
}

/** Refreshes the view when the hub reports a change it shows. */
function installHubEvents(options: {
  readonly getSessionId: () => string;
  readonly refresh: () => void;
  readonly onSeenPages: (round: number, pages: SeenPages) => void;
}): { readonly scheduleRefresh: () => void } {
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
    if (
      payload.collectionId !== options.getSessionId() ||
      payload.kind === "artifact:data-updated" ||
      payload.kind === "data:updated" ||
      payload.dataOnly === true
    ) {
      return;
    }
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
    if (
      !isRecord(detail) ||
      detail.type === "artifact:data-updated" ||
      !isRecord(detail.payload)
    ) {
      return;
    }
    const { type, payload } = detail;
    const sessionId = options.getSessionId();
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
  rest: 248,
};
const SIDEBAR_WIDEST = 400;
const SNAP_PX = 24;
const TAB_ROOM_PX = 6;

const clamped = (width: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, Math.round(width)));

function pageWidthAt(x: number, windowWidth: number): number {
  if (x <= SNAP_PX || x >= windowWidth - SNAP_PX) return windowWidth;
  return clamped(
    2 * Math.abs(x - windowWidth / 2),
    PAGE_EDGE.rest,
    windowWidth,
  );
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
  const { style } = document.documentElement;
  if (width === edge.rest) style.removeProperty(edge.variable);
  else style.setProperty(edge.variable, `${width}px`);
}

function keepPlace(): () => void {
  const middle = window.innerHeight / 2;
  const tsxPage = document.querySelector("#__pair_tsx_root__ .pk-page");
  const blocks = Array.from(
    tsxPage ? tsxPage.children : document.querySelectorAll(".pair-doc > *"),
  );
  const block = blocks.find(
    (child) => child.getBoundingClientRect().bottom > middle,
  );
  if (!block) return () => {};
  const top = block.getBoundingClientRect().top;
  return (): void => {
    const delta = block.getBoundingClientRect().top - top;
    const pane = getInnerScrollPane();
    if (pane) pane.scrollTop += delta;
    else window.scrollBy(0, delta);
  };
}

function withPreservedPlace(kind: "page" | "side", update: () => void): void {
  const root = document.documentElement;
  const restore = keepPlace();
  root.dataset.edgeDrag = kind;
  update();
  root.getBoundingClientRect();
  restore();
  delete root.dataset.edgeDrag;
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
  } catch {}
  grip.classList.add("active");
  root.dataset.edgeDrag = options.kind;
  let width: number | null = null;
  let ended = false;
  const restore = keepPlace();
  const moveTarget: EventTarget = captured ? grip : window;

  const move = (moveEvent: Event): void => {
    if (!(moveEvent instanceof PointerEvent)) return;
    if (width === null && moveEvent.clientX === event.clientX) return;
    width = options.widthAt(moveEvent.clientX);
    options.setWidth(width);
    restore();
  };

  const gripEndEvents = ["lostpointercapture", "pointercancel"] as const;
  const winEndEvents = ["pointerup", "pointercancel", "blur"] as const;
  const finish = (): void => {
    if (ended) return;
    ended = true;
    moveTarget.removeEventListener("pointermove", move);
    for (const type of gripEndEvents) grip.removeEventListener(type, finish);
    for (const type of winEndEvents) window.removeEventListener(type, finish);
    grip.classList.remove("active");
    delete root.dataset.edgeDrag;
    if (width !== null) saveEdgeWidth(options.edge, width);
  };

  moveTarget.addEventListener("pointermove", move);
  if (captured) {
    for (const type of gripEndEvents) {
      grip.addEventListener(type, finish, { once: true });
    }
  }
  for (const type of winEndEvents) {
    window.addEventListener(type, finish, { once: true });
  }
}

function installGrip(grip: Element | null, options: GripOptions): void {
  if (!(grip instanceof HTMLElement)) return;
  grip.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    bindGripDrag(grip, event, options);
  });
  grip.addEventListener("dblclick", () => {
    withPreservedPlace(options.kind, () => options.setWidth(options.edge.rest));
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
    widthAt: (x) =>
      clamped(
        x - (appBody ? appBody.getBoundingClientRect().left : 0),
        SIDEBAR_EDGE.rest,
        SIDEBAR_WIDEST,
      ),
    setWidth: (width) => applyEdgeWidth(SIDEBAR_EDGE, width),
  });
  return (): void => {
    withPreservedPlace("page", () => {
      setPageWidth(PAGE_EDGE.rest);
      applyEdgeWidth(SIDEBAR_EDGE, SIDEBAR_EDGE.rest);
    });
    saveEdgeWidth(PAGE_EDGE, PAGE_EDGE.rest);
    saveEdgeWidth(SIDEBAR_EDGE, SIDEBAR_EDGE.rest);
  };
}

bootPairShell();
