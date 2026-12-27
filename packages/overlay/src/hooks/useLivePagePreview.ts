import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
  useLayoutEffect,
} from "react";
import {
  type PageTheme,
  detectDocumentTheme,
  subscribeDocumentTheme,
} from "@ryansaxe/pair-protocol/page-theme";
import { readFiniteNumber, readFiniteOr, toRecord } from "../lib/decode.ts";
import {
  PREVIEW_ESCAPE_MSG,
  PREVIEW_HIGHLIGHT_MSG,
  PREVIEW_KEY_MSG,
  PREVIEW_READY_MSG,
  PREVIEW_STEP_MSG,
  type PreviewHighlightMessage,
  type PreviewStepMessage,
} from "../previewBridge.ts";
import {
  buildCanonicalPreviewSrc,
  type PageVersionEntry,
  type WorkbenchPageItem,
  applyDomSearchHighlights,
  centerMatchInsideScroll,
  setActiveDomHighlight,
} from "../workbench/workbenchModel.ts";
import {
  useWindowEvents,
  readEventDetail,
  useSingleTimer,
} from "./useDomPrimitives.ts";
import { fetchPageVersions } from "../workbench/hubDataClient.ts";
import { isPaneReturnSearchKey } from "../workbench/workbenchStore.ts";
import { OVERLAY_THEME_CHANGED_EVENT } from "../store/overlayTheme.ts";

const MAX_WARM_FRAMES = 3;
const UNCACHED_DEBOUNCE_MS = 65;
const LOAD_REVEAL_FALLBACK_MS = 350;

interface WarmFrameEntry {
  readonly key: string;
  readonly src: string;
  readonly title: string;
}

function touchWarmCache(
  prev: readonly WarmFrameEntry[],
  next: WarmFrameEntry,
): WarmFrameEntry[] {
  const existing = prev.find((f) => f.key === next.key);
  if (existing) return [...prev.filter((f) => f.key !== next.key), existing];
  const appended = [...prev, next];
  return appended.length > MAX_WARM_FRAMES
    ? appended.slice(appended.length - MAX_WARM_FRAMES)
    : appended;
}

function postToFrame(
  iframe: HTMLIFrameElement | null | undefined,
  msg: PreviewHighlightMessage | PreviewStepMessage,
): void {
  try {
    iframe?.contentWindow?.postMessage(msg, "*");
  } catch {
    // Ignore detached frame errors
  }
}

interface PreviewRequest {
  readonly key: string;
  readonly id: number;
}

/** Starts a new request; a frame answering an older one is then ignored. */
const nextRequest = (prev: PreviewRequest, key: string): PreviewRequest => ({
  key,
  id: prev.id + 1,
});

function requestHighlight(
  refs: {
    readonly iframeRefs: RefObject<Map<string, HTMLIFrameElement>>;
    readonly activeReqRef: RefObject<PreviewRequest>;
  },
  key: string,
  search: { readonly searchText: string; readonly snippet: string },
): void {
  const request = nextRequest(refs.activeReqRef.current, key);
  refs.activeReqRef.current = request;
  postToFrame(refs.iframeRefs.current.get(key), {
    type: PREVIEW_HIGHLIGHT_MSG,
    requestId: request.id,
    query: search.searchText,
    snippet: search.snippet,
  });
}

function isKnownPreviewFrame(
  source: MessageEventSource | null,
  refs: ReadonlyMap<string, HTMLIFrameElement>,
): boolean {
  if (!source) return false;
  for (const iframe of refs.values()) {
    if (iframe.contentWindow === source) return true;
  }
  return false;
}

interface MatchState {
  readonly total: number;
  readonly active: number;
}

function readMatchState(msg: Record<string, unknown>): MatchState | null {
  const total = readFiniteNumber(msg.matchCount);
  if (total === null) return null;
  return { total, active: Math.max(0, readFiniteOr(msg.activeIndex, 0)) };
}

