/**
 * Tracks the current normalized route pathname across browser navigation and
 * SPA history.pushState / history.replaceState transitions.
 */
import { useEffect, useState } from "react";
import { currentNormalizedRoute } from "../route.ts";

const routeListeners = new Set<() => void>();
let historyPatched = false;

function notifyRouteListeners(): void {
  for (const listener of routeListeners) listener();
}

function ensureHistoryPatched(): void {
  if (historyPatched || typeof window === "undefined") return;
  historyPatched = true;
  const origPush = window.history.pushState.bind(window.history);
  const origReplace = window.history.replaceState.bind(window.history);
  window.history.pushState = (
    data: unknown,
    unused: string,
    url?: string | URL | null,
  ): void => {
    origPush(data, unused, url);
    notifyRouteListeners();
  };
  window.history.replaceState = (
    data: unknown,
    unused: string,
    url?: string | URL | null,
  ): void => {
    origReplace(data, unused, url);
    notifyRouteListeners();
  };
}

export function useRoutePath(artifactId: string): string {
  const [route, setRoute] = useState<string>(() =>
    currentNormalizedRoute(artifactId),
  );

  useEffect(() => {
    ensureHistoryPatched();
    const sync = (): void => {
      const next = currentNormalizedRoute(artifactId);
      setRoute((prev) => (prev === next ? prev : next));
    };
    sync();
    routeListeners.add(sync);
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    return (): void => {
      routeListeners.delete(sync);
      window.removeEventListener("popstate", sync);
      window.removeEventListener("hashchange", sync);
    };
  }, [artifactId]);

  return route;
}
