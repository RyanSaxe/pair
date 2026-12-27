import {
  isSameParsedSessionRoute,
  parseAnySessionRoute,
  parseSameSessionRoute,
  preservePreviewHref,
  preservePreviewSearch,
} from "../shared/routes.ts";
import type { ParsedSessionRoute } from "../shared/routes.ts";
import {
  canMorph,
  dispatchOverlayEvent,
  findPageKeyLink,
  isEditableElement,
  isMobileViewport,
  keepOpenDetails,
  morphPageStrips,
  setText,
  syncOverlayIntents,
  syncOverlayRoute,
  syncPageData,
  syncTailwindCss,
  tickLiveTimes,
} from "./dom.ts";
import {
  buildViewUrl,
  createViewHistory,
  createViewPrefetchCache,
  currentHref,
  primeVideos,
} from "./view-history.ts";
import {
  morphHtml,
  replaceServerHtml,
  swapView,
  trackMotion,
} from "./morph.ts";
import type { MorphMotion } from "./morph.ts";
import type { RailController } from "./rail.ts";
import type { SeenPagesController } from "./seen-pages.ts";
import { createTsxStage, loadTsxPage } from "./tsx-stage.ts";
import type { LoadedTsxPage } from "./tsx-stage.ts";
import type {
  MutableShellBoot,
  NavMode,
  NavigateModeOrOptions,
  PairViewFragmentPayload,
} from "./types.ts";
import {
  isPastOutlineRevision,
  isRecord,
  optStr,
  parseViewFragment,
} from "./types.ts";
import type { WorkController } from "./work.ts";

const LIVE_ITEMS =
  ".pair-agreed-item, .pair-work-progress > *, .pair-prog-row, [data-proposal], [data-proposal] > .pair-card-sub, .pair-prop-images, .pair-step-list, .pair-step-row, .pair-prop-foot, .pair-work-live, .pair-work-activity-row, .pair-loading-log-row";

interface NavigationDeps {
  readonly boot: MutableShellBoot;
  readonly seen: SeenPagesController;
  readonly getRail: () => RailController;
  readonly getWork: () => WorkController;
}

function resolveMode(
  modeOrOptions: NavigateModeOrOptions,
): Exclude<NavigateModeOrOptions, string> {
  return typeof modeOrOptions === "string"
    ? { mode: modeOrOptions }
    : modeOrOptions;
}

function reloadDocument(mode: NavMode, href: string): void {
  if (mode === "push") window.location.assign(href);
  else if (mode === "popstate") window.location.reload();
}

function normalizeHtml(html: string): string {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  return tpl.innerHTML;
}

function readInitialDataJson(): string {
  const raw = document.getElementById("__pair_data__")?.textContent;
  if (!raw) return "{}";
  try {
    return JSON.stringify(JSON.parse(raw));
  } catch {
    return "{}";
  }
}

function matchesShownHtml(shown: string | null, next: string): boolean {
  return shown !== null && (next === shown || normalizeHtml(next) === shown);
}

function revealGoLatestInRoundPop(): void {
  const goLatest = document.getElementById("pairGoLatest");
  if (!goLatest) return;
  goLatest.removeAttribute("hidden");
  const sep = goLatest.nextElementSibling;
  if (sep?.classList.contains("pair-pop-sep")) sep.removeAttribute("hidden");
}

function collapseMobileRailIfOpen(rail: RailController): void {
  if (isMobileViewport() && !rail.isCollapsed()) {
    rail.setCollapsed(true, false);
  }
}

function finishOverlaySync(
  isSessionSwitch: boolean,
  data: PairViewFragmentPayload,
  isReadOnly: boolean,
): void {
  if (isSessionSwitch && data.overlayConfig) {
    dispatchOverlayEvent("pair-overlay:retarget", {
      config: data.overlayConfig,
    });
  } else {
    syncOverlayRoute(data, isReadOnly);
  }
}

function needsFullReload(
  data: PairViewFragmentPayload,
  shellVersion: string,
  options: { readonly isSessionSwitch: boolean; readonly apply: ApplyOptions },
): boolean {
  const { isSessionSwitch, apply } = options;
  if (apply.history !== "push" && !apply.popstate) return false;
  return (
    data.shellVersion !== shellVersion ||
    (isSessionSwitch && !data.overlayConfig)
  );
}

