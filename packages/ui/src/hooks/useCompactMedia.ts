/**
 * SSR-safe React hook tracking a CSS media query via window.matchMedia.
 */
import { useEffect, useState } from "react";

function matchesMedia(query: string): boolean {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return false;
  }
  return window.matchMedia(query).matches;
}

export function useCompactMedia(query = "(max-width: 640px)"): boolean {
  const [matches, setMatches] = useState<boolean>(() => matchesMedia(query));

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return undefined;
    }
    const mql = window.matchMedia(query);
    const update = (): void => setMatches(mql.matches);
    update();
    mql.addEventListener("change", update);
    return (): void => {
      mql.removeEventListener("change", update);
    };
  }, [query]);

  return matches;
}
