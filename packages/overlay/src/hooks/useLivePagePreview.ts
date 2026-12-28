import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { ArtifactIndexEntry } from "@ryansaxe/pair-protocol/overlay-types";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
import { onUserEngaged, onVisibilityChange } from "../hub/hubConnection.ts";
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
  isExplicitPreviewUrl,
  isReadOnlyPreviewEnvironment,
} from "../route.ts";
import {
  computeTotalHubUnseenCount,
  isDocumentVisibleAndFocused,
  markAllHubsSeen,
  recordHubSeen,
  syncHubSeenToServer,
  useHubSeenMap,
  type HubUnseenSummary,
} from "../state/seenStore.ts";
import type { UnreadJumpScope } from "../state/threadCycle.ts";
import {
  fetchPageVersions,
  getHubDataClient,
  useHubsSnapshot,
  useInboxSnapshot,
  type NotificationsController,
} from "../workbench/hubDataClient.ts";
import {
  clearAnimatingKey,
  createInboxOrderState,
  flushDeferredInboxUnread,
  isPaneReturnSearchKey,
  projectInboxOrderSections,
  reconcileInboxOrderState,
  type InboxOrderState,
} from "../workbench/workbenchKeys.ts";
import {
  buildCanonicalPreviewSrc,
  isNeedsAnswerItem,
  isReviewAttentionItem,
  type PageVersionEntry,
  type WorkbenchItem,
  type WorkbenchListSection,
  type WorkbenchPageItem,
} from "../workbench/workbenchModel.ts";
import type { WorkbenchStore } from "../workbench/workbenchStore.ts";
import { prefersReducedMotion } from "./surfaceMotion.ts";
import {
  createSingleTimer,
  useHandlerRef,
  useSingleTimer,
  useWindowEvents,
} from "./useDomPrimitives.ts";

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
  const activeReqRef = useRef({ key: targetKey, id: 0 });
  const revealFallback = useSingleTimer();
  const lastStepSeqRef = useRef(matchStep?.seq ?? 0);

  const markLoaded = (key: string): void => {
    loadedKeysRef.current.add(key);
    setLoadedKeys((prev) => (prev.has(key) ? prev : new Set([...prev, key])));
  };
  const postHighlight = useCallback(
    (key: string, query: string, snip: string): void => {
      const request = { key, id: activeReqRef.current.id + 1 };
      activeReqRef.current = request;
      postToFrame(iframeRefs.current.get(key), {
        type: PREVIEW_HIGHLIGHT_MSG,
        requestId: request.id,
        query,
        snippet: snip,
      });
    },
    [],
  );
  const sendLatestHighlight = useEffectEvent((key: string): void =>
    postHighlight(key, searchText, snippet),
  );

  useEffect(() => {
    revealFallback.clear();
    const timer = window.setTimeout(
      () => {
        activeReqRef.current = {
          key: targetKey,
          id: activeReqRef.current.id + 1,
        };
        setFrames((prev) =>
          touchWarmCache(prev, { key: targetKey, src: targetKey, title }),
        );
        if (!loadedKeysRef.current.has(targetKey)) return;
        setShownKey(targetKey);
        sendLatestHighlight(targetKey);
      },
      loadedKeysRef.current.has(targetKey) ? 0 : UNCACHED_DEBOUNCE_MS,
    );
    return (): void => window.clearTimeout(timer);
  }, [targetKey, title, revealFallback]);

  useEffect(() => {
    if (loadedKeys.has(targetKey)) {
      postHighlight(targetKey, searchText, snippet);
    }
  }, [postHighlight, searchText, snippet, targetKey, loadedKeys]);

  useEffect(() => {
    if (!matchStep || matchStep.seq === lastStepSeqRef.current) return;
    lastStepSeqRef.current = matchStep.seq;
    if (loadedKeysRef.current.has(targetKey)) {
      postToFrame(iframeRefs.current.get(targetKey), {
        type: PREVIEW_STEP_MSG,
        delta: matchStep.delta,
      });
    }
  }, [matchStep, targetKey]);

  const handleFrameKey = (msg: Record<string, unknown>): void => {
    if (msg.delta !== 1 && msg.delta !== -1) return;
    if (msg.action === "move-list") opts.onMoveList?.(msg.delta);
    if (msg.action === "step-match") {
      postToFrame(iframeRefs.current.get(activeReqRef.current.key), {
        type: PREVIEW_STEP_MSG,
        delta: msg.delta,
      });
    }
  };
  const handleFrameReady = (
    msg: Record<string, unknown>,
    source: unknown,
  ): void => {
    const { key, id } = activeReqRef.current;
    if (
      msg.requestId !== id &&
      source !== iframeRefs.current.get(key)?.contentWindow
    ) {
      return;
    }
    const total = readFiniteNumber(msg.matchCount);
    if (total !== null) {
      opts.onMatchStateChange?.({
        total,
        active: Math.max(0, readFiniteOr(msg.activeIndex, 0)),
      });
    }
    revealFallback.clear();
    markLoaded(key);
    setShownKey(key);
  };
  useWindowEvents(["message"], (event) => {
    if (
      !(event instanceof MessageEvent) ||
      !isKnownPreviewFrame(event.source, iframeRefs.current)
    ) {
      return;
    }
    const msg = toRecord(event.data);
    if (msg?.type === PREVIEW_ESCAPE_MSG) opts.onReturnToSearch?.();
    else if (msg?.type === PREVIEW_KEY_MSG) handleFrameKey(msg);
    else if (msg?.type === PREVIEW_READY_MSG) {
      handleFrameReady(msg, event.source);
    }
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
      postHighlight(key, searchText, snippet);
      revealFallback.start(() => {
        if (activeReqRef.current.key === key) setShownKey(key);
      }, LOAD_REVEAL_FALLBACK_MS);
    },
  };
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

