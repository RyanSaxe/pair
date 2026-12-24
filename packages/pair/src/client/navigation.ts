import type { TsxRootHandle } from "@ryansaxe/pair-ui/mount";
import {
  parseSameSessionRoute,
  preservePreviewHref,
  preservePreviewSearch,
} from "../shared/routes.ts";
import type { ParsedSessionRoute } from "../shared/routes.ts";
import {
  getInnerScrollPane,
  hasOpenDialog,
  isEditableElement,
  isInteractivePopupTarget,
  isMobileViewport,
  restoreOpenDetails,
  snapshotOpenDetails,
  syncPairJsonScript,
  syncReadonlyState,
  syncTailwindCss,
} from "./dom.ts";
import { dispatchOverlayEvent, getOverlayConfig } from "./overlay-bridge.ts";
import type { RailController } from "./rail.ts";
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
import {
  animateWorkLiveMotion,
  snapshotWorkLiveMotion,
  tickLiveTimes,
} from "./work-live.ts";
import type { WorkController, WorkFocusSnapshot } from "./work.ts";

export interface NavigationDeps {
  readonly boot: MutableShellBoot;
  readonly app: HTMLElement | null;
  readonly navEl: HTMLElement | null;
  readonly roundBtn: HTMLElement | null;
  readonly roundNumEl: HTMLElement | null;
  readonly roundMetaEl: HTMLElement | null;
  readonly snapshotBadgeEl: HTMLElement | null;
  readonly getRail: () => RailController;
  readonly getWork: () => WorkController;
}

interface PendingTsxStage {
  readonly stage: HTMLDivElement;
  root: TsxRootHandle | null;
}

type MountVendorModule = typeof import("@ryansaxe/pair-ui/mount");

interface PreloadedTsxResult {
  readonly mod?: unknown;
  readonly error?: unknown;
  readonly mountMod: MountVendorModule;
}

interface ApplyFragmentOpts {
  readonly navSeq: number;
  readonly href: string;
  readonly pushState: boolean;
  readonly replaceState?: boolean;
  readonly preserveScroll?: boolean;
  readonly popstate?: boolean;
  readonly fromSse?: boolean;
  readonly trustedGesture?: boolean;
}

function getStoredTsxRoot(): TsxRootHandle | null {
  const raw: unknown = Reflect.get(window, "__PAIR_TSX_ROOT__");
  if (!isRecord(raw) || typeof raw.unmount !== "function") return null;
  return {
    unmount: (): void => {
      const fn: unknown = Reflect.get(raw, "unmount");
      if (typeof fn === "function") Reflect.apply(fn, raw, []);
    },
  };
}

function readHistoryEntry(): number {
  const state: unknown = window.history.state;
  return isRecord(state) && typeof state.pairEntry === "number"
    ? state.pairEntry
    : 0;
}

function findDirectPageStrip(
  container: ParentNode,
  isEnd: boolean,
): Element | null {
  for (const child of container.children) {
    if (
      child.tagName === "NAV" &&
      child.classList.contains("pg-strip") &&
      child.classList.contains("end") === isEnd
    ) {
      return child;
    }
  }
  return null;
}

function syncPageStrips(docEl: Element | null, nextHtml: string): void {
  if (!docEl) return;
  const tpl = document.createElement("template");
  tpl.innerHTML = nextHtml;
  const nextTop = findDirectPageStrip(tpl.content, false);
  const nextBottom = findDirectPageStrip(tpl.content, true);
  const curTop = findDirectPageStrip(docEl, false);
  const curBottom = findDirectPageStrip(docEl, true);
  if (nextTop) {
    if (curTop) curTop.replaceWith(nextTop);
    else docEl.prepend(nextTop);
  } else {
    curTop?.remove();
  }
  if (nextBottom) {
    if (curBottom) curBottom.replaceWith(nextBottom);
    else docEl.append(nextBottom);
  } else {
    curBottom?.remove();
  }
}

