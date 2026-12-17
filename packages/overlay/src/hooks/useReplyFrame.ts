/**
 * Synchronizes an embedded rich-reply iframe's auto-measured height and live
 * light/dark theme via postMessage with zero host DOM pollution.
 */
import { useEffect, useLayoutEffect, useState, type RefObject } from "react";

const INITIAL_FRAME_HEIGHT = 48;
const MAX_FRAME_HEIGHT = 2400;

export function useReplyFrame(
  iframeRef: RefObject<HTMLIFrameElement | null>,
  frameId: string,
  theme: "light" | "dark",
): { height: number; measured: boolean } {
  const [state, setState] = useState({
    height: INITIAL_FRAME_HEIGHT,
    measured: false,
  });

  useLayoutEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const data: unknown = event.data;
      if (typeof data !== "object" || data === null) return;
      if (Reflect.get(data, "type") !== "pair-reply-height") return;
      if (Reflect.get(data, "frameId") !== frameId) return;
      const raw: unknown = Reflect.get(data, "height");
      if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return;
      const clamped = Math.min(MAX_FRAME_HEIGHT, Math.max(24, Math.ceil(raw)));
      setState((prev) =>
        prev.measured && prev.height === clamped
          ? prev
          : { height: clamped, measured: true },
      );
    };
    window.addEventListener("message", onMessage);
    return (): void => window.removeEventListener("message", onMessage);
  }, [frameId]);

  useEffect(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage({ type: "pair-reply-theme", theme }, "*");
  }, [iframeRef, theme]);

  return state;
}
