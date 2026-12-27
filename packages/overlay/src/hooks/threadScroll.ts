import {
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { prefersReducedMotion } from "./surfaceMotion.ts";

export interface ThreadScrollController {
  readonly followNow: () => void;
  readonly notifyArrival: (opts: { readonly fromReviewer: boolean }) => void;
  readonly syncIfFollowing: () => void;
  readonly preservePrepend: (
    prevFirstEl: HTMLElement | null,
    prevOffsetTop: number | null,
  ) => void;
  readonly jumpToLatest: () => void;
  readonly resetForThread: (scrollToBottom: boolean) => void;
  readonly checkPrefetch: () => void;
  readonly destroy: () => void;
}

export interface UseThreadScrollOptions {
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly threadKey: string;
  readonly initialFollow: boolean;
  readonly hasOlder?: boolean;
  readonly loadingOlder?: boolean;
  readonly loadFailed?: boolean;
  readonly onLoadOlder?: () => void;
}

export interface ThreadScrollHandle {
  readonly hasNewBelow: boolean;
  readonly followNow: () => void;
  readonly notifyArrival: (opts: { readonly fromReviewer: boolean }) => void;
  readonly syncIfFollowing: () => void;
  readonly preservePrepend: (
    prevFirstEl: HTMLElement | null,
    prevOffsetTop: number | null,
  ) => void;
  readonly jumpToLatest: () => void;
  readonly resetForThread: (scrollToBottom: boolean) => void;
}

const MIN_PREFETCH_THRESHOLD_PX = 1600;
const PREFETCH_VIEWPORT_MULTIPLIER = 2.5;
const INITIAL_ARM_DELAY_MS = 260;

function maxScrollOffset(el: HTMLElement): number {
  return Math.max(0, el.scrollHeight - el.clientHeight);
}

function prefetchThresholdPx(el: HTMLElement): number {
  return Math.max(
    MIN_PREFETCH_THRESHOLD_PX,
    Math.round(el.clientHeight * PREFETCH_VIEWPORT_MULTIPLIER),
  );
}

function distanceFromBottom(el: HTMLElement): number {
  return Math.max(0, maxScrollOffset(el) - el.scrollTop);
}

function distanceFromThreadTop(el: HTMLElement): number {
  const threadList = el.querySelector<HTMLElement>(".cw-thread");
  const headerOffset = threadList ? Math.max(0, threadList.offsetTop) : 0;
  return Math.max(0, el.scrollTop - headerOffset);
}

function isNearBottom(el: HTMLElement): boolean {
  const threshold = Math.min(
    24,
    Math.max(12, Math.floor(el.clientHeight * 0.2)),
  );
  return distanceFromBottom(el) <= threshold;
}

function supportsOverflowAnchor(): boolean {
  return (
    typeof CSS !== "undefined" &&
    typeof CSS.supports === "function" &&
    CSS.supports("overflow-anchor", "auto")
  );
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  );
}

function blurKeyboardOnDownwardSwipe(el: HTMLElement): void {
  const root = el.getRootNode();
  const active =
    root instanceof ShadowRoot ? root.activeElement : document.activeElement;
  if (isEditableTarget(active) && active instanceof HTMLElement) {
    active.blur();
  }
}

interface ScrollState {
  pinnedToBottom: boolean;
  hasNewBelow: boolean;
  armedTopLoad: boolean;
  armTimerId: number;
  prevScrollTop: number;
  touchStartY: number | null;
}

interface TopLoadBridge {
  hasOlder: boolean;
  loadingOlder: boolean;
  loadFailed: boolean;
  onLoadOlder?: () => void;
}

function attachTouchSwipeDismiss(
  el: HTMLElement,
  state: ScrollState,
  signal: AbortSignal,
): void {
  el.addEventListener(
    "touchstart",
    (ev) => {
      state.touchStartY = ev.touches[0]?.clientY ?? null;
    },
    { passive: true, signal },
  );
  el.addEventListener(
    "touchmove",
    (ev) => {
      const y = ev.touches[0]?.clientY;
      if (state.touchStartY === null || y === undefined) return;
      const dy = y - state.touchStartY;
      if (dy > 4) state.armedTopLoad = true;
      if (dy > 24) blurKeyboardOnDownwardSwipe(el);
    },
    { passive: true, signal },
  );
  const clearTouch = (): void => {
    state.touchStartY = null;
  };
  el.addEventListener("touchend", clearTouch, { passive: true, signal });
  el.addEventListener("touchcancel", clearTouch, { passive: true, signal });
}