export function useLivePagePreview(opts: {
  readonly href: string;
  readonly title: string;
  readonly theme: PageTheme;
  readonly searchText: string;
  readonly snippet: string;
  readonly matchStep?: { readonly seq: number; readonly delta: -1 | 1 };
  readonly onMatchStateChange?: (state: MatchState) => void;
  readonly onMoveList?: (delta: -1 | 1) => void;
  readonly onReturnToSearch?: () => void;
}) {
  const { href, title, theme, searchText, snippet, matchStep } = opts;
  // One canonical URL is both the frame's source and its cache key.
  const targetKey = buildCanonicalPreviewSrc(href, theme);
  const [frames, setFrames] = useState<readonly WarmFrameEntry[]>(() => [
    { key: targetKey, src: targetKey, title },
  ]);
  const [loadedKeys, setLoadedKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [shownKey, setShownKey] = useState("");
  const iframeRefs = useRef<Map<string, HTMLIFrameElement>>(new Map());
  const loadedKeysRef = useRef<Set<string>>(new Set());
  const activeReqRef = useRef<PreviewRequest>({ key: targetKey, id: 0 });
  const revealFallback = useSingleTimer();
  const lastStepSeqRef = useRef(matchStep?.seq ?? 0);

  const markLoaded = (key: string): void => {
    loadedKeysRef.current.add(key);
    setLoadedKeys((prev) => (prev.has(key) ? prev : new Set([...prev, key])));
  };
  const requestLatest = useEffectEvent((key: string): void =>
    requestHighlight({ iframeRefs, activeReqRef }, key, {
      searchText,
      snippet,
    }),
  );

  useEffect(() => {
    revealFallback.clear();
    const isWarm = loadedKeysRef.current.has(targetKey);
    const timer = window.setTimeout(
      () => {
        activeReqRef.current = nextRequest(activeReqRef.current, targetKey);
        setFrames((prev) =>
          touchWarmCache(prev, { key: targetKey, src: targetKey, title }),
        );
        if (!loadedKeysRef.current.has(targetKey)) return;
        setShownKey(targetKey);
        requestLatest(targetKey);
      },
      isWarm ? 0 : UNCACHED_DEBOUNCE_MS,
    );
    return (): void => window.clearTimeout(timer);
  }, [targetKey, title, revealFallback]);

  useEffect(() => {
    if (!loadedKeys.has(targetKey)) return;
    requestHighlight({ iframeRefs, activeReqRef }, targetKey, {
      searchText,
      snippet,
    });
  }, [searchText, snippet, targetKey, loadedKeys]);

  useEffect(() => {
    if (!matchStep || matchStep.seq === lastStepSeqRef.current) return;
    lastStepSeqRef.current = matchStep.seq;
    if (!loadedKeysRef.current.has(targetKey)) return;
    postToFrame(iframeRefs.current.get(targetKey), {
      type: PREVIEW_STEP_MSG,
      delta: matchStep.delta,
    });
  }, [matchStep, targetKey]);

  const onFrameKey = (msg: Record<string, unknown>): void => {
    const { action, delta } = msg;
    if (delta !== 1 && delta !== -1) return;
    if (action === "move-list") opts.onMoveList?.(delta);
    if (action === "step-match") {
      postToFrame(iframeRefs.current.get(activeReqRef.current.key), {
        type: PREVIEW_STEP_MSG,
        delta,
      });
    }
  };
  const onFrameReady = (msg: Record<string, unknown>, source: unknown) => {
    const { key, id } = activeReqRef.current;
    const activeWin = iframeRefs.current.get(key)?.contentWindow;
    if (msg.requestId !== id && source !== activeWin) return;
    const matches = readMatchState(msg);
    if (matches) opts.onMatchStateChange?.(matches);
    revealFallback.clear();
    markLoaded(key);
    setShownKey(key);
  };
  useWindowEvents(["message"], (event) => {
    if (!(event instanceof MessageEvent)) return;
    if (!isKnownPreviewFrame(event.source, iframeRefs.current)) return;
    const msg = toRecord(event.data);
    if (msg?.type === PREVIEW_ESCAPE_MSG) opts.onReturnToSearch?.();
    else if (msg?.type === PREVIEW_KEY_MSG) onFrameKey(msg);
    else if (msg?.type === PREVIEW_READY_MSG) onFrameReady(msg, event.source);
  });

  return {
    frames,
    loadedKeys,
    shownKey,
    loading: shownKey !== targetKey || !loadedKeys.has(targetKey),
    bindFrameRef: (key: string, el: HTMLIFrameElement | null): void => {
      if (el) iframeRefs.current.set(key, el);
      else iframeRefs.current.delete(key);
    },
    handleFrameLoad: (key: string): void => {
      markLoaded(key);
      if (key !== activeReqRef.current.key) return;
      requestHighlight({ iframeRefs, activeReqRef }, key, {
        searchText,
        snippet,
      });
      revealFallback.start(() => {
        if (activeReqRef.current.key === key) setShownKey(key);
      }, LOAD_REVEAL_FALLBACK_MS);
    },
  };
}

function subscribeDocumentThemeStore(onStoreChange: () => void): () => void {
  return subscribeDocumentTheme(() => onStoreChange());
}

export function useDocumentThemeState(): PageTheme {
  return useSyncExternalStore(
    subscribeDocumentThemeStore,
    detectDocumentTheme,
    () => "light",
  );
}

export function usePaneReturnKey(
  paneRef: RefObject<HTMLElement | null>,
  onReturnToSearch: (() => void) | undefined,
): void {
  useEffect(() => {
    const pane = paneRef.current;
    if (!pane || !onReturnToSearch) return undefined;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.isComposing || !isPaneReturnSearchKey(ev)) return;
      ev.preventDefault();
      ev.stopPropagation();
      ev.stopImmediatePropagation();
      onReturnToSearch();
    };
    pane.addEventListener("keydown", onKeyDown);
    return (): void => pane.removeEventListener("keydown", onKeyDown);
  }, [paneRef, onReturnToSearch]);
}

