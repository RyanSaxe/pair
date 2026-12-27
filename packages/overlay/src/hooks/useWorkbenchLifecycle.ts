import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useLayoutEffect,
  type RefObject,
} from "react";
import type { ArtifactIndexEntry } from "@ryansaxe/pair-protocol/overlay-types";
import {
  isReadOnlyPreviewEnvironment,
  isExplicitPreviewUrl,
} from "../route.ts";
import {
  computeTotalHubUnseenCount,
  getHubDataClient,
  isDocumentVisibleAndFocused,
  markAllHubsSeen,
  recordHubSeen,
  syncHubSeenToServer,
  useHubSeenMap,
  useHubsSnapshot,
  useInboxSnapshot,
  type HubUnseenSummary,
  type NotificationsController,
} from "../workbench/hubDataClient.ts";
import type { UnreadJumpScope } from "../state/threadCycle.ts";
import type { HubArchiveToast } from "../workbench/hubModel.ts";
import {
  isNeedsAnswerItem,
  isReviewAttentionItem,
  type WorkbenchItem,
} from "../workbench/workbenchModel.ts";
import type {
  ResolveToast,
  WorkbenchStore,
} from "../workbench/workbenchStore.ts";
import {
  afterFirstPaint,
  MOTION_EASE,
  prefersReducedMotion,
} from "./surfaceMotion.ts";
import { useHandlerRef } from "./useSurfaceLifecycle.ts";

export * from "./useLivePagePreview.ts";
export { useMenuDismiss } from "./useDomPrimitives.ts";
export { useLivePagePreview } from "./useLivePagePreview.ts";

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

const HUB_ENGAGEMENT_EVENTS = [
  "pointerdown",
  "keydown",
  "wheel",
  "touchstart",
] as const;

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
    const listeners = new AbortController();
    const { signal } = listeners;
    const onTrusted = (event: Event): void => {
      if (!event.isTrusted || !isDocumentVisibleAndFocused()) return;
      engagedRef.current = true;
      maybeRecord();
    };
    for (const type of HUB_ENGAGEMENT_EVENTS) {
      window.addEventListener(type, onTrusted, {
        capture: true,
        passive: true,
        signal,
      });
    }
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.visibilityState !== "visible") engagedRef.current = false;
        maybeRecord();
      },
      { signal },
    );
    window.addEventListener("focus", () => maybeRecord(), { signal });
    return (): void => listeners.abort();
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

  useEffect(() => {
    const onFocus = (): void => client.refreshHubs(false);
    window.addEventListener("focus", onFocus);
    return (): void => window.removeEventListener("focus", onFocus);
  }, [client]);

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

const PASSIVE_READ_DWELL_MS = 800;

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
    getHubDataClient(hubBase).refreshHubs(false);
  }, [hubBase, refreshSignal]);
}

function isAutoReadBlocked(
  paneVisible: boolean,
  allowAutoMarkRead: boolean,
  selected: WorkbenchItem | null,
): boolean {
  return (
    !paneVisible ||
    !allowAutoMarkRead ||
    !selected ||
    isNeedsAnswerItem(selected) ||
    isReviewAttentionItem(selected)
  );
}