function observeTrackWhilePinned(
  el: HTMLElement,
  isPinned: () => boolean,
  onResize: () => void,
): ResizeObserver | null {
  const track = el.firstElementChild;
  if (!track || typeof ResizeObserver !== "function") return null;
  const ro = new ResizeObserver(() => {
    if (isPinned()) onResize();
  });
  ro.observe(track);
  return ro;
}

function createThreadScrollController(opts: {
  readonly el: HTMLElement;
  readonly initialFollow: boolean;
  readonly topLoad: TopLoadBridge;
  readonly onHasNewBelow: (next: boolean) => void;
}): ThreadScrollController {
  const { el, topLoad, onHasNewBelow } = opts;
  const nativeAnchor = supportsOverflowAnchor();
  const state: ScrollState = {
    pinnedToBottom: opts.initialFollow,
    hasNewBelow: false,
    armedTopLoad: false,
    armTimerId: 0,
    prevScrollTop: el.scrollTop,
    touchStartY: null,
  };

  const setHasNew = (next: boolean): void => {
    if (state.hasNewBelow === next) return;
    state.hasNewBelow = next;
    onHasNewBelow(next);
  };

  const writeBottom = (): void => {
    el.scrollTop = el.scrollHeight;
    state.prevScrollTop = el.scrollTop;
  };

  const writeTop = (): void => {
    el.scrollTop = 0;
    state.prevScrollTop = el.scrollTop;
  };

  const isReadyToLoadOlder = (allowRetry: boolean): boolean =>
    topLoad.hasOlder &&
    !topLoad.loadingOlder &&
    (allowRetry || !topLoad.loadFailed);

  const maybeLoadOlder = (allowRetry = false): void => {
    if (!isReadyToLoadOlder(allowRetry)) return;
    const needsInitialFill =
      el.clientHeight > 0 && el.scrollHeight <= el.clientHeight + 80;
    if (needsInitialFill) {
      topLoad.onLoadOlder?.();
      return;
    }
    if (state.pinnedToBottom || !state.armedTopLoad) return;
    if (distanceFromThreadTop(el) <= prefetchThresholdPx(el)) {
      topLoad.onLoadOlder?.();
    }
  };

  const listeners = new AbortController();
  const { signal } = listeners;
  attachTouchSwipeDismiss(el, state, signal);
  el.addEventListener(
    "click",
    (ev) => {
      if (ev.target instanceof Element && ev.target.closest("summary")) {
        state.pinnedToBottom = false;
      }
    },
    { capture: true, signal },
  );
  const trackObserver = observeTrackWhilePinned(
    el,
    () => state.pinnedToBottom,
    writeBottom,
  );

  el.addEventListener(
    "scroll",
    () => {
      const curTop = el.scrollTop;
      if (curTop < state.prevScrollTop - 2) {
        state.armedTopLoad = true;
      }
      state.prevScrollTop = curTop;
      if (isNearBottom(el)) {
        state.pinnedToBottom = true;
        setHasNew(false);
        return;
      }
      state.pinnedToBottom = false;
      maybeLoadOlder(true);
    },
    { passive: true, signal },
  );

  const followNow = (): void => {
    state.pinnedToBottom = true;
    setHasNew(false);
    writeBottom();
  };

  return {
    followNow,
    notifyArrival: ({ fromReviewer }): void => {
      if (fromReviewer) {
        followNow();
        return;
      }
      if (state.pinnedToBottom) {
        writeBottom();
      } else if (!isNearBottom(el)) {
        setHasNew(true);
      }
    },
    syncIfFollowing: (): void => {
      if (state.pinnedToBottom) writeBottom();
    },
    preservePrepend: (prevFirstEl, prevOffsetTop): void => {
      if (state.pinnedToBottom || !prevFirstEl || prevOffsetTop === null) {
        return;
      }
      const inserted = prevFirstEl.offsetTop - prevOffsetTop;
      // Native CSS overflow-anchor preserves scroll position inside layout for
      // scrollTop > 0 without touching the compositor. Only adjust manually
      // when scrollTop hit 0 (where the spec suppresses anchoring) or when the
      // engine does not support overflow-anchor.
      if (inserted > 0 && (!nativeAnchor || el.scrollTop <= 2)) {
        el.scrollTop += inserted;
        state.prevScrollTop = el.scrollTop;
      }
    },
    jumpToLatest: (): void => {
      state.pinnedToBottom = true;
      setHasNew(false);
      if (!prefersReducedMotion() && typeof el.scrollTo === "function") {
        el.scrollTo({
          top: el.scrollHeight,
          behavior: "smooth",
        });
      } else {
        writeBottom();
      }
    },
    resetForThread: (scrollToBottom): void => {
      window.clearTimeout(state.armTimerId);
      state.pinnedToBottom = scrollToBottom;
      state.armedTopLoad = false;
      setHasNew(false);
      if (scrollToBottom) writeBottom();
      else writeTop();
      maybeLoadOlder();
      state.armTimerId = window.setTimeout(() => {
        state.armedTopLoad = true;
        maybeLoadOlder();
      }, INITIAL_ARM_DELAY_MS);
    },
    checkPrefetch: (): void => {
      maybeLoadOlder();
    },
    destroy: (): void => {
      window.clearTimeout(state.armTimerId);
      trackObserver?.disconnect();
      listeners.abort();
    },
  };
}

