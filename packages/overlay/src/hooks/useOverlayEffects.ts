import {
  useEffect,
  useState,
  useEffectEvent,
  useRef,
  useCallback,
  useLayoutEffect,
} from "react";
import type {
  OverlayConfig,
  OverlayOutlineConfig,
  SendIntentOption,
  Attachment,
  FeedbackState,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  readBool,
  readFiniteOr,
  readOptionalTrimmed,
  toRecord,
} from "../lib/decode.ts";
import {
  recordHubVisit,
  buildLightboxReturnSurface,
  clearOverlayHash,
  findMatchedFeedbackItem,
  openOrRedirectAnchoredItem,
  parseReplyZoomMessage,
  resolveZoomablePageImage,
} from "../lib/navigation.ts";
import { getHubConfigStore } from "../hub/hubConnection.ts";
import { readEventDetail, useWindowEvents } from "./useDomPrimitives.ts";
import type { ThemeMode, ThemePresetId } from "@ryansaxe/pair-protocol";
import {
  applyOverlayThemeToDom,
  parseThemeConfigResponse,
  readInitialOverlayTheme,
} from "../store/overlayTheme.ts";
import type { DockActionRegistry } from "../hostBridge.ts";
import { createInitialHostModalValues } from "../overlayConfig.ts";
import { ensureWindowGuard } from "../lib/dom.ts";
import {
  handleOverlayCaptureKey,
  handleOverlayShortcutKey,
  type OverlayShortcutHandlers,
} from "../overlayShortcuts.ts";
import {
  consumePendingDraft,
  consumePendingOpen,
  type PendingNewDraft,
  type PendingOpenItem,
  anchorMatchesRoute,
  currentNormalizedRoute,
  parseOverlayHashTarget,
} from "../route.ts";
import { markOutlinePageSeen } from "../state/seenStore.ts";
import type { OverlaySyncRuntime } from "../store/syncEffects.ts";
import {
  IDLE_SURFACE,
  isDockPopoverSurface,
  type OverlayState,
  type OverlayStore,
} from "../store/overlayStore.ts";
import type { FileUploader } from "../state/threadActions.ts";
import {
  COMPACT_HEIGHT_MAX_PX,
  COMPACT_WIDTH_MAX_PX,
  MEDIUM_WIDTH_MAX_PX,
  XS_VIEWPORT_MAX_PX,
  readVisualViewport,
  subscribeVisualViewport,
  type VisualViewportSnapshot,
} from "../viewport.ts";

export interface RouteConfigState {
  readonly readOnlyNotes: boolean;
  readonly sendDisabledReason: string | undefined;
  readonly scopeCommentsByRevision: boolean;
  readonly suppressStatusPill: boolean;
  readonly loadedRevision: number;
  readonly outline: OverlayOutlineConfig | undefined;
  readonly sendIntents: readonly SendIntentOption[] | undefined;
}

const isOutlineConfig = (raw: unknown): raw is OverlayOutlineConfig =>
  Array.isArray(toRecord(raw)?.pages);

function isSendIntentOption(raw: unknown): raw is SendIntentOption {
  const rec = toRecord(raw);
  return typeof rec?.id === "string" && typeof rec.label === "string";
}

/** Keeps the page and revision being read current while the outline updates. */
function mergeLiveOutline(
  prev: OverlayOutlineConfig | undefined,
  next: OverlayOutlineConfig,
): OverlayOutlineConfig {
  if (!prev) return next;
  const currentId = prev.pages.find((p) => p.current)?.id ?? prev.pages[0]?.id;
  const matched = next.pages.find((p) => p.id === currentId) ?? next.pages[0];
  if (!matched) return next;
  return {
    ...next,
    currentRevision: prev.currentRevision,
    latestRevision: matched.latestRevision,
    latestHref: next.kind === "collection" ? matched.href : next.latestHref,
    pages: next.pages.map((p) =>
      p.id === matched.id
        ? {
            ...p,
            current: true,
            currentRevision: prev.currentRevision,
            revisions: p.revisions.map((r) => ({
              ...r,
              current: r.revision === prev.currentRevision,
            })),
          }
        : { ...p, current: false },
    ),
  };
}

/** Null clears an optional field, a wrong type leaves the previous value. */
function nextOptional<T>(
  raw: unknown,
  prev: T | undefined,
  parse: { readonly accepts: boolean; readonly value: T | undefined },
): T | undefined {
  if (raw === null) return undefined;
  return parse.accepts ? parse.value : prev;
}

