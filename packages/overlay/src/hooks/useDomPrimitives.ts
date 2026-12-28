import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { toRecord } from "../lib/decode.ts";
import { pushSurfaceLayer } from "../state/surfaceStack.ts";

export const readEventDetail = (event: Event): Record<string, unknown> | null =>
  event instanceof CustomEvent ? toRecord(event.detail) : null;

export function activeElementInRoot(node: Node): HTMLElement | null {
  const root = node.getRootNode();
  const active =
    root instanceof ShadowRoot ? root.activeElement : document.activeElement;
  return active instanceof HTMLElement ? active : null;
}

/** Subscribes to window events for the caller's lifetime. */
export function useWindowEvents(
  types: readonly string[],
  handler: (event: Event) => void,
): void {
  const latest = useEffectEvent(handler);
  const typesKey = types.join(" ");
  useEffect(() => {
    const abort = new AbortController();
    const listener = (event: Event): void => latest(event);
    for (const name of typesKey.split(" ")) {
      window.addEventListener(name, listener, { signal: abort.signal });
    }
    return (): void => abort.abort();
  }, [typesKey]);
}

/** Keeps a ref synced to the latest value after commit without mutating during render. */
export function useLatestRef<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

/** Subscribes to a single passive DOM event on a ref element while enabled. */
export function useElementEvent(opts: {
  readonly ref: RefObject<HTMLElement | null>;
  readonly type: string;
  readonly handler: (event: Event) => void;
  readonly enabled?: boolean;
}): void {
  const { ref, type, handler, enabled = true } = opts;
  const latest = useEffectEvent(handler);
  useEffect(() => {
    const el = enabled ? ref.current : null;
    if (!el) return undefined;
    const listener = (event: Event): void => latest(event);
    el.addEventListener(type, listener, { passive: true });
    return (): void => el.removeEventListener(type, listener);
  }, [ref, type, enabled]);
}

/** Runs `task` once on the next frame however often it is scheduled. */
export function createFrameTask(task: () => void) {
  let rafId: number | null = null;
  return {
    schedule: (): void => {
      rafId ??= window.requestAnimationFrame(() => {
        rafId = null;
        task();
      });
    },
    cancel: (): void => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = null;
    },
  };
}

/** Observes one or more elements with a frame-coalesced ResizeObserver. */
export function observeResizeFrame(
  targets: readonly (Element | null | undefined)[],
  onResize: () => void,
): () => void {
  if (typeof ResizeObserver === "undefined") return () => undefined;
  const { schedule, cancel } = createFrameTask(onResize);
  const ro = new ResizeObserver(schedule);
  for (const el of targets) if (el) ro.observe(el);
  return (): void => {
    ro.disconnect();
    cancel();
  };
}

/** Holds at most one pending timeout: starting another replaces it. */
export function createSingleTimer() {
  let timerId: number | null = null;
  const clear = (): void => {
    if (timerId !== null) window.clearTimeout(timerId);
    timerId = null;
  };
  return {
    clear,
    isPending: (): boolean => timerId !== null,
    start: (task: () => void, ms: number): void => {
      clear();
      timerId = window.setTimeout(() => {
        timerId = null;
        task();
      }, ms);
    },
  };
}

export function useSingleTimer() {
  const timer = useMemo(() => createSingleTimer(), []);
  useEffect(() => timer.clear, [timer]);
  return timer;
}

