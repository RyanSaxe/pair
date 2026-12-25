import { parseSameSessionRoute } from "../shared/routes.ts";
import {
  hasOpenDialog,
  isEventInsideOverlayHost,
  isMobileViewport,
} from "./dom.ts";
import { installEdges } from "./edges.ts";
import { installHubEvents } from "./hub-events.ts";
import { tickLiveTimes } from "./live-times.ts";
import { rememberServerMarkup } from "./morph.ts";
import { createNavigationController } from "./navigation.ts";
import { getOverlayApi } from "./overlay-bridge.ts";
import { createRailController } from "./rail.ts";
import { createSeenPages } from "./seen-pages.ts";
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
  if (
    initial?.page &&
    boot.round === boot.latestRound &&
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
  window.addEventListener("pair-overlay:navigate", nav.handleOverlayNavigate);
  window.addEventListener("pair-overlay:feedback-sent", nav.handleFeedbackSent);
  window.addEventListener("popstate", nav.handlePopstate);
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
    if (followShellLink(evt, target) || handleRailClick(target)) return;
    if (work.handleClick(target)) return;
    if (!target.closest(".pair-prop-split")) work.closeMenu();
    if (!target.closest(".pair-pop")) rail.closeAllPops();
  });
}

bootPairShell();
