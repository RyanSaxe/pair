/**
 * External DOM/scroll/observer lifecycle hooks for the Pin & Highlight Engine,
 * host drawer state, scroll-container WAAPI sync, and Popover layout ticks.
 *
 * Uses the shared `lib/hostObserver.ts` bus without creating per-hook observers.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";
import { OVERLAY_HOST_ID } from "../lib/dom.ts";
import {
  subscribeDocumentAttributes,
  subscribeHostMutations,
} from "../lib/hostObserver.ts";
import type { HighlightSyncInput, PinEngine } from "../pins/pinEngine.ts";

// ── Host drawer open external store ──

const readHostDrawerOpen = (): boolean =>
  typeof document !== "undefined" &&
  document.documentElement.dataset.pairHostDrawerOpen === "true";

let hostDrawerOpen = false;
let hostDrawerInit = false;
let teardownHostDrawer: (() => void) | null = null;
const hostDrawerListeners = new Set<() => void>();

function setHostDrawerOpen(next: boolean): void {
  if (hostDrawerInit && hostDrawerOpen === next) return;
  hostDrawerOpen = next;
  hostDrawerInit = true;
  for (const listener of hostDrawerListeners) listener();
}

function subscribeHostDrawer(listener: () => void): () => void {
  if (hostDrawerListeners.size === 0 && typeof window !== "undefined") {
    hostDrawerOpen = readHostDrawerOpen();
    hostDrawerInit = true;
    const onDrawer = (event: Event): void => {
      const detail: unknown =
        event instanceof CustomEvent ? event.detail : null;
      const next: unknown =
        typeof detail === "object" && detail !== null
          ? Reflect.get(detail, "open")
          : undefined;
      setHostDrawerOpen(
        typeof next === "boolean" ? next : readHostDrawerOpen(),
      );
    };
    window.addEventListener("pair:host-drawer", onDrawer);
    const unsubAttr = subscribeDocumentAttributes(
      ["data-pair-host-drawer-open"],
      () => setHostDrawerOpen(readHostDrawerOpen()),
    );
    teardownHostDrawer = (): void => {
      window.removeEventListener("pair:host-drawer", onDrawer);
      unsubAttr();
    };
  }
  hostDrawerListeners.add(listener);
  return (): void => {
    hostDrawerListeners.delete(listener);
    if (hostDrawerListeners.size === 0) {
      teardownHostDrawer?.();
      teardownHostDrawer = null;
      hostDrawerInit = false;
    }
  };
}

function getHostDrawerSnapshot(): boolean {
  if (!hostDrawerInit) return readHostDrawerOpen();
  return hostDrawerOpen;
}

export function useHostDrawerOpen(): boolean {
  return useSyncExternalStore(
    subscribeHostDrawer,
    getHostDrawerSnapshot,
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
  if (typeof ResizeObserver === "undefined" || !document.body) {
    return (): void => undefined;
  }
  let rafId: number | null = null;
  const ro = new ResizeObserver(() => {
    if (rafId !== null) return;
    rafId = window.requestAnimationFrame(() => {
      rafId = null;
      onResize();
    });
  });
  for (const child of document.body.children) {
    if (child instanceof HTMLElement && child.id !== OVERLAY_HOST_ID) {
      ro.observe(child);
    }
  }
  return (): void => {
    ro.disconnect();
    if (rafId !== null) window.cancelAnimationFrame(rafId);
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
  const entries: ReadonlyArray<readonly [string, (ev: Event) => void]> = [
    ["click", handleInteract],
    ["transitionrun", handleInteract],
    ["animationstart", handleInteract],
    ["transitionend", handleFinish],
    ["animationend", handleFinish],
  ];
  for (const [name, fn] of entries) document.addEventListener(name, fn, true);
  return (): void => {
    for (const [name, fn] of entries) {
      document.removeEventListener(name, fn, true);
    }
  };
}

// ── Pin & Highlight Engine lifecycle ──

export function usePinEngineLifecycle(
  engine: PinEngine,
  options: HighlightSyncInput & { readonly pinsActive: boolean },
): void {
  const {
    notes,
    threads,
    activeId,
    hoveredId,
    currentRoute,
    artifactId,
    pinsActive,
  } = options;
  const itemsRef = useRef<{
    notes: readonly Note[];
    threads: readonly Thread[];
  }>({
    notes,
    threads,
  });

  useEffect(() => {
    itemsRef.current = { notes, threads };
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
    const onResize = (): void => engine.bumpOnce();
    const onScroll = (): void => {
      const cur = itemsRef.current;
      engine.checkStickyOnScroll(cur.notes, cur.threads);
    };
    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("scroll", onScroll, {
      passive: true,
      capture: true,
    });
    return (): void => {
      unsubRoot();
      unsubBody();
      unsubResize();
      unsubMotion();
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
      engine.stop();
    };
  }, [engine, pinsActive]);
}

export function usePinEngineTick(engine: PinEngine): number {
  return useSyncExternalStore(engine.subscribe, engine.getTick, engine.getTick);
}

// ── Lightweight layout tick for Popover anchoring (0 MutationObservers) ──

export function useLayoutTick(enabled: boolean): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return undefined;
    let rafId: number | null = null;
    const bump = (): void => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        setTick((prev) => prev + 1);
      });
    };
    const onScroll = (event: Event): void => {
      const target = event.target;
      if (
        target instanceof Element &&
        target !== document.documentElement &&
        target !== document.body
      ) {
        bump();
      }
    };
    const unsubRoot = subscribeDocumentAttributes(LAYOUT_ROOT_ATTRS, bump);
    const unsubBody = subscribeHostMutations(bump, {
      scope: "body",
      types: ["childList", "attributes"],
      attributes: LAYOUT_BODY_ATTRS,
    });
    const unsubResize = attachBodyChildResizeObserver(bump);
    window.addEventListener("scroll", onScroll, {
      passive: true,
      capture: true,
    });
    window.addEventListener("resize", bump, { passive: true });
    return (): void => {
      unsubRoot();
      unsubBody();
      unsubResize();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", bump);
    };
  }, [enabled]);
  return tick;
}

// ── WAAPI ScrollTimeline + passive fallback scroll sync ──

type ScrollTimelineCtor = new (opts: {
  source: Element;
  axis: "x" | "y" | "block" | "inline";
}) => AnimationTimeline;

declare global {
  interface Window {
    ScrollTimeline?: ScrollTimelineCtor;
  }
}

function supportsScrollTimeline(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof Element !== "undefined" &&
    typeof window.ScrollTimeline === "function" &&
    typeof Element.prototype.animate === "function"
  );
}

function createAxisAnimation(opts: {
  el: HTMLElement;
  source: Element;
  axis: "x" | "y";
  maxScroll: number;
}): Animation | null {
  const { el, source, axis, maxScroll } = opts;
  if (maxScroll <= 0) {
    el.style.transform = "translate3d(0px, 0px, 0px)";
    return null;
  }
  const Ctor = window.ScrollTimeline;
  if (typeof Ctor !== "function") return null;
  const end =
    axis === "y"
      ? `translate3d(0px, ${-maxScroll}px, 0px)`
      : `translate3d(${-maxScroll}px, 0px, 0px)`;
  try {
    el.style.transform = "";
    return el.animate(
      [{ transform: "translate3d(0px, 0px, 0px)" }, { transform: end }],
      { timeline: new Ctor({ source, axis }), fill: "both" },
    );
  } catch {
    return null;
  }
}

function attachScrollTimelines(
  source: Element,
  yEl: HTMLElement,
  xEl: HTMLElement,
) {
  let animY: Animation | null = null;
  let animX: Animation | null = null;
  let lastY = -1;
  let lastX = -1;
  let roRafId: number | null = null;
  const sync = (): void => {
    const maxY = Math.max(
      0,
      Math.round(source.scrollHeight - source.clientHeight),
    );
    const maxX = Math.max(
      0,
      Math.round(source.scrollWidth - source.clientWidth),
    );
    if (maxY !== lastY) {
      animY?.cancel();
      animY = createAxisAnimation({
        el: yEl,
        source,
        axis: "y",
        maxScroll: maxY,
      });
      lastY = maxY;
    }
    if (maxX !== lastX) {
      animX?.cancel();
      animX = createAxisAnimation({
        el: xEl,
        source,
        axis: "x",
        maxScroll: maxX,
      });
      lastX = maxX;
    }
  };
  const scheduleSync = (): void => {
    if (roRafId !== null) return;
    roRafId = window.requestAnimationFrame(() => {
      roRafId = null;
      sync();
    });
  };
  sync();
  const ro =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(scheduleSync);
  ro?.observe(source);
  const isDocRoot =
    source === document.scrollingElement || source === document.documentElement;
  const child = isDocRoot ? document.body : source.firstElementChild;
  if (child) ro?.observe(child);
  window.addEventListener("resize", sync, { passive: true });
  return {
    sync,
    cleanup: (): void => {
      ro?.disconnect();
      if (roRafId !== null) window.cancelAnimationFrame(roRafId);
      window.removeEventListener("resize", sync);
      animY?.cancel();
      animX?.cancel();
    },
  };
}

export function useScrollContainerSync(opts: {
  readonly source: Element | null;
  readonly clipRef: RefObject<HTMLDivElement | null>;
  readonly groupYRef: RefObject<HTMLDivElement | null>;
  readonly groupXRef: RefObject<HTMLDivElement | null>;
  readonly fadeOnFallback?: boolean;
}): void {
  const { source, clipRef, groupYRef, groupXRef, fadeOnFallback = true } = opts;
  const syncRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    if (!source) return;
    if (supportsScrollTimeline()) {
      syncRef.current?.();
      return;
    }
    const yEl = groupYRef.current;
    if (yEl) {
      yEl.style.transform = `translate3d(${-source.scrollLeft}px, ${-source.scrollTop}px, 0px)`;
    }
  });

  useEffect(() => {
    const yEl = groupYRef.current;
    const xEl = groupXRef.current;
    if (!source || !yEl || !xEl) return undefined;
    if (supportsScrollTimeline()) {
      const handle = attachScrollTimelines(source, yEl, xEl);
      syncRef.current = handle.sync;
      return (): void => {
        syncRef.current = null;
        handle.cleanup();
      };
    }
    const clipEl = clipRef.current;
    let timer: number | null = null;
    const syncFallback = (): void => {
      yEl.style.transform = `translate3d(${-source.scrollLeft}px, ${-source.scrollTop}px, 0px)`;
      if (!fadeOnFallback || !clipEl) return;
      clipEl.dataset.scrolling = "true";
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        delete clipEl.dataset.scrolling;
      }, 140);
    };
    syncFallback();
    const isDocRoot =
      source === document.scrollingElement ||
      source === document.documentElement;
    const target: EventTarget = isDocRoot ? window : source;
    target.addEventListener("scroll", syncFallback, { passive: true });
    return (): void => {
      target.removeEventListener("scroll", syncFallback);
      if (timer !== null) window.clearTimeout(timer);
      if (clipEl) delete clipEl.dataset.scrolling;
    };
  }, [source, clipRef, groupYRef, groupXRef, fadeOnFallback]);
}