export function useDisclosureSet(initial: readonly string[] = []) {
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(
    () => new Set(initial),
  );
  const toggle = useCallback((id: string): void => {
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);
  return { openIds, toggle };
}

/** Registers a popup layer on SurfaceStackMachine while active. */
export function useDismissOnOutsideOrEscape(opts: {
  readonly active: boolean;
  readonly container: RefObject<HTMLElement | null>;
  readonly trigger?: RefObject<HTMLElement | null>;
  readonly onDismiss: (viaKeyboard: boolean) => void;
}): void {
  const { active, container, trigger } = opts;
  const dismiss = useEffectEvent(opts.onDismiss);
  const layerId = useId();
  useEffect(() => {
    if (!active) return undefined;
    return pushSurfaceLayer({
      id: `popup:${layerId}`,
      kind: "popup",
      getContainer: () => container.current,
      getTrigger: trigger ? () => trigger.current : undefined,
      onClose: (viaKeyboard) => {
        dismiss(viaKeyboard);
        return true;
      },
    });
  }, [active, container, trigger, layerId]);
}

export function useMenuDismiss(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>,
  onDismiss: (viaKeyboard: boolean) => void,
): void {
  useDismissOnOutsideOrEscape({
    active: open,
    container: containerRef,
    onDismiss,
  });
}

/** Open state of a popup menu that returns focus to its trigger on Escape. */
export function usePopupMenu() {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = (restoreFocus: boolean): void => {
    if (open && restoreFocus) {
      triggerRef.current?.focus({ preventScroll: true });
    }
    setOpen(false);
  };
  useMenuDismiss(open, rootRef, close);
  return {
    open,
    rootRef,
    triggerRef,
    close,
    toggle: (): void => setOpen((prev) => !prev),
  };
}

const MIRROR_PROPS = [
  "boxSizing",
  "fontFamily",
  "fontSize",
  "fontStyle",
  "fontWeight",
  "letterSpacing",
  "lineHeight",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "wordBreak",
  "overflowWrap",
  "whiteSpace",
  "tabSize",
] as const;

let sharedMirror: HTMLTextAreaElement | null = null;

function getTextareaMirror(): HTMLTextAreaElement | null {
  if (typeof document === "undefined" || !document.body) return null;
  if (sharedMirror?.isConnected) return sharedMirror;
  const mirror = document.createElement("textarea");
  mirror.setAttribute("aria-hidden", "true");
  mirror.tabIndex = -1;
  mirror.readOnly = true;
  Object.assign(mirror.style, {
    position: "fixed",
    top: "-9999px",
    left: "-9999px",
    visibility: "hidden",
    pointerEvents: "none",
    overflow: "hidden",
    resize: "none",
    contain: "strict",
  });
  document.body.appendChild(mirror);
  sharedMirror = mirror;
  return mirror;
}

function mirrorTextareaHeight(
  el: HTMLTextAreaElement,
  cs: CSSStyleDeclaration,
  bounds: { readonly minForLines: number; readonly cap: number },
): number {
  const mirror = getTextareaMirror();
  const width = el.getBoundingClientRect().width;
  if (!mirror || width <= 0) {
    return Math.min(bounds.cap, Math.max(bounds.minForLines, el.scrollHeight));
  }
  for (const prop of MIRROR_PROPS) mirror.style[prop] = cs[prop];
  mirror.style.width = `${width}px`;
  mirror.style.height = `${Math.min(bounds.cap, bounds.minForLines)}px`;
  mirror.value = el.value;
  return Math.min(
    bounds.cap,
    Math.max(bounds.minForLines, mirror.scrollHeight),
  );
}

function resolveTextareaBounds(
  cs: CSSStyleDeclaration,
  maxHeight: number | undefined,
) {
  const lineH = Number.parseFloat(cs.lineHeight) || 20;
  const padY =
    (Number.parseFloat(cs.paddingTop) || 0) +
    (Number.parseFloat(cs.paddingBottom) || 0);
  const limit = maxHeight ?? 152;
  const cssMax = Number.parseFloat(cs.maxHeight);
  const cap =
    Number.isFinite(cssMax) && cssMax > 0
      ? Math.min(limit, Math.floor(cssMax))
      : limit;
  return {
    lineH,
    padY,
    baseMin: maxHeight ? Math.ceil(lineH + padY) : 56,
    cap,
  };
}

function measureTextareaHeight(
  el: HTMLTextAreaElement,
  value: string,
  opts: { maxHeight?: number; shrinkCheck: boolean },
): number {
  const cs = window.getComputedStyle(el);
  const { lineH, padY, baseMin, cap } = resolveTextareaBounds(
    cs,
    opts.maxHeight,
  );
  if (value.length === 0) return Math.min(cap, baseMin);
  const minForLines = Math.max(
    baseMin,
    Math.ceil(value.split("\n").length * lineH + padY),
  );
  const prevH = Number.parseFloat(el.style.height) || 0;
  if (prevH >= cap && (!opts.shrinkCheck || el.scrollHeight > cap)) return cap;
  if (opts.shrinkCheck) {
    return mirrorTextareaHeight(el, cs, { minForLines, cap });
  }
  if (prevH === 0) el.style.height = `${Math.min(cap, minForLines)}px`;
  return Math.min(cap, Math.max(prevH, minForLines, el.scrollHeight));
}

export function useTextareaAutosize(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  options: { autoFocus: boolean; fill?: boolean; maxHeight?: number },
): void {
  const { autoFocus, fill, maxHeight } = options;
  const prevRef = useRef({ len: value.length, nl: value.split("\n").length });

  useEffect(() => {
    const el = autoFocus ? ref.current : null;
    if (!el) return undefined;
    const focusNow = (): void => {
      if (!el.isConnected) return;
      el.focus({ preventScroll: true });
      try {
        el.setSelectionRange(el.value.length, el.value.length);
      } catch {
        // Ignore selection errors
      }
    };
    focusNow();
    const rafId = window.requestAnimationFrame(() => {
      if (activeElementInRoot(el) !== el) focusNow();
    });
    return (): void => window.cancelAnimationFrame(rafId);
  }, [ref, autoFocus]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const prev = prevRef.current;
    const nl = value.split("\n").length;
    prevRef.current = { len: value.length, nl };
    const shrinkCheck =
      value.length < prev.len || nl < prev.nl || value.length === 0;
    const next = fill
      ? "auto"
      : `${measureTextareaHeight(el, value, { maxHeight, shrinkCheck })}px`;
    if (el.style.height !== next) el.style.height = next;
  }, [ref, value, fill, maxHeight]);

  useEffect(() => {
    const el = fill ? null : ref.current;
    if (!el) return undefined;
    let lastW = el.clientWidth;
    return observeResizeFrame([el], () => {
      if (el.clientWidth === lastW) return;
      lastW = el.clientWidth;
      const next = `${measureTextareaHeight(el, el.value, { maxHeight, shrinkCheck: true })}px`;
      if (el.style.height !== next) el.style.height = next;
    });
  }, [ref, fill, maxHeight]);
}