function useAutoDismissToast(opts: {
  readonly active: unknown;
  readonly dialogRef?: RefObject<HTMLDialogElement | null>;
  readonly onDismiss: () => void;
  readonly onRestoreSearchFocus?: () => void;
}): void {
  const dismiss = useEffectEvent((): void => {
    const root = opts.dialogRef?.current?.getRootNode();
    const focused =
      root instanceof ShadowRoot || root instanceof Document
        ? root.activeElement
        : null;
    opts.onDismiss();
    if (focused?.closest(".cw-toast")) opts.onRestoreSearchFocus?.();
  });
  useEffect(() => {
    if (!opts.active) return undefined;
    const timer = window.setTimeout(() => dismiss(), 4500);
    return (): void => window.clearTimeout(timer);
  }, [opts.active]);
}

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
  readonly hubArchiveToast: HubArchiveToast | null;
  readonly resolveToast: ResolveToast | null;
  readonly onRestoreSearchFocus?: () => void;
}): void {
  const { store, openKey, paneVisible, allowAutoMarkRead, selected } = opts;
  const unboundEscapeRef = useRef<(() => boolean) | null>(null);
  useHandlerRef(opts.escapeHandlerRef ?? unboundEscapeRef, opts.onEscape);
  const cycleUnread = useEffectEvent(opts.onCycleUnread);
  const reportActiveThread = useEffectEvent((threadId: string | null): void =>
    opts.onActiveThreadChange?.(threadId),
  );
  const restoreSearchFocus = useEffectEvent((): void =>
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
    let timer: number | null = null;
    const clearTimer = (): void => {
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
    };
    const scheduleIfVisible = (): void => {
      clearTimer();
      if (document.visibilityState !== "visible") return;
      timer = window.setTimeout(() => {
        timer = null;
        markSelectedRead(selectedItemKey);
      }, PASSIVE_READ_DWELL_MS);
    };
    scheduleIfVisible();
    document.addEventListener("visibilitychange", scheduleIfVisible);
    return (): void => {
      clearTimer();
      document.removeEventListener("visibilitychange", scheduleIfVisible);
    };
  }, [shouldAutoRead, selectedItemKey]);

  useEffect(() => reportActiveThread(activeThreadId), [activeThreadId]);
  useEffect(() => (): void => reportActiveThread(null), []);

  useAutoDismissToast({
    active: opts.hubArchiveToast,
    dialogRef: opts.dialogRef,
    onDismiss: () => store.patch({ hubArchiveToast: null }),
    onRestoreSearchFocus: opts.onRestoreSearchFocus,
  });
  useAutoDismissToast({
    active: opts.resolveToast,
    dialogRef: opts.dialogRef,
    onDismiss: () => store.patch({ resolveToast: null }),
    onRestoreSearchFocus: opts.onRestoreSearchFocus,
  });
}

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

/** Stages detail content offscreen for one paint without an extra React render. */
export function useDetailSlideView(
  dialogRef: RefObject<HTMLDialogElement | null>,
  mobileView: "list" | "detail",
  isNarrow: boolean,
): void {
  const prevRef = useRef<"list" | "detail">(mobileView);
  useLayoutEffect(() => {
    const el = dialogRef.current;
    const prev = prevRef.current;
    prevRef.current = mobileView;
    if (!el) return undefined;
    if (
      mobileView === "detail" &&
      prev === "list" &&
      isNarrow &&
      !prefersReducedMotion()
    ) {
      el.dataset.view = "entering";
      return afterFirstPaint(() => {
        if (dialogRef.current === el) el.dataset.view = "detail";
      });
    }
    el.dataset.view = mobileView;
    return undefined;
  }, [dialogRef, mobileView, isNarrow]);
}

export function useListSelectionSync(opts: {
  readonly listRef: RefObject<HTMLDivElement | null>;
  readonly scrollContainerRef?: RefObject<HTMLElement | null>;
  readonly resetScrollKey?: string;
  readonly onResetScroll?: () => void;
  readonly revealSeq: number;
  readonly pillRef?: RefObject<HTMLButtonElement | null>;
  readonly incomingCount?: number;
  readonly incomingPulseSeq?: number;
}): void {
  const {
    listRef,
    scrollContainerRef,
    resetScrollKey,
    revealSeq,
    pillRef,
    incomingCount = 0,
    incomingPulseSeq = 0,
  } = opts;
  const prevPulseRef = useRef(incomingPulseSeq);
  const prevResetRef = useRef(resetScrollKey);
  const prevRevealRef = useRef(revealSeq);

  useLayoutEffect(() => {
    if (resetScrollKey === prevResetRef.current) return;
    prevResetRef.current = resetScrollKey;
    const container = scrollContainerRef?.current;
    if (!container) return;
    container.scrollTo(0, 0);
  }, [scrollContainerRef, resetScrollKey]);

  useEffect(() => {
    if (incomingPulseSeq === prevPulseRef.current) return;
    prevPulseRef.current = incomingPulseSeq;
    const btn = pillRef?.current;
    if (incomingCount <= 0 || !btn || prefersReducedMotion()) return;
    btn.animate(
      [
        { transform: "translateY(0) scale(1)" },
        { transform: "translateY(0) scale(1.06)" },
        { transform: "translateY(0) scale(1)" },
      ],
      { duration: 180, easing: MOTION_EASE },
    );
  }, [pillRef, incomingPulseSeq, incomingCount]);

  useEffect(() => {
    if (revealSeq === prevRevealRef.current) return;
    prevRevealRef.current = revealSeq;
    const box = listRef.current;
    if (!box) return;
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
  }, [listRef, revealSeq]);
}
