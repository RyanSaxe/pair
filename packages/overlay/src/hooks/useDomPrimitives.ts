import {
  useEffect,
  useEffectEvent,
  useMemo,
  useCallback,
  useState,
  useRef,
  type RefObject,
  useLayoutEffect,
} from "react";
import { toRecord } from "../lib/decode.ts";

export const readEventDetail = (event: Event): Record<string, unknown> | null =>
  event instanceof CustomEvent ? toRecord(event.detail) : null;

/** Subscribes to window events for the caller's lifetime. */
export function useWindowEvents(
  types: readonly string[],
  handler: (event: Event) => void,
): void {
  const latest = useEffectEvent(handler);
  const typesKey = types.join(" ");
  useEffect(() => {
    const listener = (event: Event): void => latest(event);
    const names = typesKey.split(" ");
    for (const name of names) window.addEventListener(name, listener);
    return (): void => {
      for (const name of names) window.removeEventListener(name, listener);
    };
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

interface FrameTask {
  readonly schedule: () => void;
  readonly cancel: () => void;
}

/** Runs `task` once on the next frame however often it is scheduled. */
export function createFrameTask(task: () => void): FrameTask {
  let rafId: number | null = null;
  return {
    schedule: () => {
      rafId ??= window.requestAnimationFrame(() => {
        rafId = null;
        task();
      });
    },
    cancel: () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = null;
    },
  };
}

interface SingleTimer {
  readonly start: (task: () => void, ms: number) => void;
  readonly clear: () => void;
  readonly isPending: () => boolean;
}

/** Holds at most one pending timeout: starting another replaces it. */
export function createSingleTimer(): SingleTimer {
  let timerId: number | null = null;
  const clear = (): void => {
    if (timerId !== null) window.clearTimeout(timerId);
    timerId = null;
  };
  return {
    clear,
    isPending: () => timerId !== null,
    start: (task, ms) => {
      clear();
      timerId = window.setTimeout(() => {
        timerId = null;
        task();
      }, ms);
    },
  };
}

export function useSingleTimer(): SingleTimer {
  const timer = useMemo(() => createSingleTimer(), []);
  useEffect(() => timer.clear, [timer]);
  return timer;
}

export function useDisclosureSet(initial: readonly string[] = []): {
  readonly openIds: ReadonlySet<string>;
  readonly toggle: (id: string) => void;
} {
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

/**
 * While `active`, calls `onDismiss` for a pointer press outside `container`
 * (and outside `trigger`, when given) or for Escape anywhere in the window.
 */
export function useDismissOnOutsideOrEscape(opts: {
  readonly active: boolean;
  readonly container: RefObject<HTMLElement | null>;
  readonly trigger?: RefObject<HTMLElement | null>;
  readonly onDismiss: (viaKeyboard: boolean) => void;
}): void {
  const { active, container, trigger } = opts;
  const dismiss = useEffectEvent(opts.onDismiss);
  useEffect(() => {
    if (!active) return undefined;
    const listeners = new AbortController();
    const capture = { capture: true, signal: listeners.signal };
    window.addEventListener(
      "pointerdown",
      (event) => {
        const el = container.current;
        const path = event.composedPath();
        const triggerEl = trigger?.current;
        if (!el || path.includes(el)) return;
        if (triggerEl && path.includes(triggerEl)) return;
        dismiss(false);
      },
      capture,
    );
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        dismiss(true);
      },
      capture,
    );
    return (): void => listeners.abort();
  }, [active, container, trigger]);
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

const MIRROR_STYLE_PROPS = [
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

/** Measures wrapped height offscreen so the focused textarea never collapses. */
function measureShrinkingTextarea(
  el: HTMLTextAreaElement,
  cs: CSSStyleDeclaration,
  opts: { readonly minForLines: number; readonly cap: number },
): number {
  const { minForLines, cap } = opts;
  const mirror = getTextareaMirror();
  const width = el.getBoundingClientRect().width;
  if (!mirror || width <= 0) {
    return Math.min(cap, Math.max(minForLines, el.scrollHeight));
  }
  for (const prop of MIRROR_STYLE_PROPS) {
    mirror.style[prop] = cs[prop];
  }
  mirror.style.width = `${width}px`;
  mirror.style.height = `${Math.min(cap, minForLines)}px`;
  mirror.value = el.value;
  return Math.min(cap, Math.max(minForLines, mirror.scrollHeight));
}

function resolveTextareaCap(
  cs: CSSStyleDeclaration,
  maxHeight: number | undefined,
): number {
  const limit = maxHeight ?? 152;
  const cssMax = Number.parseFloat(cs.maxHeight);
  return Number.isFinite(cssMax) && cssMax > 0
    ? Math.min(limit, Math.floor(cssMax))
    : limit;
}

function readTextareaMetrics(
  cs: CSSStyleDeclaration,
  maxHeight: number | undefined,
) {
  const lineH = Number.parseFloat(cs.lineHeight) || 20;
  const padY =
    (Number.parseFloat(cs.paddingTop) || 0) +
    (Number.parseFloat(cs.paddingBottom) || 0);
  const baseMin = maxHeight ? Math.ceil(lineH + padY) : 56;
  const cap = resolveTextareaCap(cs, maxHeight);
  return { lineH, padY, baseMin, cap };
}

function measureTextareaHeight(
  el: HTMLTextAreaElement,
  value: string,
  opts: { maxHeight?: number; shrinkCheck: boolean },
): number {
  const cs = window.getComputedStyle(el);
  const { lineH, padY, baseMin, cap } = readTextareaMetrics(cs, opts.maxHeight);
  if (value.length === 0) return Math.min(cap, baseMin);
  const minForLines = Math.max(
    baseMin,
    Math.ceil(value.split("\n").length * lineH + padY),
  );
  const prevH = Number.parseFloat(el.style.height) || 0;
  if (prevH >= cap && (!opts.shrinkCheck || el.scrollHeight > cap)) return cap;
  if (opts.shrinkCheck) {
    return measureShrinkingTextarea(el, cs, { minForLines, cap });
  }
  if (prevH === 0) el.style.height = `${Math.min(cap, minForLines)}px`;
  return Math.min(cap, Math.max(prevH, minForLines, el.scrollHeight));
}

const countNewlines = (text: string): number => text.split("\n").length - 1;

export function useTextareaAutosize(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  options: { autoFocus: boolean; fill?: boolean; maxHeight?: number },
): void {
  const { autoFocus, fill, maxHeight } = options;
  const prevMeasureRef = useRef({
    len: value.length,
    newlines: countNewlines(value),
  });

  useEffect(() => {
    const el = ref.current;
    if (!el || !autoFocus) return undefined;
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
      const root = el.getRootNode();
      const active =
        root instanceof ShadowRoot
          ? root.activeElement
          : document.activeElement;
      if (active !== el) focusNow();
    });
    return (): void => window.cancelAnimationFrame(rafId);
  }, [ref, autoFocus]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const prev = prevMeasureRef.current;
    const newlines = countNewlines(value);
    prevMeasureRef.current = { len: value.length, newlines };
    const shrinkCheck =
      value.length < prev.len || newlines < prev.newlines || value.length === 0;
    const next = fill
      ? "auto"
      : `${measureTextareaHeight(el, value, { maxHeight, shrinkCheck })}px`;
    if (el.style.height !== next) el.style.height = next;
  }, [ref, value, fill, maxHeight]);

  useEffect(() => {
    const el = ref.current;
    if (!el || fill || typeof ResizeObserver === "undefined") return undefined;
    let lastW = el.clientWidth;
    let rafId: number | null = null;
    const ro = new ResizeObserver(() => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (el.clientWidth === lastW) return;
        lastW = el.clientWidth;
        const next = `${measureTextareaHeight(el, el.value, { maxHeight, shrinkCheck: true })}px`;
        if (el.style.height !== next) el.style.height = next;
      });
    });
    ro.observe(el);
    return (): void => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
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

