import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { readFiniteNumber, toRecord } from "../lib/decode.ts";
import { stableItemKey } from "../store/overlayStore.ts";
import { OVERLAY_THEME_CHANGED_EVENT } from "../store/overlayTheme.ts";
import {
  applyDomSearchHighlights,
  centerMatchInsideScroll,
  setActiveDomHighlight,
} from "../workbench/workbenchModel.ts";
import { animateMessageReveal, prefersReducedMotion } from "./surfaceMotion.ts";
import {
  activeElementInRoot,
  readEventDetail,
  useWindowEvents,
} from "./useDomPrimitives.ts";

interface ThreadMotionEntry {
  readonly id: string;
  readonly author: "reviewer" | "agent";
}

interface UseThreadMotionOptions {
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly threadKey: string;
  readonly messages: readonly ThreadMotionEntry[];
  readonly pendingCount: number;
  readonly statusText?: string;
  readonly visible?: boolean;
  readonly scrollToBottomOnOpen?: boolean;
  readonly hasOlder?: boolean;
  readonly loadingOlder?: boolean;
  readonly loadFailed?: boolean;
  readonly onLoadOlder?: () => void;
}

const MIN_PREFETCH_THRESHOLD_PX = 1600;
const INITIAL_ARM_DELAY_MS = 260;

const isNearBottom = (el: HTMLElement): boolean => {
  const threshold = Math.min(
    24,
    Math.max(12, Math.floor(el.clientHeight * 0.2)),
  );
  return (
    Math.max(
      0,
      Math.max(0, el.scrollHeight - el.clientHeight) - el.scrollTop,
    ) <= threshold
  );
};

const shouldPrefetchTop = (el: HTMLElement, state: ScrollState): boolean => {
  if (el.clientHeight > 0 && el.scrollHeight <= el.clientHeight + 80) {
    return true;
  }
  if (state.pinnedToBottom || !state.armedTopLoad) return false;
  const threadList = el.querySelector<HTMLElement>(".cw-thread");
  const dist = Math.max(
    0,
    el.scrollTop - (threadList ? Math.max(0, threadList.offsetTop) : 0),
  );
  return (
    dist <=
    Math.max(MIN_PREFETCH_THRESHOLD_PX, Math.round(el.clientHeight * 2.5))
  );
};

