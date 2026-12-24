/**
 * External DOM/browser lifecycle hooks for the Split Command Workbench:
 * coalesced HubDataClient polling triggers, Bug 4 preview-isolated `hubSeen`
 * engagement tracking, escape/cycle-unread binding, active-pane auto-read sync,
 * search token anchoring, list selection scroll & incoming row motion, DOM
 * search match stepping, page snapshot loading, and warm 3-frame live preview.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { ArtifactIndexEntry } from "@ryansaxe/pair-protocol/overlay-types";
import {
  detectDocumentTheme,
  subscribeDocumentTheme,
  type PageTheme,
} from "@ryansaxe/pair-protocol/page-theme";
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
  isExplicitPreviewUrl,
  isReadOnlyPreviewEnvironment,
} from "../route.ts";
import type { UnreadJumpScope } from "../state/threadCycle.ts";
import {
  applyDomSearchHighlights,
  centerMatchInsideScroll,
  setActiveDomHighlight,
} from "../workbench/domHighlight.ts";
import {
  computeTotalHubUnseenCount,
  fetchPageVersions,
  getHubDataClient,
  isDocumentVisibleAndFocused,
  markAllHubsSeen,
  recordHubSeen,
  useHubSeenMap,
  useHubsSnapshot,
  useInboxSnapshot,
  type HubUnseenSummary,
  type NotificationsController,
} from "../workbench/hubDataClient.ts";
import {
  buildCanonicalPreviewSrc,
  isNeedsAnswerItem,
  type PageVersionEntry,
  type WorkbenchItem,
  type WorkbenchPageItem,
} from "../workbench/workbenchModel.ts";
import { isPaneReturnSearchKey } from "../workbench/workbenchNav.ts";
import type { WorkbenchStore } from "../workbench/workbenchStore.ts";

// ── Floating Menu Outside-Click / Escape Dismiss ──

export function useMenuDismiss(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>,
  onDismiss: (viaKeyboard: boolean) => void,
): void {
  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (event: PointerEvent): void => {
      const el = containerRef.current;
      if (!el || event.composedPath().includes(el)) return;
      onDismiss(false);
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onDismiss(true);
    };
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    return (): void => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open, containerRef, onDismiss]);
}

// ── Coalesced HubDataClient Lifecycle Sync ──

export function useInboxDataSync(options: {
  readonly hubBase: string;
  readonly artifactId: string;
  readonly refreshSignal: number;
}): NotificationsController {
  const { hubBase, artifactId, refreshSignal } = options;
  const client = getHubDataClient(hubBase);
  const snap = useInboxSnapshot(hubBase, artifactId);

  useEffect(() => {
    if (refreshSignal >= 0) client.refreshInbox(artifactId, false);
  }, [client, artifactId, refreshSignal]);

  const markRead = useCallback(
    (id: string): void => client.markNotificationRead(artifactId, id),
    [client, artifactId],
  );
  const upsertRemoteThread = useCallback(
    (thread: NotificationsController["remoteThreads"][number]): void =>
      client.upsertRemoteThread(artifactId, thread),
    [client, artifactId],
  );
  const refresh = useCallback((): void => {
    client.refreshInbox(artifactId, false);
  }, [client, artifactId]);

  return {
    notifications: snap.notifications,
    remoteThreads: snap.remoteThreads,
    markRead,
    upsertRemoteThread,
    refresh,
  };
}

const HUB_ENGAGEMENT_EVENTS = [
  "pointerdown",
  "keydown",
  "wheel",
  "touchstart",
] as const;

export function useRecordCurrentHubSeen(
  current: ArtifactIndexEntry | undefined,
): void {
  const currentRef = useRef(current);
  const engagedRef = useRef(false);

  useEffect(() => {
    currentRef.current = current;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") {
      return undefined;
    }
    if (isReadOnlyPreviewEnvironment()) return undefined;

    const maybeRecord = (): void => {
      const entry = currentRef.current;
      if (!entry || !engagedRef.current || !isDocumentVisibleAndFocused()) {
        return;
      }
      recordHubSeen(entry);
    };
    const onTrusted = (event: Event): void => {
      if (!event.isTrusted || !isDocumentVisibleAndFocused()) return;
      engagedRef.current = true;
      maybeRecord();
    };
    const onVisibility = (): void => {
      if (document.visibilityState !== "visible") {
        engagedRef.current = false;
        return;
      }
      maybeRecord();
    };

    for (const type of HUB_ENGAGEMENT_EVENTS) {
      window.addEventListener(type, onTrusted, {
        capture: true,
        passive: true,
      });
    }
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", maybeRecord);
    return (): void => {
      for (const type of HUB_ENGAGEMENT_EVENTS) {
        window.removeEventListener(type, onTrusted, true);
      }
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", maybeRecord);
    };
  }, []);

  useEffect(() => {
    if (!current || !engagedRef.current) return;
    if (isReadOnlyPreviewEnvironment() || !isDocumentVisibleAndFocused()) {
      return;
    }
    recordHubSeen(current);
  }, [current]);
}

export function useHubUnseenSummary(opts: {
  readonly hubBase: string;
  readonly currentArtifactId: string;
  readonly refreshSignal: number;
}): HubUnseenSummary {
  const { hubBase, currentArtifactId, refreshSignal } = opts;
  const client = getHubDataClient(hubBase);
  const { hubs } = useHubsSnapshot(hubBase);
  const seenMap = useHubSeenMap();

  useEffect(() => {
    if (refreshSignal >= 0) client.refreshHubs(false);
  }, [client, refreshSignal]);

  useEffect(() => {
    const onFocus = (): void => client.refreshHubs(false);
    window.addEventListener("focus", onFocus);
    return (): void => window.removeEventListener("focus", onFocus);
  }, [client]);

  const currentHub = useMemo(
    () => hubs.find((e) => e.artifactId === currentArtifactId),
    [hubs, currentArtifactId],
  );
  useRecordCurrentHubSeen(currentHub);

  const updateCount = useMemo(
    () => computeTotalHubUnseenCount(hubs, seenMap, currentArtifactId),
    [hubs, seenMap, currentArtifactId],
  );
  const markAllSeen = useCallback((): void => {
    markAllHubsSeen(hubs);
  }, [hubs]);
  const refresh = useCallback((): void => {
    client.refreshHubs(false);
  }, [client]);

  return { hubs, seenMap, updateCount, markAllSeen, refresh };
}

export function useHubSearchSync(opts: {
  readonly hubBase: string;
  readonly query: string;
  readonly namespace: string | null;
  readonly defaultNamespace?: string;
}): void {
  const { hubBase, query, namespace, defaultNamespace } = opts;
  useEffect(() => {
    getHubDataClient(hubBase).querySearch({
      query,
      namespace,
      defaultNamespace,
    });
  }, [hubBase, query, namespace, defaultNamespace]);
}

export function useHubsRefreshSignal(
  hubBase: string,
  refreshSignal: number | undefined,
): void {
  const prevRef = useRef(refreshSignal ?? 0);
  useEffect(() => {
    const client = getHubDataClient(hubBase);
    client.refreshHubs(false);
  }, [hubBase]);
  useEffect(() => {
    const next = refreshSignal ?? 0;
    if (next === prevRef.current) return;
    prevRef.current = next;
    getHubDataClient(hubBase).refreshHubs(true);
  }, [hubBase, refreshSignal]);
}

// ── CommandSheet Lifecycle (Escape, Cycle Unread, Auto-Read, Toast) ──

export function useWorkbenchLifecycle(opts: {
  readonly store: WorkbenchStore;
  readonly dialogRef?: RefObject<HTMLDialogElement | null>;
  readonly escapeHandlerRef?: RefObject<(() => boolean) | null>;
  readonly onEscape: () => boolean;
  readonly onCycleUnread: (scope: UnreadJumpScope) => void;
  readonly paneVisible: boolean;
  readonly allowAutoMarkRead: boolean;
  readonly selected: WorkbenchItem | null;
  readonly markItemRead: (item: WorkbenchItem) => void;
  readonly onActiveThreadChange?: (threadId: string | null) => void;
  readonly hasHubArchiveToast: boolean;
  readonly onRestoreSearchFocus?: () => void;
}): void {
  const { store, escapeHandlerRef, paneVisible, allowAutoMarkRead, selected } =
    opts;
  const latestRef = useRef(opts);
  useLayoutEffect(() => {
    latestRef.current = opts;
  });

  useEffect(
    () => (): void => {
      store.clearSession();
    },
    [store],
  );

  useEffect(() => {
    store.bindCycleUnreadHandler((scope) =>
      latestRef.current.onCycleUnread(scope),
    );
    return (): void => {
      store.bindCycleUnreadHandler(null);
    };
  }, [store]);

  useEffect(() => {
    if (!escapeHandlerRef) return undefined;
    const handler = (): boolean => latestRef.current.onEscape();
    escapeHandlerRef.current = handler;
    return (): void => {
      if (escapeHandlerRef.current === handler) escapeHandlerRef.current = null;
    };
  }, [escapeHandlerRef]);

  const blocked =
    !paneVisible ||
    !allowAutoMarkRead ||
    !selected ||
    isNeedsAnswerItem(selected);
  const shouldAutoRead = !blocked && selected.unread;
  const activeThreadId =
    !blocked && selected.kind === "thread" ? selected.threadId : null;
  const selectedItemKey = selected?.key ?? null;

  useEffect(() => {
    if (!shouldAutoRead || !selectedItemKey || isExplicitPreviewUrl()) {
      return undefined;
    }
    const markIfVisible = (): void => {
      if (document.visibilityState !== "visible") return;
      const cur = latestRef.current.selected;
      if (cur && cur.key === selectedItemKey) {
        latestRef.current.markItemRead(cur);
      }
    };
    markIfVisible();
    document.addEventListener("visibilitychange", markIfVisible);
    return (): void => {
      document.removeEventListener("visibilitychange", markIfVisible);
    };
  }, [shouldAutoRead, selectedItemKey]);

  useEffect(() => {
    latestRef.current.onActiveThreadChange?.(activeThreadId);
  }, [activeThreadId]);

  useEffect(
    () => (): void => {
      latestRef.current.onActiveThreadChange?.(null);
    },
    [],
  );

  useEffect(() => {
    if (!opts.hasHubArchiveToast) return undefined;
    const timer = window.setTimeout(() => {
      const dialog = latestRef.current.dialogRef?.current;
      const root = dialog?.getRootNode();
      const activeEl =
        root instanceof ShadowRoot || root instanceof Document
          ? root.activeElement
          : null;
      const focusedToast =
        activeEl instanceof Element && activeEl.closest(".cw-toast") !== null;
      store.patch({ hubArchiveToast: null });
      if (focusedToast) latestRef.current.onRestoreSearchFocus?.();
    }, 4500);
    return (): void => window.clearTimeout(timer);
  }, [opts.hasHubArchiveToast, store]);
}

// ── Header Token Anchor & List Motion / Scroll Sync ──

export function useSearchTokenAnchorSync(opts: {
  readonly wrapRef: RefObject<HTMLDivElement | null>;
  readonly tokRef: RefObject<HTMLSpanElement | null>;
  readonly tokenStart: number;
  readonly scrollLeft: number;
}): void {
  const { wrapRef, tokRef, tokenStart, scrollLeft } = opts;
  useLayoutEffect(() => {
    const wrapEl = wrapRef.current;
    if (!wrapEl) return;
    const tokEl = tokenStart >= 0 ? tokRef.current : null;
    if (!tokEl) {
      wrapEl.style.setProperty("--tok-x", "0px");
      return;
    }
    const maxOffset = Math.max(0, wrapEl.clientWidth - 180);
    const next = Math.max(
      0,
      Math.min(maxOffset, tokEl.offsetLeft - scrollLeft),
    );
    wrapEl.style.setProperty("--tok-x", `${next}px`);
  }, [wrapRef, tokRef, tokenStart, scrollLeft]);
}

export function useIncomingRowMotion(
  rowRef: RefObject<HTMLButtonElement | null>,
  incoming: boolean,
): void {
  useLayoutEffect(() => {
    if (!incoming) return undefined;
    const el = rowRef.current;
    if (!el || typeof el.animate !== "function") return undefined;
    if (
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      return undefined;
    }
    const fullH = el.getBoundingClientRect().height;
    if (fullH <= 0) return undefined;
    const prevOverflow = el.style.overflow;
    el.style.overflow = "hidden";
    const anim = el.animate(
      [
        {
          height: "0px",
          minHeight: "0px",
          paddingTop: "0px",
          paddingBottom: "0px",
          opacity: 0,
          transform: "translateY(-4px)",
        },
        {
          height: `${fullH}px`,
          minHeight: "54px",
          paddingTop: "9px",
          paddingBottom: "9px",
          opacity: 1,
          transform: "translateY(0)",
        },
      ],
      { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
    const restore = (): void => {
      el.style.overflow = prevOverflow;
    };
    anim.addEventListener("finish", restore, { once: true });
    anim.addEventListener("cancel", restore, { once: true });
    return (): void => {
      anim.cancel();
      restore();
    };
  }, [rowRef, incoming]);
}

export function useListSelectionSync(opts: {
  readonly listRef: RefObject<HTMLDivElement | null>;
  readonly scrollKey: string | null;
  readonly pillRef?: RefObject<HTMLButtonElement | null>;
  readonly incomingCount?: number;
  readonly incomingPulseSeq?: number;
}): void {
  const {
    listRef,
    scrollKey,
    pillRef,
    incomingCount = 0,
    incomingPulseSeq = 0,
  } = opts;
  const prevPulseRef = useRef(incomingPulseSeq);

  useEffect(() => {
    if (incomingPulseSeq === prevPulseRef.current) return;
    prevPulseRef.current = incomingPulseSeq;
    const btn = pillRef?.current;
    if (incomingCount <= 0 || !btn || typeof btn.animate !== "function") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    btn.animate(
      [
        { transform: "translateY(0) scale(1)" },
        { transform: "translateY(0) scale(1.06)" },
        { transform: "translateY(0) scale(1)" },
      ],
      { duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
  }, [pillRef, incomingPulseSeq, incomingCount]);

  useEffect(() => {
    const box = listRef.current;
    if (!box || !scrollKey) return;
    const active = box.querySelector('[aria-selected="true"]');
    if (!(active instanceof HTMLElement)) return;
    active.scrollIntoView({ block: "nearest" });
    const root = box.getRootNode();
    const focused =
      root instanceof ShadowRoot || root instanceof Document
        ? root.activeElement
        : null;
    if (
      focused instanceof HTMLElement &&
      focused !== active &&
      box.contains(focused)
    ) {
      active.focus({ preventScroll: true });
    }
  }, [listRef, scrollKey]);
}

// ── Detail Pane Lifecycle (Theme, DOM Match Stepper, Return Key, Versions) ──

export function useDocumentThemeState(): PageTheme {
  const [theme, setTheme] = useState<PageTheme>(detectDocumentTheme);
  useEffect(() => subscribeDocumentTheme(setTheme), []);
  return theme;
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

function canApplyDomHighlights(opts: {
  readonly enabled: boolean;
  readonly el: HTMLDivElement | null;
  readonly trimmed: string;
  readonly itemKey: string;
  readonly contentVersion: number;
}): opts is {
  readonly enabled: true;
  readonly el: HTMLDivElement;
  readonly trimmed: string;
  readonly itemKey: string;
  readonly contentVersion: number;
} {
  return (
    opts.enabled &&
    opts.el !== null &&
    opts.trimmed.length > 0 &&
    opts.itemKey.length > 0 &&
    opts.contentVersion >= 0
  );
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
  const totalRef = useRef(0);
  const activeIdxRef = useRef(0);
  const lastSeqRef = useRef(matchStep?.seq ?? 0);
  const onChangeRef = useRef(onMatchStateChange);

  useEffect(() => {
    onChangeRef.current = onMatchStateChange;
  });

  useEffect(() => {
    const target = {
      enabled,
      el: scrollRef.current,
      trimmed: query.trim(),
      itemKey,
      contentVersion,
    };
    if (!canApplyDomHighlights(target)) {
      totalRef.current = 0;
      activeIdxRef.current = 0;
      if (enabled || !itemKey) onChangeRef.current?.({ total: 0, active: 0 });
      return undefined;
    }
    const { el, trimmed } = target;
    const handle = applyDomSearchHighlights(el, trimmed, 0);
    totalRef.current = handle.total;
    activeIdxRef.current = 0;
    onChangeRef.current?.({ total: handle.total, active: 0 });
    const rafId = handle.activeEl
      ? window.requestAnimationFrame(() => {
          if (handle.activeEl && el.isConnected) {
            centerMatchInsideScroll(el, handle.activeEl);
          }
        })
      : 0;
    return (): void => {
      if (rafId) window.cancelAnimationFrame(rafId);
      handle.cleanup();
    };
  }, [scrollRef, enabled, itemKey, query, contentVersion]);

  useEffect(() => {
    if (!enabled || !matchStep || matchStep.seq === lastSeqRef.current) return;
    lastSeqRef.current = matchStep.seq;
    const el = scrollRef.current;
    const total = totalRef.current;
    if (!el || total <= 0) return;
    const nextIdx = (activeIdxRef.current + matchStep.delta + total) % total;
    activeIdxRef.current = nextIdx;
    const activeEl = setActiveDomHighlight(el, nextIdx);
    if (activeEl) centerMatchInsideScroll(el, activeEl);
    onChangeRef.current?.({ total, active: nextIdx });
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

// ── Warm 3-Frame Live Page Preview Lifecycle ──

const MAX_WARM_FRAMES = 3;
const UNCACHED_DEBOUNCE_MS = 65;
const LOAD_REVEAL_FALLBACK_MS = 350;

export interface WarmFrameEntry {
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

const msgTypeIs = (data: unknown, expected: string): boolean =>
  typeof data === "object" &&
  data !== null &&
  Reflect.get(data, "type") === expected;

function isReadyForRequest(
  event: MessageEvent,
  activeReq: { readonly key: string; readonly id: number },
  refs: ReadonlyMap<string, HTMLIFrameElement>,
): boolean {
  const reqId = Reflect.get(event.data, "requestId");
  if (typeof reqId === "number" && reqId === activeReq.id) return true;
  const activeWin = refs.get(activeReq.key)?.contentWindow ?? null;
  return activeWin !== null && activeWin === event.source;
}

function handlePreviewKeyMsg(
  data: unknown,
  activeFrame: HTMLIFrameElement | undefined,
  onMoveList?: (delta: -1 | 1) => void,
): void {
  if (typeof data !== "object" || data === null) return;
  const action = Reflect.get(data, "action");
  const delta = Reflect.get(data, "delta");
  if (delta !== 1 && delta !== -1) return;
  if (action === "move-list") onMoveList?.(delta);
  else if (action === "step-match") {
    postToFrame(activeFrame, { type: PREVIEW_STEP_MSG, delta });
  }
}

function reportPreviewMatchState(
  data: unknown,
  onMatchStateChange?: (state: {
    readonly total: number;
    readonly active: number;
  }) => void,
): void {
  if (typeof data !== "object" || data === null) return;
  const total = Reflect.get(data, "matchCount");
  if (typeof total !== "number") return;
  const active = Reflect.get(data, "activeIndex");
  onMatchStateChange?.({
    total,
    active: typeof active === "number" && active >= 0 ? active : 0,
  });
}

export function useLivePagePreview(opts: {
  readonly href: string;
  readonly title: string;
  readonly theme: PageTheme;
  readonly searchText: string;
  readonly snippet: string;
  readonly matchStep?: { readonly seq: number; readonly delta: -1 | 1 };
  readonly onMatchStateChange?: (state: {
    readonly total: number;
    readonly active: number;
  }) => void;
  readonly onMoveList?: (delta: -1 | 1) => void;
  readonly onReturnToSearch?: () => void;
}) {
  const { href, title, theme, searchText, snippet, matchStep } = opts;
  const targetSrc = buildCanonicalPreviewSrc(href, theme);
  const targetKey = targetSrc;
  const [frames, setFrames] = useState<WarmFrameEntry[]>(() => [
    { key: targetKey, src: targetSrc, title },
  ]);
  const [loadedKeys, setLoadedKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [shownKey, setShownKey] = useState("");
  const iframeRefs = useRef<Map<string, HTMLIFrameElement>>(new Map());
  const loadedKeysRef = useRef<Set<string>>(new Set());
  const reqSeqRef = useRef(0);
  const activeReqRef = useRef({ key: targetKey, id: 0 });
  const fallbackRef = useRef<number | null>(null);
  const latestRef = useRef(opts);
  const lastStepSeqRef = useRef(matchStep?.seq ?? 0);

  useEffect(() => {
    latestRef.current = opts;
  });

  useEffect(() => {
    if (fallbackRef.current !== null) {
      window.clearTimeout(fallbackRef.current);
      fallbackRef.current = null;
    }
    const delay = loadedKeysRef.current.has(targetKey)
      ? 0
      : UNCACHED_DEBOUNCE_MS;
    const timer = window.setTimeout(() => {
      const reqId = (reqSeqRef.current += 1);
      activeReqRef.current = { key: targetKey, id: reqId };
      setFrames((prev) =>
        touchWarmCache(prev, { key: targetKey, src: targetSrc, title }),
      );
      if (loadedKeysRef.current.has(targetKey)) {
        setShownKey(targetKey);
        postToFrame(iframeRefs.current.get(targetKey), {
          type: PREVIEW_HIGHLIGHT_MSG,
          requestId: reqId,
          query: latestRef.current.searchText,
          snippet: latestRef.current.snippet,
        });
      }
    }, delay);
    return (): void => window.clearTimeout(timer);
  }, [targetKey, targetSrc, title]);

  useEffect(() => {
    if (!loadedKeys.has(targetKey)) return;
    const reqId = (reqSeqRef.current += 1);
    activeReqRef.current = { key: targetKey, id: reqId };
    postToFrame(iframeRefs.current.get(targetKey), {
      type: PREVIEW_HIGHLIGHT_MSG,
      requestId: reqId,
      query: searchText,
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

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      if (!isKnownPreviewFrame(event.source, iframeRefs.current)) return;
      if (msgTypeIs(event.data, PREVIEW_ESCAPE_MSG)) {
        latestRef.current.onReturnToSearch?.();
        return;
      }
      if (msgTypeIs(event.data, PREVIEW_KEY_MSG)) {
        handlePreviewKeyMsg(
          event.data,
          iframeRefs.current.get(activeReqRef.current.key),
          latestRef.current.onMoveList,
        );
        return;
      }
      if (
        !msgTypeIs(event.data, PREVIEW_READY_MSG) ||
        !isReadyForRequest(event, activeReqRef.current, iframeRefs.current)
      ) {
        return;
      }
      reportPreviewMatchState(event.data, latestRef.current.onMatchStateChange);
      if (fallbackRef.current !== null) {
        window.clearTimeout(fallbackRef.current);
        fallbackRef.current = null;
      }
      const readyKey = activeReqRef.current.key;
      loadedKeysRef.current.add(readyKey);
      setLoadedKeys((prev) =>
        prev.has(readyKey) ? prev : new Set([...prev, readyKey]),
      );
      setShownKey(readyKey);
    };
    window.addEventListener("message", onMessage);
    return (): void => {
      window.removeEventListener("message", onMessage);
      if (fallbackRef.current !== null) {
        window.clearTimeout(fallbackRef.current);
        fallbackRef.current = null;
      }
    };
  }, []);

  const handleFrameLoad = (entryKey: string): void => {
    loadedKeysRef.current.add(entryKey);
    setLoadedKeys((prev) =>
      prev.has(entryKey) ? prev : new Set([...prev, entryKey]),
    );
    if (entryKey !== activeReqRef.current.key) return;
    const reqId = (reqSeqRef.current += 1);
    activeReqRef.current = { key: entryKey, id: reqId };
    postToFrame(iframeRefs.current.get(entryKey), {
      type: PREVIEW_HIGHLIGHT_MSG,
      requestId: reqId,
      query: latestRef.current.searchText,
      snippet: latestRef.current.snippet,
    });
    if (fallbackRef.current !== null) window.clearTimeout(fallbackRef.current);
    fallbackRef.current = window.setTimeout(() => {
      fallbackRef.current = null;
      if (activeReqRef.current.key === entryKey) setShownKey(entryKey);
    }, LOAD_REVEAL_FALLBACK_MS);
  };

  const bindFrameRef = (key: string, el: HTMLIFrameElement | null): void => {
    if (el) iframeRefs.current.set(key, el);
    else iframeRefs.current.delete(key);
  };

  return {
    frames,
    loadedKeys,
    shownKey,
    loading: shownKey !== targetKey || !loadedKeys.has(targetKey),
    bindFrameRef,
    handleFrameLoad,
  };
}