function scheduleCenterHighlight(
  scrollEl: HTMLElement,
  activeEl: HTMLElement | null,
): number {
  if (!activeEl) return 0;
  return window.requestAnimationFrame(() => {
    if (activeEl.isConnected && scrollEl.isConnected) {
      centerMatchInsideScroll(scrollEl, activeEl);
    }
  });
}

function mountDomSearchHighlights(opts: {
  readonly el: HTMLElement;
  readonly query: string;
  readonly activeIndex: number;
  readonly shouldCenter: boolean;
  readonly onCentered: () => void;
  readonly onReport: (total: number, active: number) => void;
}): () => void {
  const { el, query, activeIndex, shouldCenter, onCentered, onReport } = opts;
  const { total, activeEl, cleanup } = applyDomSearchHighlights(
    el,
    query,
    activeIndex,
  );
  onReport(total, total > 0 ? Math.min(activeIndex, total - 1) : 0);
  const rafId = shouldCenter ? scheduleCenterHighlight(el, activeEl) : 0;
  if (rafId) onCentered();
  return (): void => {
    if (rafId) window.cancelAnimationFrame(rafId);
    cleanup();
  };
}

export function useDomSearchMatchStepper(opts: {
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly enabled: boolean;
  readonly itemKey: string;
  readonly query: string;
  readonly contentVersion: number;
  readonly matchStep?: { readonly seq: number; readonly delta: -1 | 1 };
  readonly onMatchStateChange?: (state: {
    readonly total: number;
    readonly active: number;
  }) => void;
}): void {
  const {
    scrollRef,
    enabled,
    itemKey,
    query,
    contentVersion,
    matchStep,
    onMatchStateChange,
  } = opts;
  const matchesRef = useRef({ total: 0, active: 0 });
  const lastSeqRef = useRef(matchStep?.seq ?? 0);
  const centeredScopeRef = useRef<string | null>(null);
  const report = useEffectEvent((total: number, active: number): void => {
    matchesRef.current = { total, active };
    onMatchStateChange?.({ total, active });
  });
  const trimmed = query.trim();
  const canHighlight = enabled && trimmed.length > 0 && itemKey.length > 0;

  useEffect(() => {
    const el = canHighlight && contentVersion >= 0 ? scrollRef.current : null;
    if (!el) {
      matchesRef.current = { total: 0, active: 0 };
      centeredScopeRef.current = null;
      if (enabled || !itemKey) report(0, 0);
      return undefined;
    }
    const scopeKey = `${itemKey}\0${trimmed}`;
    const shouldCenter = centeredScopeRef.current !== scopeKey;
    return mountDomSearchHighlights({
      el,
      query: trimmed,
      activeIndex: shouldCenter ? 0 : matchesRef.current.active,
      shouldCenter,
      onCentered: () => {
        centeredScopeRef.current = scopeKey;
      },
      onReport: report,
    });
  }, [scrollRef, canHighlight, enabled, itemKey, trimmed, contentVersion]);

  useEffect(() => {
    if (!enabled || !matchStep || matchStep.seq === lastSeqRef.current) return;
    lastSeqRef.current = matchStep.seq;
    const el = scrollRef.current;
    const { total, active } = matchesRef.current;
    if (!el || total <= 0) return;
    const next = (active + matchStep.delta + total) % total;
    const activeEl = setActiveDomHighlight(el, next);
    if (activeEl) centerMatchInsideScroll(el, activeEl);
    report(total, next);
  }, [scrollRef, enabled, matchStep]);
}