function blurKeyboardOnDownwardSwipe(el: HTMLElement): void {
  const active = activeElementInRoot(el);
  if (
    active &&
    (active.isContentEditable ||
      active.tagName === "INPUT" ||
      active.tagName === "TEXTAREA" ||
      active.tagName === "SELECT")
  ) {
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
  readonly hasOlder: boolean;
  readonly loadingOlder: boolean;
  readonly loadFailed: boolean;
  readonly onLoadOlder?: () => void;
}

const supportsOverflowAnchor = (): boolean =>
  typeof CSS !== "undefined" &&
  typeof CSS.supports === "function" &&
  CSS.supports("overflow-anchor", "auto");

function createThreadScrollController(opts: {
  readonly el: HTMLElement;
  readonly initialFollow: boolean;
  readonly readTopLoad: () => TopLoadBridge;
  readonly onHasNewBelow: (next: boolean) => void;
}) {
  const { el, readTopLoad, onHasNewBelow } = opts;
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
  const writeScroll = (top: number): void => {
    el.scrollTop = top;
    state.prevScrollTop = el.scrollTop;
  };
  const maybeLoadOlder = (allowRetry = false): void => {
    const topLoad = readTopLoad();
    if (
      !topLoad.hasOlder ||
      topLoad.loadingOlder ||
      (!allowRetry && topLoad.loadFailed)
    ) {
      return;
    }
    if (shouldPrefetchTop(el, state)) topLoad.onLoadOlder?.();
  };

  const listeners = new AbortController();
  const { signal } = listeners;
  const passive = { passive: true, signal };
  el.addEventListener(
    "touchstart",
    (ev) => {
      state.touchStartY = ev.touches[0]?.clientY ?? null;
    },
    passive,
  );
  el.addEventListener(
    "touchmove",
    (ev) => {
      const y = ev.touches[0]?.clientY;
      if (state.touchStartY === null || y === undefined) return;
      if (y - state.touchStartY > 4) state.armedTopLoad = true;
      if (y - state.touchStartY > 24) blurKeyboardOnDownwardSwipe(el);
    },
    passive,
  );
  const clearTouch = (): void => {
    state.touchStartY = null;
  };
  el.addEventListener("touchend", clearTouch, passive);
  el.addEventListener("touchcancel", clearTouch, passive);
  el.addEventListener(
    "click",
    (ev) => {
      if (ev.target instanceof Element && ev.target.closest("summary")) {
        state.pinnedToBottom = false;
      }
    },
    { capture: true, signal },
  );
  el.addEventListener(
    "pair-reply-reader-resize",
    () => {
      state.pinnedToBottom = false;
    },
    { signal },
  );
  const track = el.firstElementChild;
  const trackObserver =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          if (state.pinnedToBottom) writeScroll(el.scrollHeight);
        })
      : null;
  trackObserver?.observe(el);
  if (track) trackObserver?.observe(track);
  el.addEventListener(
    "scroll",
    () => {
      const curTop = el.scrollTop;
      if (curTop < state.prevScrollTop - 2) state.armedTopLoad = true;
      state.prevScrollTop = curTop;
      if (isNearBottom(el)) {
        state.pinnedToBottom = true;
        setHasNew(false);
        return;
      }
      state.pinnedToBottom = false;
      maybeLoadOlder(true);
    },
    passive,
  );

  return {
    notifyArrival: (fromReviewer: boolean): void => {
      if (fromReviewer) {
        state.pinnedToBottom = true;
        setHasNew(false);
        writeScroll(el.scrollHeight);
        return;
      }
      if (state.pinnedToBottom) writeScroll(el.scrollHeight);
      else if (!isNearBottom(el)) setHasNew(true);
    },
    syncIfFollowing: (): void => {
      if (state.pinnedToBottom) writeScroll(el.scrollHeight);
    },
    preservePrepend: (
      prevFirstEl: HTMLElement | null,
      prevOffsetTop: number | null,
    ): void => {
      if (state.pinnedToBottom || !prevFirstEl || prevOffsetTop === null) {
        return;
      }
      const inserted = prevFirstEl.offsetTop - prevOffsetTop;
      if (inserted > 0 && (!nativeAnchor || el.scrollTop <= 2)) {
        writeScroll(el.scrollTop + inserted);
      }
    },
    jumpToLatest: (): void => {
      state.pinnedToBottom = true;
      setHasNew(false);
      if (!prefersReducedMotion() && typeof el.scrollTo === "function") {
        el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
      } else {
        writeScroll(el.scrollHeight);
      }
    },
    resetForThread: (scrollToBottom: boolean): void => {
      window.clearTimeout(state.armTimerId);
      state.pinnedToBottom = scrollToBottom;
      state.armedTopLoad = false;
      setHasNew(false);
      writeScroll(scrollToBottom ? el.scrollHeight : 0);
      maybeLoadOlder();
      state.armTimerId = window.setTimeout(() => {
        state.armedTopLoad = true;
        maybeLoadOlder();
      }, INITIAL_ARM_DELAY_MS);
    },
    checkPrefetch: () => maybeLoadOlder(),
    destroy: (): void => {
      window.clearTimeout(state.armTimerId);
      trackObserver?.disconnect();
      listeners.abort();
    },
  };
}

type ThreadScrollController = ReturnType<typeof createThreadScrollController>;

interface ThreadSnap {
  threadKey: string | null;
  msgIds: Set<string>;
  firstMsgId: string | null;
  firstMsgOffsetTop: number | null;
  pendingCount: number;
  workingVisible: boolean;
}

function findMessageElement(
  container: HTMLElement,
  id: string,
): HTMLElement | null {
  const key = stableItemKey(id);
  return (
    Array.from(container.querySelectorAll<HTMLElement>("[data-msg-id]")).find(
      (el) => el.getAttribute("data-msg-id") === key,
    ) ?? null
  );
}

function updateSnap(
  el: HTMLElement,
  snap: ThreadSnap,
  next: {
    readonly threadKey: string;
    readonly messages: readonly ThreadMotionEntry[];
    readonly pendingCount: number;
    readonly workingVisible: boolean;
  },
): void {
  const firstId = next.messages[0]?.id ?? null;
  const firstEl = firstId ? findMessageElement(el, firstId) : null;
  snap.threadKey = next.threadKey;
  snap.msgIds = new Set(next.messages.map((m) => stableItemKey(m.id)));
  snap.firstMsgId = firstId;
  snap.firstMsgOffsetTop = firstEl ? firstEl.offsetTop : null;
  snap.pendingCount = next.pendingCount;
  snap.workingVisible = next.workingVisible;
}

