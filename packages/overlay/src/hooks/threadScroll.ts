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
  readonly captureBeforePrepend: () => void;
  readonly applyPendingPrepend: () => void;
  readonly destroy: () => void;
}

export interface UseThreadScrollOptions {
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly trackRef?: RefObject<HTMLElement | null>;
  readonly threadKey: string;
  readonly initialFollow: boolean;
  readonly hasOlder?: boolean;
  readonly loadingOlder?: boolean;
  readonly prependSeq?: number;
  readonly onLoadOlder?: () => void;
  readonly onBeforePrependRef?: RefObject<() => void>;
}

export interface ThreadScrollHandle {
  readonly hasNewBelow: boolean;
  readonly followNow: () => void;
  readonly notifyArrival: (opts: { readonly fromReviewer: boolean }) => void;
  readonly syncIfFollowing: () => void;
  readonly jumpToLatest: () => void;
  readonly resetForThread: (scrollToBottom: boolean) => void;
}

const SMOOTH_JUMP_MS = 450;
const TOP_LOAD_THRESHOLD_PX = 260;
const INITIAL_ARM_DELAY_MS = 260;

function isNearBottom(el: HTMLElement): boolean {
  const threshold = Math.min(
    24,
    Math.max(12, Math.floor(el.clientHeight * 0.2)),
  );
  return el.scrollHeight - el.clientHeight - el.scrollTop <= threshold;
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
  smoothUntil: number;
  openRafId: number;
  armTimerId: number;
  prevScrollTop: number;
  prevTrackH: number;
  prevClientH: number;
  touchStartY: number | null;
  prependSnap: {
    readonly scrollHeight: number;
    readonly scrollTop: number;
  } | null;
}

interface TopLoadBridge {
  hasOlder: boolean;
  loadingOlder: boolean;
  onLoadOlder?: () => void;
}