const isDocumentRoot = (source: Element): boolean =>
  source === document.scrollingElement || source === document.documentElement;

/** Restarts one axis's animation only when its scroll range changes. */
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
      anim = createAxisAnimation({ el, source, axis, maxScroll });
    },
    cancel: (): void => anim?.cancel(),
  };
}

function attachScrollTimelines(
  source: Element,
  yEl: HTMLElement,
  xEl: HTMLElement,
) {
  const axes = [
    createAxisTimeline(yEl, source, "y"),
    createAxisTimeline(xEl, source, "x"),
  ];
  const sync = (): void => {
    for (const axis of axes) axis.sync();
  };
  sync();
  const { schedule, cancel } = createFrameTask(sync);
  const ro = new ResizeObserver(schedule);
  ro.observe(source);
  const child = isDocumentRoot(source)
    ? document.body
    : source.firstElementChild;
  if (child) ro.observe(child);
  window.addEventListener("resize", sync, { passive: true });
  return {
    sync,
    cleanup: (): void => {
      ro.disconnect();
      cancel();
      window.removeEventListener("resize", sync);
      for (const axis of axes) axis.cancel();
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
    const settleTimer = createSingleTimer();
    const syncFallback = (): void => {
      yEl.style.transform = `translate3d(${-source.scrollLeft}px, ${-source.scrollTop}px, 0px)`;
      if (!fadeOnFallback || !clipEl) return;
      clipEl.dataset.scrolling = "true";
      settleTimer.start(() => {
        delete clipEl.dataset.scrolling;
      }, 140);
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