function revealArrivals(
  el: HTMLElement,
  arrivals: {
    readonly tailAdded: ThreadMotionEntry | null;
    readonly pendingDropped: boolean;
    readonly workingAppeared: boolean;
    readonly workingEl: HTMLElement | null;
  },
): void {
  const { tailAdded, pendingDropped, workingAppeared, workingEl } = arrivals;
  if (tailAdded && !(pendingDropped && tailAdded.author === "reviewer")) {
    const targetEl = findMessageElement(el, tailAdded.id);
    if (targetEl) animateMessageReveal(targetEl);
  }
  if (workingAppeared && workingEl) animateMessageReveal(workingEl);
}

function preservePrepend(opts: {
  readonly el: HTMLElement;
  readonly snap: ThreadSnap;
  readonly messages: readonly ThreadMotionEntry[];
  readonly ctrl: ThreadScrollController;
}): void {
  const prevFirstId = opts.snap.firstMsgId;
  const curFirstId = opts.messages[0]?.id ?? null;
  if (
    prevFirstId &&
    curFirstId &&
    stableItemKey(prevFirstId) !== stableItemKey(curFirstId)
  ) {
    opts.ctrl.preservePrepend(
      findMessageElement(opts.el, prevFirstId),
      opts.snap.firstMsgOffsetTop,
    );
  }
}

function commitThreadStep(opts: {
  readonly el: HTMLElement;
  readonly snap: ThreadSnap;
  readonly threadKey: string;
  readonly messages: readonly ThreadMotionEntry[];
  readonly pendingCount: number;
  readonly scrollToBottom: boolean;
  readonly ctrl: ThreadScrollController;
}): void {
  const { el, snap, threadKey, messages, pendingCount, ctrl } = opts;
  const workingEl = el.querySelector<HTMLElement>("[data-working-row]");
  const workingVisible = workingEl !== null;
  if (snap.threadKey !== threadKey) {
    updateSnap(el, snap, { threadKey, messages, pendingCount, workingVisible });
    ctrl.resetForThread(opts.scrollToBottom);
    return;
  }
  preservePrepend({ el, snap, messages, ctrl });
  const lastMsg = messages.at(-1);
  const tailAdded =
    lastMsg && !snap.msgIds.has(stableItemKey(lastMsg.id)) ? lastMsg : null;
  const pendingGrew = pendingCount > snap.pendingCount;
  const pendingDropped = pendingCount < snap.pendingCount;
  const workingAppeared = workingVisible && !snap.workingVisible;
  updateSnap(el, snap, { threadKey, messages, pendingCount, workingVisible });
  if (tailAdded || pendingGrew) {
    ctrl.notifyArrival(pendingGrew || tailAdded?.author === "reviewer");
  } else if (workingAppeared) ctrl.syncIfFollowing();
  revealArrivals(el, { tailAdded, pendingDropped, workingAppeared, workingEl });
}

const buildContentVersion = (
  messages: readonly ThreadMotionEntry[],
  statusText: string | undefined,
): string =>
  `${messages.length}:${messages[0]?.id ?? ""}:${messages.at(-1)?.id ?? ""}:${statusText ? 1 : 0}`;

