/**
 * Synchronizes an embedded rich-reply iframe's auto-measured height and live
 * light/dark theme via postMessage with zero host DOM pollution, caching
 * measured heights across mounts so reopened replies open at final height.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  type RefObject,
} from "react";
import { OVERLAY_THEME_CHANGED_EVENT } from "../overlayPresentation.ts";

const INITIAL_FRAME_HEIGHT = 48;
const MAX_FRAME_HEIGHT = 2400;
const MAX_CACHE_ENTRIES = 200;
const WIDTH_TOLERANCE_PX = 24;
const LOAD_REVEAL_FALLBACK_MS = 280;
const MOUNT_REVEAL_FALLBACK_MS = 1200;

interface CachedFrameSize {
  readonly height: number;
  readonly width: number;
}

interface ReplyFrameState {
  readonly frameId: string;
  readonly height: number;
  readonly measured: boolean;
  readonly revealed: boolean;
}

const frameHeightCache = new Map<string, CachedFrameSize>();

function readCachedFrame(frameId: string): CachedFrameSize | null {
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
  if (frameHeightCache.size > MAX_CACHE_ENTRIES) {
    const oldest = frameHeightCache.keys().next().value;
    if (typeof oldest === "string") frameHeightCache.delete(oldest);
  }
}

function initialStateForFrame(frameId: string): ReplyFrameState {
  const cached = readCachedFrame(frameId);
  if (!cached) {
    return {
      frameId,
      height: INITIAL_FRAME_HEIGHT,
      measured: false,
      revealed: false,
    };
  }
  return {
    frameId,
    height: cached.height,
    measured: true,
    revealed: true,
  };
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
  const [state, setState] = useState<ReplyFrameState>(() =>
    initialStateForFrame(frameId),
  );

  const effective =
    state.frameId === frameId ? state : initialStateForFrame(frameId);
  if (state.frameId !== frameId) {
    setState(effective);
  }

  useLayoutEffect(() => {
    const width = Math.round(iframeRef.current?.clientWidth ?? 0);
    const cached = readCachedFrame(frameId);
    if (
      cached &&
      width > 0 &&
      cached.width > 0 &&
      Math.abs(cached.width - width) > WIDTH_TOLERANCE_PX
    ) {
      // Container width changed since last measurement; keep the cached height
      // as a close starting estimate while waiting for a fresh measurement.
      setState((prev) =>
        prev.frameId === frameId && prev.measured
          ? { ...prev, measured: false }
          : prev,
      );
    }

    const onMessage = (event: MessageEvent): void => {
      const data: unknown = event.data;
      if (typeof data !== "object" || data === null) return;
      if (Reflect.get(data, "type") !== "pair-reply-height") return;
      if (Reflect.get(data, "frameId") !== frameId) return;
      const raw: unknown = Reflect.get(data, "height");
      if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return;
      const clamped = Math.min(MAX_FRAME_HEIGHT, Math.max(24, Math.ceil(raw)));
      const liveWidth = Math.round(iframeRef.current?.clientWidth ?? 0);
      writeCachedFrame(frameId, clamped, liveWidth);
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
    }, MOUNT_REVEAL_FALLBACK_MS);
    return (): void => window.clearTimeout(timer);
  }, [effective.revealed, frameId]);

  const onLoaded = useCallback((): void => {
    window.setTimeout(() => {
      setState((prev) =>
        prev.frameId === frameId && !prev.revealed
          ? { ...prev, revealed: true }
          : prev,
      );
    }, LOAD_REVEAL_FALLBACK_MS);
  }, [frameId]);

  useEffect(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage({ type: "pair-reply-theme", theme }, "*");
  }, [iframeRef, theme]);

  useEffect(() => {
    const onThemeChange = (event: Event): void => {
      const detail: unknown =
        event instanceof CustomEvent ? event.detail : null;
      if (typeof detail !== "object" || detail === null) return;
      const themeCss: unknown = Reflect.get(detail, "themeCss");
      if (typeof themeCss !== "string" || !themeCss.trim()) return;
      const win = iframeRef.current?.contentWindow;
      if (!win) return;
      win.postMessage({ type: "pair-reply-theme", theme, themeCss }, "*");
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