function measureTrackHeight(el: HTMLElement, trackEl: Element | null): number {
  const trackH = trackEl ? trackEl.getBoundingClientRect().height : 0;
  return Math.max(trackH, el.scrollHeight);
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

function createThreadScrollController(opts: {
  readonly el: HTMLElement;
  readonly trackEl: Element | null;
  readonly initialFollow: boolean;
  readonly topLoad: TopLoadBridge;
  readonly onHasNewBelow: (next: boolean) => void;
}): ThreadScrollController {
  const { el, trackEl, topLoad, onHasNewBelow } = opts;
  const state: ScrollState = {
    pinnedToBottom: opts.initialFollow,
    hasNewBelow: false,
    armedTopLoad: false,
    smoothUntil: 0,
    openRafId: 0,
    armTimerId: 0,
    prevScrollTop: el.scrollTop,
    prevTrackH: measureTrackHeight(el, trackEl),
    prevClientH: el.clientHeight,
    touchStartY: null,
    prependSnap: null,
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

  const maybeLoadOlder = (): void => {
    if (
      state.pinnedToBottom ||
      !state.armedTopLoad ||
      !topLoad.hasOlder ||
      topLoad.loadingOlder
    ) {
      return;
    }
    if (el.scrollTop <= TOP_LOAD_THRESHOLD_PX) topLoad.onLoadOlder?.();
  };

  const listeners = new AbortController();
  const { signal } = listeners;
  attachTouchSwipeDismiss(el, state, signal);
  // Clicking a <summary> disclosure inside the thread keeps the summary in place.
  el.addEventListener(
    "click",
    (ev) => {
      if (ev.target instanceof Element && ev.target.closest("summary")) {
        state.pinnedToBottom = false;
        state.smoothUntil = 0;
      }
    },
    { capture: true, signal },
  );

  el.addEventListener(
    "scroll",
    () => {
      const curTop = el.scrollTop;
      if (curTop < state.prevScrollTop - 2) state.armedTopLoad = true;
      state.prevScrollTop = curTop;
      if (isNearBottom(el)) {
        state.pinnedToBottom = true;
        state.smoothUntil = 0;
        setHasNew(false);
        return;
      }
      state.pinnedToBottom = false;
      state.smoothUntil = 0;
      maybeLoadOlder();
    },
    { passive: true, signal },
  );

  // Only keep pinned to bottom when following; never fight reading/momentum scroll.
  const ro =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => {
          const nextTrackH = measureTrackHeight(
            el,
            trackEl ?? el.firstElementChild,
          );
          const nextClientH = el.clientHeight;
          const grew = nextTrackH > state.prevTrackH + 0.5;
          const viewportShrank = nextClientH < state.prevClientH - 0.5;
          state.prevTrackH = nextTrackH;
          state.prevClientH = nextClientH;
          if (
            state.pinnedToBottom &&
            (grew || viewportShrank) &&
            performance.now() >= state.smoothUntil
          ) {
            writeBottom();
          }
        });
  ro?.observe(el);
  if (trackEl) ro?.observe(trackEl);

  const followNow = (): void => {
    state.pinnedToBottom = true;
    state.smoothUntil = 0;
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
        state.smoothUntil = 0;
        writeBottom();
      } else if (!isNearBottom(el)) {
        setHasNew(true);
      }
    },
    syncIfFollowing: (): void => {
      if (state.pinnedToBottom && performance.now() >= state.smoothUntil) {
        writeBottom();
      }
    },
    jumpToLatest: (): void => {
      state.pinnedToBottom = true;
      setHasNew(false);
      if (!prefersReducedMotion() && typeof el.scrollTo === "function") {
        state.smoothUntil = performance.now() + SMOOTH_JUMP_MS;
        el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
      } else {
        state.smoothUntil = 0;
        writeBottom();
      }
    },
    resetForThread: (scrollToBottom): void => {
      window.cancelAnimationFrame(state.openRafId);
      window.clearTimeout(state.armTimerId);
      state.pinnedToBottom = scrollToBottom;
      state.armedTopLoad = false;
      state.smoothUntil = 0;
      state.prependSnap = null;
      setHasNew(false);
      const apply = (): void => {
        el.scrollTop = scrollToBottom ? el.scrollHeight : 0;
        state.prevScrollTop = el.scrollTop;
        state.prevTrackH = measureTrackHeight(
          el,
          trackEl ?? el.firstElementChild,
        );
        state.prevClientH = el.clientHeight;
      };
      apply();
      state.openRafId = window.requestAnimationFrame(() => {
        state.openRafId = 0;
        apply();
      });
      state.armTimerId = window.setTimeout(() => {
        state.armedTopLoad = true;
      }, INITIAL_ARM_DELAY_MS);
    },
    captureBeforePrepend: (): void => {
      state.prependSnap = {
        scrollHeight: el.scrollHeight,
        scrollTop: el.scrollTop,
      };
    },
    applyPendingPrepend: (): void => {
      const snap = state.prependSnap;
      state.prependSnap = null;
      if (!snap || state.pinnedToBottom) return;
      const delta = el.scrollHeight - snap.scrollHeight;
      if (delta > 0) {
        el.scrollTop = snap.scrollTop + delta;
        state.prevScrollTop = el.scrollTop;
        state.prevTrackH = measureTrackHeight(
          el,
          trackEl ?? el.firstElementChild,
        );
      }
    },
    destroy: (): void => {
      window.cancelAnimationFrame(state.openRafId);
      window.clearTimeout(state.armTimerId);
      listeners.abort();
      ro?.disconnect();
    },
  };
}

export function useThreadScroll(
  opts: UseThreadScrollOptions,
): ThreadScrollHandle {
  const {
    scrollRef,
    trackRef,
    threadKey,
    initialFollow,
    hasOlder = false,
    loadingOlder = false,
    prependSeq = 0,
    onLoadOlder,
    onBeforePrependRef,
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
    const trackEl = trackRef?.current ?? el.firstElementChild;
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
      trackEl,
      initialFollow: follow,
      topLoad: topLoadBridge,
      onHasNewBelow: setHasNewBelow,
    });
    controllerRef.current = ctrl;
    if (onBeforePrependRef) {
      onBeforePrependRef.current = ctrl.captureBeforePrepend;
    }
    ctrl.resetForThread(follow);
    return (): void => {
      ctrl.destroy();
      if (controllerRef.current === ctrl) controllerRef.current = null;
    };
  }, [scrollRef, trackRef, threadKey, onBeforePrependRef]);

  useLayoutEffect(() => {
    if (prependSeq > 0) controllerRef.current?.applyPendingPrepend();
  }, [prependSeq]);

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