function buildViewApiUrl(
  sessionId: string,
  parsed: ParsedSessionRoute,
  search: string,
): string {
  const params = new URLSearchParams();
  params.set("view", parsed.view);
  if (parsed.page) params.set("page", parsed.page);
  if (parsed.round !== undefined) params.set("round", String(parsed.round));
  const merged = new URLSearchParams(
    preservePreviewSearch(search, window.location.search),
  );
  const revParam = merged.get("rev");
  if (revParam) params.set("rev", revParam);
  if (merged.get("pair_preview") === "1") params.set("pair_preview", "1");
  if (merged.get("__pair_preview") === "1") params.set("__pair_preview", "1");
  return `/api/pair/sessions/${encodeURIComponent(sessionId)}/view?${params.toString()}`;
}

function isAgreedRoutePath(route: string): boolean {
  const clean = route.split("?")[0] ?? "";
  const parts = clean.split("/").filter(Boolean);
  return clean.endsWith("/agreed") || (parts.length === 2 && parts[0] === "s");
}

function syncOverlayRouteState(
  data: PairViewFragmentPayload,
  isReadOnly: boolean,
): void {
  const isAgreedRoute = isAgreedRoutePath(data.route);
  const sendDisabled = data.sendDisabledReason || undefined;
  const cfg = getOverlayConfig();
  if (cfg) {
    cfg.revision = data.round;
    cfg.readOnlyNotes = isReadOnly;
    cfg.sendDisabledReason = sendDisabled;
    cfg.scopeCommentsByRevision = isAgreedRoute;
    cfg.suppressStatusPill = false;
    cfg.outline = data.outline ?? undefined;
    if (data.sendIntents) cfg.sendIntents = data.sendIntents;
  }
  const detail: Record<string, unknown> = {
    route: data.route,
    round: data.round,
    isSnapshot: Boolean(data.isSnapshot),
    readOnlyNotes: isReadOnly,
    sendDisabledReason: sendDisabled ?? null,
    scopeCommentsByRevision: isAgreedRoute,
    suppressStatusPill: false,
    outline: data.outline ?? null,
    ...(data.sendIntents ? { sendIntents: data.sendIntents } : {}),
  };
  dispatchOverlayEvent("pair-overlay:route-changed", detail);
}

function syncOverlayIntents(data: PairViewFragmentPayload): void {
  if (!data.sendIntents) return;
  const cfg = getOverlayConfig();
  const prevJson = cfg?.sendIntents ? JSON.stringify(cfg.sendIntents) : "";
  const nextJson = JSON.stringify(data.sendIntents);
  if (cfg) cfg.sendIntents = data.sendIntents;
  if (prevJson !== nextJson) {
    dispatchOverlayEvent("pair-overlay:route-changed", {
      route: data.route,
      round: data.round,
      sendIntents: data.sendIntents,
    });
  }
}

function hasShadowOrEditableInPath(evt: KeyboardEvent): boolean {
  const path = typeof evt.composedPath === "function" ? evt.composedPath() : [];
  for (const node of path) {
    if (typeof ShadowRoot !== "undefined" && node instanceof ShadowRoot) {
      return true;
    }
    if (node instanceof Element && node.shadowRoot) return true;
    if (isEditableElement(node) || isInteractivePopupTarget(node)) return true;
  }
  return false;
}

function hasInteractiveActiveElement(): boolean {
  const active = document.activeElement;
  if (!(active instanceof Element)) return false;
  return (
    Boolean(active.shadowRoot) ||
    isEditableElement(active) ||
    isInteractivePopupTarget(active)
  );
}

async function preloadTsxModule(
  data: PairViewFragmentPayload,
): Promise<PreloadedTsxResult | null> {
  if (!data.tsxModuleUrl || data.tsxCompileError) return null;
  const mountPromise = import("@ryansaxe/pair-ui/mount");
  const modResult = await import(data.tsxModuleUrl)
    .then((mod: unknown) => ({ mod }))
    .catch((error: unknown) => ({ error }));
  const mountMod = await mountPromise;
  return { ...modResult, mountMod };
}

function isSameLocation(route: string, search: string, hash: string): boolean {
  return (
    window.location.pathname === route &&
    window.location.search === search &&
    window.location.hash === hash
  );
}

function fallbackFullNavigation(mode: NavMode, href: string): void {
  if (mode === "refresh") return;
  if (mode === "push") window.location.assign(href);
  else window.location.reload();
}