export function useThreadScroll(
  opts: UseThreadScrollOptions,
): ThreadScrollHandle {
  const {
    scrollRef,
    threadKey,
    initialFollow,
    hasOlder = false,
    loadingOlder = false,
    loadFailed = false,
    onLoadOlder,
  } = opts;
  const controllerRef = useRef<ThreadScrollController | null>(null);
  const [hasNewBelow, setHasNewBelow] = useState(false);
  const readInitialFollow = useEffectEvent(() => initialFollow);
  const readTopLoad = useEffectEvent((): TopLoadBridge => ({
    hasOlder,
    loadingOlder,
    loadFailed,
    onLoadOlder,
  }));

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !threadKey) return undefined;
    const follow = readInitialFollow();
    const topLoadBridge: TopLoadBridge = {
      get hasOlder() {
        return readTopLoad().hasOlder;
      },
      get loadingOlder() {
        return readTopLoad().loadingOlder;
      },
      get loadFailed() {
        return readTopLoad().loadFailed;
      },
      get onLoadOlder() {
        return readTopLoad().onLoadOlder;
      },
    };
    const ctrl = createThreadScrollController({
      el,
      initialFollow: follow,
      topLoad: topLoadBridge,
      onHasNewBelow: setHasNewBelow,
    });
    controllerRef.current = ctrl;
    ctrl.resetForThread(follow);
    return (): void => {
      ctrl.destroy();
      if (controllerRef.current === ctrl) controllerRef.current = null;
    };
  }, [scrollRef, threadKey]);

  useLayoutEffect(() => {
    if (!loadingOlder && hasOlder && !loadFailed) {
      controllerRef.current?.checkPrefetch();
    }
  }, [loadingOlder, hasOlder, loadFailed]);

  const followNow = useCallback((): void => {
    controllerRef.current?.followNow();
  }, []);
  const notifyArrival = useCallback(
    (arrival: { readonly fromReviewer: boolean }): void => {
      controllerRef.current?.notifyArrival(arrival);
    },
    [],
  );
  const syncIfFollowing = useCallback((): void => {
    controllerRef.current?.syncIfFollowing();
  }, []);
  const preservePrepend = useCallback(
    (prevFirstEl: HTMLElement | null, prevOffsetTop: number | null): void => {
      controllerRef.current?.preservePrepend(prevFirstEl, prevOffsetTop);
    },
    [],
  );
  const jumpToLatest = useCallback((): void => {
    controllerRef.current?.jumpToLatest();
  }, []);
  const resetForThread = useCallback((scrollToBottom: boolean): void => {
    controllerRef.current?.resetForThread(scrollToBottom);
  }, []);

  return useMemo(
    () => ({
      hasNewBelow,
      followNow,
      notifyArrival,
      syncIfFollowing,
      preservePrepend,
      jumpToLatest,
      resetForThread,
    }),
    [
      hasNewBelow,
      followNow,
      notifyArrival,
      syncIfFollowing,
      preservePrepend,
      jumpToLatest,
      resetForThread,
    ],
  );
}
