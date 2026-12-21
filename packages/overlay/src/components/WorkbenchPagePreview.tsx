/**
 * Warm 3-frame 1:1 live page preview for CommandSheet / Search.
 * Mirrors Pair 0.6's fast search preview: keeps up to 3 recently visited pages
 * warm in hidden iframes for instant arrow-key switching, debounces uncached
 * loads by 65ms, shows a thin top loading bar while an uncached frame loads,
 * holds the previous frame on screen until the new one is ready, and signals
 * the embedded previewBridge to scroll to and highlight the active match.
 */
import type { ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import {
  PREVIEW_ESCAPE_MSG,
  PREVIEW_HIGHLIGHT_MSG,
  PREVIEW_READY_MSG,
  type PreviewHighlightMessage,
} from "../previewBridge.ts";

const MAX_WARM_FRAMES = 3;
const UNCACHED_DEBOUNCE_MS = 65;
const LOAD_REVEAL_FALLBACK_MS = 350;

interface WarmFrameEntry {
  readonly key: string;
  readonly src: string;
  readonly title: string;
}

export function buildCanonicalPreviewSrc(
  href: string,
  theme?: "light" | "dark",
): string {
  const [base = href] = href.split("#", 2);
  const sep = base.includes("?") ? "&" : "?";
  const themePart = theme ? `&__pair_theme=${theme}` : "";
  return `${base}${sep}__pair_preview=1${themePart}`;
}

function touchWarmCache(
  prev: readonly WarmFrameEntry[],
  next: WarmFrameEntry,
): WarmFrameEntry[] {
  const existing = prev.find((f) => f.key === next.key);
  if (existing) {
    return [...prev.filter((f) => f.key !== next.key), existing];
  }
  const appended = [...prev, next];
  return appended.length > MAX_WARM_FRAMES
    ? appended.slice(appended.length - MAX_WARM_FRAMES)
    : appended;
}

function sendHighlightToFrame(
  iframe: HTMLIFrameElement | null | undefined,
  msg: PreviewHighlightMessage,
): void {
  const win = iframe?.contentWindow;
  if (!win) return;
  try {
    win.postMessage(msg, "*");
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

function isPreviewMessageOfType(data: unknown, expected: string): boolean {
  return (
    typeof data === "object" &&
    data !== null &&
    Reflect.get(data, "type") === expected
  );
}

function isReadyForActiveRequest(
  event: MessageEvent,
  activeRequest: { readonly key: string; readonly id: number },
  refs: ReadonlyMap<string, HTMLIFrameElement>,
): boolean {
  const reqIdVal = Reflect.get(event.data, "requestId");
  if (typeof reqIdVal === "number" && reqIdVal === activeRequest.id) {
    return true;
  }
  const activeWin = refs.get(activeRequest.key)?.contentWindow ?? null;
  return activeWin !== null && activeWin === event.source;
}

export interface WorkbenchPagePreviewProps {
  readonly href: string;
  readonly title: string;
  readonly theme: "light" | "dark";
  readonly searchText: string;
  readonly snippet?: string;
  readonly onReturnToSearch?: () => void;
}

export function WorkbenchPagePreview(
  props: WorkbenchPagePreviewProps,
): ReactElement {
  const {
    href,
    title,
    theme,
    searchText,
    snippet = "",
    onReturnToSearch,
  } = props;
  const targetSrc = buildCanonicalPreviewSrc(href, theme);
  const targetKey = targetSrc;
  const [frames, setFrames] = useState<WarmFrameEntry[]>(() => [
    { key: targetKey, src: targetSrc, title },
  ]);
  const [loadedKeys, setLoadedKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [shownKey, setShownKey] = useState<string>("");

  const iframeRefs = useRef<Map<string, HTMLIFrameElement>>(new Map());
  const loadedKeysRef = useRef<Set<string>>(new Set());
  const requestSeqRef = useRef<number>(0);
  const activeRequestRef = useRef<{ key: string; id: number }>({
    key: targetKey,
    id: 0,
  });
  const revealFallbackRef = useRef<number | null>(null);
  const latestSearchRef = useRef<{ query: string; snippet: string }>({
    query: searchText,
    snippet,
  });
  const onReturnRef = useRef(onReturnToSearch);

  useEffect(() => {
    latestSearchRef.current = { query: searchText, snippet };
    onReturnRef.current = onReturnToSearch;
  }, [searchText, snippet, onReturnToSearch]);

  // Switch immediately if already warm; debounce uncached loads by 65ms so
  // fast ArrowDown/ArrowUp scans skip intermediate pages.
  useEffect(() => {
    if (revealFallbackRef.current !== null) {
      window.clearTimeout(revealFallbackRef.current);
      revealFallbackRef.current = null;
    }
    const isWarm = loadedKeysRef.current.has(targetKey);
    const delay = isWarm ? 0 : UNCACHED_DEBOUNCE_MS;
    const timer = window.setTimeout(() => {
      const reqId = (requestSeqRef.current += 1);
      activeRequestRef.current = { key: targetKey, id: reqId };
      setFrames((prev) =>
        touchWarmCache(prev, { key: targetKey, src: targetSrc, title }),
      );
      if (loadedKeysRef.current.has(targetKey)) {
        setShownKey(targetKey);
        sendHighlightToFrame(iframeRefs.current.get(targetKey), {
          type: PREVIEW_HIGHLIGHT_MSG,
          requestId: reqId,
          query: latestSearchRef.current.query,
          snippet: latestSearchRef.current.snippet,
        });
      }
    }, delay);
    return (): void => {
      window.clearTimeout(timer);
    };
  }, [targetKey, targetSrc, title]);

  // Re-highlight in place when the search query or snippet changes on an
  // already-loaded warm frame (zero iframe reload).
  useEffect(() => {
    if (!loadedKeys.has(targetKey)) return;
    const reqId = (requestSeqRef.current += 1);
    activeRequestRef.current = { key: targetKey, id: reqId };
    sendHighlightToFrame(iframeRefs.current.get(targetKey), {
      type: PREVIEW_HIGHLIGHT_MSG,
      requestId: reqId,
      query: searchText,
      snippet,
    });
  }, [searchText, snippet, targetKey, loadedKeys]);

  // Listen for ready / Escape messages from embedded preview frames.
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      if (!isKnownPreviewFrame(event.source, iframeRefs.current)) return;
      if (isPreviewMessageOfType(event.data, PREVIEW_ESCAPE_MSG)) {
        onReturnRef.current?.();
        return;
      }
      if (!isPreviewMessageOfType(event.data, PREVIEW_READY_MSG)) return;
      if (
        !isReadyForActiveRequest(
          event,
          activeRequestRef.current,
          iframeRefs.current,
        )
      ) {
        return;
      }
      if (revealFallbackRef.current !== null) {
        window.clearTimeout(revealFallbackRef.current);
        revealFallbackRef.current = null;
      }
      const readyKey = activeRequestRef.current.key;
      loadedKeysRef.current.add(readyKey);
      setLoadedKeys((prev) =>
        prev.has(readyKey) ? prev : new Set([...prev, readyKey]),
      );
      setShownKey(readyKey);
    };
    window.addEventListener("message", onMessage);
    return (): void => {
      window.removeEventListener("message", onMessage);
      if (revealFallbackRef.current !== null) {
        window.clearTimeout(revealFallbackRef.current);
        revealFallbackRef.current = null;
      }
    };
  }, []);

  const handleFrameLoad = (entryKey: string): void => {
    loadedKeysRef.current.add(entryKey);
    setLoadedKeys((prev) =>
      prev.has(entryKey) ? prev : new Set([...prev, entryKey]),
    );
    if (entryKey !== activeRequestRef.current.key) return;
    const reqId = (requestSeqRef.current += 1);
    activeRequestRef.current = { key: entryKey, id: reqId };
    sendHighlightToFrame(iframeRefs.current.get(entryKey), {
      type: PREVIEW_HIGHLIGHT_MSG,
      requestId: reqId,
      query: latestSearchRef.current.query,
      snippet: latestSearchRef.current.snippet,
    });
    if (revealFallbackRef.current !== null) {
      window.clearTimeout(revealFallbackRef.current);
    }
    revealFallbackRef.current = window.setTimeout(() => {
      revealFallbackRef.current = null;
      if (activeRequestRef.current.key === entryKey) {
        setShownKey(entryKey);
      }
    }, LOAD_REVEAL_FALLBACK_MS);
  };

  const loading = shownKey !== targetKey || !loadedKeys.has(targetKey);

  return (
    <div
      className="cw-live-preview"
      data-loading={loading ? "true" : undefined}
    >
      <div className="cw-preview-progress" aria-hidden={!loading} />
      {frames.map((frame) => {
        const isShown = frame.key === shownKey && loadedKeys.has(frame.key);
        return (
          <iframe
            key={frame.key}
            ref={(el) => {
              if (el) iframeRefs.current.set(frame.key, el);
              else iframeRefs.current.delete(frame.key);
            }}
            src={frame.src}
            title={`${frame.title} preview`}
            className="cw-live-preview-frame"
            data-active={isShown ? "true" : undefined}
            sandbox="allow-scripts"
            onLoad={() => handleFrameLoad(frame.key)}
          />
        );
      })}
    </div>
  );
}