type ScrollTimelineCtor = new (opts: {
  source: Element;
  axis: "x" | "y" | "block" | "inline";
}) => AnimationTimeline;

declare global {
  interface Window {
    ScrollTimeline?: ScrollTimelineCtor;
  }
}

const supportsScrollTimeline = (): boolean =>
  typeof window !== "undefined" &&
  typeof Element !== "undefined" &&
  typeof window.ScrollTimeline === "function" &&
  typeof Element.prototype.animate === "function";

const isDocumentRoot = (source: Element): boolean =>
  source === document.scrollingElement || source === document.documentElement;

function createAxisTimeline(el: HTMLElement, source: Element, axis: "x" | "y") {
  let anim: Animation | null = null;
  let lastRange = -1;
  return {
    sync: (): void => {
      const overflow =
        axis === "y"
          ? source.scrollHeight - source.clientHeight
          : source.scrollWidth - source.clientWidth;
      const maxScroll = Math.max(0, Math.round(overflow));
      if (maxScroll === lastRange) return;
      lastRange = maxScroll;
      anim?.cancel();
      if (maxScroll <= 0) {
        el.style.transform = "translate3d(0px, 0px, 0px)";
        anim = null;
        return;
      }
      const Ctor = window.ScrollTimeline;
      if (typeof Ctor !== "function") return;
      const end =
        axis === "y"
          ? `translate3d(0px, ${-maxScroll}px, 0px)`
          : `translate3d(${-maxScroll}px, 0px, 0px)`;
      try {
        el.style.transform = "";
        anim = el.animate(
          [{ transform: "translate3d(0px, 0px, 0px)" }, { transform: end }],
          { timeline: new Ctor({ source, axis }), fill: "both" },
        );
      } catch {
        anim = null;
      }
    },
    cancel: (): void => anim?.cancel(),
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
      const axes = [
        createAxisTimeline(yEl, source, "y"),
        createAxisTimeline(xEl, source, "x"),
      ];
      const sync = (): void => {
        for (const axis of axes) axis.sync();
      };
      sync();
      syncRef.current = sync;
      const child = isDocumentRoot(source)
        ? document.body
        : source.firstElementChild;
      const stopResize = observeResizeFrame([source, child], sync);
      window.addEventListener("resize", sync, { passive: true });
      return (): void => {
        syncRef.current = null;
        stopResize();
        window.removeEventListener("resize", sync);
        for (const axis of axes) axis.cancel();
      };
    }
    const clipEl = clipRef.current;
    const settleTimer = createSingleTimer();
    const syncFallback = (): void => {
      yEl.style.transform = `translate3d(${-source.scrollLeft}px, ${-source.scrollTop}px, 0px)`;
      if (!fadeOnFallback || !clipEl) return;
      clipEl.dataset.scrolling = "true";
      settleTimer.start(() => delete clipEl.dataset.scrolling, 140);
    };
    syncFallback();
    const target: EventTarget = isDocumentRoot(source) ? window : source;
    target.addEventListener("scroll", syncFallback, { passive: true });
    return (): void => {
      target.removeEventListener("scroll", syncFallback);
      settleTimer.clear();
      if (clipEl) delete clipEl.dataset.scrolling;
    };
  }, [source, clipRef, groupYRef, groupXRef, fadeOnFallback]);
}