export function createNavigationController(deps: NavigationDeps) {
  const { boot, seen } = deps;
  const tsxStage = createTsxStage();
  const viewHistory = createViewHistory();
  const prefetchCache =
    createViewPrefetchCache<PairViewFragmentPayload | null>();
  let activeSeq = 0;
  let pendingNavigation: AbortController | null = null;
  let shownRoute = boot.route || window.location.pathname;
  let shownPageRev = boot.pageRevision;
  let shownModuleUrl = boot.tsxModuleUrl;
  let shownDataJson = readInitialDataJson();
  let shownHtmlHash: string | null = boot.htmlHash;
  let shownHtml: string | null =
    document.querySelector(".pair-doc")?.innerHTML ?? null;

  function syncChrome(data: PairViewFragmentPayload): void {
    const rail = deps.getRail();
    boot.round = data.round;
    boot.latestRound = data.latestRound;
    if (data.seenPages) seen.applyFromHub(data.latestRound, data.seenPages);
    setText("pairRoundNum", `Round ${data.round}`);
    setText("pairRoundMeta", data.roundLabel ?? "");
    const isRoundSnapshot = data.round !== data.latestRound;
    setText("pairSnapshotBadge", isRoundSnapshot ? "Snapshot" : "");
    document
      .getElementById("pairRoundBtn")
      ?.classList.toggle("is-snapshot", isRoundSnapshot);
    if (data.roundPopHtml) rail.patchRoundPop(data.roundPopHtml);
    if (data.navHtml) rail.patchNav(data.navHtml);
    seen.syncBadges();
    rail.setRound(data);
    rail.setRoundProgress(data.roundProgress ?? null);
    tickLiveTimes();
  }

  /** Updates round-switcher chrome without pulling the reader off boot.round. */
  function syncChromeForNewerRound(data: PairViewFragmentPayload): void {
    const rail = deps.getRail();
    boot.latestRound = data.latestRound;
    if (data.seenPages) seen.applyFromHub(data.latestRound, data.seenPages);
    setText("pairRoundMeta", "");
    setText("pairSnapshotBadge", "Snapshot");
    document.getElementById("pairRoundBtn")?.classList.add("is-snapshot");
    if (data.roundPopHtml) {
      rail.patchRoundPop(data.roundPopHtml);
      revealGoLatestInRoundPop();
    }
    seen.syncBadges();
    rail.setRound({ round: boot.round, latestRound: data.latestRound });
    rail.setRoundProgress(data.roundProgress ?? null);
    tickLiveTimes();
  }

  function markSeen(
    docEl: Element,
    data: PairViewFragmentPayload,
    options: ApplyOptions,
  ): void {
    if (
      !data.pageId ||
      data.isSnapshot ||
      isPastOutlineRevision(data.outline) ||
      docEl.querySelector(".pair-loading-card")
    ) {
      seen.flushPending();
      return;
    }
    seen.markSeen(data.pageId, data.latestRound, {
      rev: data.pageRevision ?? undefined,
      trustedGesture: options.trustedGesture,
    });
  }

  async function showContent(options: {
    readonly docEl: Element;
    readonly data: PairViewFragmentPayload;
    readonly page: LoadedTsxPage | null;
    readonly apply: ApplyOptions;
    readonly restoreScroll: () => void;
  }): Promise<MorphMotion | null> {
    const { docEl, data, page, apply } = options;
    const reopenDetails = apply.inPlace ? keepOpenDetails(docEl) : () => {};
    const closeRailForSwap = (): void => {
      if (!apply.inPlace && !apply.fromHub) {
        collapseMobileRailIfOpen(deps.getRail());
      }
    };
    if (page) {
      await tsxStage.mount({
        docEl,
        page,
        fragment: data,
        isCurrent: () => apply.seq === activeSeq,
        swap: apply.inPlace ? async (update) => update() : swapView,
        onCommitted: () => {
          closeRailForSwap();
          syncTailwindCss(data.tailwindCss ?? "");
          reopenDetails();
          options.restoreScroll();
          tickLiveTimes();
        },
      });
      return null;
    }
    if (apply.inPlace && canMorph(docEl, data)) {
      tsxStage.unmount();
      syncTailwindCss(data.tailwindCss ?? "");
      const motion = trackMotion(docEl, LIVE_ITEMS);
      morphHtml(docEl, data.html, motion.hooks);
      return motion;
    }
    const replace = (): void => {
      closeRailForSwap();
      tsxStage.unmount();
      syncTailwindCss(data.tailwindCss ?? "");
      replaceServerHtml(docEl, data.html);
      reopenDetails();
      options.restoreScroll();
    };
    if (apply.inPlace) replace();
    else await swapView(replace);
    return null;
  }

  function recordShownView(
    data: PairViewFragmentPayload,
    page: LoadedTsxPage | null,
  ): void {
    shownRoute = data.route;
    shownPageRev = data.pageRevision ?? null;
    shownDataJson = JSON.stringify(data.data ?? {});
    shownModuleUrl = (page && data.tsxModuleUrl) ?? null;
    shownHtmlHash = data.htmlHash ?? null;
    shownHtml = data.html;
  }

  function commitSessionSwitch(
    targetSessionId: string,
    data: PairViewFragmentPayload,
  ): void {
    boot.sessionId = targetSessionId;
    seen.resetForSession(data.seenPages ?? {});
    deps.getRail().patchSessionHeader({
      title: data.sessionTitle,
      live: data.sessionLive,
      sessionPopHtml: data.sessionPopHtml,
    });
  }

  async function applyView(
    data: PairViewFragmentPayload,
    options: ApplyOptions,
  ): Promise<boolean> {
    const targetSessionId = options.sessionId ?? boot.sessionId;
    const isSessionSwitch = targetSessionId !== boot.sessionId;
    if (
      needsFullReload(data, boot.shellVersion, {
        isSessionSwitch,
        apply: options,
      })
    ) {
      reloadDocument(options.popstate ? "popstate" : "push", options.href);
      return true;
    }
    const page = await loadTsxPage(data);
    const docEl = document.querySelector(".pair-doc");
    if (options.seq !== activeSeq || !docEl) return false;
    const isReadOnly = data.isSnapshot || isPastOutlineRevision(data.outline);
    const restoreScroll = viewHistory.trackScroll(options);
    syncPageData(docEl, data, isReadOnly);
    recordShownView(data, page);
    const motion = await showContent({
      docEl,
      data,
      page,
      apply: options,
      restoreScroll,
    });
    if (options.seq !== activeSeq) return false;
    if (isSessionSwitch) commitSessionSwitch(targetSessionId, data);
    settleView({ docEl, data, options, motion, restoreScroll, isTsx: !!page });
    finishOverlaySync(isSessionSwitch, data, isReadOnly);
    return true;
  }

  /** Brings everything around the content in line with the view now shown. */
  function settleView(view: {
    readonly docEl: Element;
    readonly data: PairViewFragmentPayload;
    readonly options: ApplyOptions;
    readonly motion: MorphMotion | null;
    readonly restoreScroll: () => void;
    readonly isTsx: boolean;
  }): void {
    const { docEl, data, options } = view;
    const work = deps.getWork();
    if (data.documentTitle) document.title = data.documentTitle;
    const hash = viewHistory.update(data.route, options);
    markSeen(docEl, data, options);
    syncChrome(data);
    work.initView({ fresh: !options.inPlace });
    primeVideos(docEl);
    const isAtProposal = !options.inPlace && work.focusProposal(hash);
    if (!view.isTsx && !isAtProposal) view.restoreScroll();
    view.motion?.play();
    if (!options.fromHub && isMobileViewport()) {
      deps.getRail().setCollapsed(true, false);
    }
  }

  async function fetchAndApply(
    options: Omit<ApplyOptions, "seq" | "history">,
    request: {
      readonly sessionId: string;
      readonly route: ParsedSessionRoute;
      readonly mode: NavMode;
      readonly seq: number;
      readonly signal: AbortSignal;
    },
  ): Promise<boolean> {
    const { sessionId, route, mode, seq, signal } = request;
    const { search } = new URL(options.href, window.location.origin);
    const sessionSwitch = sessionId !== boot.sessionId;
    const cacheKey =
      mode !== "refresh" && !sessionSwitch
        ? buildViewUrl({ sessionId, route, search, sessionSwitch: false })
        : null;
    const cached = cacheKey ? prefetchCache.get(cacheKey) : null;
    const data = cached
      ? await cached
      : (
          await fetchView({
            sessionId,
            route,
            search,
            sessionSwitch,
            signal,
          })
        ).data;
    if (!data || signal.aborted) return false;
    return applyView(data, {
      ...options,
      sessionId,
      seq,
      history: mode === "push" ? "push" : "keep",
      inPlace: mode === "refresh",
      popstate: mode === "popstate",
    });
  }

  function beginNavigation(mode: NavMode): {
    readonly seq: number;
    readonly controller: AbortController;
  } {
    if (mode !== "refresh") {
      seen.flushPending();
      dispatchOverlayEvent("pair-overlay:nav-pending", { pending: true });
    }
    const seq = ++activeSeq;
    pendingNavigation?.abort();
    const controller = new AbortController();
    pendingNavigation = controller;
    return { seq, controller };
  }

  async function navigateInPlace(
    href: string,
    route: ParsedSessionRoute,
    modeOrOptions: NavigateModeOrOptions = "push",
  ): Promise<boolean> {
    const target = preservePreviewHref(href, window.location.search);
    const {
      mode = "push",
      trustedGesture,
      sessionId = boot.sessionId,
    } = resolveMode(modeOrOptions);
    const { seq, controller } = beginNavigation(mode);
    try {
      const applied = await fetchAndApply(
        { href: target, trustedGesture },
        { sessionId, route, mode, seq, signal: controller.signal },
      );
      if (applied) return true;
    } catch {
      // Fall back to a document navigation below, for the current request only.
    } finally {
      if (pendingNavigation === controller) {
        pendingNavigation = null;
        dispatchOverlayEvent("pair-overlay:nav-pending", { pending: false });
      }
    }
    if (!controller.signal.aborted) reloadDocument(mode, target);
    return false;
  }

  function isTsxAlreadyShown(data: PairViewFragmentPayload): boolean {
    if (data.tsxModuleUrl !== shownModuleUrl) return false;
    const nextDataJson = JSON.stringify(data.data ?? {});
    if (nextDataJson === shownDataJson) return true;
    if (nextDataJson !== readInitialDataJson()) return false;
    shownDataJson = nextDataJson;
    return true;
  }

  function isAlreadyShown(data: PairViewFragmentPayload): boolean {
    if (data.tsxCompileError || data.round !== boot.round) return false;
    if (data.tsxModuleUrl) return isTsxAlreadyShown(data);
    if (shownHtmlHash && data.htmlHash) {
      return (
        data.route === shownRoute &&
        data.pageRevision === shownPageRev &&
        data.htmlHash === shownHtmlHash
      );
    }
    return matchesShownHtml(shownHtml, data.html);
  }

  /** Never rebuilds a page under an open menu or a field being typed in. */
  function mustDefer(docEl: Element, data: PairViewFragmentPayload): boolean {
    if (deps.getWork().hasOpenMenu()) return true;
    const active = document.activeElement;
    return (
      Boolean(data.pageId) &&
      data.round === boot.round &&
      docEl.contains(active) &&
      isEditableElement(active)
    );
  }

  /** The page shown was deleted, so Agreed takes its place. */
  async function leaveDeletedPage(seq: number): Promise<void> {
    const { search } = window.location;
    const { data } = await fetchView({
      sessionId: boot.sessionId,
      route: { view: "agreed" },
      search,
    });
    if (!data || seq !== activeSeq) return;
    await applyView(data, {
      seq,
      href: preservePreviewHref(data.route, search),
      history: "replace",
      fromHub: true,
    });
  }

  async function refreshFromHub(): Promise<void> {
    prefetchCache.clear();
    if (pendingNavigation) return;
    const seq = activeSeq;
    const { sessionId } = boot;
    const { pathname, search } = window.location;
    const route: ParsedSessionRoute = parseSameSessionRoute(
      pathname,
      sessionId,
    ) ?? { view: "agreed" };
    const isPinned =
      route.round !== undefined || new URLSearchParams(search).has("rev");
    const { status, data } = await fetchView({ sessionId, route, search });
    if (seq !== activeSeq) return;
    if (status === 404 && route.view === "page" && !isPinned) {
      await leaveDeletedPage(seq);
    } else if (data) {
      await showHubUpdate({ data, seq, route, isPinned });
    }
  }

  async function showHubUpdate(options: {
    readonly data: PairViewFragmentPayload;
    readonly seq: number;
    readonly route: ParsedSessionRoute;
    readonly isPinned: boolean;
  }): Promise<void> {
    const { data, seq, route, isPinned } = options;
    const docEl = document.querySelector(".pair-doc");
    if (!docEl) return;
    const roundChanged = route.view !== "work" && data.round !== boot.round;
    if (roundChanged) {
      syncChromeForNewerRound(data);
      syncOverlayIntents(data);
      return;
    }
    const stay = isPinned || data.isSnapshot || isAlreadyShown(data);
    if (stay || mustDefer(docEl, data)) {
      if (!stay) deps.getWork().deferRefresh();
      morphPageStrips(docEl, data.html);
      syncChrome(data);
      syncOverlayIntents(data);
      return;
    }
    await applyView(data, {
      seq,
      href: currentHref(),
      history: "keep",
      inPlace: true,
      fromHub: true,
    });
  }

  function navigateToUrl(url: URL, trustedGesture: boolean): boolean {
    if (url.origin !== window.location.origin) return false;
    const parsed = parseAnySessionRoute(url.pathname);
    if (!parsed) return false;
    const rail = deps.getRail();
    rail.closeAllPops();
    void navigateInPlace(
      `${url.pathname}${url.search}${url.hash}`,
      parsed.route,
      { trustedGesture, sessionId: parsed.sessionId },
    );
    return true;
  }

  function handleSameViewOverlayHash(url: URL): boolean {
    const { pathname, search } = window.location;
    if (url.origin !== window.location.origin || url.search !== search) {
      return false;
    }
    const target = parseAnySessionRoute(url.pathname);
    const current = parseSameSessionRoute(pathname, boot.sessionId);
    if (
      !target ||
      target.sessionId !== boot.sessionId ||
      !isSameParsedSessionRoute(target.route, current)
    ) {
      return false;
    }
    deps.getRail().closeAllPops();
    if (url.hash && deps.getWork().focusProposal(url.hash)) {
      window.history.replaceState(window.history.state, "", url);
    } else if (url.hash) {
      if (window.location.hash === url.hash) {
        dispatchOverlayEvent("pair-overlay:route-changed", { route: pathname });
      } else {
        window.history.replaceState(
          window.history.state,
          "",
          `${pathname}${search}${url.hash}`,
        );
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      }
    }
    dispatchOverlayEvent("pair-overlay:nav-pending", { pending: false });
    return true;
  }

  function prefetchUrl(url: URL): void {
    if (url.origin !== window.location.origin) return;
    if (
      url.pathname === window.location.pathname &&
      url.search === window.location.search
    ) {
      return;
    }
    const parsed = parseSameSessionRoute(url.pathname, boot.sessionId);
    if (!parsed) return;
    const key = buildViewUrl({
      sessionId: boot.sessionId,
      route: parsed,
      search: url.search,
      sessionSwitch: false,
    });
    if (prefetchCache.get(key)) return;
    const promise = fetchView({
      sessionId: boot.sessionId,
      route: parsed,
      search: url.search,
    })
      .then(({ data }) => {
        if (data?.tsxModuleUrl) void loadTsxPage(data);
        return data;
      })
      .catch(() => null);
    prefetchCache.set(key, promise);
  }

  return {
    navigateInPlace,
    navigateToUrl,
    prefetchUrl,
    refreshFromHub: () => refreshFromHub().catch(() => {}),
    handleKeydown(evt: KeyboardEvent): void {
      const link = deps.getRail().hasOpenPop() ? null : findPageKeyLink(evt);
      if (link && navigateToUrl(new URL(link.href), evt.isTrusted)) {
        evt.preventDefault();
      }
    },
    handleOverlayNavigate(evt: Event): void {
      const detail = evt instanceof CustomEvent ? evt.detail : null;
      const href = isRecord(detail) ? optStr(detail, "href") : undefined;
      if (!href) return;
      const url = new URL(href, window.location.origin);
      url.search = preservePreviewSearch(url.search, window.location.search);
      if (handleSameViewOverlayHash(url) || navigateToUrl(url, true)) {
        evt.preventDefault();
      }
    },
    handlePopstate(): void {
      const parsed = parseAnySessionRoute(window.location.pathname);
      if (parsed) {
        void navigateInPlace(currentHref(), parsed.route, {
          mode: "popstate",
          sessionId: parsed.sessionId,
        });
      } else window.location.reload();
    },
    handleFeedbackSent(): void {
      const workPath = `/s/${encodeURIComponent(boot.sessionId)}/work`;
      const mode: NavMode =
        window.location.pathname === workPath ? "refresh" : "push";
      void navigateInPlace(workPath, { view: "work" }, mode);
    },
  };
}

interface ApplyOptions {
  readonly seq: number;
  readonly href: string;
  readonly history: "push" | "replace" | "keep";
  readonly sessionId?: string;
  /** The same view again, so everything the reader set up stays in place. */
  readonly inPlace?: boolean;
  readonly popstate?: boolean;
  readonly fromHub?: boolean;
  readonly trustedGesture?: boolean;
}

/** Fetches one view. `data` is null when the hub refused or sent nothing usable. */
async function fetchView(options: {
  readonly sessionId: string;
  readonly route: ParsedSessionRoute;
  readonly search: string;
  readonly sessionSwitch?: boolean;
  readonly signal?: AbortSignal;
}): Promise<{
  readonly status: number;
  readonly data: PairViewFragmentPayload | null;
}> {
  const res = await fetch(buildViewUrl(options), {
    headers: { Accept: "application/json" },
    cache: "no-store",
    signal: options.signal,
  });
  return {
    status: res.status,
    data: res.ok ? parseViewFragment(await res.json()) : null,
  };
}
