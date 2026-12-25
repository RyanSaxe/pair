/** Reading-pane hooks: theme, return key, search match stepping, versions. */
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  detectDocumentTheme,
  subscribeDocumentTheme,
  type PageTheme,
} from "@ryansaxe/pair-protocol/page-theme";
import {
  applyDomSearchHighlights,
  centerMatchInsideScroll,
  setActiveDomHighlight,
} from "../workbench/domHighlight.ts";
import { fetchPageVersions } from "../workbench/hubDataClient.ts";
import type {
  PageVersionEntry,
  WorkbenchPageItem,
} from "../workbench/workbenchModel.ts";
import { isPaneReturnSearchKey } from "../workbench/workbenchNav.ts";

export function useDocumentThemeState(): PageTheme {
  const [theme, setTheme] = useState<PageTheme>(detectDocumentTheme);
  useEffect(() => subscribeDocumentTheme(setTheme), []);
  return theme;
}

export function usePaneReturnKey(
  paneRef: RefObject<HTMLElement | null>,
  onReturnToSearch: (() => void) | undefined,
): void {
  useEffect(() => {
    const pane = paneRef.current;
    if (!pane || !onReturnToSearch) return undefined;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.isComposing || !isPaneReturnSearchKey(ev)) return;
      ev.preventDefault();
      ev.stopPropagation();
      ev.stopImmediatePropagation();
      onReturnToSearch();
    };
    pane.addEventListener("keydown", onKeyDown);
    return (): void => pane.removeEventListener("keydown", onKeyDown);
  }, [paneRef, onReturnToSearch]);
}

export function useDomSearchMatchStepper(opts: {
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly enabled: boolean;
  readonly itemKey: string;
  readonly query: string;
  readonly contentVersion: number;
  readonly matchStep?: { readonly seq: number; readonly delta: -1 | 1 };
  readonly onMatchStateChange?: (state: {
    readonly total: number;
    readonly active: number;
  }) => void;
}): void {
  const {
    scrollRef,
    enabled,
    itemKey,
    query,
    contentVersion,
    matchStep,
    onMatchStateChange,
  } = opts;
  const matchesRef = useRef({ total: 0, active: 0 });
  const lastSeqRef = useRef(matchStep?.seq ?? 0);
  const report = useEffectEvent((total: number, active: number): void => {
    matchesRef.current = { total, active };
    onMatchStateChange?.({ total, active });
  });
  const trimmed = query.trim();

  useEffect(() => {
    const el = scrollRef.current;
    if (!enabled || !el || !trimmed || !itemKey || contentVersion < 0) {
      matchesRef.current = { total: 0, active: 0 };
      if (enabled || !itemKey) report(0, 0);
      return undefined;
    }
    const { total, activeEl, cleanup } = applyDomSearchHighlights(
      el,
      trimmed,
      0,
    );
    report(total, 0);
    const rafId = window.requestAnimationFrame(() => {
      if (activeEl && el.isConnected) centerMatchInsideScroll(el, activeEl);
    });
    return (): void => {
      window.cancelAnimationFrame(rafId);
      cleanup();
    };
  }, [scrollRef, enabled, itemKey, trimmed, contentVersion]);

  useEffect(() => {
    if (!enabled || !matchStep || matchStep.seq === lastSeqRef.current) return;
    lastSeqRef.current = matchStep.seq;
    const el = scrollRef.current;
    const { total, active } = matchesRef.current;
    if (!el || total <= 0) return;
    const next = (active + matchStep.delta + total) % total;
    const activeEl = setActiveDomHighlight(el, next);
    if (activeEl) centerMatchInsideScroll(el, activeEl);
    report(total, next);
  }, [scrollRef, enabled, matchStep]);
}

export function usePageVersions(opts: {
  readonly item: WorkbenchPageItem;
  readonly targetBase: string;
  readonly latestRev: number;
  readonly hasPrevious: boolean;
  readonly proxy: boolean;
}): readonly PageVersionEntry[] {
  const { item, targetBase, latestRev, hasPrevious, proxy } = opts;
  const [versions, setVersions] = useState<PageVersionEntry[]>([]);
  useEffect(() => {
    if (proxy) return undefined;
    let active = true;
    void fetchPageVersions({ item, targetBase, latestRev, hasPrevious }).then(
      (entries) => {
        if (active) setVersions(entries);
      },
    );
    return (): void => {
      active = false;
    };
  }, [proxy, item, targetBase, latestRev, hasPrevious]);
  return proxy ? [] : versions;
}
