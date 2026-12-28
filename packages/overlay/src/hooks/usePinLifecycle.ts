import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import {
  OVERLAY_HOST_ID,
  subscribeDocumentAttributes,
  subscribeHostMutations,
} from "../lib/dom.ts";
import { scrollAnchorIfOffscreen } from "../store/anchorReveal.ts";
import {
  isCoarsePointer,
  readLayoutViewportSize,
  readVisualViewport,
  subscribeVisualViewport,
} from "../viewport.ts";
import {
  applyDomSearchHighlights,
  centerMatchInsideScroll,
} from "../workbench/workbenchModel.ts";
import {
  activeElementInRoot,
  observeResizeFrame,
  useWindowEvents,
} from "./useDomPrimitives.ts";
import { isReplyEscapeMessage } from "./threadScroll.ts";
import { afterFirstPaint } from "./surfaceMotion.ts";
import type { MarkCluster } from "../pins/markGeometry.ts";
import {
  clusterKeyOf,
  initialPinPresence,
  nextPinPresenceState,
  type HighlightSyncInput,
  type PinEngine,
  type PinPresenceState,
} from "../pins/pinEngine.ts";

export function captureExternalFocus(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !active.isConnected) return null;
  if (active === document.body || active === document.documentElement) {
    return null;
  }
  if (active.id === OVERLAY_HOST_ID) {
    const inner = active.shadowRoot?.activeElement;
    return inner instanceof HTMLElement && inner.isConnected ? inner : null;
  }
  return active;
}

const shouldRestoreExternalFocus = (): boolean => {
  if (typeof document === "undefined") return false;
  const cur = document.activeElement;
  return (
    cur === null ||
    cur === document.body ||
    cur === document.documentElement ||
    cur.id === OVERLAY_HOST_ID
  );
};

export function usePopoverLifecycle(opts: {
  readonly dialogRef: RefObject<HTMLDialogElement | null>;
  readonly suppressComposerFocus: boolean;
  readonly prevExternalFocus: HTMLElement | null;
  readonly anchorHidden: boolean;
  readonly anchor: Anchor;
  readonly onEscape?: () => void;
}): void {
  const {
    dialogRef,
    suppressComposerFocus,
    prevExternalFocus,
    anchorHidden,
    anchor,
  } = opts;
  const prevHiddenRef = useRef(anchorHidden);
  const handleEscape = useEffectEvent(() => opts.onEscape?.());

  useEffect(() => {
    if (suppressComposerFocus) {
      dialogRef.current?.focus({ preventScroll: true });
    }
  }, [suppressComposerFocus, dialogRef]);

  useEffect(
    () => (): void => {
      if (prevExternalFocus?.isConnected && shouldRestoreExternalFocus()) {
        prevExternalFocus.focus({ preventScroll: true });
      }
    },
    [prevExternalFocus],
  );

  useEffect(() => {
    if (prevHiddenRef.current && !anchorHidden) scrollAnchorIfOffscreen(anchor);
    prevHiddenRef.current = anchorHidden;
  }, [anchorHidden, anchor]);

  useWindowEvents(["message"], (event) => {
    if (!(event instanceof MessageEvent) || !isReplyEscapeMessage(event.data)) {
      return;
    }
    const dialog = dialogRef.current;
    if (!dialog || !event.source) return;
    for (const frame of dialog.querySelectorAll("iframe")) {
      if (frame.contentWindow === event.source) {
        handleEscape();
        return;
      }
    }
  });
}

export function useThreadSearchHighlight(
  scrollRef: RefObject<HTMLDivElement | null>,
  highlightQuery: string,
  messageCount: number,
): void {
  const centeredQueryRef = useRef<string | null>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !highlightQuery || messageCount === 0) {
      centeredQueryRef.current = null;
      return undefined;
    }
    const { activeEl, cleanup } = applyDomSearchHighlights(
      el,
      highlightQuery,
      0,
    );
    let rafId = 0;
    let timerId = 0;
    if (activeEl && centeredQueryRef.current !== highlightQuery) {
      centeredQueryRef.current = highlightQuery;
      const center = (): void => {
        if (el.isConnected) centerMatchInsideScroll(el, activeEl);
      };
      rafId = window.requestAnimationFrame(center);
      timerId = window.setTimeout(center, 90);
    }
    return (): void => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
      cleanup();
    };
  }, [scrollRef, highlightQuery, messageCount]);
}