function applyRouteDetail(
  prev: RouteConfigState,
  detail: Record<string, unknown>,
): RouteConfigState {
  const { outline, sendDisabledReason } = detail;
  const intents = Array.isArray(detail.sendIntents)
    ? detail.sendIntents.filter(isSendIntentOption)
    : null;
  return {
    readOnlyNotes: readBool(detail, "readOnlyNotes") ?? prev.readOnlyNotes,
    scopeCommentsByRevision:
      readBool(detail, "scopeCommentsByRevision") ??
      prev.scopeCommentsByRevision,
    suppressStatusPill:
      readBool(detail, "suppressStatusPill") ?? prev.suppressStatusPill,
    loadedRevision: readFiniteOr(detail.round, prev.loadedRevision),
    outline: nextOptional(outline, prev.outline, {
      accepts: isOutlineConfig(outline),
      value: isOutlineConfig(outline) ? outline : undefined,
    }),
    sendIntents: nextOptional(detail.sendIntents, prev.sendIntents, {
      accepts: intents !== null,
      value: intents?.length ? intents : undefined,
    }),
    sendDisabledReason: nextOptional(
      sendDisabledReason,
      prev.sendDisabledReason,
      {
        accepts: typeof sendDisabledReason === "string",
        value: readOptionalTrimmed(sendDisabledReason),
      },
    ),
  };
}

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
    if (!isOutlineConfig(next)) return;
    setState((prev) => ({
      ...prev,
      outline: mergeLiveOutline(prev.outline, next),
    }));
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

interface ThemePatch {
  readonly preset?: ThemePresetId;
  readonly mode?: ThemeMode;
}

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
    if (configStore.getSnapshot().loaded) {
      syncIfClean();
    } else {
      void configStore.ensureLoaded().then((raw) => {
        if (active && reqSeqRef.current === 0) onLoaded(raw);
      });
    }
    return (): void => {
      active = false;
      unsub();
    };
  }, [configStore]);

  const patchTheme = (patch: ThemePatch): void => {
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
  useEffect(() => {
    runtime.updateLiveContext(live);
  });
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
  useEffect(() => {
    markOutlinePageSeen(outline);
  }, [outline]);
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

export type SendUploads = ReturnType<typeof useSendFileUploads>;

export function useSendFileUploads(uploadFile: FileUploader) {
  const [attachments, setAttachments] = useState<readonly Attachment[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadState, setUploadState] = useState<{
    readonly fileName: string;
    readonly progress: number;
  } | null>(null);

  const uploadFiles = async (files: readonly File[]): Promise<void> => {
    setUploadError(null);
    for (const file of files) {
      const onProgress = (progress: number): void =>
        setUploadState({ fileName: file.name, progress });
      onProgress(0);
      try {
        const uploaded = await uploadFile(file, { onProgress });
        if (uploaded) setAttachments((prev) => [...prev, uploaded]);
      } catch {
        setUploadError(`Could not upload ${file.name}.`);
      }
    }
    setUploadState(null);
  };

  return {
    attachments,
    uploadState,
    uploadError,
    uploadFiles: (files: readonly File[]): void => void uploadFiles(files),
    upsertAttachment: (attachment: Attachment, replaceId?: string): void =>
      setAttachments((prev) =>
        prev.some((item) => item.id === replaceId)
          ? prev.map((item) => (item.id === replaceId ? attachment : item))
          : [...prev, attachment],
      ),
    removeAttachment: (id: string): void =>
      setAttachments((prev) => prev.filter((item) => item.id !== id)),
    clearAttachments: (): void => {
      setAttachments([]);
      setUploadError(null);
    },
    clearUploadError: (): void => setUploadError(null),
  };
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
      if (store.getState().surface.kind !== "idle") return;
      if (window.getSelection()?.toString()) return;
      const image = resolveZoomablePageImage(event);
      if (!image) return;
      store.setSurface({
        kind: "lightbox",
        image,
        returnTo: { kind: "idle" },
      });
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
  el.style.setProperty("--vv-top", `${snap.top}px`);
  el.style.setProperty("--vv-left", `${snap.left}px`);
  el.style.setProperty("--vv-w", `${snap.width}px`);
  el.style.setProperty("--vv-h", `${snap.height}px`);
  el.style.setProperty("--vv-lh", `${snap.layoutHeight}px`);
  el.style.setProperty("--vv-kb", `${snap.kb}px`);
  el.style.setProperty("--vv-kb-inset", `${snap.keyboardInset}px`);
  el.style.setProperty("--vv-kb-ms", `${snap.keyboardTransitionMs}ms`);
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

/**
 * Keeps `.ov-root`'s CSS custom properties (`--vv-*`) and geometry mode data
 * attributes synchronized with the live visualViewport without triggering
 * React re-renders on every pan frame.
 */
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
