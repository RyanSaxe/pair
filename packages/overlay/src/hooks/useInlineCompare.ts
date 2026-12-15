/**
 * React hook managing inline Compare mode: starts from URL query params
 * (?compare=N or ?compare_href=...), OutlinePopover direct calls, or the
 * decoupled `window` CustomEvent("pair:compare", { detail: { baseHref, baseLabel } }),
 * paints CSS Custom Highlights without mutating page DOM, scrolls to active
 * changes, and cleans up highlights + query params on exit.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { OverlayOutlineConfig } from "@ryansaxe/pair-protocol/overlay-types";
import {
  clearCompareHighlights,
  paintCompareHighlights,
  resolveInitialCompareParams,
  runInlineCompare,
  stripCompareQueryParams,
  type CompareChange,
  type CompareRequest,
} from "../inlineCompare.ts";

export interface InlineCompareController {
  readonly active: boolean;
  readonly loading: boolean;
  readonly baseLabel: string;
  readonly changes: readonly CompareChange[];
  readonly activeIndex: number;
  readonly startCompare: (req: CompareRequest) => void;
  readonly selectChange: (index: number) => void;
  readonly stepChange: (delta: 1 | -1) => void;
  readonly exitCompare: () => void;
}

interface CompareState {
  readonly active: boolean;
  readonly loading: boolean;
  readonly baseLabel: string;
  readonly changes: readonly CompareChange[];
  readonly activeIndex: number;
}

const IDLE_COMPARE: CompareState = {
  active: false,
  loading: false,
  baseLabel: "",
  changes: [],
  activeIndex: 0,
};

function scrollToChange(change: CompareChange | undefined): void {
  if (!change) return;
  try {
    change.el.scrollIntoView({ block: "center", behavior: "instant" });
  } catch {
    change.el.scrollIntoView();
  }
}

function parseCompareEventDetail(detail: unknown): CompareRequest | null {
  if (typeof detail !== "object" || detail === null) return null;
  const rawHref: unknown = Reflect.get(detail, "baseHref");
  if (typeof rawHref !== "string" || rawHref.trim().length === 0) return null;
  const rawLabel: unknown = Reflect.get(detail, "baseLabel");
  const baseLabel =
    typeof rawLabel === "string" && rawLabel.trim().length > 0
      ? rawLabel.trim()
      : "previous";
  return { baseHref: rawHref, baseLabel };
}

function initialCompareState(req: CompareRequest | null): CompareState {
  if (!req) return IDLE_COMPARE;
  return {
    active: true,
    loading: true,
    baseLabel: req.baseLabel,
    changes: [],
    activeIndex: 0,
  };
}

export function useInlineCompare(options: {
  readonly hostElement: HTMLElement;
  readonly outline?: OverlayOutlineConfig;
  readonly ignoreSelectors?: readonly string[];
}): InlineCompareController {
  const { hostElement, outline, ignoreSelectors } = options;
  const [initialReq] = useState<CompareRequest | null>(() =>
    resolveInitialCompareParams(window.location.search, outline),
  );
  const [state, setState] = useState<CompareState>(() =>
    initialCompareState(initialReq),
  );
  const initialStartedRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const runIdRef = useRef(0);
  const ignoreRef = useRef(ignoreSelectors);
  useEffect(() => {
    ignoreRef.current = ignoreSelectors;
  }, [ignoreSelectors]);

  const executeCompare = useCallback(
    (req: CompareRequest): void => {
      runIdRef.current += 1;
      const runId = runIdRef.current;
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      clearCompareHighlights();

      void runInlineCompare({
        baseHref: req.baseHref,
        hostElement,
        ignoreSelectors: ignoreRef.current,
        signal: ac.signal,
      })
        .then((changes) => {
          if (ac.signal.aborted || runIdRef.current !== runId) return;
          paintCompareHighlights(changes, 0);
          scrollToChange(changes[0]);
          setState({
            active: true,
            loading: false,
            baseLabel: req.baseLabel,
            changes,
            activeIndex: 0,
          });
        })
        .catch(() => {
          if (ac.signal.aborted || runIdRef.current !== runId) return;
          clearCompareHighlights();
          setState({
            active: true,
            loading: false,
            baseLabel: req.baseLabel,
            changes: [],
            activeIndex: 0,
          });
        });
    },
    [hostElement],
  );

  const startCompare = useCallback(
    (req: CompareRequest): void => {
      setState(initialCompareState(req));
      executeCompare(req);
    },
    [executeCompare],
  );

  const exitCompare = useCallback((): void => {
    runIdRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    clearCompareHighlights();
    stripCompareQueryParams();
    setState(IDLE_COMPARE);
  }, []);

  const selectChange = useCallback((index: number): void => {
    setState((prev) => {
      if (!prev.active || prev.changes.length === 0) return prev;
      const clamped = Math.max(0, Math.min(prev.changes.length - 1, index));
      paintCompareHighlights(prev.changes, clamped);
      scrollToChange(prev.changes[clamped]);
      return { ...prev, activeIndex: clamped };
    });
  }, []);

  const stepChange = useCallback((delta: 1 | -1): void => {
    setState((prev) => {
      if (!prev.active || prev.changes.length === 0) return prev;
      const len = prev.changes.length;
      const next = (prev.activeIndex + delta + len) % len;
      paintCompareHighlights(prev.changes, next);
      scrollToChange(prev.changes[next]);
      return { ...prev, activeIndex: next };
    });
  }, []);

  useEffect(() => {
    if (initialReq && !initialStartedRef.current) {
      initialStartedRef.current = true;
      executeCompare(initialReq);
    }
    return (): void => {
      abortRef.current?.abort();
      clearCompareHighlights();
    };
  }, [initialReq, executeCompare]);

  useEffect(() => {
    const onCompareEvent = (event: Event): void => {
      if (!(event instanceof CustomEvent)) return;
      const req = parseCompareEventDetail(event.detail);
      if (req) startCompare(req);
    };
    const onRouteChanged = (): void => {
      if (abortRef.current || state.active) {
        exitCompare();
      }
    };
    window.addEventListener("pair:compare", onCompareEvent);
    window.addEventListener("pair-overlay:route-changed", onRouteChanged);
    return (): void => {
      window.removeEventListener("pair:compare", onCompareEvent);
      window.removeEventListener("pair-overlay:route-changed", onRouteChanged);
    };
  }, [startCompare, exitCompare, state.active]);

  return {
    active: state.active,
    loading: state.loading,
    baseLabel: state.baseLabel,
    changes: state.changes,
    activeIndex: state.activeIndex,
    startCompare,
    selectChange,
    stepChange,
    exitCompare,
  };
}