export function useFinePointerFocus(
  inputRef: RefObject<HTMLInputElement | null>,
): void {
  useEffect(() => {
    if (!isCoarsePointer()) inputRef.current?.focus({ preventScroll: true });
  }, [inputRef]);
}

type PickerSide = "above" | "below";

function positionPickerDialog(
  panel: HTMLDialogElement,
  anchor: HTMLButtonElement,
  lockedSide: PickerSide | null,
): PickerSide {
  const box = readVisualViewport();
  const rect = anchor.getBoundingClientRect();
  const baseMaxH = Math.min(296, Math.max(160, box.height - 16));
  const spaceBelow = box.top + box.height - 8 - (rect.bottom + 6);
  const spaceAbove = rect.top - 6 - (box.top + 8);
  const panelH = Math.min(panel.offsetHeight || baseMaxH, baseMaxH);
  const side: PickerSide =
    lockedSide ??
    (spaceBelow >= panelH || spaceBelow >= spaceAbove ? "below" : "above");
  const maxH = Math.min(
    baseMaxH,
    Math.max(120, Math.floor(side === "below" ? spaceBelow : spaceAbove)),
  );
  panel.style.maxHeight = `${maxH}px`;
  panel.style.maxWidth = `${Math.max(160, box.width - 16)}px`;
  const panelW = panel.offsetWidth;
  panel.style.left = `${Math.max(box.left + 8, Math.min(rect.right - panelW, box.left + box.width - 8 - panelW))}px`;
  panel.dataset.side = side;
  if (side === "above") {
    const bottomEdge = Math.min(box.top + box.height - 8, rect.top - 6);
    panel.style.top = "auto";
    panel.style.bottom = `${Math.max(8, readLayoutViewportSize().height - bottomEdge)}px`;
    return side;
  }
  const top = Math.max(
    box.top + 8,
    Math.min(
      rect.bottom + 6,
      box.top + box.height - 8 - Math.min(panel.offsetHeight, maxH),
    ),
  );
  panel.style.bottom = "auto";
  panel.style.top = `${top}px`;
  return side;
}

export function useEmojiPickerPosition(
  pickerRef: RefObject<HTMLDialogElement | null>,
  anchorRef: RefObject<HTMLButtonElement | null>,
  open = true,
): void {
  const sideRef = useRef<PickerSide | null>(null);

  useLayoutEffect(() => {
    const panel = pickerRef.current;
    if (!panel) return undefined;
    try {
      if (typeof panel.showPopover === "function") panel.showPopover();
    } catch {
      // Fallback when Popover API is unavailable
    }
    return (): void => {
      sideRef.current = null;
      try {
        if (
          typeof panel.hidePopover === "function" &&
          panel.matches(":popover-open")
        ) {
          panel.hidePopover();
        }
      } catch {
        // Ignore already-closed popover
      }
    };
  }, [pickerRef]);

  useLayoutEffect(() => {
    const panel = pickerRef.current;
    const anchor = anchorRef.current;
    if (!panel || !anchor || !open) return undefined;
    const position = (): void => {
      sideRef.current = positionPickerDialog(panel, anchor, sideRef.current);
    };
    position();
    const root = panel.getRootNode();
    if (isCoarsePointer()) {
      const active = activeElementInRoot(panel);
      if (
        active &&
        (active === anchor || active === panel || panel.contains(active))
      ) {
        active.blur();
      }
    } else {
      panel.querySelector("input")?.focus({ preventScroll: true });
    }
    const unsubVv = subscribeVisualViewport(() => {
      sideRef.current = null;
      position();
    });
    const stopResize = observeResizeFrame([panel], position);
    const abort = new AbortController();
    const scrollOpts = { capture: true, passive: true, signal: abort.signal };
    root.addEventListener("scroll", position, scrollOpts);
    window.addEventListener("scroll", position, scrollOpts);
    return (): void => {
      unsubVv();
      stopResize();
      abort.abort();
    };
  }, [pickerRef, anchorRef, open]);
}