// ── Inbox sticky ordering, hub data sync & Workbench lifecycle ──

const TOP_SCROLL_THRESHOLD_PX = 8;
const INCOMING_ANIM_CLEAR_MS = 1150;
const PASSIVE_READ_DWELL_MS = 800;

export function useInboxIncomingSections(opts: {
  readonly rawSections: readonly WorkbenchListSection[];
  readonly epochKey: string;
  readonly trackIncomingUnread: boolean;
}) {
  const listScrollRef = useRef<HTMLElement | null>(null);
  const [orderState, setOrderState] = useState<InboxOrderState>(() =>
    createInboxOrderState(opts.epochKey, opts.rawSections),
  );
  const clearTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map(),
  );

  const settled = reconcileInboxOrderState(orderState, opts.rawSections, {
    epochKey: opts.epochKey,
    trackIncomingUnread: opts.trackIncomingUnread,
  });
  if (settled !== orderState) setOrderState(settled);

  useEffect(
    () => () => {
      for (const timer of clearTimersRef.current.values()) clearTimeout(timer);
      clearTimersRef.current.clear();
    },
    [],
  );

  useEffect(() => {
    if (settled.lastSurfacedSeq === 0) return;
    for (const key of settled.lastSurfacedKeys) {
      const existing = clearTimersRef.current.get(key);
      if (existing !== undefined) clearTimeout(existing);
      clearTimersRef.current.set(
        key,
        setTimeout(() => {
          clearTimersRef.current.delete(key);
          setOrderState((prev) => clearAnimatingKey(prev, key));
        }, INCOMING_ANIM_CLEAR_MS),
      );
    }
  }, [settled.lastSurfacedSeq, settled.lastSurfacedKeys]);

  const onListMount = useCallback((el: HTMLElement | null) => {
    listScrollRef.current = el;
  }, []);

  const onListScrollTop = useCallback(
    (scrollTop: number) => {
      const nowDown = scrollTop > TOP_SCROLL_THRESHOLD_PX;
      setOrderState((prev) => {
        if (prev.scrolledDown === nowDown) return prev;
        const next: InboxOrderState = { ...prev, scrolledDown: nowDown };
        return !nowDown && prev.deferredUnreadKeys.size > 0
          ? flushDeferredInboxUnread(next, opts.rawSections, {
              fromRevealPill: false,
            })
          : next;
      });
    },
    [opts.rawSections],
  );

  const onRevealIncoming = useCallback(() => {
    setOrderState((prev) =>
      flushDeferredInboxUnread(prev, opts.rawSections, {
        fromRevealPill: true,
      }),
    );
    const scrollEl = listScrollRef.current;
    if (!scrollEl) return;
    requestAnimationFrame(() =>
      scrollEl.scrollTo({
        top: 0,
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      }),
    );
  }, [opts.rawSections]);

  const sections = useMemo(
    () => projectInboxOrderSections(opts.rawSections, settled),
    [opts.rawSections, settled],
  );
  return {
    sections,
    deferredUnreadCount: opts.trackIncomingUnread
      ? settled.deferredUnreadKeys.size
      : 0,
    pillPulseSeq: settled.pillPulseSeq,
    revealSeq: settled.lastRevealSeq,
    incomingAnimKeys: settled.animatingKeys,
    onListMount,
    onListScrollTop,
    onRevealIncoming,
  };
}

