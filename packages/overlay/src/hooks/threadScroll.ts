import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { prefersReducedMotion } from "./surfaceMotion.ts";

/** Bubbling event dispatched by ReplyFrame before a reader-triggered resize. */
export const REPLY_READER_RESIZE_EVENT = "pair:reply-reader-resize";

export type ThreadFollowMode = "following" | "reading";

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
  readonly trackRef?: RefObject<HTMLElement | null>;
  readonly threadKey: string;
  readonly initialFollow: boolean;
}

export interface ThreadScrollHandle {
  readonly hasNewBelow: boolean;
  readonly followNow: () => void;
  readonly notifyArrival: (opts: { readonly fromReviewer: boolean }) => void;
  readonly syncIfFollowing: () => void;
  readonly jumpToLatest: () => void;
  readonly resetForThread: (scrollToBottom: boolean) => void;
}

const READER_HOLD_MS = 400;
const SMOOTH_JUMP_MS = 450;
const USER_INPUT_MS = 260;
const TOUCH_MOMENTUM_MS = 600;
const UP_KEYS = new Set(["ArrowUp", "PageUp", "Home"]);
const DOWN_KEYS = new Set(["ArrowDown", "PageDown", "End"]);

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

function isScrollbarPointerDown(el: HTMLElement, ev: PointerEvent): boolean {
  if (ev.pointerType !== "mouse") return false;
  if (ev.target === el) return true;
  const rect = el.getBoundingClientRect();
  return ev.clientX >= rect.left + el.clientWidth - 16;
}

function measureTrackHeight(el: HTMLElement, trackEl: Element | null): number {
  const trackH = trackEl ? trackEl.getBoundingClientRect().height : 0;
  return Math.max(trackH, el.scrollHeight);
}

interface ScrollMachineState {
  mode: ThreadFollowMode;
  hasNewBelow: boolean;
  userInputUntil: number;
  touchActive: boolean;
  touchStartY: number | null;
  scrollbarDrag: boolean;
  readerHoldUntil: number;
  smoothUntil: number;
  openRafId: number;
  prevTrackH: number;
  prevClientH: number;
  prevScrollTop: number;
  anchorEl: HTMLElement | null;
  anchorTop: number;
}

function captureReadingAnchor(
  el: HTMLElement,
  state: ScrollMachineState,
): void {
  const boxTop = el.getBoundingClientRect().top;
  const rows = el.querySelectorAll<HTMLElement>("[data-msg-id], .ov-msg");
  let fallback: { el: HTMLElement; top: number } | null = null;
  for (const row of rows) {
    const r = row.getBoundingClientRect();
    if (r.height <= 0) continue;
    if (r.top >= boxTop - 4) {
      state.anchorEl = row;
      state.anchorTop = r.top;
      return;
    }
    if (!fallback && r.bottom > boxTop + 4) {
      fallback = { el: row, top: r.top };
    }
  }
  state.anchorEl = fallback?.el ?? null;
  state.anchorTop = fallback?.top ?? 0;
}

function compensateReadingAnchor(
  el: HTMLElement,
  state: ScrollMachineState,
): void {
  const anchor = state.anchorEl;
  if (!anchor || !anchor.isConnected || !el.contains(anchor)) return;
  const shift = anchor.getBoundingClientRect().top - state.anchorTop;
  if (Math.abs(shift) > 1.5 && el.scrollTop + shift >= 0) {
    el.scrollTop += shift;
    state.prevScrollTop = el.scrollTop;
    state.anchorTop = anchor.getBoundingClientRect().top;
  }
}

