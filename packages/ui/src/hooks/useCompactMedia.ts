/**
 * SSR-safe React hook tracking a CSS media query via window.matchMedia
 * backed by useSyncExternalStore.
 */
import { useCallback, useSyncExternalStore } from "react";

function getMediaQueryList(query: string): MediaQueryList | null {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return null;
  }
  return window.matchMedia(query);
}

function getServerSnapshot(): boolean {
  return false;
}

export function useCompactMedia(query = "(max-width: 640px)"): boolean {
  const subscribe = useCallback(
    (onStoreChange: () => void): (() => void) => {
      const mql = getMediaQueryList(query);
      if (!mql) return (): void => undefined;
      mql.addEventListener("change", onStoreChange);
      return (): void => {
        mql.removeEventListener("change", onStoreChange);
      };
    },
    [query],
  );

  const getSnapshot = useCallback(
    (): boolean => getMediaQueryList(query)?.matches ?? false,
    [query],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
