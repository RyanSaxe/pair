/**
 * SSR-safe media query helpers backed by window.matchMedia.
 */
import { useCallback, useSyncExternalStore } from "react";

function getMediaQueryList(query: string): MediaQueryList | null {
  return typeof window !== "undefined" &&
    typeof window.matchMedia === "function"
    ? window.matchMedia(query)
    : null;
}

export function prefersReducedMotion(): boolean {
  return (
    getMediaQueryList("(prefers-reduced-motion: reduce)")?.matches ?? false
  );
}

export function useCompactMedia(query = "(max-width: 640px)"): boolean {
  const subscribe = useCallback(
    (onStoreChange: () => void): (() => void) => {
      const mql = getMediaQueryList(query);
      if (!mql) return (): void => undefined;
      mql.addEventListener("change", onStoreChange);
      return (): void => mql.removeEventListener("change", onStoreChange);
    },
    [query],
  );
  const getSnapshot = useCallback(
    (): boolean => getMediaQueryList(query)?.matches ?? false,
    [query],
  );
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}