function attachUserInputListeners(opts: {
  readonly el: HTMLElement;
  readonly state: ScrollMachineState;
  readonly signal: AbortSignal;
}): void {
  const { el, state, signal } = opts;
  const markInput = (windowMs = USER_INPUT_MS): void => {
    state.userInputUntil = Math.max(
      state.userInputUntil,
      performance.now() + windowMs,
    );
  };
  const enterReadingIfScrollable = (): void => {
    if (el.scrollHeight <= el.clientHeight + 2) return;
    const wasFollowing = state.mode === "following";
    state.mode = "reading";
    state.smoothUntil = 0;
    if (wasFollowing) captureReadingAnchor(el, state);
  };
  el.addEventListener(
    "wheel",
    (ev) => {
      markInput();
      if (ev.deltaY < 0) enterReadingIfScrollable();
    },
    { passive: true, signal },
  );
  el.addEventListener(
    "touchstart",
    (ev) => {
      state.touchActive = true;
      state.touchStartY = ev.touches[0]?.clientY ?? null;
      markInput(TOUCH_MOMENTUM_MS);
    },
    { passive: true, signal },
  );
  el.addEventListener(
    "touchmove",
    (ev) => {
      markInput(TOUCH_MOMENTUM_MS);
      const y = ev.touches[0]?.clientY;
      if (state.touchStartY === null || y === undefined) return;
      const dy = y - state.touchStartY;
      if (dy > 4) enterReadingIfScrollable();
      // Downward swipe over messages dismisses an open software keyboard cleanly.
      if (dy > 24) {
        const root = el.getRootNode();
        const active =
          root instanceof ShadowRoot
            ? root.activeElement
            : document.activeElement;
        if (isEditableTarget(active) && active instanceof HTMLElement) {
          active.blur();
        }
      }
    },
    { passive: true, signal },
  );
  const onTouchDone = (): void => {
    state.touchActive = false;
    state.touchStartY = null;
    markInput(TOUCH_MOMENTUM_MS);
  };
  el.addEventListener("touchend", onTouchDone, { passive: true, signal });
  el.addEventListener("touchcancel", onTouchDone, { passive: true, signal });
  el.addEventListener(
    "keydown",
    (ev) => {
      if (isEditableTarget(ev.target)) return;
      if (UP_KEYS.has(ev.key) || (ev.key === " " && ev.shiftKey)) {
        markInput();
        enterReadingIfScrollable();
      } else if (DOWN_KEYS.has(ev.key) || ev.key === " ") {
        markInput();
      }
    },
    { signal },
  );
  el.addEventListener(
    "pointerdown",
    (ev) => {
      if (!isScrollbarPointerDown(el, ev)) return;
      state.scrollbarDrag = true;
      markInput(400);
    },
    { signal },
  );
  const onPointerDone = (): void => {
    if (!state.scrollbarDrag) return;
    state.scrollbarDrag = false;
    markInput();
  };
  window.addEventListener("pointerup", onPointerDone, { signal });
  window.addEventListener("pointercancel", onPointerDone, { signal });
}

function applyReaderHoldResize(
  el: HTMLElement,
  state: ScrollMachineState,
  delta: { readonly grew: boolean; readonly shrank: boolean },
): void {
  const near = isNearBottom(el);
  if (delta.grew && !near) state.mode = "reading";
  else if (delta.shrank && near) state.mode = "following";
}

function syncPendingUserScroll(
  el: HTMLElement,
  state: ScrollMachineState,
): void {
  const userScrollDelta = el.scrollTop - state.prevScrollTop;
  if (Math.abs(userScrollDelta) <= 0.5) return;
  state.prevScrollTop = el.scrollTop;
  if (userScrollDelta < -2 && state.mode === "following") {
    state.mode = "reading";
    state.smoothUntil = 0;
  }
  if (state.anchorEl?.isConnected) {
    state.anchorTop -= userScrollDelta;
  }
}

function handleTrackResize(opts: {
  readonly el: HTMLElement;
  readonly trackEl: Element | null;
  readonly state: ScrollMachineState;
  readonly writeBottom: () => void;
}): void {
  const { el, trackEl, state, writeBottom } = opts;
  syncPendingUserScroll(el, state);
  const nextTrackH = measureTrackHeight(el, trackEl);
  const nextClientH = el.clientHeight;
  const grew = nextTrackH > state.prevTrackH + 0.5;
  const shrank = nextTrackH < state.prevTrackH - 0.5;
  const viewportShrank = nextClientH < state.prevClientH - 0.5;
  state.prevTrackH = nextTrackH;
  state.prevClientH = nextClientH;
  const now = performance.now();
  if (now < state.readerHoldUntil) {
    applyReaderHoldResize(el, state, { grew, shrank });
    return;
  }
  if (state.mode === "following") {
    if ((grew || viewportShrank) && now >= state.smoothUntil) writeBottom();
    return;
  }
  if (grew || shrank) {
    compensateReadingAnchor(el, state);
  }
}

