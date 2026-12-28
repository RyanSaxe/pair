import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type {
  FeedbackState,
  OverlayConfig,
  OverlayOutlineConfig,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { ThemeMode, ThemePresetId } from "@ryansaxe/pair-protocol";
import type { DockActionRegistry } from "../hostBridge.ts";
import { getHubConfigStore } from "../hub/hubConnection.ts";
import { readBool, readFiniteNumber, toRecord } from "../lib/decode.ts";
import { ensureWindowGuard } from "../lib/dom.ts";
import {
  buildLightboxReturnSurface,
  clearOverlayHash,
  findMatchedFeedbackItem,
  openOrRedirectAnchoredItem,
  parseReplyZoomMessage,
  recordHubVisit,
  resolveZoomablePageImage,
} from "../lib/navigation.ts";
import {
  applyRouteDetail,
  isOutlineConfig,
  mergeLiveOutline,
  type RouteConfigState,
} from "../OverlayContext.tsx";
import {
  createInitialHostModalValues,
  type HostModalState,
} from "../overlayConfig.ts";
import {
  handleOverlayCaptureKey,
  handleOverlayShortcutKey,
  isEditableNode,
  type OverlayShortcutHandlers,
} from "../overlayShortcuts.ts";
import { PREVIEW_ESCAPE_MSG } from "../previewBridge.ts";
import {
  anchorMatchesRoute,
  consumePendingDraft,
  consumePendingOpen,
  currentNormalizedRoute,
  parseOverlayHashTarget,
  type PendingNewDraft,
  type PendingOpenItem,
} from "../route.ts";
import { markOutlinePageSeen } from "../state/seenStore.ts";
import {
  IDLE_SURFACE,
  isDockPopoverSurface,
  type HostModalSurface,
  type OverlayState,
  type OverlayStore,
} from "../store/overlayStore.ts";
import {
  applyOverlayThemeToDom,
  parseThemeConfigResponse,
  readInitialOverlayTheme,
} from "../store/overlayTheme.ts";
import type { OverlaySyncRuntime } from "../store/syncEffects.ts";
import { attachmentUrl } from "../transport.ts";
import {
  COMPACT_HEIGHT_MAX_PX,
  COMPACT_WIDTH_MAX_PX,
  MEDIUM_WIDTH_MAX_PX,
  readVisualViewport,
  subscribeVisualViewport,
  XS_VIEWPORT_MAX_PX,
  type VisualViewportSnapshot,
} from "../viewport.ts";
import { fadeOutNavProgress, prefersReducedMotion } from "./surfaceMotion.ts";
import {
  createSingleTimer,
  readEventDetail,
  useWindowEvents,
} from "./useDomPrimitives.ts";

export function useOverlayRouteConfig(
  config: OverlayConfig,
  onReadOnlyEnabled: () => void,
): RouteConfigState {
  const [state, setState] = useState<RouteConfigState>(() => ({
    readOnlyNotes: config.readOnlyNotes === true,
    sendDisabledReason: config.sendDisabledReason,
    scopeCommentsByRevision: config.scopeCommentsByRevision === true,
    suppressStatusPill: config.suppressStatusPill === true,
    loadedRevision: config.revision,
    outline: config.outline,
    sendIntents: config.sendIntents,
  }));
  useEffect(() => {
    recordHubVisit(config.artifactId);
  }, [config.artifactId]);
  useWindowEvents(["pair-overlay:route-changed"], (event) => {
    const detail = readEventDetail(event);
    if (!detail) return;
    if (detail.readOnlyNotes === true) onReadOnlyEnabled();
    setState((prev) => applyRouteDetail(prev, detail));
  });
  useWindowEvents(["pair-overlay:outline-updated"], (event) => {
    const next = readEventDetail(event);
    if (isOutlineConfig(next)) {
      setState((prev) => ({
        ...prev,
        outline: mergeLiveOutline(prev.outline, next),
      }));
    }
  });
  return state;
}

const readSidebarOpen = (): boolean =>
  typeof document !== "undefined" &&
  document.documentElement.hasAttribute("data-pair-sidebar-open");

export function useSidebarOpen(): boolean {
  const [open, setOpen] = useState(readSidebarOpen);
  useWindowEvents(["pair-overlay:sidebar-toggled"], (event) =>
    setOpen(
      readBool(readEventDetail(event) ?? {}, "open") ?? readSidebarOpen(),
    ),
  );
  return open;
}

export type ThemeConfigSync = ReturnType<typeof useThemeConfigSync>;

export function useThemeConfigSync(options: {
  readonly hubBase: string;
  readonly hostElement: HTMLElement;
}) {
  const { hubBase, hostElement } = options;
  const configStore = getHubConfigStore(hubBase);
  const [theme, setTheme] = useState(() =>
    readInitialOverlayTheme(hostElement),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reqSeqRef = useRef(0);
  const lastConfirmedRef = useRef(theme);

  const confirm = (raw: unknown): void => {
    const parsed = parseThemeConfigResponse(raw);
    if (!parsed) return;
    const confirmed = { preset: parsed.preset, mode: parsed.mode };
    lastConfirmedRef.current = confirmed;
    setTheme(confirmed);
    applyOverlayThemeToDom(parsed, hostElement);
  };
  const onLoaded = useEffectEvent(confirm);

  useEffect(() => {
    let active = true;
    const syncIfClean = (): void => {
      if (active && reqSeqRef.current === 0) {
        onLoaded(configStore.getSnapshot().raw);
      }
    };
    const unsub = configStore.subscribe(syncIfClean);
    if (configStore.getSnapshot().loaded) syncIfClean();
    else {
      void configStore.ensureLoaded().then((raw) => {
        if (active && reqSeqRef.current === 0) onLoaded(raw);
      });
    }
    return (): void => {
      active = false;
      unsub();
    };
  }, [configStore]);

  const patchTheme = (patch: {
    readonly preset?: ThemePresetId;
    readonly mode?: ThemeMode;
  }): void => {
    const seq = ++reqSeqRef.current;
    const isLatest = (): boolean => seq === reqSeqRef.current;
    setError(null);
    setSaving(true);
    setTheme((prev) => ({ ...prev, ...patch }));
    void configStore
      .patchConfig({ theme: patch })
      .then((raw) => {
        if (isLatest()) confirm(raw);
      })
      .catch(() => {
        if (!isLatest()) return;
        setTheme(lastConfirmedRef.current);
        setError("Could not save appearance settings. Check connection.");
      })
      .finally(() => {
        if (isLatest()) setSaving(false);
      });
  };

  return { ...theme, saving, error, patchTheme };
}

export function useOverlaySyncRuntime(
  runtime: OverlaySyncRuntime,
  live: {
    readonly loadedRevision: number;
    readonly onAnnotate: (selector: string, label: string) => void;
  },
): void {
  useEffect(() => runtime.updateLiveContext(live));
  useEffect(() => runtime.start(), [runtime]);
}

export function useWindowEscapeGuard(
  hostId: string,
  onEscape: () => boolean,
): void {
  const escape = useEffectEvent(onEscape);
  useEffect(() => {
    const guard = ensureWindowGuard(hostId);
    guard.onEscape = (): boolean => escape();
    return (): void => {
      guard.onEscape = null;
    };
  }, [hostId]);
}

export function useMarkOutlineSeen(
  outline: OverlayOutlineConfig | undefined,
): void {
  useEffect(() => markOutlinePageSeen(outline), [outline]);
}

export function useCloseDockPopoverOnRouteChange(
  currentRoute: string,
  store: OverlayStore,
): void {
  const prevRouteRef = useRef(currentRoute);
  useEffect(() => {
    if (prevRouteRef.current === currentRoute) return;
    prevRouteRef.current = currentRoute;
    if (isDockPopoverSurface(store.getState().surface.kind)) {
      store.setSurface(IDLE_SURFACE);
    }
  }, [currentRoute, store]);
}

export function useHostModalCommands(
  registry: DockActionRegistry,
  store: OverlayStore,
): void {
  useEffect(
    () =>
      registry.subscribeModalCommands((cmd) => {
        if (cmd.kind === "close") {
          store.dispatch({
            type: "set_surface",
            next: IDLE_SURFACE,
            onlyIfKind: "host-modal",
          });
          return;
        }
        store.setSurface({
          kind: "host-modal",
          spec: cmd.spec,
          values: createInitialHostModalValues(cmd.spec),
          attachments: [...(cmd.spec.initialAttachments ?? [])],
        });
      }),
    [registry, store],
  );
}

// ── Cross-route restore and hash deep links ──

export function usePendingOpen(options: {
  readonly artifactId: string;
  readonly feedback: FeedbackState;
  readonly onOpen: (kind: "note" | "thread", id: string) => void;
  readonly onRestoreDraft: (pending: PendingNewDraft) => void;
}): void {
  const { artifactId, feedback } = options;
  const pendingRef = useRef<PendingOpenItem | null>(null);
  const open = useEffectEvent(options.onOpen);
  const restoreDraft = useEffectEvent(options.onRestoreDraft);

  useEffect(() => {
    pendingRef.current = consumePendingOpen(artifactId);
    const draft = consumePendingDraft(artifactId);
    const route = currentNormalizedRoute(artifactId);
    if (draft && anchorMatchesRoute(draft.anchor, route, artifactId)) {
      restoreDraft(draft);
    }
  }, [artifactId]);

  useEffect(() => {
    const item = pendingRef.current;
    if (!item) return;
    const list = item.kind === "note" ? feedback.notes : feedback.threads;
    if (!list.some((entry) => entry.id === item.id)) return;
    pendingRef.current = null;
    open(item.kind, item.id);
  }, [feedback.notes, feedback.threads]);
}

const readHash = (): string =>
  typeof window === "undefined" ? "" : window.location.hash;

export function useHashTarget(options: {
  readonly artifactId: string;
  readonly currentRoute: string;
  readonly feedback: FeedbackState;
  readonly hydrated: boolean;
  readonly onOpenItem: (kind: "note" | "thread", id: string) => void;
  readonly onOpenWorkbenchThread: (threadId: string) => void;
  readonly onFindText: (query: string) => void;
}): void {
  const { artifactId, currentRoute, feedback, hydrated } = options;
  const [hashState, setHashState] = useState(() => ({
    hash: readHash(),
    seq: 0,
  }));
  const handledKeyRef = useRef<string | null>(null);
  const openItem = useEffectEvent(options.onOpenItem);
  const openWorkbenchThread = useEffectEvent(options.onOpenWorkbenchThread);
  const findText = useEffectEvent(options.onFindText);

  useWindowEvents(["hashchange", "pair-overlay:route-changed"], () => {
    const hash = readHash();
    if (!hash) handledKeyRef.current = null;
    setHashState((prev) => ({ hash, seq: prev.seq + 1 }));
  });

  useEffect(() => {
    const target = parseOverlayHashTarget(hashState.hash);
    if (!target || target.kind === "element") return;
    const liveRoute = currentNormalizedRoute(artifactId) || currentRoute;
    const handlingKey = `${liveRoute}|${hashState.hash}|${hashState.seq}`;
    if (handledKeyRef.current === handlingKey) return;
    if (target.kind === "find") {
      handledKeyRef.current = handlingKey;
      clearOverlayHash();
      findText(target.query);
      return;
    }
    const matched = findMatchedFeedbackItem(feedback, target);
    if (matched) {
      handledKeyRef.current = handlingKey;
      openOrRedirectAnchoredItem({
        kind: target.kind,
        id: matched.id,
        anchor: matched.anchor,
        artifactId,
        currentRoute: liveRoute,
        onOpenItem: (kind, id) => openItem(kind, id),
      });
      return;
    }
    if (target.kind === "thread" && hydrated) {
      handledKeyRef.current = handlingKey;
      clearOverlayHash();
      openWorkbenchThread(target.id);
    }
  }, [artifactId, currentRoute, feedback, hydrated, hashState]);
}

// ── Page-level click, message, and key listeners ──

export function usePageImageLightbox(
  store: OverlayStore,
  { isProxy, pickMode, captureMode }: OverlayState,
): void {
  const enabled = !isProxy && !pickMode && !captureMode;
  useEffect(() => {
    if (!enabled) return undefined;
    const onClick = (event: MouseEvent): void => {
      if (
        store.getState().surface.kind !== "idle" ||
        window.getSelection()?.toString()
      ) {
        return;
      }
      const image = resolveZoomablePageImage(event);
      if (image) {
        store.setSurface({
          kind: "lightbox",
          image,
          returnTo: { kind: "idle" },
        });
      }
    };
    document.addEventListener("click", onClick);
    return (): void => document.removeEventListener("click", onClick);
  }, [enabled, store]);

  useWindowEvents(["message"], (event) => {
    if (!(event instanceof MessageEvent)) return;
    const image = parseReplyZoomMessage(event.data);
    const { surface } = store.getState();
    if (!image || surface.kind === "lightbox" || surface.kind === "stage") {
      return;
    }
    store.setSurface({
      kind: "lightbox",
      image,
      returnTo: buildLightboxReturnSurface(surface),
    });
  });
}

export function useOverlayShortcuts(handlers: OverlayShortcutHandlers): void {
  const readHandlers = useEffectEvent(() => handlers);
  const { hostElement } = handlers;
  useEffect(() => {
    const listeners = new AbortController();
    const { signal } = listeners;
    const onBubble = (event: Event): void => {
      if (event instanceof KeyboardEvent) {
        handleOverlayShortcutKey(event, readHandlers());
      }
    };
    document.addEventListener(
      "keydown",
      (event) => handleOverlayCaptureKey(event, readHandlers()),
      { capture: true, signal },
    );
    window.addEventListener("keydown", onBubble, { signal });
    hostElement.shadowRoot?.addEventListener("keydown", onBubble, { signal });
    return (): void => listeners.abort();
  }, [hostElement]);
}

function writeVisualViewportVars(
  el: HTMLElement,
  snap: VisualViewportSnapshot,
): void {
  const vars: readonly [string, string][] = [
    ["--vv-top", `${snap.top}px`],
    ["--vv-left", `${snap.left}px`],
    ["--vv-w", `${snap.width}px`],
    ["--vv-h", `${snap.height}px`],
    ["--vv-lh", `${snap.layoutHeight}px`],
    ["--vv-kb", `${snap.kb}px`],
    ["--vv-kb-inset", `${snap.keyboardInset}px`],
    ["--vv-kb-ms", `${snap.keyboardTransitionMs}ms`],
  ];
  for (const [k, v] of vars) el.style.setProperty(k, v);
  const flags = {
    vvCoarse: snap.coarse,
    vvXs: snap.width <= XS_VIEWPORT_MAX_PX,
    vvNarrow: snap.narrow,
    vvCompactW: snap.width <= COMPACT_WIDTH_MAX_PX,
    vvMediumW: snap.width <= MEDIUM_WIDTH_MAX_PX,
    vvShort: snap.short,
    vvCompactH: snap.layoutHeight <= COMPACT_HEIGHT_MAX_PX,
    vvKb: snap.keyboardOpen,
  };
  for (const [name, on] of Object.entries(flags)) {
    el.dataset[name] = on ? "true" : "false";
  }
  el.dataset.surfaceMode = snap.surfaceMode;
}

export function useSyncVisualViewportVars(): (el: HTMLElement | null) => void {
  const rootRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(
    () =>
      subscribeVisualViewport((snap) => {
        if (rootRef.current) writeVisualViewportVars(rootRef.current, snap);
      }),
    [],
  );
  return useCallback((el: HTMLElement | null): void => {
    rootRef.current = el;
    if (el) writeVisualViewportVars(el, readVisualViewport());
  }, []);
}

// ── Surface-specific effects ──

const toHostModalState = (
  values: HostModalSurface["values"],
  attachments: HostModalSurface["attachments"],
  apiBase: string,
): HostModalState => ({
  values,
  attachments: attachments.map((att) => ({
    ...att,
    url: attachmentUrl(att, apiBase),
  })),
});

export function useHostModalDraftSync(
  surface: HostModalSurface,
  apiBase: string,
): () => HostModalState {
  const { spec, values, attachments } = surface;
  const reportDraft = useEffectEvent((state: HostModalState) =>
    spec.onDraftChange?.(state),
  );
  const didMountRef = useRef(false);
  useEffect(() => {
    const state = toHostModalState(values, attachments, apiBase);
    if (didMountRef.current) reportDraft(state);
    didMountRef.current = true;
  }, [values, attachments, apiBase]);
  return () => toHostModalState(values, attachments, apiBase);
}

export function useOutlineStepShortcuts(
  prevHref: string | null,
  nextHref: string | null,
  onNavigate: (href: string) => void,
): void {
  const navigate = useEffectEvent(onNavigate);
  useEffect(() => {
    const hrefByKey = new Map([
      ["[", prevHref],
      ["]", nextHref],
    ]);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        isEditableNode(event.target)
      ) {
        return;
      }
      const href = hrefByKey.get(event.key);
      if (!href) return;
      event.preventDefault();
      event.stopPropagation();
      navigate(href);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return (): void => window.removeEventListener("keydown", onKeyDown, true);
  }, [prevHref, nextHref]);
}

export function useCompareMinWidthClose(
  vpWidth: number,
  minWidth: number,
  onClose: () => void,
): void {
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (vpWidth > 0 && vpWidth < minWidth) close();
  }, [vpWidth, minWidth]);
}

