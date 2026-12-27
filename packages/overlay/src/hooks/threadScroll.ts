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
  readonly jumpToLatest: () => void;
  readonly resetForThread: (scrollToBottom: boolean) => void;
  readonly destroy: () => void;
}

export interface UseThreadScrollOptions {
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly threadKey: string;
  readonly initialFollow: boolean;
  /** True for bottom-anchored flex-direction: column-reverse thread scrollers. */
  readonly bottomAnchored?: boolean;
  readonly hasOlder?: boolean;
  readonly loadingOlder?: boolean;
  readonly onLoadOlder?: () => void;
}

export interface ThreadScrollHandle {
  readonly hasNewBelow: boolean;
  readonly followNow: () => void;
  readonly notifyArrival: (opts: { readonly fromReviewer: boolean }) => void;
  readonly syncIfFollowing: () => void;
  readonly jumpToLatest: () => void;
  readonly resetForThread: (scrollToBottom: boolean) => void;
}

const TOP_LOAD_THRESHOLD_PX = 260;
const INITIAL_ARM_DELAY_MS = 260;

function maxScrollOffset(el: HTMLElement): number {
  return Math.max(0, el.scrollHeight - el.clientHeight);
}

function distanceFromBottom(el: HTMLElement, bottomAnchored: boolean): number {
  if (bottomAnchored) return Math.abs(el.scrollTop);
  return Math.max(0, maxScrollOffset(el) - el.scrollTop);
}

function distanceFromTop(el: HTMLElement, bottomAnchored: boolean): number {
  if (bottomAnchored) {
    return Math.max(0, maxScrollOffset(el) - Math.abs(el.scrollTop));
  }
  return Math.max(0, el.scrollTop);
}

function isNearBottom(el: HTMLElement, bottomAnchored: boolean): boolean {
  const threshold = Math.min(
    24,
    Math.max(12, Math.floor(el.clientHeight * 0.2)),
  );
  return distanceFromBottom(el, bottomAnchored) <= threshold;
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
  summaryRafId: number;
  prevScrollTop: number;
  touchStartY: number | null;
}

