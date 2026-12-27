import {
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
  useEffectEvent,
  useState,
  useSyncExternalStore,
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
import { readBool } from "../lib/decode.ts";
import {
  readEventDetail,
  useWindowEvents,
  createFrameTask,
} from "./useDomPrimitives.ts";
import { isReplyEscapeMessage } from "./useLivePagePreview.ts";
import { afterFirstPaint, prefersReducedMotion } from "./surfaceMotion.ts";
import type { MarkCluster } from "../pins/markGeometry.ts";
import type { HighlightSyncInput, PinEngine } from "../pins/pinEngine.ts";

export { useScrollContainerSync } from "./useDomPrimitives.ts";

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

function shouldRestoreExternalFocus(): boolean {
  if (typeof document === "undefined") return false;
  const cur = document.activeElement;
  return (
    cur === null ||
    cur === document.body ||
    cur === document.documentElement ||
    cur.id === OVERLAY_HOST_ID
  );
}

function isEventFromDialogIframe(
  dialog: HTMLElement | null,
  source: MessageEventSource | null,
): boolean {
  if (!dialog || !source) return false;
  for (const frame of dialog.querySelectorAll("iframe")) {
    if (frame.contentWindow === source) return true;
  }
  return false;
}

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

  useEffect(() => {
    return (): void => {
      if (
        prevExternalFocus &&
        prevExternalFocus.isConnected &&
        shouldRestoreExternalFocus()
      ) {
        prevExternalFocus.focus({ preventScroll: true });
      }
    };
  }, [prevExternalFocus]);

  useEffect(() => {
    if (prevHiddenRef.current && !anchorHidden) {
      scrollAnchorIfOffscreen(anchor);
    }
    prevHiddenRef.current = anchorHidden;
  }, [anchorHidden, anchor]);

  useWindowEvents(["message"], (event) => {
    if (!(event instanceof MessageEvent)) return;
    if (!isReplyEscapeMessage(event.data)) return;
    if (isEventFromDialogIframe(dialogRef.current, event.source)) {
      handleEscape();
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
    const handle = applyDomSearchHighlights(el, highlightQuery, 0);
    const active = handle.activeEl;
    const shouldCenter = centeredQueryRef.current !== highlightQuery;
    let rafId = 0;
    let timerId = 0;
    const centerActive = (): void => {
      if (!active || !el.isConnected) return;
      centerMatchInsideScroll(el, active);
    };
    if (active && shouldCenter) {
      centeredQueryRef.current = highlightQuery;
      rafId = window.requestAnimationFrame(centerActive);
      timerId = window.setTimeout(centerActive, 90);
    }
    return (): void => {
      if (rafId) window.cancelAnimationFrame(rafId);
      if (timerId) window.clearTimeout(timerId);
      handle.cleanup();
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
  const availH = side === "below" ? spaceBelow : spaceAbove;
  const maxH = Math.min(baseMaxH, Math.max(120, Math.floor(availH)));
  panel.style.maxHeight = `${maxH}px`;
  panel.style.maxWidth = `${Math.max(160, box.width - 16)}px`;
  const panelW = panel.offsetWidth;
  const left = Math.max(
    box.left + 8,
    Math.min(rect.right - panelW, box.left + box.width - 8 - panelW),
  );
  panel.style.left = `${left}px`;
  panel.dataset.side = side;
  if (side === "above") {
    const bottomEdge = Math.min(box.top + box.height - 8, rect.top - 6);
    const bottomPx = Math.max(8, readLayoutViewportSize().height - bottomEdge);
    panel.style.top = "auto";
    panel.style.bottom = `${bottomPx}px`;
    return side;
  }
  const clampedH = Math.min(panel.offsetHeight, maxH);
  const top = Math.max(
    box.top + 8,
    Math.min(rect.bottom + 6, box.top + box.height - 8 - clampedH),
  );
  panel.style.bottom = "auto";
  panel.style.top = `${top}px`;
  return side;
}

function syncEmojiPickerFocus(
  panel: HTMLDialogElement,
  anchor: HTMLButtonElement,
  root: Node,
): void {
  if (!isCoarsePointer()) {
    panel.querySelector("input")?.focus({ preventScroll: true });
    return;
  }
  const active =
    root instanceof ShadowRoot ? root.activeElement : document.activeElement;
  if (
    active instanceof HTMLElement &&
    (active === anchor || active === panel || panel.contains(active))
  ) {
    active.blur();
  }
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
    syncEmojiPickerFocus(panel, anchor, root);
    const unsubVv = subscribeVisualViewport(() => {
      sideRef.current = null;
      position();
    });
    const ro =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(position);
    ro?.observe(panel);
    root.addEventListener("scroll", position, true);
    window.addEventListener("scroll", position, {
      capture: true,
      passive: true,
    });
    return (): void => {
      unsubVv();
      ro?.disconnect();
      root.removeEventListener("scroll", position, true);
      window.removeEventListener("scroll", position, true);
    };
  }, [pickerRef, anchorRef, open]);
}

const readHostDrawerOpen = (): boolean =>
  typeof document !== "undefined" &&
  document.documentElement.dataset.pairHostDrawerOpen === "true";

let hostDrawerOverride: boolean | null = null;

function getHostDrawerOpenSnapshot(): boolean {
  return hostDrawerOverride ?? readHostDrawerOpen();
}

function subscribeHostDrawerOpen(onStoreChange: () => void): () => void {
  const onEvent = (event: Event): void => {
    hostDrawerOverride =
      readBool(readEventDetail(event) ?? {}, "open") ?? readHostDrawerOpen();
    onStoreChange();
  };
  window.addEventListener("pair:host-drawer", onEvent);
  const unsubAttr = subscribeDocumentAttributes(
    ["data-pair-host-drawer-open"],
    () => {
      hostDrawerOverride = null;
      onStoreChange();
    },
  );
  return (): void => {
    window.removeEventListener("pair:host-drawer", onEvent);
    unsubAttr();
  };
}

/** The host reports its drawer by attribute, or by an event that carries it. */
export function useHostDrawerOpen(): boolean {
  return useSyncExternalStore(
    subscribeHostDrawerOpen,
    getHostDrawerOpenSnapshot,
    () => false,
  );
}

// ── Shared body-child ResizeObserver + host mutation watcher ──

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

function attachBodyChildResizeObserver(onResize: () => void): () => void {
  const { schedule, cancel } = createFrameTask(onResize);
  const ro = new ResizeObserver(schedule);
  for (const child of document.body.children) {
    if (child instanceof HTMLElement && child.id !== OVERLAY_HOST_ID) {
      ro.observe(child);
    }
  }
  return (): void => {
    ro.disconnect();
    cancel();
  };
}

function attachMotionEvents(
  host: HTMLElement | null,
  onInteract: () => void,
  onFinish: () => void,
): () => void {
  const fromHost = (ev: Event): boolean =>
    host !== null && ev.target instanceof Node && host.contains(ev.target);
  const handleInteract = (ev: Event): void => {
    if (!fromHost(ev)) onInteract();
  };
  const handleFinish = (ev: Event): void => {
    if (!fromHost(ev)) onFinish();
  };
  const listeners = new AbortController();
  const capture = { capture: true, signal: listeners.signal };
  for (const name of ["click", "transitionrun", "animationstart"]) {
    document.addEventListener(name, handleInteract, capture);
  }
  for (const name of ["transitionend", "animationend"]) {
    document.addEventListener(name, handleFinish, capture);
  }
  return (): void => listeners.abort();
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
  const pinsActive = hasItems && visible;
  useEffect(() => {
    if (!hasItems) return undefined;
    return subscribeHostMutations(() => engine.scheduleHighlightRepaint(), {
      scope: "body",
      types: ["childList", "characterData"],
    });
  }, [engine, hasItems]);

  useEffect(() => {
    if (!pinsActive) return undefined;
    const host = document.getElementById(OVERLAY_HOST_ID);
    const unsubRoot = subscribeDocumentAttributes(LAYOUT_ROOT_ATTRS, () =>
      engine.bumpOnce(),
    );
    const unsubBody = subscribeHostMutations(() => engine.pulseMotion(), {
      scope: "body",
      types: ["childList", "attributes"],
      attributes: LAYOUT_BODY_ATTRS,
    });
    const unsubResize = attachBodyChildResizeObserver(() => engine.bumpOnce());
    const unsubMotion = attachMotionEvents(
      host,
      () => engine.pulseMotion(),
      () => engine.bumpOnce(),
    );
    const listeners = new AbortController();
    const passive = { passive: true, signal: listeners.signal };
    window.addEventListener("resize", () => engine.bumpOnce(), passive);
    window.addEventListener("scroll", () => checkSticky(), {
      ...passive,
      capture: true,
    });
    return (): void => {
      unsubRoot();
      unsubBody();
      unsubResize();
      unsubMotion();
      listeners.abort();
      engine.stop();
    };
  }, [engine, pinsActive]);
}

export function usePinEngineTick(engine: PinEngine): number {
  return useSyncExternalStore(engine.subscribe, engine.getTick, engine.getTick);
}

type PinPresencePhase = "entering" | "open" | "exiting";

interface PinPresenceEntry {
  readonly key: string;
  readonly cluster: MarkCluster;
  readonly phase: PinPresencePhase;
}

interface PinPresenceState {
  readonly routeKey: string;
  readonly hydrated: boolean;
  readonly known: ReadonlySet<string>;
  readonly entering: ReadonlySet<string>;
  readonly exiting: ReadonlyMap<string, MarkCluster>;
}

const PIN_EXIT_MS = 180;

function clusterKeyOf(
  cluster: MarkCluster,
  keyForId?: (id: string) => string,
): string {
  const id = cluster.items[0].id;
  return keyForId ? keyForId(id) : id;
}

function initialPinPresence(
  clusters: readonly MarkCluster[],
  routeKey: string,
  keyForId?: (id: string) => string,
): PinPresenceState {
  return {
    routeKey,
    hydrated: clusters.length > 0,
    known: new Set(clusters.map((c) => clusterKeyOf(c, keyForId))),
    entering: new Set(),
    exiting: new Map(),
  };
}

function collectNextEntering(
  prev: PinPresenceState,
  liveKeys: ReadonlySet<string>,
  reduced: boolean,
): Set<string> {
  const entering = new Set([...prev.entering].filter((k) => liveKeys.has(k)));
  if (reduced) return entering;
  for (const k of liveKeys) {
    if (!prev.known.has(k) && !prev.exiting.has(k)) entering.add(k);
  }
  return entering;
}

function collectNextExiting(
  prev: PinPresenceState,
  liveKeys: ReadonlySet<string>,
  prevClusters: ReadonlyMap<string, MarkCluster>,
): Map<string, MarkCluster> {
  const exiting = new Map(prev.exiting);
  for (const k of liveKeys) exiting.delete(k);
  if (prefersReducedMotion()) return exiting;
  for (const k of prev.known) {
    if (liveKeys.has(k)) continue;
    const last = prevClusters.get(k);
    if (last) exiting.set(k, last);
  }
  return exiting;
}

function hasKeySetDelta(
  prev: PinPresenceState,
  liveKeys: ReadonlySet<string>,
): boolean {
  for (const k of liveKeys) {
    if (!prev.known.has(k) || prev.exiting.has(k)) return true;
  }
  for (const k of prev.known) {
    if (!liveKeys.has(k)) return true;
  }
  return false;
}

function nextPinPresenceState(
  prev: PinPresenceState,
  opts: {
    readonly clusters: readonly MarkCluster[];
    readonly prevClusters: ReadonlyMap<string, MarkCluster>;
    readonly routeKey: string;
    readonly keyForId?: (id: string) => string;
  },
): PinPresenceState {
  const { clusters, prevClusters, routeKey, keyForId } = opts;
  if (prev.routeKey !== routeKey || !prev.hydrated) {
    if (prev.routeKey === routeKey && clusters.length === 0) return prev;
    return initialPinPresence(clusters, routeKey, keyForId);
  }
  const liveKeys = new Set(clusters.map((c) => clusterKeyOf(c, keyForId)));
  if (!hasKeySetDelta(prev, liveKeys)) return prev;
  return {
    routeKey,
    hydrated: true,
    known: liveKeys,
    entering: collectNextEntering(prev, liveKeys, prefersReducedMotion()),
    exiting: collectNextExiting(prev, liveKeys, prevClusters),
  };
}

function createClusterCache() {
  let prev = new Map<string, MarkCluster>();
  return {
    read: (): ReadonlyMap<string, MarkCluster> => prev,
    write: (
      clusters: readonly MarkCluster[],
      keyForId?: (id: string) => string,
    ): void => {
      const next = new Map<string, MarkCluster>();
      for (const c of clusters) next.set(clusterKeyOf(c, keyForId), c);
      prev = next;
    },
  };
}

export function usePinClusterPresence(opts: {
  readonly clusters: readonly MarkCluster[];
  readonly routeKey: string;
  readonly keyForId?: (id: string) => string;
}): readonly PinPresenceEntry[] {
  const { clusters, routeKey, keyForId } = opts;
  const [clusterCache] = useState(createClusterCache);
  const [state, setState] = useState<PinPresenceState>(() =>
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
    return afterFirstPaint(() => {
      setState((prev) =>
        prev.entering.size > 0 ? { ...prev, entering: new Set() } : prev,
      );
    });
  }, [hasEntering]);

  const exitingKey = [...synced.exiting.keys()].join("\0");
  useEffect(() => {
    if (!exitingKey) return undefined;
    const keys = new Set(exitingKey.split("\0"));
    const timer = window.setTimeout(() => {
      setState((prev) => {
        const next = new Map(prev.exiting);
        let changed = false;
        for (const k of keys) {
          if (next.delete(k)) changed = true;
        }
        return changed ? { ...prev, exiting: next } : prev;
      });
    }, PIN_EXIT_MS);
    return (): void => window.clearTimeout(timer);
  }, [exitingKey]);

  const sameRoute = synced.routeKey === routeKey;
  const liveEntries: PinPresenceEntry[] = clusters.map((cluster) => {
    const key = clusterKeyOf(cluster, keyForId);
    return {
      key,
      cluster,
      phase: sameRoute && synced.entering.has(key) ? "entering" : "open",
    };
  });
  const exitingEntries: PinPresenceEntry[] = sameRoute
    ? [...synced.exiting.entries()].map(([key, cluster]) => ({
        key,
        cluster,
        phase: "exiting",
      }))
    : [];
  return [...liveEntries, ...exitingEntries];
}

// ── Lightweight layout tick for Popover anchoring (0 MutationObservers) ──

export function useLayoutTick(): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    const { schedule, cancel } = createFrameTask(() =>
      setTick((prev) => prev + 1),
    );
    const unsubRoot = subscribeDocumentAttributes(LAYOUT_ROOT_ATTRS, schedule);
    const unsubBody = subscribeHostMutations(schedule, {
      scope: "body",
      types: ["childList", "attributes"],
      attributes: LAYOUT_BODY_ATTRS,
    });
    const unsubResize = attachBodyChildResizeObserver(schedule);
    const listeners = new AbortController();
    const passive = { passive: true, signal: listeners.signal };
    // Page scrolling moves the popover by itself; only inner boxes need this.
    window.addEventListener(
      "scroll",
      ({ target }) => {
        const isPage =
          target === document.documentElement || target === document.body;
        if (target instanceof Element && !isPage) schedule();
      },
      { ...passive, capture: true },
    );
    window.addEventListener("resize", schedule, passive);
    return (): void => {
      unsubRoot();
      unsubBody();
      unsubResize();
      cancel();
      listeners.abort();
    };
  }, []);
}