const readCompareRatio = (
  data: Record<string, unknown> | null,
): number | null => {
  if (data?.type !== "pair-compare-scroll") return null;
  const r = readFiniteNumber(data.ratio);
  return r === null ? null : Math.min(1, Math.max(0, r));
};

const sourcePaneIndex = (
  panes: readonly (HTMLIFrameElement | null)[],
  source: MessageEventSource | null,
): number =>
  source ? panes.findIndex((p) => p?.contentWindow === source) : -1;

export function useSyncedCompareFrames(opts: {
  readonly enabled: boolean;
  readonly leftRef: RefObject<HTMLIFrameElement | null>;
  readonly rightRef: RefObject<HTMLIFrameElement | null>;
  readonly onEscape: () => void;
}): void {
  const { enabled, leftRef, rightRef } = opts;
  const escape = useEffectEvent(opts.onEscape);
  const mutedPaneRef = useRef(-1);
  const unmuteTimerRef = useRef(createSingleTimer());
  useEffect(() => () => unmuteTimerRef.current.clear(), []);
  useWindowEvents(["message"], (event) => {
    if (!(event instanceof MessageEvent)) return;
    const panes = [leftRef.current, rightRef.current];
    const from = sourcePaneIndex(panes, event.source);
    if (from < 0) return;
    const data = toRecord(event.data);
    if (data?.type === PREVIEW_ESCAPE_MSG) {
      escape();
      return;
    }
    const ratio =
      enabled && mutedPaneRef.current !== from ? readCompareRatio(data) : null;
    if (ratio === null) return;
    mutedPaneRef.current = 1 - from;
    unmuteTimerRef.current.start(() => {
      mutedPaneRef.current = -1;
    }, 80);
    panes[1 - from]?.contentWindow?.postMessage(
      { type: "pair-compare-scroll-to", ratio },
      "*",
    );
  });
}

