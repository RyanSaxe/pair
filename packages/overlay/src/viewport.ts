/**
 * Shared browser viewport and pointer capability helpers used across overlay
 * layout, selection, and focus logic.
 */

export interface VisualBox {
  top: number;
  left: number;
  width: number;
  height: number;
  keyboardOpen: boolean;
}

export function isCoarsePointer(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches
  );
}

export const LANDSCAPE_MOBILE_MAX_HEIGHT_PX = 500;

export function isShortLandscapeTouchViewport(
  viewportHeight?: number,
): boolean {
  if (typeof window === "undefined") return false;
  const height = viewportHeight ?? window.innerHeight;
  return height <= LANDSCAPE_MOBILE_MAX_HEIGHT_PX && isCoarsePointer();
}

export function isCompactViewport(breakpoint = 720): boolean {
  if (typeof window === "undefined") return false;
  return window.innerWidth <= breakpoint || isCoarsePointer();
}

export function readVisualBox(): VisualBox {
  const vv = window.visualViewport;
  if (!vv) {
    return {
      top: 0,
      left: 0,
      width: window.innerWidth,
      height: window.innerHeight,
      keyboardOpen: false,
    };
  }
  return {
    top: Math.max(0, vv.offsetTop),
    left: Math.max(0, vv.offsetLeft),
    width: vv.width,
    height: vv.height,
    keyboardOpen: window.innerHeight - vv.height > 100,
  };
}
