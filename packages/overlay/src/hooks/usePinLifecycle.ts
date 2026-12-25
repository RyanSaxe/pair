/** Keeps pins, highlights, and an open popover aligned with the page layout. */
import {
  useEffect,
  useEffectEvent,
  useState,
  useSyncExternalStore,
} from "react";
import { readBool } from "../lib/decode.ts";
import { OVERLAY_HOST_ID } from "../lib/dom.ts";
import {
  subscribeDocumentAttributes,
  subscribeHostMutations,
} from "../lib/hostObserver.ts";
import { readEventDetail, useWindowEvents } from "./events.ts";
import { createFrameTask } from "./scheduling.ts";
import type { HighlightSyncInput, PinEngine } from "../pins/pinEngine.ts";

const readHostDrawerOpen = (): boolean =>
  document.documentElement.dataset.pairHostDrawerOpen === "true";

/** The host reports its drawer by attribute, or by an event that carries it. */
export function useHostDrawerOpen(): boolean {
  const [open, setOpen] = useState(readHostDrawerOpen);
  useWindowEvents(["pair:host-drawer"], (event) =>
    setOpen(
      readBool(readEventDetail(event) ?? {}, "open") ?? readHostDrawerOpen(),
    ),
  );
  useEffect(
    () =>
      subscribeDocumentAttributes(["data-pair-host-drawer-open"], () =>
        setOpen(readHostDrawerOpen()),
      ),
    [],
  );
  return open;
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

export { useScrollContainerSync } from "./useScrollContainerSync.ts";