// ── Shared host layout watcher (pins + popover layout tick) ──

const LAYOUT_ROOT_ATTRS = [
  "style",
  "data-page-full",
  "data-edge-drag",
] as const;
const LAYOUT_BODY_ATTRS = [
  "data-wrap",
  "aria-selected",
  "open",
  "hidden",
  "style",
  "class",
  "aria-hidden",
] as const;

function subscribeHostLayout(
  onLayout: () => void,
  onBody: () => void,
): () => void {
  const unsubRoot = subscribeDocumentAttributes(LAYOUT_ROOT_ATTRS, onLayout);
  const unsubBody = subscribeHostMutations(onBody, {
    scope: "body",
    types: ["childList", "attributes"],
    attributes: LAYOUT_BODY_ATTRS,
  });
  const bodyChildren = Array.from(document.body.children).filter(
    (c): c is HTMLElement =>
      c instanceof HTMLElement && c.id !== OVERLAY_HOST_ID,
  );
  const unsubResize = observeResizeFrame(bodyChildren, onLayout);
  return (): void => {
    unsubRoot();
    unsubBody();
    unsubResize();
  };
}

// ── Pin & Highlight Engine lifecycle ──

export function usePinEngineLifecycle(
  engine: PinEngine,
  options: HighlightSyncInput & { readonly visible: boolean },
): void {
  const {
    notes,
    threads,
    activeId,
    hoveredId,
    currentRoute,
    artifactId,
    visible,
  } = options;
  const checkSticky = useEffectEvent(() =>
    engine.checkStickyOnScroll(notes, threads),
  );

  useEffect(() => {
    engine.resetSticky();
    engine.syncHighlights({
      notes,
      threads,
      activeId,
      hoveredId,
      currentRoute,
      artifactId,
    });
  }, [engine, notes, threads, activeId, hoveredId, currentRoute, artifactId]);

  const hasItems = notes.length > 0 || threads.length > 0;
  useEffect(() => {
    if (!hasItems) return undefined;
    return subscribeHostMutations(() => engine.scheduleHighlightRepaint(), {
      scope: "body",
      types: ["childList", "characterData"],
    });
  }, [engine, hasItems]);

  const pinsActive = hasItems && visible;
  useEffect(() => {
    if (!pinsActive) return undefined;
    const host = document.getElementById(OVERLAY_HOST_ID);
    const unsubLayout = subscribeHostLayout(
      () => engine.bumpOnce(),
      () => engine.pulseMotion(),
    );
    const abort = new AbortController();
    const { signal } = abort;
    const fromHost = (ev: Event): boolean =>
      host !== null && ev.target instanceof Node && host.contains(ev.target);
    for (const name of ["click", "transitionrun", "animationstart"]) {
      document.addEventListener(
        name,
        (ev) => {
          if (!fromHost(ev)) engine.pulseMotion();
        },
        { capture: true, signal },
      );
    }
    for (const name of ["transitionend", "animationend"]) {
      document.addEventListener(
        name,
        (ev) => {
          if (!fromHost(ev)) engine.bumpOnce();
        },
        { capture: true, signal },
      );
    }
    window.addEventListener("resize", () => engine.bumpOnce(), {
      passive: true,
      signal,
    });
    window.addEventListener("scroll", () => checkSticky(), {
      passive: true,
      capture: true,
      signal,
    });
    return (): void => {
      unsubLayout();
      abort.abort();
      engine.stop();
    };
  }, [engine, pinsActive]);
}

interface PinPresenceEntry {
  readonly key: string;
  readonly cluster: MarkCluster;
  readonly phase: "entering" | "open" | "exiting";
}

const PIN_EXIT_MS = 180;