export function useThreadLiveMotion(opts: UseThreadMotionOptions): {
  readonly hasNewBelow: boolean;
  readonly jumpToLatest: () => void;
} {
  const { scrollRef, threadKey, messages, pendingCount, statusText } = opts;
  const visible = opts.visible ?? true;
  const scrollToBottomOnOpen = opts.scrollToBottomOnOpen ?? true;
  const hasOlder = opts.hasOlder ?? false;
  const loadingOlder = opts.loadingOlder ?? false;
  const loadFailed = opts.loadFailed ?? false;
  const { onLoadOlder } = opts;
  const ctrlRef = useRef<ThreadScrollController | null>(null);
  const [hasNewBelow, setHasNewBelow] = useState(false);
  const openScrollRef = useRef({
    key: threadKey,
    scrollToBottom: scrollToBottomOnOpen,
  });
  const snapRef = useRef<ThreadSnap>({
    threadKey: null,
    msgIds: new Set(),
    firstMsgId: null,
    firstMsgOffsetTop: null,
    pendingCount,
    workingVisible: false,
  });
  const readCommitInputs = useEffectEvent(() => ({
    messages,
    scrollToBottomOnOpen,
  }));
  const readTopLoad = useEffectEvent((): TopLoadBridge => ({
    hasOlder,
    loadingOlder,
    loadFailed,
    onLoadOlder,
  }));

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !threadKey) return undefined;
    const follow = readCommitInputs().scrollToBottomOnOpen;
    const ctrl = createThreadScrollController({
      el,
      initialFollow: follow,
      readTopLoad,
      onHasNewBelow: setHasNewBelow,
    });
    ctrlRef.current = ctrl;
    ctrl.resetForThread(follow);
    return (): void => {
      ctrl.destroy();
      if (ctrlRef.current === ctrl) ctrlRef.current = null;
    };
  }, [scrollRef, threadKey]);

  useLayoutEffect(() => {
    if (!loadingOlder && hasOlder && !loadFailed) {
      ctrlRef.current?.checkPrefetch();
    }
  }, [loadingOlder, hasOlder, loadFailed]);

  const contentVersion = buildContentVersion(messages, statusText);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const ctrl = ctrlRef.current;
    if (!el || !ctrl || !threadKey || !visible || !contentVersion) return;
    const cur = readCommitInputs();
    if (openScrollRef.current.key !== threadKey) {
      openScrollRef.current = {
        key: threadKey,
        scrollToBottom: cur.scrollToBottomOnOpen,
      };
    }
    commitThreadStep({
      el,
      snap: snapRef.current,
      threadKey,
      messages: cur.messages,
      pendingCount,
      scrollToBottom: openScrollRef.current.scrollToBottom,
      ctrl,
    });
  }, [scrollRef, threadKey, contentVersion, pendingCount, visible]);

  const jumpToLatest = useCallback(
    (): void => ctrlRef.current?.jumpToLatest(),
    [],
  );
  return { hasNewBelow, jumpToLatest };
}

// ── Inline reply iframe sizing & theme sync ──

interface ReplyFrameState {
  readonly frameId: string;
  readonly phase: "loading" | "ready" | "fallback";
  readonly height: number;
}
const REPLY_FALLBACK_TIMEOUT_MS = 12_000;
const MAX_CACHED_REPLY_FRAMES = 128;
const replyFrameHeights = new Map<string, number>();

export const isReplyEscapeMessage = (data: unknown): boolean =>
  toRecord(data)?.type === "pair-reply-escape";

const initialFrameState = (frameId: string): ReplyFrameState => ({
  frameId,
  phase: "loading",
  height: replyFrameHeights.get(frameId) ?? 0,
});

function cacheReplyFrameHeight(frameId: string, height: number): void {
  replyFrameHeights.delete(frameId);
  replyFrameHeights.set(frameId, height);
  if (replyFrameHeights.size > MAX_CACHED_REPLY_FRAMES) {
    const oldest = replyFrameHeights.keys().next().value;
    if (typeof oldest === "string") replyFrameHeights.delete(oldest);
  }
}

function syncReplyFrameScrollAnchor(
  frameEl: HTMLIFrameElement | null,
  cause: unknown,
  deltaH: number,
): void {
  if (!frameEl) return;
  if (cause === "reader") {
    frameEl.dispatchEvent(
      new CustomEvent("pair-reply-reader-resize", { bubbles: true }),
    );
  }
  if (supportsOverflowAnchor() || deltaH === 0) return;
  const scroller = frameEl.closest<HTMLElement>(".msgs, .cw-thread");
  if (!scroller) return;
  const above =
    frameEl.getBoundingClientRect().bottom <=
    scroller.getBoundingClientRect().top + 2;
  if (!above) return;
  window.requestAnimationFrame(() => {
    scroller.scrollTop = Math.max(0, scroller.scrollTop + deltaH);
  });
}