function resolveNavigateParams(modeOrOpts: NavigateModeOrOptions): {
  readonly mode: NavMode;
  readonly trustedGesture: boolean;
} {
  if (typeof modeOrOpts === "string") {
    return { mode: modeOrOpts, trustedGesture: false };
  }
  return {
    mode: modeOrOpts.mode ?? "push",
    trustedGesture: Boolean(modeOrOpts.trustedGesture),
  };
}

function captureWorkMotionSnapshot(
  docEl: Element,
  parsed: ParsedSessionRoute,
  opts: ApplyFragmentOpts,
): ReturnType<typeof snapshotWorkLiveMotion> {
  if (opts.fromSse || parsed.view === "work") {
    return snapshotWorkLiveMotion(docEl);
  }
  return null;
}

function isDeletedLivePage404(
  res: Response,
  parsed: ParsedSessionRoute,
): boolean {
  return (
    res.status === 404 && parsed.view === "page" && parsed.round === undefined
  );
}

export function createNavigationController(deps: NavigationDeps) {
  const { boot, app, navEl } = deps;
  let activeNavSeq = 0;
  let pendingNavigation: AbortController | null = null;
  let pendingTsxStage: PendingTsxStage | null = null;
  let displayedEntry = readHistoryEntry();
  const scrollPositions = new Map<number, number>();
  let currentTsxModuleUrl: string | null = boot.tsxModuleUrl;
  let currentPageDataJson =
    document.getElementById("__pair_data__")?.textContent || "{}";
  let lastFragmentHtml: string | null =
    document.querySelector(".pair-doc")?.innerHTML ?? null;

  if ("scrollRestoration" in window.history) {
    window.history.scrollRestoration = "manual";
  }

  function clearPendingTsxStage(): void {
    const prev = pendingTsxStage;
    if (!prev) return;
    pendingTsxStage = null;
    try {
      prev.root?.unmount();
    } catch {}
    prev.stage.remove();
  }

  function unmountTsxRoot(): void {
    clearPendingTsxStage();
    try {
      getStoredTsxRoot()?.unmount();
    } catch {}
    Reflect.set(window, "__PAIR_TSX_ROOT__", null);
  }

  function syncRoundChrome(data: PairViewFragmentPayload): void {
    const rail = deps.getRail();
    boot.round = data.round;
    boot.latestRound = data.latestRound;
    if (data.seenPages) {
      rail.applyServerSeenPages(data.latestRound, data.seenPages);
    }
    const isSnapshot = Boolean(data.isSnapshot);
    if (deps.roundNumEl) deps.roundNumEl.textContent = `Round ${data.round}`;
    if (deps.roundMetaEl && data.roundLabel !== undefined) {
      deps.roundMetaEl.textContent = data.roundLabel;
      deps.roundMetaEl.hidden = data.roundLabel.trim().length === 0;
    }
    deps.roundBtn?.classList.toggle("is-snapshot", isSnapshot);
    if (deps.snapshotBadgeEl) deps.snapshotBadgeEl.hidden = !isSnapshot;
    if (data.roundPopHtml !== undefined) {
      rail.patchRoundPopSmooth(data.roundPopHtml);
    }
    rail.syncPastRoundStatus({
      isSnapshot,
      roundNum: data.round,
      latestRoundNum: data.latestRound,
    });
  }

  function syncNavChrome(data: PairViewFragmentPayload): void {
    if (!navEl) return;
    const rail = deps.getRail();
    if (data.navHtml !== undefined) rail.patchNavChromeSmooth(data.navHtml);
    for (const item of navEl.querySelectorAll(".pair-nav-item")) {
      const itemPath = new URL(
        item.getAttribute("href") ?? "",
        window.location.origin,
      ).pathname;
      const isCurrent = itemPath === data.route;
      if (isCurrent) item.setAttribute("aria-current", "page");
      else item.removeAttribute("aria-current");
      item.closest(".pair-nav-row")?.classList.toggle("is-current", isCurrent);
    }
    rail.syncNavNewBadges();
  }

  function stageTsxFragment(opts: {
    readonly docEl: Element;
    readonly html: string;
    readonly pageId: string;
    readonly preloaded: PreloadedTsxResult;
    readonly navSeq: number;
    readonly pageData: unknown;
    readonly onCommitted: () => void;
  }): void {
    clearPendingTsxStage();
    const stage = document.createElement("div");
    stage.setAttribute("data-pair-tsx-stage", "1");
    stage.setAttribute("aria-hidden", "true");
    stage.style.cssText =
      "position:fixed;inset:0;visibility:hidden;pointer-events:none;z-index:-1;overflow:hidden";
    stage.innerHTML = opts.html;
    const foundRoot = stage.querySelector("#__pair_tsx_root__");
    let tsxRoot: HTMLElement;
    if (foundRoot instanceof HTMLElement) {
      foundRoot.removeAttribute("id");
      tsxRoot = foundRoot;
    } else {
      const div = document.createElement("div");
      div.dataset.tsxPage = "1";
      stage.replaceChildren(div);
      tsxRoot = div;
    }
    if (opts.pageId) tsxRoot.setAttribute("data-pair-page-id", opts.pageId);
    document.body.append(stage);

    const entry: PendingTsxStage = { stage, root: null };
    pendingTsxStage = entry;

    const commitStage = (reactRoot: TsxRootHandle | null): void => {
      if (pendingTsxStage === entry) pendingTsxStage = null;
      if (opts.navSeq !== activeNavSeq || !opts.docEl.isConnected) {
        try {
          reactRoot?.unmount();
        } catch {}
        stage.remove();
        return;
      }
      const prevRoot = getStoredTsxRoot();
      if (prevRoot && prevRoot !== reactRoot) {
        try {
          prevRoot.unmount();
        } catch {}
      }
      Reflect.set(window, "__PAIR_TSX_ROOT__", reactRoot);
      tsxRoot.id = "__pair_tsx_root__";
      opts.docEl.replaceChildren(...Array.from(stage.childNodes));
      stage.remove();
      opts.onCommitted();
    };

    if ("error" in opts.preloaded) {
      tsxRoot.replaceChildren(
        opts.preloaded.mountMod.buildTsxErrorCallout(opts.preloaded.error),
      );
      commitStage(null);
      return;
    }
    void opts.preloaded.mountMod
      .mountTsxModule({
        rootEl: tsxRoot,
        loadedModule: opts.preloaded.mod,
        data: opts.pageData,
        onCommitted: commitStage,
      })
      .then((root) => {
        entry.root = root;
      });
  }

  function updateBrowserHistory(
    data: PairViewFragmentPayload,
    opts: Pick<ApplyFragmentOpts, "href" | "pushState" | "replaceState">,
  ): string {
    const dest = opts.href ? new URL(opts.href, window.location.origin) : null;
    const search = preservePreviewSearch(
      dest?.search ?? "",
      window.location.search,
    );
    const hash = dest?.hash ?? "";
    if (isSameLocation(data.route, search, hash)) return hash;
    const targetUrl = `${data.route}${search}${hash}`;
    if (opts.pushState) {
      displayedEntry = readHistoryEntry() + 1;
      window.history.pushState(
        { route: data.route, pairEntry: displayedEntry },
        "",
        targetUrl,
      );
    } else if (opts.replaceState) {
      window.history.replaceState(
        { route: data.route, pairEntry: displayedEntry },
        "",
        targetUrl,
      );
    }
    return hash;
  }

  function createScrollRestorer(opts: ApplyFragmentOpts): () => void {
    const innerScroll = getInnerScrollPane();
    const previousTop = innerScroll ? innerScroll.scrollTop : window.scrollY;
    scrollPositions.set(displayedEntry, previousTop);
    if (opts.popstate) displayedEntry = readHistoryEntry();
    return (): void => {
      if (opts.href.includes("#")) return;
      let nextTop = 0;
      if (opts.preserveScroll) {
        nextTop = previousTop;
      } else if (opts.popstate) {
        nextTop = scrollPositions.get(displayedEntry) ?? 0;
      }
      const pane = getInnerScrollPane();
      if (pane) pane.scrollTop = nextTop;
      else window.scrollTo(0, nextTop);
    };
  }

  function syncFragmentDocumentData(opts: {
    readonly docEl: Element;
    readonly data: PairViewFragmentPayload;
    readonly pageId: string;
    readonly isReadOnly: boolean;
    readonly hasPreloaded: boolean;
  }): unknown {
    const { docEl, data, pageId, isReadOnly, hasPreloaded } = opts;
    const pageData = data.data ?? {};
    if (!hasPreloaded) unmountTsxRoot();
    syncReadonlyState(isReadOnly);
    syncPairJsonScript(
      "__pair_snapshot_inputs__",
      isReadOnly ? (data.snapshotInputs ?? {}) : null,
    );
    syncPairJsonScript("__pair_data__", pageData);
    currentPageDataJson = JSON.stringify(pageData);
    currentTsxModuleUrl =
      data.tsxModuleUrl && !data.tsxCompileError ? data.tsxModuleUrl : null;
    if (!hasPreloaded) syncTailwindCss(data.tailwindCss ?? "");
    if (pageId) docEl.setAttribute("data-pair-page-id", pageId);
    else docEl.removeAttribute("data-pair-page-id");
    lastFragmentHtml = data.html;
    return pageData;
  }

  function markSeenIfLivePage(input: {
    readonly docEl: Element;
    readonly data: PairViewFragmentPayload;
    readonly parsed: ParsedSessionRoute;
    readonly opts: ApplyFragmentOpts;
  }): void {
    const { docEl, data, parsed, opts } = input;
    const rail = deps.getRail();
    const pageId = data.pageId ?? parsed.page ?? "";
    const isPastRev = isPastOutlineRevision(data.outline);
    if (
      data.isSnapshot ||
      isPastRev ||
      parsed.view !== "page" ||
      !pageId ||
      docEl.querySelector(".pair-loading-card")
    ) {
      rail.cancelPendingPageSeen();
      return;
    }
    rail.markPageSeen(pageId, data.latestRound, {
      rev: data.pageRevision ?? undefined,
      trustedGesture: !opts.fromSse && opts.trustedGesture === true,
    });
  }

  function finalizeAppliedFragment(input: {
    readonly docEl: Element;
    readonly data: PairViewFragmentPayload;
    readonly parsed: ParsedSessionRoute;
    readonly isReadOnly: boolean;
    readonly opts: ApplyFragmentOpts;
    readonly hasPreloaded: boolean;
    readonly restoreScroll: () => void;
    readonly workMotionSnap: ReturnType<typeof snapshotWorkLiveMotion>;
    readonly preservedWorkFocus: WorkFocusSnapshot | null;
  }): void {
    const { docEl, data, parsed, isReadOnly, opts } = input;
    const rail = deps.getRail();
    const work = deps.getWork();
    syncRoundChrome(data);
    syncNavChrome(data);
    markSeenIfLivePage({ docEl, data, parsed, opts });
    rail.setRoundProgress(data.roundProgress ?? null);
    rail.syncCollapsedRailProgress(rail.isRailCollapsed());
    tickLiveTimes();
    work.initWorkView({ fresh: !opts.preserveScroll && !opts.fromSse });
    work.restoreWorkFocus(docEl, input.preservedWorkFocus);
    if (input.workMotionSnap) {
      animateWorkLiveMotion(docEl, input.workMotionSnap);
    }
    if (data.documentTitle) document.title = data.documentTitle;
    const destHash = updateBrowserHistory(data, opts);
    const focused = destHash ? work.focusProposalFromHash(destHash) : false;
    if (!input.hasPreloaded && !focused) input.restoreScroll();
    if (!opts.fromSse && isMobileViewport()) rail.setRailCollapsed(true, false);
    syncOverlayRouteState(data, isReadOnly);
  }

  function shouldReloadForShellVersion(
    data: PairViewFragmentPayload,
    opts: ApplyFragmentOpts,
  ): boolean {
    return (
      opts.pushState &&
      Boolean(data.shellVersion) &&
      Boolean(boot.shellVersion) &&
      data.shellVersion !== boot.shellVersion
    );
  }

  function mountFragmentContent(input: {
    readonly docEl: Element;
    readonly data: PairViewFragmentPayload;
    readonly pageId: string;
    readonly preloaded: PreloadedTsxResult | null;
    readonly navSeq: number;
    readonly pageData: unknown;
    readonly preservedDetails: ReturnType<typeof snapshotOpenDetails> | null;
    readonly restoreScroll: () => void;
  }): void {
    const { docEl, data, pageId, preloaded, preservedDetails } = input;
    const rail = deps.getRail();
    if (!preloaded) {
      docEl.innerHTML = data.html;
      restoreOpenDetails(docEl, preservedDetails);
      rail.syncHostDrawerPins();
      return;
    }
    stageTsxFragment({
      docEl,
      html: data.html,
      pageId,
      preloaded,
      navSeq: input.navSeq,
      pageData: input.pageData,
      onCommitted: () => {
        syncTailwindCss(data.tailwindCss ?? "");
        restoreOpenDetails(docEl, preservedDetails);
        rail.syncHostDrawerPins();
        input.restoreScroll();
        tickLiveTimes();
      },
    });
  }

  async function applyViewFragment(
    data: PairViewFragmentPayload,
    parsed: ParsedSessionRoute,
    opts: ApplyFragmentOpts,
  ): Promise<boolean> {
    if (shouldReloadForShellVersion(data, opts)) {
      window.location.assign(opts.href);
      return true;
    }
    const preloaded = await preloadTsxModule(data);
    if (opts.navSeq !== activeNavSeq) return false;
    const docEl = document.querySelector(".pair-doc");
    if (!docEl) return false;

    const isReadOnly =
      Boolean(data.isSnapshot) || isPastOutlineRevision(data.outline);
    const pageId = data.pageId ?? parsed.page ?? "";
    const restoreScroll = createScrollRestorer(opts);
    const pageData = syncFragmentDocumentData({
      docEl,
      data,
      pageId,
      isReadOnly,
      hasPreloaded: preloaded !== null,
    });
    const keepInPlace = Boolean(opts.fromSse || opts.preserveScroll);
    const preservedDetails = keepInPlace ? snapshotOpenDetails(docEl) : null;
    const preservedWorkFocus = keepInPlace
      ? deps.getWork().snapshotWorkFocus(docEl)
      : null;
    const workMotionSnap = captureWorkMotionSnapshot(docEl, parsed, opts);
    mountFragmentContent({
      docEl,
      data,
      pageId,
      preloaded,
      navSeq: opts.navSeq,
      pageData,
      preservedDetails,
      restoreScroll,
    });
    finalizeAppliedFragment({
      docEl,
      data,
      parsed,
      isReadOnly,
      opts,
      hasPreloaded: preloaded !== null,
      restoreScroll,
      workMotionSnap,
      preservedWorkFocus,
    });
    return true;
  }

  async function fetchAndApplyNavigation(input: {
    readonly href: string;
    readonly parsed: ParsedSessionRoute;
    readonly mode: NavMode;
    readonly navSeq: number;
    readonly signal: AbortSignal;
    readonly trustedGesture?: boolean;
  }): Promise<boolean> {
    const destUrl = new URL(input.href, window.location.origin);
    const apiUrl = buildViewApiUrl(
      boot.sessionId,
      input.parsed,
      destUrl.search,
    );
    const res = await fetch(apiUrl, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: input.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = parseViewFragment(await res.json());
    if (input.signal.aborted || !data) return false;
    return applyViewFragment(data, input.parsed, {
      navSeq: input.navSeq,
      href: input.href,
      pushState: input.mode === "push",
      preserveScroll: input.mode === "refresh",
      popstate: input.mode === "popstate",
      trustedGesture: input.trustedGesture,
    });
  }

  async function navigateInPlace(
    href: string,
    parsed: ParsedSessionRoute,
    modeOrOpts: NavigateModeOrOptions = "push",
  ): Promise<boolean> {
    const resolvedHref = preservePreviewHref(href, window.location.search);
    const { mode, trustedGesture } = resolveNavigateParams(modeOrOpts);
    const navSeq = ++activeNavSeq;
    pendingNavigation?.abort();
    const controller = new AbortController();
    pendingNavigation = controller;
    app?.classList.remove("loading-view");
    const timer = window.setTimeout(() => {
      if (navSeq === activeNavSeq) app?.classList.add("loading-view");
    }, 80);

    try {
      const applied = await fetchAndApplyNavigation({
        href: resolvedHref,
        parsed,
        mode,
        navSeq,
        signal: controller.signal,
        trustedGesture,
      });
      if (applied) return true;
    } catch {
      // Fall back to document navigation only for the current request.
    } finally {
      window.clearTimeout(timer);
      if (pendingNavigation === controller) {
        pendingNavigation = null;
        app?.classList.remove("loading-view");
        dispatchOverlayEvent("pair-overlay:nav-pending", { pending: false });
      }
    }
    if (!controller.signal.aborted) fallbackFullNavigation(mode, resolvedHref);
    return false;
  }

  async function fallbackDeletedPageToAgreed(seq: number): Promise<void> {
    try {
      const apiUrl = buildViewApiUrl(
        boot.sessionId,
        { view: "agreed" },
        window.location.search,
      );
      const res = await fetch(apiUrl, {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      if (!res.ok || seq !== activeNavSeq) return;
      const fallback = parseViewFragment(await res.json());
      if (!fallback || seq !== activeNavSeq) return;
      await applyViewFragment(
        fallback,
        { view: "agreed" },
        {
          navSeq: seq,
          href: preservePreviewHref(fallback.route, window.location.search),
          pushState: false,
          replaceState: true,
          preserveScroll: false,
          fromSse: true,
        },
      );
    } catch {}
  }

  function isSseFragmentUnchanged(data: PairViewFragmentPayload): boolean {
    if (data.tsxCompileError || data.round !== boot.round) return false;
    if (data.tsxModuleUrl) {
      return (
        data.tsxModuleUrl === currentTsxModuleUrl &&
        JSON.stringify(data.data ?? {}) === currentPageDataJson
      );
    }
    return lastFragmentHtml !== null && data.html === lastFragmentHtml;
  }

  function isSseDomReplaceDeferred(
    data: PairViewFragmentPayload,
    docEl: Element | null,
  ): boolean {
    const work = deps.getWork();
    if (work.isNewWorkPanelOpen() || work.hasOpenProposalMenu()) return true;
    const active = document.activeElement;
    return (
      data.round === boot.round &&
      Boolean(docEl) &&
      active instanceof Element &&
      Boolean(docEl?.contains(active)) &&
      isEditableElement(active)
    );
  }

  function applySseChromeOnly(
    data: PairViewFragmentPayload,
    docEl: Element | null,
    markDeferred: boolean,
  ): void {
    const rail = deps.getRail();
    if (markDeferred) deps.getWork().markDeferredSseRefresh();
    syncPageStrips(docEl, data.html);
    syncRoundChrome(data);
    syncNavChrome(data);
    syncOverlayIntents(data);
    rail.setRoundProgress(data.roundProgress ?? null);
    rail.syncCollapsedRailProgress(rail.isRailCollapsed());
    tickLiveTimes();
  }

  async function fetchSseViewResponse(
    parsed: ParsedSessionRoute,
  ): Promise<Response | null> {
    try {
      const apiUrl = buildViewApiUrl(
        boot.sessionId,
        parsed,
        window.location.search,
      );
      return await fetch(apiUrl, {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
    } catch {
      return null;
    }
  }

  async function applySseFragment(
    data: PairViewFragmentPayload,
    parsed: ParsedSessionRoute,
    seq: number,
  ): Promise<void> {
    const rail = deps.getRail();
    if (data.isSnapshot) {
      syncRoundChrome(data);
      rail.setRoundProgress(data.roundProgress ?? null);
      rail.syncCollapsedRailProgress(rail.isRailCollapsed());
      return;
    }
    const docEl = document.querySelector(".pair-doc");
    const unchanged = isSseFragmentUnchanged(data);
    const deferred = isSseDomReplaceDeferred(data, docEl);
    if (unchanged || deferred) {
      applySseChromeOnly(data, docEl, deferred && !unchanged);
      return;
    }
    await applyViewFragment(data, parsed, {
      navSeq: seq,
      href: `${window.location.pathname}${window.location.search}${window.location.hash}`,
      pushState: false,
      replaceState: false,
      preserveScroll: true,
      fromSse: true,
    });
  }

  async function refreshFromSse(): Promise<void> {
    if (pendingNavigation) return;
    const seq = activeNavSeq;
    const parsed = parseSameSessionRoute(
      window.location.pathname,
      boot.sessionId,
    ) ?? { view: "agreed" };
    const res = await fetchSseViewResponse(parsed);
    if (!res || seq !== activeNavSeq) return;
    if (isDeletedLivePage404(res, parsed)) {
      await fallbackDeletedPageToAgreed(seq);
      return;
    }
    if (!res.ok) return;
    const data = parseViewFragment(await res.json().catch(() => null));
    if (!data || seq !== activeNavSeq) return;
    await applySseFragment(data, parsed, seq);
  }

  function shouldIgnorePageNavKey(evt: KeyboardEvent): boolean {
    if (evt.defaultPrevented || evt.isComposing) return true;
    if (evt.metaKey || evt.ctrlKey || evt.altKey) return true;
    if (
      deps.getRail().hasOpenRailPop() ||
      deps.getWork().hasOpenProposalMenu()
    ) {
      return true;
    }
    return (
      hasShadowOrEditableInPath(evt) ||
      hasInteractiveActiveElement() ||
      hasOpenDialog()
    );
  }

  return {
    navigateInPlace,
    refreshFromSse,
    handlePageNavKeydown(evt: KeyboardEvent): void {
      if (evt.key === "Escape") {
        deps.getRail().closeAllPops();
        return;
      }
      if ((evt.key !== "[" && evt.key !== "]") || shouldIgnorePageNavKey(evt)) {
        return;
      }
      const dir = evt.key === "[" ? "prev" : "next";
      const link = document.querySelector(
        `.pair-doc a.pg-foot-link[data-pg-nav="${dir}"]`,
      );
      if (!(link instanceof HTMLAnchorElement)) return;
      const dest = new URL(link.href, window.location.origin);
      if (dest.origin !== window.location.origin) return;
      const parsed = parseSameSessionRoute(dest.pathname, boot.sessionId);
      if (!parsed) return;
      evt.preventDefault();
      deps.getRail().closeAllPops();
      void navigateInPlace(
        `${dest.pathname}${dest.search}${dest.hash}`,
        parsed,
        { mode: "push", trustedGesture: evt.isTrusted },
      );
    },
    handleOverlayNavigate(evt: Event): void {
      const detail = evt instanceof CustomEvent ? evt.detail : null;
      const href = isRecord(detail) ? optStr(detail, "href") : undefined;
      if (!href) return;
      const dest = new URL(href, window.location.origin);
      const parsed =
        dest.origin === window.location.origin
          ? parseSameSessionRoute(dest.pathname, boot.sessionId)
          : null;
      if (!parsed) return;
      evt.preventDefault();
      deps.getRail().closeAllPops();
      const nextSearch = preservePreviewSearch(
        dest.search,
        window.location.search,
      );
      const fullPath = `${dest.pathname}${nextSearch}${dest.hash}`;
      const samePage =
        dest.pathname === window.location.pathname &&
        nextSearch === window.location.search;
      if (
        samePage &&
        dest.hash &&
        deps.getWork().focusProposalFromHash(dest.hash)
      ) {
        window.history.replaceState(window.history.state, "", fullPath);
        dispatchOverlayEvent("pair-overlay:nav-pending", { pending: false });
        return;
      }
      void navigateInPlace(fullPath, parsed);
    },
    handlePopstate(): void {
      const parsed = parseSameSessionRoute(
        window.location.pathname,
        boot.sessionId,
      );
      if (parsed) {
        void navigateInPlace(
          `${window.location.pathname}${window.location.search}${window.location.hash}`,
          parsed,
          "popstate",
        );
        return;
      }
      window.location.reload();
    },
    handleFeedbackSent(): void {
      const workPath = `/s/${encodeURIComponent(boot.sessionId)}/work`;
      const mode: NavMode =
        window.location.pathname === workPath ? "refresh" : "push";
      void navigateInPlace(workPath, { view: "work" }, mode);
    },
  };
}
