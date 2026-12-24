import { parseSameSessionRoute } from "../shared/routes.ts";
import {
  hasOpenDialog,
  isEventInsideOverlayHost,
  isMobileViewport,
} from "./dom.ts";
import { installEdges } from "./edges.ts";
import { createNavigationController } from "./navigation.ts";
import { getOverlayApi } from "./overlay-bridge.ts";
import { createRailController } from "./rail.ts";
import { isRecord, parseShellBoot } from "./types.ts";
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

function isPlainAnchorClick(evt: MouseEvent, link: HTMLAnchorElement): boolean {
  return (
    evt.button === 0 &&
    !evt.metaKey &&
    !evt.ctrlKey &&
    !evt.shiftKey &&
    !evt.altKey &&
    (!link.target || link.target === "_self") &&
    !link.hasAttribute("download")
  );
}

function bootPairShell(): void {
  const boot = parseShellBoot(readBootPayload());
  const app = document.getElementById("pairApp");
  const appBody = document.getElementById("pairAppBody");
  const navEl = document.getElementById("pairNav");
  const roundBtn = document.getElementById("pairRoundBtn");
  const roundNumEl = document.getElementById("pairRoundNum");
  const roundMetaEl = document.getElementById("pairRoundMeta");
  const snapshotBadgeEl = document.getElementById("pairSnapshotBadge");
  const popMap = {
    session: document.getElementById("pairSessionPop"),
    round: document.getElementById("pairRoundPop"),
  };

  const resetLayoutWidths = installEdges(appBody);

  const nav = createNavigationController({
    boot,
    app,
    navEl,
    roundBtn,
    roundNumEl,
    roundMetaEl,
    snapshotBadgeEl,
    getRail: () => rail,
    getWork: () => work,
  });

  const rail = createRailController({
    boot,
    app,
    navEl,
    popMap,
    hasOpenProposalMenu: () => work.hasOpenProposalMenu(),
    closeProposalMenus: (returnFocus) => work.closeProposalMenus(returnFocus),
    navigate: (href, parsed, mode) => nav.navigateInPlace(href, parsed, mode),
  });

  const work = createWorkController({
    boot,
    closeRailPops: () => rail.closeRailPops(),
    closeAllPops: () => rail.closeAllPops(),
    syncHostDrawerPins: () => rail.syncHostDrawerPins(),
    navigate: (href, parsed, mode) => nav.navigateInPlace(href, parsed, mode),
  });

  // Initial rail, seen-page, badge, past-round, and Work state sync
  rail.initRail();
  const initialRoute = parseSameSessionRoute(
    window.location.pathname,
    boot.sessionId,
  );
  if (
    initialRoute?.view === "page" &&
    initialRoute.page &&
    (initialRoute.round === undefined ||
      initialRoute.round === boot.latestRound) &&
    !document.querySelector(".pair-doc .pair-loading-card")
  ) {
    rail.markPageSeen(initialRoute.page, boot.latestRound, {
      rev: boot.pageRevision ?? undefined,
      trustedGesture: false,
    });
  }
  rail.syncLocalSeenPagesToHub(boot.latestRound);
  rail.syncNavNewBadges();
  rail.syncPastRoundStatus({
    isSnapshot: boot.round !== boot.latestRound,
    roundNum: boot.round,
    latestRoundNum: boot.latestRound,
  });
  work.initWorkView({ fresh: true });
  work.installLiveSessionEvents(
    () => nav.refreshFromSse(),
    (round, seenPages) => {
      rail.applyServerSeenPages(round, seenPages);
      rail.syncNavNewBadges();
    },
  );

  // Lifecycle & overlay events
  const syncInitialRailChrome = (): void => {
    const collapsed = rail.isRailCollapsed();
    rail.syncDockHiddenForRail(collapsed);
    rail.syncCollapsedRailProgress(collapsed);
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", syncInitialRailChrome);
  } else {
    syncInitialRailChrome();
  }
  window.addEventListener("load", () => {
    rail.syncCollapsedRailProgress(rail.isRailCollapsed());
  });
  window.addEventListener("pair-overlay:ready", () =>
    rail.handleOverlayReady(),
  );
  if (getOverlayApi()) rail.handleOverlayReady();
  window.addEventListener("pair:toggle-sidebar", () => {
    if (app) rail.setRailCollapsed(!rail.isRailCollapsed(), true);
  });
  window.addEventListener("pair:setting-action", (evt) => {
    const detail = evt instanceof CustomEvent ? evt.detail : null;
    const actionId = resolveSettingActionId(detail);
    if (actionId === "reset-frame-width") resetLayoutWidths();
    else if (actionId === "export-round") rail.triggerRoundExport();
  });
  window.addEventListener("pair-overlay:navigate", (evt) =>
    nav.handleOverlayNavigate(evt),
  );
  window.addEventListener("popstate", () => nav.handlePopstate());
  window.addEventListener("pair-overlay:feedback-sent", () =>
    nav.handleFeedbackSent(),
  );
  window.addEventListener("resize", () => {
    rail.handleResize();
    work.handleWindowResize();
  });
  window.addEventListener("scroll", () => work.handleWindowScroll(), {
    passive: true,
  });

  // Outside-click dismiss & Escape stacking
  window.addEventListener(
    "pointerdown",
    (evt) => {
      rail.clearOutsideClickSwallow();
      if (!rail.hasOpenRailPop() && !work.hasOpenProposalMenu()) return;
      if (isEventInsideOverlayHost(evt)) {
        rail.closeAllPops();
        return;
      }
      if (rail.isInsideOpenPopOrTrigger(evt.target)) return;
      if (evt.pointerType !== "touch") evt.preventDefault();
      evt.stopPropagation();
      evt.stopImmediatePropagation();
      rail.closeAllPops();
      rail.armOutsideClickSwallow();
    },
    true,
  );

  window.addEventListener(
    "click",
    (evt) => {
      if (isEventInsideOverlayHost(evt)) {
        rail.clearOutsideClickSwallow();
        return;
      }
      if (rail.consumeOutsideClickSwallow()) {
        evt.preventDefault();
        evt.stopPropagation();
        evt.stopImmediatePropagation();
        return;
      }
      if (!rail.hasOpenRailPop() && !work.hasOpenProposalMenu()) return;
      if (rail.isInsideOpenPopOrTrigger(evt.target)) return;
      evt.preventDefault();
      evt.stopPropagation();
      evt.stopImmediatePropagation();
      rail.closeAllPops();
    },
    true,
  );

  window.addEventListener(
    "keydown",
    (evt) => {
      if (evt.key !== "Escape") {
        work.handleProposalKeydown(evt);
        return;
      }
      if (rail.hasOpenRailPop()) {
        evt.preventDefault();
        evt.stopPropagation();
        evt.stopImmediatePropagation();
        rail.closeAllPops();
        return;
      }
      if (work.hasOpenProposalMenu()) {
        evt.preventDefault();
        evt.stopPropagation();
        evt.stopImmediatePropagation();
        work.closeProposalMenus(true);
        return;
      }
      if (work.isNewWorkPanelOpen() && !isEventInsideOverlayHost(evt)) {
        evt.preventDefault();
        evt.stopPropagation();
        evt.stopImmediatePropagation();
        work.setNewWorkPanelOpen(false);
        const toggle = document.querySelector("[data-work-new-toggle]");
        if (toggle instanceof HTMLButtonElement) toggle.focus();
        return;
      }
      if (isMobileViewport() && !rail.isRailCollapsed() && !hasOpenDialog()) {
        evt.preventDefault();
        evt.stopPropagation();
        rail.setRailCollapsed(true, false);
      }
    },
    true,
  );

  // Delegated document events
  document.addEventListener("change", (evt) => {
    work.handleProposalChange(evt.target);
  });
  document.addEventListener("keydown", (evt) => {
    work.handleWorkTabKeydown(evt);
    nav.handlePageNavKeydown(evt);
  });
  function tryNavigateShellLink(evt: MouseEvent, target: Element): boolean {
    const navLink = target.closest(
      ".pair-nav-item, .pair-nav-ver-link, #pairRoundPop a, a.pair-prog-link, a.pg-foot-link",
    );
    if (
      !(navLink instanceof HTMLAnchorElement) ||
      !isPlainAnchorClick(evt, navLink)
    ) {
      return false;
    }
    const dest = new URL(navLink.href, window.location.origin);
    if (dest.origin !== window.location.origin) return false;
    const parsed = parseSameSessionRoute(dest.pathname, boot.sessionId);
    if (!parsed) return false;
    evt.preventDefault();
    rail.closeAllPops();
    void nav.navigateInPlace(
      `${dest.pathname}${dest.search}${dest.hash}`,
      parsed,
      { mode: "push", trustedGesture: evt.isTrusted },
    );
    return true;
  }

  function handleRailClick(evt: MouseEvent, target: Element): boolean {
    const verBtn = target.closest(".pair-nav-ver");
    if (verBtn instanceof HTMLButtonElement) {
      evt.preventDefault();
      rail.closeAllPops();
      rail.toggleNavVersionList(verBtn);
      return true;
    }
    if (tryNavigateShellLink(evt, target)) return true;
    if (target.closest(".pair-pop a[download]")) {
      rail.closeAllPops();
      return true;
    }
    if (target.closest(".pair-scrim") && app) {
      rail.setRailCollapsed(true, false);
      return true;
    }
    const openBtn = target.closest("[data-open]");
    if (openBtn instanceof HTMLElement && openBtn.dataset.open) {
      rail.setOpenPop(openBtn.dataset.open);
      return true;
    }
    return false;
  }

  function handleDocumentClick(evt: MouseEvent): void {
    work.handleDetailsClick(evt);
    const target = evt.target instanceof Element ? evt.target : null;
    if (!target) return;
    if (handleRailClick(evt, target)) return;
    if (work.handleWorkUiClick(target) || work.handleProposalClick(target)) {
      return;
    }
    if (!target.closest(".pair-prop-split")) work.closeProposalMenus(false);
    if (!target.closest(".pair-pop")) rail.closeAllPops();
  }

  document.addEventListener("click", handleDocumentClick);
}

bootPairShell();
