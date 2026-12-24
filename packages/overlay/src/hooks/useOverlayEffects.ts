/**
 * External-system subscription hooks for OverlayApp: host modal commands,
 * Send file uploads, cross-route pending-open restoration, hash deep-links,
 * click-to-zoom page/iframe lightbox, and global keyboard shortcuts.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
} from "react";
import type {
  Anchor,
  Attachment,
  FeedbackState,
  OverlayConfig,
  OverlayOutlineConfig,
  SendIntentOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  createInitialHostModalValues,
  type DockActionRegistry,
} from "../hostBridge.ts";
import { readFiniteNumber, toRecord } from "../lib/decode.ts";
import {
  buildLightboxReturnSurface,
  clearOverlayHash,
  findMatchedFeedbackItem,
  openOrRedirectAnchoredItem,
  parseReplyZoomMessage,
  recordHubVisit,
  resolveZoomablePageImage,
} from "../lib/navigation.ts";
import { OVERLAY_THEME_CHANGED_EVENT } from "../overlayPresentation.ts";
import { persistNoteAttachmentOnAttach } from "../surfaceActions.ts";
import type { OverlaySyncState } from "./useOverlayState.ts";
import {
  handleOverlayCaptureKey,
  handleOverlayShortcutKey,
  type OverlayShortcutHandlers,
} from "../overlayShortcuts.ts";
import {
  anchorMatchesRoute,
  consumePendingDraft,
  consumePendingOpen,
  currentNormalizedRoute,
  parseOverlayHashTarget,
  type PendingNewDraft,
  type PendingOpenItem,
} from "../route.ts";
import {
  IDLE_SURFACE,
  type OverlaySurface,
  type SurfaceAction,
} from "../state/surface.ts";
import { uploadBinaryFile, type OverlayTransport } from "../transport.ts";
import { readLayoutViewportSize } from "../viewport.ts";

export function useHostModalCommands(
  registry: DockActionRegistry | undefined,
  dispatch: Dispatch<SurfaceAction>,
): void {
  useEffect(() => {
    if (!registry) return undefined;
    return registry.subscribeModalCommands((cmd) => {
      if (cmd.kind === "close") {
        dispatch({
          type: "set_surface",
          next: IDLE_SURFACE,
          onlyIfKind: "host-modal",
        });
        return;
      }
      dispatch({
        type: "set_surface",
        next: {
          kind: "host-modal",
          spec: cmd.spec,
          values: createInitialHostModalValues(cmd.spec),
          attachments: cmd.spec.initialAttachments
            ? [...cmd.spec.initialAttachments]
            : [],
        },
      });
    });
  }, [registry, dispatch]);
}

export function useSendFileUploads(options: {
  hubBase: string;
  artifactId: string;
  transport: OverlayTransport;
}): {
  attachments: Attachment[];
  uploadState: { fileName: string; progress: number } | null;
  uploadError: string | null;
  uploadFiles: (files: readonly File[]) => void;
  upsertAttachment: (attachment: Attachment, replaceId?: string) => void;
  removeAttachment: (id: string) => void;
  clearAttachments: () => void;
  clearUploadError: () => void;
} {
  const { hubBase, artifactId, transport } = options;
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [uploadState, setUploadState] = useState<{
    fileName: string;
    progress: number;
  } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const uploadFiles = useCallback(
    (files: readonly File[]): void => {
      setUploadError(null);
      void (async (): Promise<void> => {
        for (const file of files) {
          setUploadState({ fileName: file.name, progress: 0 });
          try {
            const uploaded = await uploadBinaryFile({
              file,
              hubBase,
              artifactId,
              transport,
              onProgress: (progress) =>
                setUploadState({ fileName: file.name, progress }),
            });
            if (uploaded) setAttachments((prev) => [...prev, uploaded]);
          } catch {
            setUploadError(`Could not upload ${file.name}.`);
          }
        }
        setUploadState(null);
      })();
    },
    [hubBase, artifactId, transport],
  );

  const upsertAttachment = useCallback(
    (attachment: Attachment, replaceId?: string): void => {
      setAttachments((prev) => {
        if (!replaceId) return [...prev, attachment];
        const idx = prev.findIndex((item) => item.id === replaceId);
        return idx < 0
          ? [...prev, attachment]
          : prev.map((item, i) => (i === idx ? attachment : item));
      });
    },
    [],
  );

  const removeAttachment = useCallback((id: string): void => {
    setAttachments((prev) => prev.filter((item) => item.id !== id));
  }, []);
  const clearAttachments = useCallback((): void => {
    setAttachments([]);
    setUploadError(null);
  }, []);
  const clearUploadError = useCallback((): void => {
    setUploadError(null);
  }, []);

  return {
    attachments,
    uploadState,
    uploadError,
    uploadFiles,
    upsertAttachment,
    removeAttachment,
    clearAttachments,
    clearUploadError,
  };
}

export function usePendingOpen(options: {
  artifactId: string;
  feedback: FeedbackState;
  onOpen: (kind: "note" | "thread", id: string) => void;
  onRestoreDraft?: (pending: PendingNewDraft) => void;
}): void {
  const initializedRef = useRef(false);
  const pendingRef = useRef<PendingOpenItem | null>(null);
  const callbacksRef = useRef({
    onOpen: options.onOpen,
    onRestoreDraft: options.onRestoreDraft,
  });
  useEffect(() => {
    callbacksRef.current = {
      onOpen: options.onOpen,
      onRestoreDraft: options.onRestoreDraft,
    };
  });

  useEffect(() => {
    if (!initializedRef.current) {
      initializedRef.current = true;
      pendingRef.current = consumePendingOpen(options.artifactId);
      const pendingDraft = consumePendingDraft(options.artifactId);
      if (
        pendingDraft &&
        anchorMatchesRoute(
          pendingDraft.anchor,
          currentNormalizedRoute(options.artifactId),
          options.artifactId,
        )
      ) {
        callbacksRef.current.onRestoreDraft?.(pendingDraft);
      }
    }
    const item = pendingRef.current;
    if (!item) return;
    const exists =
      item.kind === "note"
        ? options.feedback.notes.some((n) => n.id === item.id)
        : options.feedback.threads.some((t) => t.id === item.id);
    if (!exists) return;
    pendingRef.current = null;
    callbacksRef.current.onOpen(item.kind, item.id);
  }, [options.artifactId, options.feedback.notes, options.feedback.threads]);
}

export function useHashTarget(options: {
  readonly artifactId: string;
  readonly currentRoute: string;
  readonly feedback: FeedbackState;
  readonly hydrated: boolean;
  readonly onOpenItem: (
    kind: "note" | "thread",
    id: string,
    anchor: Anchor,
  ) => void;
  readonly onOpenWorkbenchThread: (threadId: string) => void;
  readonly onFindText?: (query: string) => void;
}): void {
  const { artifactId, currentRoute, feedback, hydrated } = options;
  const [hashState, setHashState] = useState(() => ({
    hash: typeof window === "undefined" ? "" : window.location.hash,
    seq: 0,
  }));
  const handledKeyRef = useRef<string | null>(null);
  const callbacksRef = useRef(options);
  useEffect(() => {
    callbacksRef.current = options;
  });

  useEffect(() => {
    const bump = (): void => {
      const nextHash =
        typeof window === "undefined" ? "" : window.location.hash;
      if (!nextHash) handledKeyRef.current = null;
      setHashState((prev) => ({ hash: nextHash, seq: prev.seq + 1 }));
    };
    window.addEventListener("hashchange", bump);
    window.addEventListener("pair-overlay:route-changed", bump);
    return (): void => {
      window.removeEventListener("hashchange", bump);
      window.removeEventListener("pair-overlay:route-changed", bump);
    };
  }, []);

  useEffect(() => {
    const target = parseOverlayHashTarget(hashState.hash);
    if (!target || target.kind === "element") return;
    const liveRoute = currentNormalizedRoute(artifactId) || currentRoute;
    const handlingKey = `${liveRoute}|${hashState.hash}|${hashState.seq}`;
    if (handledKeyRef.current === handlingKey) return;
    if (target.kind === "find") {
      handledKeyRef.current = handlingKey;
      clearOverlayHash();
      callbacksRef.current.onFindText?.(target.query);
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
        onOpenItem: callbacksRef.current.onOpenItem,
      });
      return;
    }
    if (target.kind === "thread" && hydrated) {
      handledKeyRef.current = handlingKey;
      clearOverlayHash();
      callbacksRef.current.onOpenWorkbenchThread(target.id);
    }
  }, [artifactId, currentRoute, feedback, hydrated, hashState]);
}

export function usePageImageLightbox(opts: {
  readonly enabled: boolean;
  readonly surface: OverlaySurface;
  readonly pickMode: boolean;
  readonly captureMode: boolean;
  readonly dispatch: (action: SurfaceAction) => void;
}): void {
  const { enabled, surface, pickMode, captureMode, dispatch } = opts;
  const surfaceRef = useRef(surface);
  useEffect(() => {
    surfaceRef.current = surface;
  }, [surface]);

  useEffect(() => {
    if (!enabled || pickMode || captureMode) return undefined;
    const onClick = (event: MouseEvent): void => {
      if (surfaceRef.current.kind !== "idle") return;
      if (window.getSelection()?.toString()) return;
      const image = resolveZoomablePageImage(event);
      if (!image) return;
      dispatch({
        type: "set_surface",
        next: { kind: "lightbox", image, returnTo: { kind: "idle" } },
      });
    };
    document.addEventListener("click", onClick);
    return (): void => document.removeEventListener("click", onClick);
  }, [enabled, pickMode, captureMode, dispatch]);

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const image = parseReplyZoomMessage(event.data);
      const cur = surfaceRef.current;
      if (!image || cur.kind === "lightbox" || cur.kind === "stage") return;
      dispatch({
        type: "set_surface",
        next: {
          kind: "lightbox",
          image,
          returnTo: buildLightboxReturnSurface(cur),
        },
      });
    };
    window.addEventListener("message", onMessage);
    return (): void => window.removeEventListener("message", onMessage);
  }, [dispatch]);
}

export function useOverlayShortcuts(opts: OverlayShortcutHandlers): void {
  const ref = useRef(opts);
  useEffect(() => {
    ref.current = opts;
  });
  useEffect(() => {
    const onCapture = (event: KeyboardEvent): void =>
      handleOverlayCaptureKey(event, ref.current);
    const onBubble = (event: KeyboardEvent): void =>
      handleOverlayShortcutKey(event, ref.current);
    const shadow = ref.current.hostElement.shadowRoot;
    const onShadowBubble = (event: Event): void => {
      if (event instanceof KeyboardEvent) {
        handleOverlayShortcutKey(event, ref.current);
      }
    };
    document.addEventListener("keydown", onCapture, true);
    window.addEventListener("keydown", onBubble, false);
    shadow?.addEventListener("keydown", onShadowBubble, false);
    return (): void => {
      document.removeEventListener("keydown", onCapture, true);
      window.removeEventListener("keydown", onBubble, false);
      shadow?.removeEventListener("keydown", onShadowBubble, false);
    };
  }, [ref]);
}

// ── Element sizing, textarea autosizing, and rich-reply iframe sizing ──

export function useElementSize(
  ref: RefObject<HTMLElement | null>,
  fallback: { w: number; h: number },
): { w: number; h: number; vw: number; vh: number } {
  const [box, setBox] = useState(() => {
    const vp = readLayoutViewportSize();
    return { w: fallback.w, h: fallback.h, vw: vp.width, vh: vp.height };
  });

  const measure = useCallback((): void => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setBox((prev) => {
      const w = rect.width > 0 ? Math.round(rect.width) : fallback.w;
      const h = rect.height > 0 ? Math.round(rect.height) : fallback.h;
      const { width: vw, height: vh } = readLayoutViewportSize();
      return prev.w === w && prev.h === h && prev.vw === vw && prev.vh === vh
        ? prev
        : { w, h, vw, vh };
    });
  }, [ref, fallback.w, fallback.h]);

  useLayoutEffect(measure, [measure]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let rafId: number | null = null;
    const schedule = (): void => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        measure();
      });
    };
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    window.addEventListener("resize", schedule);
    return (): void => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [ref, measure]);

  return box;
}

function measureShrinkingTextarea(
  el: HTMLTextAreaElement,
  minForLines: number,
  cap: number,
): number {
  const savedScroll = el.scrollTop;
  const parent = el.parentElement;
  const savedParent = parent ? parent.scrollTop : 0;
  el.style.height = "auto";
  const next = Math.min(cap, Math.max(minForLines, el.scrollHeight));
  el.style.height = `${next}px`;
  el.scrollTop = savedScroll;
  if (parent && parent.scrollTop !== savedParent) {
    parent.scrollTop = savedParent;
  }
  return next;
}

function resolveTextareaCap(
  cs: CSSStyleDeclaration,
  maxHeight: number | undefined,
): number {
  const limit = maxHeight ?? 152;
  const cssMax = Number.parseFloat(cs.maxHeight);
  return Number.isFinite(cssMax) && cssMax > 0
    ? Math.min(limit, Math.floor(cssMax))
    : limit;
}

function measureTextareaHeight(
  el: HTMLTextAreaElement,
  value: string,
  opts: { maxHeight?: number; shrinkCheck: boolean },
): number {
  const cs = window.getComputedStyle(el);
  const lineH = Number.parseFloat(cs.lineHeight) || 20;
  const padY =
    (Number.parseFloat(cs.paddingTop) || 0) +
    (Number.parseFloat(cs.paddingBottom) || 0);
  const baseMin = opts.maxHeight ? Math.ceil(lineH + padY) : 56;
  const minForLines = Math.max(
    baseMin,
    Math.ceil(value.split("\n").length * lineH + padY),
  );
  const cap = resolveTextareaCap(cs, opts.maxHeight);
  const prevH = Number.parseFloat(el.style.height) || 0;
  if (!opts.shrinkCheck && prevH >= cap) return cap;
  if (opts.shrinkCheck) return measureShrinkingTextarea(el, minForLines, cap);
  if (prevH === 0) el.style.height = `${Math.min(cap, minForLines)}px`;
  return Math.min(cap, Math.max(prevH, minForLines, el.scrollHeight));
}

export function useTextareaAutosize(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  options: { autoFocus: boolean; fill?: boolean; maxHeight?: number },
): void {
  const { autoFocus, fill, maxHeight } = options;
  const prevLenRef = useRef(value.length);

  useEffect(() => {
    const el = ref.current;
    if (!el || !autoFocus) return undefined;
    const focusNow = (): void => {
      if (!el.isConnected) return;
      el.focus({ preventScroll: true });
      try {
        el.setSelectionRange(el.value.length, el.value.length);
      } catch {
        // Ignore selection errors
      }
    };
    focusNow();
    const rafId = window.requestAnimationFrame(() => {
      const root = el.getRootNode();
      const active =
        root instanceof ShadowRoot
          ? root.activeElement
          : document.activeElement;
      if (active !== el) focusNow();
    });
    return (): void => window.cancelAnimationFrame(rafId);
  }, [ref, autoFocus]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const prevLen = prevLenRef.current;
    prevLenRef.current = value.length;
    const apply = (shrinkCheck: boolean): void => {
      const next = fill
        ? "auto"
        : `${measureTextareaHeight(el, value, { maxHeight, shrinkCheck })}px`;
      if (el.style.height !== next) el.style.height = next;
    };
    apply(value.length < prevLen || value.length === 0);
    if (typeof ResizeObserver === "undefined") return undefined;
    let lastW = el.clientWidth;
    let rafId: number | null = null;
    const ro = new ResizeObserver(() => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (el.clientWidth === lastW) return;
        lastW = el.clientWidth;
        apply(true);
      });
    });
    ro.observe(el);
    return (): void => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [ref, value, fill, maxHeight]);
}

const frameHeightCache = new Map<string, { height: number; width: number }>();

function readCachedFrame(frameId: string) {
  const hit = frameHeightCache.get(frameId);
  if (!hit) return null;
  frameHeightCache.delete(frameId);
  frameHeightCache.set(frameId, hit);
  return hit;
}

function writeCachedFrame(
  frameId: string,
  height: number,
  width: number,
): void {
  frameHeightCache.delete(frameId);
  frameHeightCache.set(frameId, { height, width });
  if (frameHeightCache.size > 200) {
    const oldest = frameHeightCache.keys().next().value;
    if (typeof oldest === "string") frameHeightCache.delete(oldest);
  }
}

function parseReplyHeightMessage(
  data: unknown,
  frameId: string,
): number | null {
  const rec = toRecord(data);
  if (rec?.type !== "pair-reply-height" || rec.frameId !== frameId) return null;
  const h = readFiniteNumber(rec.height);
  return h !== null && h > 0
    ? Math.min(2400, Math.max(24, Math.ceil(h)))
    : null;
}

function initialFrameState(frameId: string) {
  const cached = readCachedFrame(frameId);
  return cached
    ? { frameId, height: cached.height, measured: true, revealed: true }
    : { frameId, height: 48, measured: false, revealed: false };
}

export function useReplyFrame(
  iframeRef: RefObject<HTMLIFrameElement | null>,
  frameId: string,
  theme: "light" | "dark",
): {
  height: number;
  measured: boolean;
  revealed: boolean;
  onLoaded: () => void;
} {
  const [state, setState] = useState(() => initialFrameState(frameId));
  const effective =
    state.frameId === frameId ? state : initialFrameState(frameId);
  if (state.frameId !== frameId) setState(effective);

  useLayoutEffect(() => {
    const width = Math.round(iframeRef.current?.clientWidth ?? 0);
    const cached = readCachedFrame(frameId);
    if (
      cached &&
      width > 0 &&
      cached.width > 0 &&
      Math.abs(cached.width - width) > 24
    ) {
      setState((prev) =>
        prev.frameId === frameId && prev.measured
          ? { ...prev, measured: false }
          : prev,
      );
    }
    const onMessage = (event: MessageEvent): void => {
      const clamped = parseReplyHeightMessage(event.data, frameId);
      if (clamped === null) return;
      writeCachedFrame(
        frameId,
        clamped,
        Math.round(iframeRef.current?.clientWidth ?? 0),
      );
      setState((prev) =>
        prev.frameId === frameId &&
        prev.measured &&
        prev.revealed &&
        prev.height === clamped
          ? prev
          : { frameId, height: clamped, measured: true, revealed: true },
      );
    };
    window.addEventListener("message", onMessage);
    return (): void => window.removeEventListener("message", onMessage);
  }, [frameId, iframeRef]);

  useEffect(() => {
    if (effective.revealed) return undefined;
    const timer = window.setTimeout(() => {
      setState((prev) =>
        prev.frameId === frameId && !prev.revealed
          ? { ...prev, revealed: true }
          : prev,
      );
    }, 1200);
    return (): void => window.clearTimeout(timer);
  }, [effective.revealed, frameId]);

  const onLoaded = useCallback((): void => {
    window.setTimeout(() => {
      setState((prev) =>
        prev.frameId === frameId && !prev.revealed
          ? { ...prev, revealed: true }
          : prev,
      );
    }, 280);
  }, [frameId]);

  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage(
      { type: "pair-reply-theme", theme },
      "*",
    );
    const onThemeChange = (event: Event): void => {
      const detail =
        event instanceof CustomEvent ? toRecord(event.detail) : null;
      const themeCss = detail?.themeCss;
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
    measured: effective.measured,
    revealed: effective.revealed,
    onLoaded,
  };
}

export function useStagePersistDispatch(opts: {
  config: OverlayConfig;
  transport: OverlayTransport;
  dispatch: Dispatch<SurfaceAction>;
  sync: OverlaySyncState;
  readOnlyNotes: boolean;
  onError: (msg: string) => void;
}): Dispatch<SurfaceAction> {
  const ref = useRef(opts);
  useEffect(() => {
    ref.current = opts;
  });
  return useCallback((action: SurfaceAction): void => {
    const cur = ref.current;
    cur.dispatch(action);
    if (action.type !== "stage_attached") return;
    persistNoteAttachmentOnAttach(action.origin, action.attachment, {
      env: {
        artifactId: cur.config.artifactId,
        apiBase: cur.config.apiBase,
        theme: cur.sync.theme,
        feedback: cur.sync.feedback,
        transport: cur.transport,
        dispatch: cur.dispatch,
        readOnlyNotes: cur.readOnlyNotes,
      },
      sync: cur.sync,
      onError: cur.onError,
    });
  }, []);
}

function isOutlineConfig(raw: unknown): raw is OverlayOutlineConfig {
  const rec = toRecord(raw);
  return Boolean(rec && Array.isArray(rec.pages));
}

function isSendIntentOption(raw: unknown): raw is SendIntentOption {
  const rec = toRecord(raw);
  return Boolean(
    rec && typeof rec.id === "string" && typeof rec.label === "string",
  );
}

function mergeLiveOutline(
  prev: OverlayOutlineConfig | undefined,
  next: OverlayOutlineConfig,
): OverlayOutlineConfig {
  if (!prev || next.kind !== "collection") return next;
  const currentId = prev.pages.find((p) => p.current)?.id;
  const matched = currentId
    ? next.pages.find((p) => p.id === currentId)
    : undefined;
  if (!currentId || !matched) return next;
  return {
    ...next,
    currentRevision: prev.currentRevision,
    latestRevision: matched.latestRevision,
    latestHref: matched.href,
    pages: next.pages.map((p) => ({ ...p, current: p.id === currentId })),
  };
}

interface RouteConfigState {
  readonly readOnlyNotes: boolean;
  readonly sendDisabledReason: string | undefined;
  readonly scopeCommentsByRevision: boolean;
  readonly suppressStatusPill: boolean;
  readonly loadedRevision: number;
  readonly outline: OverlayOutlineConfig | undefined;
  readonly sendIntents: readonly SendIntentOption[] | undefined;
}

function parseNextSendIntents(
  raw: unknown,
  fallback: readonly SendIntentOption[] | undefined,
): readonly SendIntentOption[] | undefined {
  if (raw === null) return undefined;
  if (!Array.isArray(raw)) return fallback;
  const valid = raw.filter(isSendIntentOption);
  return valid.length > 0 ? valid : undefined;
}

function parseNextSendDisabledReason(
  raw: unknown,
  fallback: string | undefined,
): string | undefined {
  if (raw === null) return undefined;
  return typeof raw === "string" ? raw.trim() || undefined : fallback;
}

function applyRouteConfigDetail(
  prev: RouteConfigState,
  detail: Record<string, unknown>,
): RouteConfigState {
  let outline = prev.outline;
  if (detail.outline === null) outline = undefined;
  else if (isOutlineConfig(detail.outline)) outline = detail.outline;
  return {
    readOnlyNotes:
      typeof detail.readOnlyNotes === "boolean"
        ? detail.readOnlyNotes
        : prev.readOnlyNotes,
    scopeCommentsByRevision:
      typeof detail.scopeCommentsByRevision === "boolean"
        ? detail.scopeCommentsByRevision
        : prev.scopeCommentsByRevision,
    suppressStatusPill:
      typeof detail.suppressStatusPill === "boolean"
        ? detail.suppressStatusPill
        : prev.suppressStatusPill,
    loadedRevision:
      typeof detail.round === "number" && Number.isFinite(detail.round)
        ? detail.round
        : prev.loadedRevision,
    outline,
    sendIntents: parseNextSendIntents(detail.sendIntents, prev.sendIntents),
    sendDisabledReason: parseNextSendDisabledReason(
      detail.sendDisabledReason,
      prev.sendDisabledReason,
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
  useEffect(() => {
    const onRouteChange = (event: Event): void => {
      const detail =
        event instanceof CustomEvent ? toRecord(event.detail) : null;
      if (!detail) return;
      if (detail.readOnlyNotes === true) onReadOnlyEnabled();
      setState((prev) => applyRouteConfigDetail(prev, detail));
    };
    const onOutlineUpdate = (event: Event): void => {
      const next: unknown = event instanceof CustomEvent ? event.detail : null;
      if (isOutlineConfig(next)) {
        setState((prev) => ({
          ...prev,
          outline: mergeLiveOutline(prev.outline, next),
        }));
      }
    };
    window.addEventListener("pair-overlay:route-changed", onRouteChange);
    window.addEventListener("pair-overlay:outline-updated", onOutlineUpdate);
    return (): void => {
      window.removeEventListener("pair-overlay:route-changed", onRouteChange);
      window.removeEventListener(
        "pair-overlay:outline-updated",
        onOutlineUpdate,
      );
    };
  }, [onReadOnlyEnabled]);
  return state;
}

const readSidebarOpenFromDom = (): boolean =>
  typeof document !== "undefined" &&
  document.documentElement.hasAttribute("data-pair-sidebar-open");

export function useSidebarOpenAttr(): "true" | undefined {
  const [open, setOpen] = useState(readSidebarOpenFromDom);
  useEffect(() => {
    const onToggle = (event: Event): void => {
      const detail =
        event instanceof CustomEvent ? toRecord(event.detail) : null;
      setOpen(
        typeof detail?.open === "boolean"
          ? detail.open
          : readSidebarOpenFromDom(),
      );
    };
    window.addEventListener("pair-overlay:sidebar-toggled", onToggle);
    return (): void =>
      window.removeEventListener("pair-overlay:sidebar-toggled", onToggle);
  }, []);
  return open ? "true" : undefined;
}