const NAV_COMPLETE_MS = 320;

export function useNavProgressState(barRef: RefObject<HTMLDivElement | null>) {
  const [state, setState] = useState<{
    readonly phase: "idle" | "loading" | "completing";
    readonly seq: number;
  }>({ phase: "idle", seq: 0 });
  const fromTransformRef = useRef("scaleX(0.2)");

  useEffect(() => {
    const showTimer = createSingleTimer();
    const safetyTimer = createSingleTimer();
    const begin = (): void =>
      setState((prev) => ({ phase: "loading", seq: prev.seq + 1 }));
    const stop = (): void => {
      showTimer.clear();
      safetyTimer.clear();
      setState((prev) => {
        if (prev.phase !== "loading") return prev;
        if (prefersReducedMotion()) return { phase: "idle", seq: prev.seq };
        const raw = barRef.current
          ? window.getComputedStyle(barRef.current).transform
          : "";
        fromTransformRef.current = raw && raw !== "none" ? raw : "scaleX(0.2)";
        return { phase: "completing", seq: prev.seq };
      });
    };
    const abort = new AbortController();
    window.addEventListener(
      "pair-overlay:nav-pending",
      (event) => {
        const detail = readEventDetail(event);
        if (detail?.pending !== true) {
          stop();
          return;
        }
        if (detail.immediate === true) {
          showTimer.clear();
          begin();
        } else {
          showTimer.start(begin, 150);
        }
        safetyTimer.start(stop, 30_000);
      },
      { signal: abort.signal },
    );
    window.addEventListener("pair-overlay:route-changed", stop, {
      signal: abort.signal,
    });
    return (): void => {
      showTimer.clear();
      safetyTimer.clear();
      abort.abort();
    };
  }, [barRef]);

  useLayoutEffect(() => {
    if (state.phase !== "completing") return undefined;
    const finish = (): void =>
      setState((prev) =>
        prev.phase === "completing" && prev.seq === state.seq
          ? { phase: "idle", seq: prev.seq }
          : prev,
      );
    const timer = window.setTimeout(finish, NAV_COMPLETE_MS + 40);
    const cancelAnim = barRef.current
      ? fadeOutNavProgress(barRef.current, {
          fromTransform: fromTransformRef.current,
          durationMs: NAV_COMPLETE_MS,
          onFinish: finish,
        })
      : null;
    return (): void => {
      window.clearTimeout(timer);
      cancelAnim?.();
    };
  }, [barRef, state.phase, state.seq]);

  return state;
}
