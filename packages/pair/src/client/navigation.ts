import type { TsxRootHandle } from "@ryansaxe/pair-ui/mount";
import {
  parseSameSessionRoute,
  preservePreviewHref,
  preservePreviewSearch,
} from "../shared/routes.ts";
import type { ParsedSessionRoute } from "../shared/routes.ts";
import {
  canMorph,
  dispatchOverlayEvent,
  findPageKeyLink,
  getInnerScrollPane,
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
import { morphHtml, replaceServerHtml, trackMotion } from "./morph.ts";
import type { MorphMotion } from "./morph.ts";
import type { RailController, SeenPagesController } from "./rail.ts";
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
  ".pair-work-progress > *, .pair-prog-row, [data-proposal], .pair-step-row, .pair-work-live, .pair-work-activity, .pair-work-activity-row, .pair-loading-log-row";

export interface NavigationDeps {
  readonly boot: MutableShellBoot;
  readonly app: HTMLElement | null;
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

export function createNavigationController(deps: NavigationDeps) {
  const { boot, app, seen } = deps;
  const tsxStage = createTsxStage();
  const viewHistory = createViewHistory();
  let activeSeq = 0;
  let pendingNavigation: AbortController | null = null;
  let shownModuleUrl = boot.tsxModuleUrl;
  let shownDataJson =
    document.getElementById("__pair_data__")?.textContent || "{}";
  let shownHtml: string | null = null;

  function syncChrome(data: PairViewFragmentPayload): void {
    const rail = deps.getRail();
    boot.round = data.round;
    boot.latestRound = data.latestRound;
    if (data.seenPages) seen.applyFromHub(data.latestRound, data.seenPages);
    setText("pairRoundNum", `Round ${data.round}`);
    setText("pairRoundMeta", data.roundLabel ?? "");
    setText("pairSnapshotBadge", data.isSnapshot ? "Snapshot" : "");
    document
      .getElementById("pairRoundBtn")
      ?.classList.toggle("is-snapshot", data.isSnapshot);
    if (data.roundPopHtml) rail.patchRoundPop(data.roundPopHtml);
    if (data.navHtml) rail.patchNav(data.navHtml);
    seen.syncBadges();
    rail.setRound(data);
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
      seen.cancelPending();
      return;
    }
    seen.markSeen(data.pageId, data.latestRound, {
      rev: data.pageRevision ?? undefined,
      trustedGesture: options.trustedGesture,
    });
  }

  function showContent(options: {
    readonly docEl: Element;
    readonly data: PairViewFragmentPayload;
    readonly page: LoadedTsxPage | null;
    readonly apply: ApplyOptions;
    readonly restoreScroll: () => void;
  }): MorphMotion | null {
    const { docEl, data, page, apply } = options;
    const reopenDetails = apply.inPlace ? keepOpenDetails(docEl) : () => {};
    if (page) {
      tsxStage.mount({
        docEl,
        page,
        fragment: data,
        isCurrent: () => apply.seq === activeSeq,
        onCommitted: () => {
          syncTailwindCss(data.tailwindCss ?? "");
          reopenDetails();
          options.restoreScroll();
          tickLiveTimes();
        },
      });
      return null;
    }
    tsxStage.unmount();
    syncTailwindCss(data.tailwindCss ?? "");
    if (apply.inPlace && canMorph(docEl, data)) {
      const motion = trackMotion(docEl, LIVE_ITEMS);
      morphHtml(docEl, data.html, motion.hooks);
      return motion;
    }
    replaceServerHtml(docEl, data.html);
    reopenDetails();
    return null;
  }

  async function applyView(
    data: PairViewFragmentPayload,
    options: ApplyOptions,
  ): Promise<boolean> {
    if (options.history === "push" && data.shellVersion !== boot.shellVersion) {
      window.location.assign(options.href);
      return true;
    }
    const page = await loadTsxPage(data);
    const docEl = document.querySelector(".pair-doc");
    if (options.seq !== activeSeq || !docEl) return false;
    const isReadOnly = data.isSnapshot || isPastOutlineRevision(data.outline);
    const restoreScroll = viewHistory.trackScroll(options);
    syncPageData(docEl, data, isReadOnly);
    shownDataJson = JSON.stringify(data.data ?? {});
    shownModuleUrl = (page && data.tsxModuleUrl) ?? null;
    shownHtml = data.html;
    const motion = showContent({
      docEl,
      data,
      page,
      apply: options,
      restoreScroll,
    });
    settleView({ docEl, data, options, motion, restoreScroll, isTsx: !!page });
    syncOverlayRoute(data, isReadOnly);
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
    syncChrome(data);
    markSeen(docEl, data, options);
    work.initView({ fresh: !options.inPlace });
    view.motion?.play();
    const isAtProposal = !options.inPlace && work.focusProposal(hash);
    if (!view.isTsx && !isAtProposal) view.restoreScroll();
    if (!options.fromHub && isMobileViewport()) {
      deps.getRail().setCollapsed(true, false);
    }
  }

  async function fetchAndApply(
    options: Omit<ApplyOptions, "seq" | "history">,
    request: {
      readonly route: ParsedSessionRoute;
      readonly mode: NavMode;
      readonly seq: number;
      readonly signal: AbortSignal;
    },
  ): Promise<boolean> {
    const { route, mode, seq, signal } = request;
    const { search } = new URL(options.href, window.location.origin);
    const { sessionId } = boot;
    const { data } = await fetchView({ sessionId, route, search, signal });
    if (!data || signal.aborted) return false;
    return applyView(data, {
      ...options,
      seq,
      history: mode === "push" ? "push" : "keep",
      inPlace: mode === "refresh",
      popstate: mode === "popstate",
    });
  }

  async function navigateInPlace(
    href: string,
    route: ParsedSessionRoute,
    modeOrOptions: NavigateModeOrOptions = "push",
  ): Promise<boolean> {
    const target = preservePreviewHref(href, window.location.search);
    const { mode = "push", trustedGesture } = resolveMode(modeOrOptions);
    const seq = ++activeSeq;
    pendingNavigation?.abort();
    const controller = new AbortController();
    pendingNavigation = controller;
    app?.classList.remove("loading-view");
    const timer = window.setTimeout(
      () => app?.classList.add("loading-view"),
      80,
    );
    try {
      const applied = await fetchAndApply(
        { href: target, trustedGesture },
        { route, mode, seq, signal: controller.signal },
      );
      if (applied) return true;
    } catch {
      // Fall back to a document navigation below, for the current request only.
    } finally {
      window.clearTimeout(timer);
      if (pendingNavigation === controller) {
        pendingNavigation = null;
        app?.classList.remove("loading-view");
        dispatchOverlayEvent("pair-overlay:nav-pending", { pending: false });
      }
    }
    if (!controller.signal.aborted) reloadDocument(mode, target);
    return false;
  }

  function isAlreadyShown(data: PairViewFragmentPayload): boolean {
    if (data.tsxCompileError || data.round !== boot.round) return false;
    return data.tsxModuleUrl
      ? data.tsxModuleUrl === shownModuleUrl &&
          JSON.stringify(data.data ?? {}) === shownDataJson
      : data.html === shownHtml;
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
    if (pendingNavigation) return;
    const seq = activeSeq;
    const { sessionId } = boot;
    const { pathname, search } = window.location;
    const route: ParsedSessionRoute = parseSameSessionRoute(
      pathname,
      sessionId,
    ) ?? { view: "agreed" };
    const { status, data } = await fetchView({ sessionId, route, search });
    if (seq !== activeSeq) return;
    if (status === 404 && route.view === "page" && route.round === undefined) {
      await leaveDeletedPage(seq);
    } else if (data) await showHubUpdate(data, seq);
  }

  async function showHubUpdate(
    data: PairViewFragmentPayload,
    seq: number,
  ): Promise<void> {
    const docEl = document.querySelector(".pair-doc");
    if (!docEl) return;
    const shown = data.isSnapshot || isAlreadyShown(data);
    if (shown || mustDefer(docEl, data)) {
      if (!shown) deps.getWork().deferRefresh();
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
    const route = parseSameSessionRoute(url.pathname, boot.sessionId);
    if (!route) return false;
    deps.getRail().closeAllPops();
    void navigateInPlace(`${url.pathname}${url.search}${url.hash}`, route, {
      trustedGesture,
    });
    return true;
  }

  return {
    navigateInPlace,
    navigateToUrl,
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
      const { pathname, search } = window.location;
      const isSamePage =
        url.origin === window.location.origin &&
        url.pathname === pathname &&
        url.search === search;
      if (isSamePage && url.hash && deps.getWork().focusProposal(url.hash)) {
        evt.preventDefault();
        deps.getRail().closeAllPops();
        window.history.replaceState(window.history.state, "", url);
        dispatchOverlayEvent("pair-overlay:nav-pending", { pending: false });
        return;
      }
      if (navigateToUrl(url, false)) evt.preventDefault();
    },
    handlePopstate(): void {
      const route = parseSameSessionRoute(
        window.location.pathname,
        boot.sessionId,
      );
      if (route) void navigateInPlace(currentHref(), route, "popstate");
      else window.location.reload();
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
  /** The same view again, so everything the reader set up stays in place. */
  readonly inPlace?: boolean;
  readonly popstate?: boolean;
  readonly fromHub?: boolean;
  readonly trustedGesture?: boolean;
}

function readHistoryEntry(): number {
  const state: unknown = window.history.state;
  return isRecord(state) && typeof state.pairEntry === "number"
    ? state.pairEntry
    : 0;
}

function currentHref(): string {
  const { pathname, search, hash } = window.location;
  return `${pathname}${search}${hash}`;
}

/** Owns the address bar and the scroll position kept for each history entry. */
function createViewHistory() {
  const scrollPositions = new Map<number, number>();
  let displayedEntry = readHistoryEntry();
  window.history.scrollRestoration = "manual";

  return {
    /** Moves the address to the view now shown, and returns its hash. */
    update(route: string, options: ApplyOptions): string {
      const dest = new URL(options.href, window.location.origin);
      const search = preservePreviewSearch(dest.search, window.location.search);
      const target = `${route}${search}${dest.hash}`;
      if (target === currentHref() || options.history === "keep") {
        return dest.hash;
      }
      const isPush = options.history === "push";
      if (isPush) displayedEntry = readHistoryEntry() + 1;
      const state = { route, pairEntry: displayedEntry };
      if (isPush) window.history.pushState(state, "", target);
      else window.history.replaceState(state, "", target);
      return dest.hash;
    },
    /** Remembers where the reader was, and returns how to settle the new view. */
    trackScroll(options: ApplyOptions): () => void {
      const previous = getInnerScrollPane()?.scrollTop ?? window.scrollY;
      scrollPositions.set(displayedEntry, previous);
      if (options.popstate) displayedEntry = readHistoryEntry();
      return (): void => {
        if (options.href.includes("#") && !options.inPlace) return;
        let top = 0;
        if (options.inPlace) top = previous;
        else if (options.popstate) {
          top = scrollPositions.get(displayedEntry) ?? 0;
        }
        const pane = getInnerScrollPane();
        if (pane) pane.scrollTop = top;
        else window.scrollTo(0, top);
      };
    },
  };
}

function buildViewUrl(
  sessionId: string,
  { view, page, round }: ParsedSessionRoute,
  search: string,
): string {
  const current = new URLSearchParams(
    preservePreviewSearch(search, window.location.search),
  );
  const params = new URLSearchParams({ view });
  for (const key of ["rev", "pair_preview", "__pair_preview"]) {
    const value = current.get(key);
    if (value) params.set(key, value);
  }
  if (page) params.set("page", page);
  if (round !== undefined) params.set("round", String(round));
  return `/api/pair/sessions/${encodeURIComponent(sessionId)}/view?${params.toString()}`;
}

/** Fetches one view. `data` is null when the hub refused or sent nothing usable. */
async function fetchView(options: {
  readonly sessionId: string;
  readonly route: ParsedSessionRoute;
  readonly search: string;
  readonly signal?: AbortSignal;
}): Promise<{
  readonly status: number;
  readonly data: PairViewFragmentPayload | null;
}> {
  const res = await fetch(
    buildViewUrl(options.sessionId, options.route, options.search),
    {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: options.signal,
    },
  );
  return {
    status: res.status,
    data: res.ok ? parseViewFragment(await res.json()) : null,
  };
}

const TSX_ROOT_ID = "__pair_tsx_root__";
const TSX_ROOT_GLOBAL = "__PAIR_TSX_ROOT__";

type MountModule = typeof import("@ryansaxe/pair-ui/mount");

interface LoadedTsxPage {
  readonly mount: MountModule;
  readonly module?: unknown;
  readonly error?: unknown;
}

/** Loads a page's module up front, so the old page stays until it is ready. */
async function loadTsxPage(
  data: PairViewFragmentPayload,
): Promise<LoadedTsxPage | null> {
  if (!data.tsxModuleUrl || data.tsxCompileError) return null;
  const mounting = import("@ryansaxe/pair-ui/mount");
  const loaded = await import(data.tsxModuleUrl)
    .then((module: unknown) => ({ module }))
    .catch((error: unknown) => ({ error }));
  return { ...loaded, mount: await mounting };
}

function unmountQuietly(root: unknown): void {
  const unmount: unknown = isRecord(root)
    ? Reflect.get(root, "unmount")
    : undefined;
  if (typeof unmount !== "function") return;
  try {
    Reflect.apply(unmount, root, []);
  } catch {}
}

/** Mounts the next TSX page off screen, then swaps it in once it has rendered. */
function createTsxStage() {
  let pending: { stage: HTMLElement; root: TsxRootHandle | null } | null = null;

  function discardPending(): void {
    if (!pending) return;
    unmountQuietly(pending.root);
    pending.stage.remove();
    pending = null;
  }

  return {
    unmount(): void {
      discardPending();
      unmountQuietly(Reflect.get(window, TSX_ROOT_GLOBAL));
      Reflect.set(window, TSX_ROOT_GLOBAL, null);
    },
    mount(options: {
      readonly docEl: Element;
      readonly page: LoadedTsxPage;
      readonly fragment: PairViewFragmentPayload;
      readonly isCurrent: () => boolean;
      readonly onCommitted: () => void;
    }): void {
      const { docEl, page, fragment } = options;
      discardPending();
      const stage = document.createElement("div");
      // The UI kit reads the page ID off this marker, so inputs on the incoming
      // page are not saved under the page still on screen.
      stage.setAttribute("data-pair-tsx-stage", "1");
      stage.setAttribute("aria-hidden", "true");
      stage.style.cssText =
        "position:fixed;inset:0;visibility:hidden;pointer-events:none;z-index:-1;overflow:hidden";
      stage.innerHTML = fragment.html;
      const rootEl = stage.querySelector<HTMLElement>(`#${TSX_ROOT_ID}`);
      if (!rootEl) return;
      // The page on screen still owns the ID until this one takes its place.
      rootEl.removeAttribute("id");
      document.body.append(stage);
      const entry: NonNullable<typeof pending> = { stage, root: null };
      pending = entry;

      const commit = (root: TsxRootHandle | null): void => {
        if (pending === entry) pending = null;
        if (!options.isCurrent() || !docEl.isConnected) {
          unmountQuietly(root);
          stage.remove();
          return;
        }
        unmountQuietly(Reflect.get(window, TSX_ROOT_GLOBAL));
        Reflect.set(window, TSX_ROOT_GLOBAL, root);
        rootEl.id = TSX_ROOT_ID;
        docEl.replaceChildren(...stage.childNodes);
        stage.remove();
        options.onCommitted();
      };

      if ("error" in page) {
        rootEl.replaceChildren(page.mount.buildTsxErrorCallout(page.error));
        commit(null);
        return;
      }
      void page.mount
        .mountTsxModule({
          rootEl,
          loadedModule: page.module,
          data: fragment.data ?? {},
          onCommitted: commit,
        })
        .then((root) => {
          entry.root = root;
        });
    },
  };
}