interface TopLoadBridge {
  hasOlder: boolean;
  loadingOlder: boolean;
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

function attachSummaryHoldListener(opts: {
  readonly el: HTMLElement;
  readonly state: ScrollState;
  readonly bottomAnchored: boolean;
  readonly signal: AbortSignal;
}): void {
  const { el, state, bottomAnchored, signal } = opts;
  el.addEventListener(
    "click",
    (ev) => {
      const summary =
        ev.target instanceof Element ? ev.target.closest("summary") : null;
      if (!summary) return;
      state.pinnedToBottom = false;
      if (!bottomAnchored) return;
      // In column-reverse, expanding a <details> below its <summary> pushes the
      // summary upward; one post-click adjustment keeps the clicked row steady.
      const beforeTop = summary.getBoundingClientRect().top;
      window.cancelAnimationFrame(state.summaryRafId);
      state.summaryRafId = window.requestAnimationFrame(() => {
        state.summaryRafId = 0;
        const shift = summary.getBoundingClientRect().top - beforeTop;
        if (Math.abs(shift) > 0.5) {
          el.scrollTop += shift;
          state.prevScrollTop = el.scrollTop;
        }
      });
    },
    { capture: true, signal },
  );
}

function didScrollTowardTop(
  prevTop: number,
  curTop: number,
  bottomAnchored: boolean,
): boolean {
  return bottomAnchored
    ? Math.abs(curTop) > Math.abs(prevTop) + 2
    : curTop < prevTop - 2;
}

function createThreadScrollController(opts: {
  readonly el: HTMLElement;
  readonly initialFollow: boolean;
  readonly bottomAnchored: boolean;
  readonly topLoad: TopLoadBridge;
  readonly onHasNewBelow: (next: boolean) => void;
}): ThreadScrollController {
  const { el, bottomAnchored, topLoad, onHasNewBelow } = opts;
  const state: ScrollState = {
    pinnedToBottom: opts.initialFollow,
    hasNewBelow: false,
    armedTopLoad: false,
    armTimerId: 0,
    summaryRafId: 0,
    prevScrollTop: el.scrollTop,
    touchStartY: null,
  };

  const setHasNew = (next: boolean): void => {
    if (state.hasNewBelow === next) return;
    state.hasNewBelow = next;
    onHasNewBelow(next);
  };

  const writeBottom = (): void => {
    el.scrollTop = bottomAnchored ? 0 : el.scrollHeight;
    state.prevScrollTop = el.scrollTop;
  };

  const writeTop = (): void => {
    el.scrollTop = bottomAnchored ? -maxScrollOffset(el) : 0;
    state.prevScrollTop = el.scrollTop;
  };

  const maybeLoadOlder = (): void => {
    if (
      state.pinnedToBottom ||
      !state.armedTopLoad ||
      !topLoad.hasOlder ||
      topLoad.loadingOlder
    ) {
      return;
    }
    if (distanceFromTop(el, bottomAnchored) <= TOP_LOAD_THRESHOLD_PX) {
      topLoad.onLoadOlder?.();
    }
  };

  const listeners = new AbortController();
  const { signal } = listeners;
  attachTouchSwipeDismiss(el, state, signal);
  attachSummaryHoldListener({ el, state, bottomAnchored, signal });

  el.addEventListener(
    "scroll",
    () => {
      const curTop = el.scrollTop;
      if (didScrollTowardTop(state.prevScrollTop, curTop, bottomAnchored)) {
        state.armedTopLoad = true;
      }
      state.prevScrollTop = curTop;
      if (isNearBottom(el, bottomAnchored)) {
        state.pinnedToBottom = true;
        setHasNew(false);
        return;
      }
      state.pinnedToBottom = false;
      maybeLoadOlder();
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
      } else if (!isNearBottom(el, bottomAnchored)) {
        setHasNew(true);
      }
    },
    syncIfFollowing: (): void => {
      if (state.pinnedToBottom) writeBottom();
    },
    jumpToLatest: (): void => {
      state.pinnedToBottom = true;
      setHasNew(false);
      if (!prefersReducedMotion() && typeof el.scrollTo === "function") {
        el.scrollTo({
          top: bottomAnchored ? 0 : el.scrollHeight,
          behavior: "smooth",
        });
      } else {
        writeBottom();
      }
    },
    resetForThread: (scrollToBottom): void => {
      window.clearTimeout(state.armTimerId);
      window.cancelAnimationFrame(state.summaryRafId);
      state.pinnedToBottom = scrollToBottom;
      state.armedTopLoad = false;
      setHasNew(false);
      if (scrollToBottom) writeBottom();
      else writeTop();
      state.armTimerId = window.setTimeout(() => {
        state.armedTopLoad = true;
      }, INITIAL_ARM_DELAY_MS);
    },
    destroy: (): void => {
      window.clearTimeout(state.armTimerId);
      window.cancelAnimationFrame(state.summaryRafId);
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
    bottomAnchored = true,
    hasOlder = false,
    loadingOlder = false,
    onLoadOlder,
  } = opts;
  const controllerRef = useRef<ThreadScrollController | null>(null);
  const [hasNewBelow, setHasNewBelow] = useState(false);
  const readInitialFollow = useEffectEvent(() => initialFollow);
  const readTopLoad = useEffectEvent((): TopLoadBridge => ({
    hasOlder,
    loadingOlder,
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
      get onLoadOlder() {
        return readTopLoad().onLoadOlder;
      },
    };
    const ctrl = createThreadScrollController({
      el,
      initialFollow: follow,
      bottomAnchored,
      topLoad: topLoadBridge,
      onHasNewBelow: setHasNewBelow,
    });
    controllerRef.current = ctrl;
    ctrl.resetForThread(follow);
    return (): void => {
      ctrl.destroy();
      if (controllerRef.current === ctrl) controllerRef.current = null;
    };
  }, [scrollRef, threadKey, bottomAnchored]);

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
      jumpToLatest,
      resetForThread,
    }),
    [
      hasNewBelow,
      followNow,
      notifyArrival,
      syncIfFollowing,
      jumpToLatest,
      resetForThread,
    ],
  );
}