function createThreadScrollController(opts: {
  readonly el: HTMLElement;
  readonly trackEl: Element | null;
  readonly initialFollow: boolean;
  readonly onHasNewBelow: (next: boolean) => void;
}): ThreadScrollController {
  const { el, trackEl, onHasNewBelow } = opts;
  const state: ScrollMachineState = {
    mode: opts.initialFollow ? "following" : "reading",
    hasNewBelow: false,
    userInputUntil: 0,
    touchActive: false,
    touchStartY: null,
    scrollbarDrag: false,
    readerHoldUntil: 0,
    smoothUntil: 0,
    openRafId: 0,
    prevTrackH: measureTrackHeight(el, trackEl),
    prevClientH: el.clientHeight,
    prevScrollTop: el.scrollTop,
    anchorEl: null,
    anchorTop: 0,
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
  const isUserScrollActive = (): boolean =>
    state.touchActive ||
    state.scrollbarDrag ||
    performance.now() < state.userInputUntil;

  const listeners = new AbortController();
  const { signal } = listeners;
  attachUserInputListeners({ el, state, signal });

  el.addEventListener(
    REPLY_READER_RESIZE_EVENT,
    () => {
      state.readerHoldUntil = performance.now() + READER_HOLD_MS;
      state.smoothUntil = 0;
    },
    { signal },
  );
  el.addEventListener(
    "scroll",
    () => {
      const now = performance.now();
      const curTop = el.scrollTop;
      const scrolledUp = curTop < state.prevScrollTop - 2;
      state.prevScrollTop = curTop;
      if (isNearBottom(el)) {
        if (now >= state.readerHoldUntil) {
          state.mode = "following";
          state.smoothUntil = 0;
          setHasNew(false);
        }
        return;
      }
      if (state.mode === "following" && (isUserScrollActive() || scrolledUp)) {
        state.mode = "reading";
        state.smoothUntil = 0;
      }
      if (state.mode === "reading") captureReadingAnchor(el, state);
    },
    { passive: true, signal },
  );
  el.addEventListener(
    "load",
    (ev) => {
      const tag = ev.target instanceof Element ? ev.target.tagName : "";
      if (tag !== "IMG" && tag !== "IFRAME") return;
      const now = performance.now();
      if (now < state.readerHoldUntil) return;
      if (state.mode === "following" && now >= state.smoothUntil) {
        writeBottom();
      } else if (state.mode === "reading") {
        compensateReadingAnchor(el, state);
      }
    },
    { capture: true, signal },
  );

  const ro =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() =>
          handleTrackResize({
            el,
            trackEl: trackEl ?? el.firstElementChild,
            state,
            writeBottom,
          }),
        );
  ro?.observe(el);
  if (trackEl) ro?.observe(trackEl);

  const followNow = (): void => {
    state.mode = "following";
    state.readerHoldUntil = 0;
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
      if (performance.now() < state.readerHoldUntil) return;
      if (state.mode === "following") {
        state.smoothUntil = 0;
        writeBottom();
      } else if (!isNearBottom(el)) {
        setHasNew(true);
      }
    },
    syncIfFollowing: (): void => {
      const now = performance.now();
      if (
        state.mode === "following" &&
        now >= state.readerHoldUntil &&
        now >= state.smoothUntil
      ) {
        writeBottom();
      }
    },
    jumpToLatest: (): void => {
      state.mode = "following";
      state.readerHoldUntil = 0;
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
      state.mode = scrollToBottom ? "following" : "reading";
      state.readerHoldUntil = 0;
      state.smoothUntil = 0;
      state.userInputUntil = 0;
      setHasNew(false);
      const apply = (): void => {
        el.scrollTop = scrollToBottom ? el.scrollHeight : 0;
        state.prevScrollTop = el.scrollTop;
        state.prevTrackH = measureTrackHeight(
          el,
          trackEl ?? el.firstElementChild,
        );
        state.prevClientH = el.clientHeight;
        if (state.mode === "reading") captureReadingAnchor(el, state);
        else state.anchorEl = null;
      };
      apply();
      state.openRafId = window.requestAnimationFrame(() => {
        state.openRafId = 0;
        apply();
      });
    },
    destroy: (): void => {
      window.cancelAnimationFrame(state.openRafId);
      listeners.abort();
      ro?.disconnect();
    },
  };
}

export function useThreadScroll(
  opts: UseThreadScrollOptions,
): ThreadScrollHandle {
  const { scrollRef, trackRef, threadKey, initialFollow } = opts;
  const controllerRef = useRef<ThreadScrollController | null>(null);
  const initialFollowRef = useRef(initialFollow);
  const [hasNewBelow, setHasNewBelow] = useState(false);

  useLayoutEffect(() => {
    initialFollowRef.current = initialFollow;
  }, [initialFollow]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !threadKey) return undefined;
    const trackEl = trackRef?.current ?? el.firstElementChild;
    const ctrl = createThreadScrollController({
      el,
      trackEl,
      initialFollow: initialFollowRef.current,
      onHasNewBelow: setHasNewBelow,
    });
    controllerRef.current = ctrl;
    ctrl.resetForThread(initialFollowRef.current);
    return (): void => {
      ctrl.destroy();
      if (controllerRef.current === ctrl) controllerRef.current = null;
    };
  }, [scrollRef, trackRef, threadKey]);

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
