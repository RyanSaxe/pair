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
  readVisualViewport,
  subscribeVisualViewport,
} from "../viewport.ts";
import { applyDomSearchHighlights } from "../workbench/workbenchModel.ts";
import { readBool } from "../lib/decode.ts";
import {
  readEventDetail,
  useWindowEvents,
  createFrameTask,
} from "./useDomPrimitives.ts";
import type { HighlightSyncInput, PinEngine } from "../pins/pinEngine.ts";

export { useScrollContainerSync } from "./useDomPrimitives.ts";

export function captureExternalFocus(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !active.isConnected) return null;
  if (
    active === document.body ||
    active === document.documentElement ||
    active.id === OVERLAY_HOST_ID
  ) {
    return null;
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

export function usePopoverLifecycle(opts: {
  readonly dialogRef: RefObject<HTMLDialogElement | null>;
  readonly suppressComposerFocus: boolean;
  readonly prevExternalFocus: HTMLElement | null;
  readonly anchorHidden: boolean;
  readonly anchor: Anchor;
}): void {
  const {
    dialogRef,
    suppressComposerFocus,
    prevExternalFocus,
    anchorHidden,
    anchor,
  } = opts;
  const prevHiddenRef = useRef(anchorHidden);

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
}

export function useThreadSearchHighlight(
  scrollRef: RefObject<HTMLDivElement | null>,
  highlightQuery: string,
  messageCount: number,
): void {
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !highlightQuery || messageCount === 0) return undefined;
    const handle = applyDomSearchHighlights(el, highlightQuery, 0);
    const active = handle.activeEl;
    let rafId = 0;
    let timerId = 0;
    const centerActive = (): void => {
      if (!active || !el.isConnected) return;
      const box = el.getBoundingClientRect();
      const hit = active.getBoundingClientRect();
      if (box.height <= 0) return;
      const delta = hit.top - box.top - box.height / 2 + hit.height / 2;
      el.scrollTop = Math.max(0, el.scrollTop + delta);
    };
    if (active) {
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

function positionPickerDialog(
  panel: HTMLDialogElement,
  anchor: HTMLButtonElement,
): void {
  const box = readVisualViewport();
  const rect = anchor.getBoundingClientRect();
  const maxH = Math.min(296, Math.max(160, box.height - 16));
  panel.style.maxHeight = `${maxH}px`;
  panel.style.maxWidth = `${Math.max(160, box.width - 16)}px`;
  const panelW = panel.offsetWidth;
  const panelH = Math.min(panel.offsetHeight, maxH);
  const left = Math.max(
    box.left + 8,
    Math.min(rect.right - panelW, box.left + box.width - 8 - panelW),
  );
  const spaceBelow = box.top + box.height - 8 - (rect.bottom + 6);
  const spaceAbove = rect.top - 6 - (box.top + 8);
  const openBelow = spaceBelow >= panelH || spaceBelow >= spaceAbove;
  const rawTop = openBelow ? rect.bottom + 6 : rect.top - panelH - 6;
  panel.style.left = `${left}px`;
  panel.style.top = `${Math.max(box.top + 8, Math.min(rawTop, box.top + box.height - 8 - panelH))}px`;
}

export function useEmojiPickerPosition(
  pickerRef: RefObject<HTMLDialogElement | null>,
  anchorRef: RefObject<HTMLButtonElement | null>,
): void {
  useLayoutEffect(() => {
    const panel = pickerRef.current;
    const anchor = anchorRef.current;
    if (!panel || !anchor) return undefined;
    try {
      if (typeof panel.showPopover === "function") panel.showPopover();
    } catch {
      // Fallback when Popover API is unavailable
    }
    const position = (): void => positionPickerDialog(panel, anchor);
    position();
    if (!isCoarsePointer()) {
      panel.querySelector("input")?.focus({ preventScroll: true });
    }
    const root = panel.getRootNode();
    const unsubVv = subscribeVisualViewport(position);
    root.addEventListener("scroll", position, true);
    window.addEventListener("scroll", position, {
      capture: true,
      passive: true,
    });
    return (): void => {
      unsubVv();
      root.removeEventListener("scroll", position, true);
      window.removeEventListener("scroll", position, true);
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
  }, [pickerRef, anchorRef]);
}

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