export function useInboxDataSync(options: {
  readonly hubBase: string;
  readonly artifactId: string;
  readonly refreshSignal: number;
}): NotificationsController {
  const { hubBase, artifactId, refreshSignal } = options;
  const client = getHubDataClient(hubBase);
  const { notifications, remoteThreads } = useInboxSnapshot(
    hubBase,
    artifactId,
  );
  useEffect(() => {
    if (refreshSignal >= 0) client.refreshInbox(artifactId, false);
  }, [client, artifactId, refreshSignal]);
  return useMemo(
    () => ({
      notifications,
      remoteThreads,
      markRead: (id) => client.markNotificationRead(artifactId, id),
      upsertRemoteThread: (thread) =>
        client.upsertRemoteThread(artifactId, thread),
      refresh: () => client.refreshInbox(artifactId, false),
    }),
    [client, artifactId, notifications, remoteThreads],
  );
}

export function useRecordCurrentHubSeen(
  current: ArtifactIndexEntry | undefined,
  hubBase = "",
): void {
  const engagedRef = useRef(false);
  const maybeRecord = useEffectEvent((): void => {
    if (current && engagedRef.current && isDocumentVisibleAndFocused()) {
      recordHubSeen(current);
      syncHubSeenToServer(hubBase, current);
    }
  });
  useEffect(() => {
    if (isReadOnlyPreviewEnvironment()) return undefined;
    const unsubEngaged = onUserEngaged(() => {
      if (!isDocumentVisibleAndFocused()) return;
      engagedRef.current = true;
      maybeRecord();
    });
    const unsubVisibility = onVisibilityChange(({ visible }) => {
      if (!visible) engagedRef.current = false;
      maybeRecord();
    });
    window.addEventListener("focus", maybeRecord);
    return (): void => {
      unsubEngaged();
      unsubVisibility();
      window.removeEventListener("focus", maybeRecord);
    };
  }, []);
  useEffect(() => {
    if (current && !isReadOnlyPreviewEnvironment()) maybeRecord();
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
  useWindowEvents(["focus"], () => client.refreshHubs(false));

  useRecordCurrentHubSeen(
    useMemo(
      () => hubs.find((e) => e.artifactId === currentArtifactId),
      [hubs, currentArtifactId],
    ),
    hubBase,
  );
  const updateCount = useMemo(
    () => computeTotalHubUnseenCount(hubs, seenMap, currentArtifactId),
    [hubs, seenMap, currentArtifactId],
  );
  return {
    hubs,
    seenMap,
    updateCount,
    markAllSeen: () => markAllHubsSeen(hubs, hubBase),
    refresh: () => client.refreshHubs(false),
  };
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
  useEffect(() => {
    if (refreshSignal === undefined || refreshSignal >= 0) {
      getHubDataClient(hubBase).refreshHubs(false);
    }
  }, [hubBase, refreshSignal]);
}

const isAutoReadBlocked = (
  paneVisible: boolean,
  allowAutoMarkRead: boolean,
  selected: WorkbenchItem | null,
): boolean =>
  !paneVisible ||
  !allowAutoMarkRead ||
  !selected ||
  isNeedsAnswerItem(selected) ||
  isReviewAttentionItem(selected);

export function useWorkbenchLifecycle(opts: {
  readonly store: WorkbenchStore;
  readonly openKey: string;
  readonly focusSearchOnSessionChange: boolean;
  readonly dialogRef?: RefObject<HTMLDialogElement | null>;
  readonly escapeHandlerRef?: RefObject<(() => boolean) | null>;
  readonly onEscape: () => boolean;
  readonly onCycleUnread: (scope: UnreadJumpScope) => void;
  readonly paneVisible: boolean;
  readonly allowAutoMarkRead: boolean;
  readonly selected: WorkbenchItem | null;
  readonly markItemRead: (item: WorkbenchItem) => void;
  readonly onActiveThreadChange?: (threadId: string | null) => void;
  readonly onRestoreSearchFocus?: () => void;
}): void {
  const { store, openKey, paneVisible, allowAutoMarkRead, selected } = opts;
  const unboundEscapeRef = useRef<(() => boolean) | null>(null);
  useHandlerRef(opts.escapeHandlerRef ?? unboundEscapeRef, opts.onEscape);
  const cycleUnread = useEffectEvent(opts.onCycleUnread);
  const reportActiveThread = useEffectEvent((id: string | null) =>
    opts.onActiveThreadChange?.(id),
  );
  const restoreSearchFocus = useEffectEvent(() =>
    opts.onRestoreSearchFocus?.(),
  );
  const prevOpenKeyRef = useRef(openKey);
  useEffect(() => {
    if (prevOpenKeyRef.current === openKey) return;
    prevOpenKeyRef.current = openKey;
    if (opts.focusSearchOnSessionChange) restoreSearchFocus();
  }, [openKey, opts.focusSearchOnSessionChange]);
  useEffect(() => (): void => store.clearSession(), [store]);
  useEffect(() => {
    store.bindCycleUnreadHandler((scope) => cycleUnread(scope));
    return (): void => store.bindCycleUnreadHandler(null);
  }, [store]);

  const blocked = isAutoReadBlocked(paneVisible, allowAutoMarkRead, selected);
  const shouldAutoRead = !blocked && selected?.unread === true;
  const activeThreadId =
    !blocked && selected?.kind === "thread" ? selected.threadId : null;
  const selectedItemKey = selected?.key ?? null;

  useEffect(() => {
    if (paneVisible && selected && store.getState().selectedKey === null) {
      store.dispatch({ type: "latch_selection", key: selected.key });
    }
  }, [paneVisible, selected, store]);

  const markSelectedRead = useEffectEvent((key: string): void => {
    if (document.visibilityState === "visible" && selected?.key === key) {
      opts.markItemRead(selected);
    }
  });
  useEffect(() => {
    if (!shouldAutoRead || !selectedItemKey || isExplicitPreviewUrl()) {
      return undefined;
    }
    const timer = createSingleTimer();
    const schedule = (): void => {
      timer.clear();
      if (document.visibilityState === "visible") {
        timer.start(
          () => markSelectedRead(selectedItemKey),
          PASSIVE_READ_DWELL_MS,
        );
      }
    };
    schedule();
    const unsub = onVisibilityChange(schedule);
    return (): void => {
      timer.clear();
      unsub();
    };
  }, [shouldAutoRead, selectedItemKey]);

  useEffect(() => reportActiveThread(activeThreadId), [activeThreadId]);
  useEffect(() => (): void => reportActiveThread(null), []);
}
