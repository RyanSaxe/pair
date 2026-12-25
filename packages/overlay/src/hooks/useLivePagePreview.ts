/**
 * Live page preview for Search and Hubs: keeps the last three page frames warm
 * so revisiting one shows at once, and drives search highlights inside them.
 */
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { PageTheme } from "@ryansaxe/pair-protocol/page-theme";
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
import { buildCanonicalPreviewSrc } from "../workbench/workbenchModel.ts";
import { useWindowEvents } from "./events.ts";
import { useSingleTimer } from "./scheduling.ts";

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
