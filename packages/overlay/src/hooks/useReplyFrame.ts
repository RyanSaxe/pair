/** Height, reveal, and theme sync for a sandboxed rich-reply iframe. */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  type RefObject,
} from "react";
import { readFiniteNumber, toRecord } from "../lib/decode.ts";
import { OVERLAY_THEME_CHANGED_EVENT } from "../store/overlayTheme.ts";
import { readEventDetail } from "./events.ts";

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
    measured: effective.measured,
    revealed: effective.revealed,
    onLoaded,
  };
}