export function useReplyFrame(
  iframeRef: RefObject<HTMLIFrameElement | null>,
  frameId: string,
  opts: { readonly theme: "light" | "dark" },
) {
  const { theme } = opts;
  const [state, setState] = useState(() => initialFrameState(frameId));
  const effective =
    state.frameId === frameId ? state : initialFrameState(frameId);
  if (state.frameId !== frameId) setState(effective);

  useWindowEvents(["message"], (event) => {
    if (!(event instanceof MessageEvent)) return;
    const rec = toRecord(event.data);
    if (rec?.type !== "pair-reply-height" || rec.frameId !== frameId) return;
    const h = readFiniteNumber(rec.height);
    if (h === null || h <= 0) return;
    const height = Math.min(2400, Math.max(24, Math.ceil(h)));
    const prevHeight = replyFrameHeights.get(frameId);
    const deltaH = prevHeight === undefined ? 0 : height - prevHeight;
    syncReplyFrameScrollAnchor(iframeRef.current, rec.cause, deltaH);
    cacheReplyFrameHeight(frameId, height);
    setState((prev) =>
      prev.frameId === frameId &&
      prev.phase === "ready" &&
      prev.height === height
        ? prev
        : { frameId, phase: "ready", height },
    );
  });

  useEffect(() => {
    if (effective.phase !== "loading") return undefined;
    const timer = window.setTimeout(() => {
      setState((prev) =>
        prev.frameId === frameId && prev.phase === "loading"
          ? { frameId, phase: "fallback", height: 0 }
          : prev,
      );
    }, REPLY_FALLBACK_TIMEOUT_MS);
    return (): void => window.clearTimeout(timer);
  }, [effective.phase, frameId]);

  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage(
      { type: "pair-reply-theme", theme },
      "*",
    );
  }, [iframeRef, theme]);

  useWindowEvents([OVERLAY_THEME_CHANGED_EVENT], (event) => {
    const themeCss = readEventDetail(event)?.themeCss;
    if (typeof themeCss === "string" && themeCss.trim()) {
      iframeRef.current?.contentWindow?.postMessage(
        { type: "pair-reply-theme", theme, themeCss },
        "*",
      );
    }
  });

  return {
    height: effective.height,
    measured: effective.phase === "ready",
    failed: effective.phase === "fallback",
  };
}

// ── DOM search highlight & match stepper ──

export function useDomSearchMatchStepper(opts: {
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly enabled: boolean;
  readonly itemKey: string;
  readonly query: string;
  readonly contentVersion: number;
  readonly matchStep?: { readonly seq: number; readonly delta: -1 | 1 };
  readonly onMatchStateChange?: (state: {
    readonly total: number;
    readonly active: number;
  }) => void;
}): void {
  const {
    scrollRef,
    enabled,
    itemKey,
    query,
    contentVersion,
    matchStep,
    onMatchStateChange,
  } = opts;
  const matchesRef = useRef({ total: 0, active: 0 });
  const lastSeqRef = useRef(matchStep?.seq ?? 0);
  const centeredScopeRef = useRef<string | null>(null);
  const report = useEffectEvent((total: number, active: number): void => {
    matchesRef.current = { total, active };
    onMatchStateChange?.({ total, active });
  });
  const trimmed = query.trim();
  const canHighlight = enabled && trimmed.length > 0 && itemKey.length > 0;

  useEffect(() => {
    const el = canHighlight && contentVersion >= 0 ? scrollRef.current : null;
    if (!el) {
      matchesRef.current = { total: 0, active: 0 };
      centeredScopeRef.current = null;
      if (enabled || !itemKey) report(0, 0);
      return undefined;
    }
    const scopeKey = `${itemKey}\0${trimmed}`;
    const shouldCenter = centeredScopeRef.current !== scopeKey;
    const activeIdx = shouldCenter ? 0 : matchesRef.current.active;
    const { total, activeEl, cleanup } = applyDomSearchHighlights(
      el,
      trimmed,
      activeIdx,
    );
    report(total, total > 0 ? Math.min(activeIdx, total - 1) : 0);
    let rafId = 0;
    if (shouldCenter && activeEl) {
      centeredScopeRef.current = scopeKey;
      rafId = window.requestAnimationFrame(() => {
        if (activeEl.isConnected && el.isConnected) {
          centerMatchInsideScroll(el, activeEl);
        }
      });
    }
    return (): void => {
      if (rafId) window.cancelAnimationFrame(rafId);
      cleanup();
    };
  }, [scrollRef, canHighlight, enabled, itemKey, trimmed, contentVersion]);

  useEffect(() => {
    if (!enabled || !matchStep || matchStep.seq === lastSeqRef.current) return;
    lastSeqRef.current = matchStep.seq;
    const el = scrollRef.current;
    const { total, active } = matchesRef.current;
    if (!el || total <= 0) return;
    const next = (active + matchStep.delta + total) % total;
    const activeEl = setActiveDomHighlight(el, next);
    if (activeEl) centerMatchInsideScroll(el, activeEl);
    report(total, next);
  }, [scrollRef, enabled, matchStep]);
}