export function usePageVersions(opts: {
  readonly item: WorkbenchPageItem;
  readonly targetBase: string;
  readonly latestRev: number;
  readonly hasPrevious: boolean;
  readonly proxy: boolean;
}): readonly PageVersionEntry[] {
  const { item, targetBase, latestRev, hasPrevious, proxy } = opts;
  const [versions, setVersions] = useState<PageVersionEntry[]>([]);
  useEffect(() => {
    if (proxy) return undefined;
    let active = true;
    void fetchPageVersions({ item, targetBase, latestRev, hasPrevious }).then(
      (entries) => {
        if (active) setVersions(entries);
      },
    );
    return (): void => {
      active = false;
    };
  }, [proxy, item, targetBase, latestRev, hasPrevious]);
  return proxy ? [] : versions;
}

const REPLY_FALLBACK_TIMEOUT_MS = 12_000;

export function isReplyEscapeMessage(data: unknown): boolean {
  return toRecord(data)?.type === "pair-reply-escape";
}

function parseReplyHeight(data: unknown, frameId: string): number | null {
  const rec = toRecord(data);
  if (rec?.type !== "pair-reply-height" || rec.frameId !== frameId) return null;
  const h = readFiniteNumber(rec.height);
  if (h === null || h <= 0) return null;
  return Math.min(2400, Math.max(24, Math.ceil(h)));
}

type ReplyFramePhase = "loading" | "ready" | "fallback";

interface ReplyFrameState {
  readonly frameId: string;
  readonly phase: ReplyFramePhase;
  readonly height: number;
}

const MAX_CACHED_REPLY_FRAMES = 128;
const replyFrameHeights = new Map<string, number>();

function rememberReplyFrameHeight(frameId: string, height: number): void {
  replyFrameHeights.delete(frameId);
  replyFrameHeights.set(frameId, height);
  if (replyFrameHeights.size > MAX_CACHED_REPLY_FRAMES) {
    const oldest = replyFrameHeights.keys().next().value;
    if (typeof oldest === "string") replyFrameHeights.delete(oldest);
  }
}

function initialFrameState(frameId: string): ReplyFrameState {
  return {
    frameId,
    phase: "loading",
    height: replyFrameHeights.get(frameId) ?? 0,
  };
}

export function useReplyFrame(
  iframeRef: RefObject<HTMLIFrameElement | null>,
  frameId: string,
  opts: { readonly theme: "light" | "dark" },
): {
  readonly height: number;
  readonly measured: boolean;
  readonly failed: boolean;
} {
  const { theme } = opts;
  const [state, setState] = useState(() => initialFrameState(frameId));
  const effective =
    state.frameId === frameId ? state : initialFrameState(frameId);
  if (state.frameId !== frameId) setState(effective);

  useLayoutEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const height = parseReplyHeight(event.data, frameId);
      if (height === null) return;
      rememberReplyFrameHeight(frameId, height);
      setState((prev) =>
        prev.frameId === frameId &&
        prev.phase === "ready" &&
        prev.height === height
          ? prev
          : { frameId, phase: "ready", height },
      );
    };
    window.addEventListener("message", onMessage);
    return (): void => window.removeEventListener("message", onMessage);
  }, [frameId]);

  useEffect(() => {
    if (effective.phase !== "loading") return undefined;
    const timer = window.setTimeout(() => {
      setState((prev) =>
        prev.frameId === frameId && prev.phase === "loading"
          ? { frameId, phase: "fallback", height: 0 }
          : prev,
      );
    }, REPLY_FALLBACK_TIMEOUT_MS);
    return (): void => window.clearTimeout(timer);
  }, [effective.phase, frameId]);

  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage(
      { type: "pair-reply-theme", theme },
      "*",
    );
    const onThemeChange = (event: Event): void => {
      const themeCss = readEventDetail(event)?.themeCss;
      if (typeof themeCss === "string" && themeCss.trim()) {
        iframeRef.current?.contentWindow?.postMessage(
          { type: "pair-reply-theme", theme, themeCss },
          "*",
        );
      }
    };
    window.addEventListener(OVERLAY_THEME_CHANGED_EVENT, onThemeChange);
    return (): void =>
      window.removeEventListener(OVERLAY_THEME_CHANGED_EVENT, onThemeChange);
  }, [iframeRef, theme]);

  return {
    height: effective.height,
    measured: effective.phase === "ready",
    failed: effective.phase === "fallback",
  };
}
