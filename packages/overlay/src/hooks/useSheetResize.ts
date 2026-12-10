/**
 * Drag-to-resize and full-screen toggle state for the Floating Command Sheet.
 * Persists custom width/height in localStorage without mutating geometry during
 * typing, tab switching, or accordion expansion.
 */
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { useCallback, useState } from "react";
import { isCompactViewport } from "../viewport.ts";

export type ResizeEdge = "r" | "l" | "b" | "br" | "bl";

interface SheetSize {
  w: number;
  h: number;
}

const STORAGE_KEY = "pair-mcp:sheet-size";
const MIN_W = 420;
const MIN_H = 380;

function readStoredSheetSize(): SheetSize | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const w = Reflect.get(parsed, "w");
    const h = Reflect.get(parsed, "h");
    if (typeof w !== "number" || typeof h !== "number") return null;
    if (!Number.isFinite(w) || !Number.isFinite(h)) return null;
    return { w: Math.round(w), h: Math.round(h) };
  } catch {
    return null;
  }
}

function writeStoredSheetSize(size: SheetSize): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(size));
  } catch {
    // Ignore restricted storage frames
  }
}

function clampSheetSize(w: number, h: number): SheetSize {
  const maxW = Math.max(MIN_W, window.innerWidth - 24);
  const maxH = Math.max(MIN_H, window.innerHeight - 72);
  return {
    w: Math.round(Math.min(maxW, Math.max(MIN_W, w))),
    h: Math.round(Math.min(maxH, Math.max(MIN_H, h))),
  };
}

export function useSheetResize(dialogRef: { current: HTMLElement | null }): {
  style: CSSProperties | undefined;
  fullscreen: boolean;
  toggleFullscreen: () => void;
  startResize: (
    edge: ResizeEdge,
    event: ReactPointerEvent<HTMLElement>,
  ) => void;
} {
  const [size, setSize] = useState<SheetSize | null>(() =>
    readStoredSheetSize(),
  );
  const [fullscreen, setFullscreen] = useState(false);

  const toggleFullscreen = useCallback((): void => {
    setFullscreen((prev) => !prev);
  }, []);

  const startResize = useCallback(
    (edge: ResizeEdge, event: ReactPointerEvent<HTMLElement>): void => {
      if (event.button !== 0 || isCompactViewport()) return;
      const el = dialogRef.current;
      if (!el) return;
      event.preventDefault();
      event.stopPropagation();
      setFullscreen(false);
      const rect = el.getBoundingClientRect();
      const startX = event.clientX;
      const startY = event.clientY;
      let latest: SheetSize = {
        w: Math.round(rect.width),
        h: Math.round(rect.height),
      };

      const onMove = (ev: PointerEvent): void => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        const hasRight = edge === "r" || edge === "br";
        const hasLeft = edge === "l" || edge === "bl";
        const hasBottom = edge === "b" || edge === "br" || edge === "bl";
        let nextW = rect.width;
        if (hasRight) nextW = rect.width + dx * 2;
        else if (hasLeft) nextW = rect.width - dx * 2;
        const nextH = hasBottom ? rect.height + dy : rect.height;
        latest = clampSheetSize(nextW, nextH);
        setSize(latest);
      };

      const onUp = (): void => {
        window.removeEventListener("pointermove", onMove, true);
        window.removeEventListener("pointerup", onUp, true);
        window.removeEventListener("pointercancel", onUp, true);
        writeStoredSheetSize(latest);
      };

      window.addEventListener("pointermove", onMove, true);
      window.addEventListener("pointerup", onUp, true);
      window.addEventListener("pointercancel", onUp, true);
    },
    [dialogRef],
  );

  if (isCompactViewport()) {
    return {
      style: undefined,
      fullscreen: false,
      toggleFullscreen,
      startResize,
    };
  }
  if (fullscreen) {
    return {
      style: {
        width: "min(1160px, calc(100vw - 32px))",
        height: "calc(100vh - 56px)",
        maxWidth: "calc(100vw - 32px)",
        maxHeight: "calc(100vh - 56px)",
      },
      fullscreen,
      toggleFullscreen,
      startResize,
    };
  }
  if (!size) {
    return { style: undefined, fullscreen, toggleFullscreen, startResize };
  }
  const clamped = clampSheetSize(size.w, size.h);
  return {
    style: {
      width: `${clamped.w}px`,
      height: `${clamped.h}px`,
      maxWidth: "calc(100vw - 24px)",
      maxHeight: "calc(100vh - 72px)",
    },
    fullscreen,
    toggleFullscreen,
    startResize,
  };
}