export function useDomLayoutMount<T extends HTMLElement, V>(
  ref: RefObject<T | null>,
  value: V,
  mount: (el: T, value: V) => (() => void) | void,
): void {
  const run = useEffectEvent(mount);
  useLayoutEffect(() => {
    const el = ref.current;
    return el ? run(el, value) : undefined;
  }, [ref, value]);
}

export function useHandlerRef<T>(
  targetRef: RefObject<(() => T) | null>,
  handler: () => T,
): void {
  const latest = useEffectEvent(handler);
  useEffect(() => {
    const bound = (): T => latest();
    targetRef.current = bound;
    return (): void => {
      if (targetRef.current === bound) targetRef.current = null;
    };
  }, [targetRef]);
}

export function useUnmountCallback(fn: () => void): void {
  const latest = useEffectEvent(fn);
  useEffect(() => (): void => latest(), []);
}

export function useFocusOnShow(
  elRef: RefObject<HTMLElement | null>,
  shown: boolean,
  pendingRef: RefObject<boolean>,
): void {
  useLayoutEffect(() => {
    if (!shown || !pendingRef.current) return;
    pendingRef.current = false;
    elRef.current?.focus({ preventScroll: true });
  }, [elRef, shown, pendingRef]);
}

export function useFocusOnOpen(
  elRef: RefObject<HTMLElement | null>,
  focusOnOpen: boolean,
): void {
  useEffect(() => {
    if (!focusOnOpen) return undefined;
    const rafId = window.requestAnimationFrame(() =>
      elRef.current?.focus({ preventScroll: true }),
    );
    return (): void => window.cancelAnimationFrame(rafId);
  }, [elRef, focusOnOpen]);
}

export function useScrollIntoViewOnTruth(
  elRef: RefObject<HTMLElement | null>,
  message: string | null,
): void {
  useEffect(() => {
    if (!message) return undefined;
    const scroll = (): void =>
      elRef.current?.scrollIntoView({ block: "nearest" });
    const rafId = window.requestAnimationFrame(scroll);
    const timerId = window.setTimeout(scroll, 230);
    return (): void => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
    };
  }, [elRef, message]);
}

export function useDropdownKeyboardFocus(
  open: boolean,
  menuRef: RefObject<HTMLElement | null>,
  targetRef: RefObject<"selected" | "last" | null>,
): void {
  useEffect(() => {
    const target = targetRef.current;
    if (!open || !target || !menuRef.current) return;
    targetRef.current = null;
    const items = Array.from(
      menuRef.current.querySelectorAll<HTMLButtonElement>("button.cw-fm-row"),
    );
    const selected = items.find((btn) => btn.hasAttribute("data-selected"));
    (target === "last" ? items.at(-1) : (selected ?? items[0]))?.focus();
  }, [open, menuRef, targetRef]);
}

export function capturePointer(el: Element | null, pointerId: number): boolean {
  if (!el) return false;
  try {
    el.setPointerCapture(pointerId);
    return true;
  } catch {
    return false;
  }
}

export function releasePointer(el: Element | null, pointerId: number): void {
  if (!el) return;
  try {
    if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
  } catch {
    // Capture may already have been released by the browser
  }
}

export function useRevealAfterDelay(
  key: string | number | null,
  delayMs: number,
): boolean {
  const [readyKey, setReadyKey] = useState<string | number | null>(null);
  useEffect(() => {
    if (key === null) return undefined;
    const timer = window.setTimeout(() => setReadyKey(key), delayMs);
    return (): void => window.clearTimeout(timer);
  }, [key, delayMs]);
  return key !== null && readyKey === key;
}