export function usePinClusterPresence(opts: {
  readonly clusters: readonly MarkCluster[];
  readonly routeKey: string;
  readonly keyForId?: (id: string) => string;
}): readonly PinPresenceEntry[] {
  const { clusters, routeKey, keyForId } = opts;
  const [clusterCache] = useState(() => {
    let map = new Map<string, MarkCluster>();
    return {
      read: (): ReadonlyMap<string, MarkCluster> => map,
      write: (
        next: readonly MarkCluster[],
        keyFn?: (id: string) => string,
      ): void => {
        map = new Map(next.map((c) => [clusterKeyOf(c, keyFn), c]));
      },
    };
  });
  const [state, setState] = useState<PinPresenceState<MarkCluster>>(() =>
    initialPinPresence(clusters, routeKey, keyForId),
  );
  const synced = nextPinPresenceState(state, {
    clusters,
    prevClusters: clusterCache.read(),
    routeKey,
    keyForId,
  });
  if (synced !== state) setState(synced);

  useLayoutEffect(() => {
    clusterCache.write(clusters, keyForId);
  }, [clusterCache, clusters, keyForId]);

  const hasEntering = synced.entering.size > 0;
  useEffect(() => {
    if (!hasEntering) return undefined;
    return afterFirstPaint(() =>
      setState((prev) =>
        prev.entering.size > 0 ? { ...prev, entering: new Set() } : prev,
      ),
    );
  }, [hasEntering]);

  const exitingKey = [...synced.exiting.keys()].join("\0");
  useEffect(() => {
    if (!exitingKey) return undefined;
    const keys = new Set(exitingKey.split("\0"));
    const timer = window.setTimeout(() => {
      setState((prev) => {
        const next = new Map(prev.exiting);
        let changed = false;
        for (const k of keys) if (next.delete(k)) changed = true;
        return changed ? { ...prev, exiting: next } : prev;
      });
    }, PIN_EXIT_MS);
    return (): void => window.clearTimeout(timer);
  }, [exitingKey]);

  const sameRoute = synced.routeKey === routeKey;
  return [
    ...clusters.map((cluster): PinPresenceEntry => {
      const key = clusterKeyOf(cluster, keyForId);
      return {
        key,
        cluster,
        phase: sameRoute && synced.entering.has(key) ? "entering" : "open",
      };
    }),
    ...(sameRoute
      ? [...synced.exiting.entries()].map(
          ([key, cluster]): PinPresenceEntry => ({
            key,
            cluster,
            phase: "exiting",
          }),
        )
      : []),
  ];
}

// ── Lightweight layout tick for Popover anchoring ──

export function useLayoutTick(): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    let rafId = 0;
    const schedule = (): void => {
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          setTick((prev) => prev + 1);
        });
      }
    };
    const unsubLayout = subscribeHostLayout(schedule, schedule);
    const abort = new AbortController();
    const passive = { passive: true, signal: abort.signal };
    // Page scrolling moves the popover by itself; only inner boxes need this.
    window.addEventListener(
      "scroll",
      ({ target }) => {
        if (
          target instanceof Element &&
          target !== document.documentElement &&
          target !== document.body
        ) {
          schedule();
        }
      },
      { ...passive, capture: true },
    );
    window.addEventListener("resize", schedule, passive);
    return (): void => {
      unsubLayout();
      if (rafId) window.cancelAnimationFrame(rafId);
      abort.abort();
    };
  }, []);
}

export function useSearchTokenAnchorSync(opts: {
  readonly wrapRef: RefObject<HTMLDivElement | null>;
  readonly tokRef: RefObject<HTMLSpanElement | null>;
  readonly tokenStart: number;
  readonly scrollLeft: number;
}): void {
  const { wrapRef, tokRef, tokenStart, scrollLeft } = opts;
  useLayoutEffect(() => {
    const wrapEl = wrapRef.current;
    if (!wrapEl) return;
    const tokEl = tokenStart >= 0 ? tokRef.current : null;
    const next = tokEl
      ? Math.max(
          0,
          Math.min(
            Math.max(0, wrapEl.clientWidth - 180),
            tokEl.offsetLeft - scrollLeft,
          ),
        )
      : 0;
    wrapEl.style.setProperty("--tok-x", `${next}px`);
  }, [wrapRef, tokRef, tokenStart, scrollLeft]);
}
