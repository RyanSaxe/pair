import { preservePreviewSearch } from "../shared/routes.ts";
import { getInnerScrollPane } from "./dom.ts";
import { isRecord } from "./types.ts";

export interface ApplyOptions {
  readonly seq: number;
  readonly href: string;
  readonly history: "push" | "replace" | "keep";
  /** The same view again, so everything the reader set up stays in place. */
  readonly inPlace?: boolean;
  readonly popstate?: boolean;
  readonly fromHub?: boolean;
  readonly trustedGesture?: boolean;
}

function readHistoryEntry(): number {
  const state: unknown = window.history.state;
  return isRecord(state) && typeof state.pairEntry === "number"
    ? state.pairEntry
    : 0;
}

export function currentHref(): string {
  const { pathname, search, hash } = window.location;
  return `${pathname}${search}${hash}`;
}

/** Owns the address bar and the scroll position kept for each history entry. */
export function createViewHistory() {
  const scrollPositions = new Map<number, number>();
  let displayedEntry = readHistoryEntry();
  window.history.scrollRestoration = "manual";

  return {
    /** Moves the address to the view now shown, and returns its hash. */
    update(route: string, options: ApplyOptions): string {
      const dest = new URL(options.href, window.location.origin);
      const search = preservePreviewSearch(dest.search, window.location.search);
      const target = `${route}${search}${dest.hash}`;
      if (target === currentHref() || options.history === "keep") {
        return dest.hash;
      }
      const isPush = options.history === "push";
      if (isPush) displayedEntry = readHistoryEntry() + 1;
      const state = { route, pairEntry: displayedEntry };
      if (isPush) window.history.pushState(state, "", target);
      else window.history.replaceState(state, "", target);
      return dest.hash;
    },
    /** Remembers where the reader was, and returns how to settle the new view. */
    trackScroll(options: ApplyOptions): () => void {
      const previous = getInnerScrollPane()?.scrollTop ?? window.scrollY;
      scrollPositions.set(displayedEntry, previous);
      if (options.popstate) displayedEntry = readHistoryEntry();
      return (): void => {
        if (options.href.includes("#") && !options.inPlace) return;
        let top = 0;
        if (options.inPlace) top = previous;
        else if (options.popstate) {
          top = scrollPositions.get(displayedEntry) ?? 0;
        }
        const pane = getInnerScrollPane();
        if (pane) pane.scrollTop = top;
        else window.scrollTo(0, top);
      };
    },
  };
}
