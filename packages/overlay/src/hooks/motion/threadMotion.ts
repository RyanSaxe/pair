/**
 * Live conversation motion: smart bottom pinning, keyboard-shrink pinning, the
 * "new message below" pill, and the working-row to reply morph.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { stableItemKey } from "../../store/overlayStore.ts";
import {
  animateOpenHeight,
  cancelElementAnimations,
  MOTION_EASE,
  prefersReducedMotion,
} from "./waapi.ts";

export interface ThreadMotionEntry {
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
}
interface ThreadMotionResult {
  readonly hasNewBelow: boolean;
  readonly jumpToLatest: () => void;
}
interface ThreadSnap {
  threadKey: string | null;
  msgIds: Set<string>;
  pendingCount: number;
  workingHeight: number | null;
}

function isNearBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.clientHeight - el.scrollTop <= 48;
}

function scrollToBottomNow(el: HTMLElement, smooth: boolean): void {
  if (smooth && !prefersReducedMotion() && typeof el.scrollTo === "function") {
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  } else {
    el.scrollTop = el.scrollHeight;
  }
}

function animateMessageArrival(
  targetEl: HTMLElement,
  morphH: number | null,
): Animation | null {
  if (prefersReducedMotion() || typeof targetEl.animate !== "function") {
    return null;
  }
  if (morphH !== null && morphH > 0) {
    return animateOpenHeight(targetEl, {
      fromHeight: morphH,
      fromOpacity: 0.72,
      translateY: 3,
      durationMs: 210,
    });
  }
  cancelElementAnimations(targetEl);
  targetEl.animate(
    [
      { opacity: 0, transform: "translateY(6px)" },
      { opacity: 1, transform: "translateY(0)" },
    ],
    { duration: 190, easing: MOTION_EASE },
  );
  return null;
}

function animateThreadDelta(opts: {
  container: HTMLElement;
  added: readonly ThreadMotionEntry[];
  workingEl: HTMLElement | null;
  prevWorkingH: number | null;
}): Animation | null {
  const { container, added, workingEl, prevWorkingH } = opts;
  let heightAnim: Animation | null = null;
  const lastAdded = added.at(-1);
  if (lastAdded) {
    const key = stableItemKey(lastAdded.id);
    const targetEl = Array.from(
      container.querySelectorAll<HTMLElement>("[data-msg-id]"),
    ).find((el) => el.getAttribute("data-msg-id") === key);
    if (targetEl) {
      const morphH =
        lastAdded.author === "agent" && workingEl === null
          ? prevWorkingH
          : null;
      heightAnim = animateMessageArrival(targetEl, morphH);
    }
  }
  if (workingEl && prevWorkingH === null) {
    heightAnim =
      animateOpenHeight(workingEl, {
        durationMs: 190,
        translateY: 4,
        fromOpacity: 0,
      }) ?? heightAnim;
  }
  return heightAnim;
}

function followAnimToBottom(
  el: HTMLElement,
  pinnedRef: RefObject<boolean>,
  anim: Animation,
): () => void {
  let active = true;
  let rafId = 0;
  const step = (): void => {
    if (!active || !pinnedRef.current) return;
    el.scrollTop = el.scrollHeight;
    rafId = window.requestAnimationFrame(step);
  };
  el.scrollTop = el.scrollHeight;
  rafId = window.requestAnimationFrame(step);
  const stop = (): void => {
    if (!active) return;
    active = false;
    window.cancelAnimationFrame(rafId);
    if (pinnedRef.current) el.scrollTop = el.scrollHeight;
  };
  anim.addEventListener("finish", stop, { once: true });
  anim.addEventListener("cancel", stop, { once: true });
  return (): void => {
    active = false;
    window.cancelAnimationFrame(rafId);
  };
}

function applyThreadScroll(opts: {
  el: HTMLElement;
  pinnedRef: RefObject<boolean>;
  reviewerSent: boolean;
  agentReplied: boolean;
  contentGrew: boolean;
  smooth: boolean;
  heightAnim: Animation | null;
  setHasNewBelow: (v: boolean) => void;
}): (() => void) | undefined {
  const { el, pinnedRef, reviewerSent, agentReplied, contentGrew } = opts;
  if ((reviewerSent || pinnedRef.current) && contentGrew) {
    pinnedRef.current = true;
    if (opts.heightAnim) {
      return followAnimToBottom(el, pinnedRef, opts.heightAnim);
    }
    scrollToBottomNow(el, opts.smooth);
    return undefined;
  }
  if (agentReplied && !pinnedRef.current) {
    const rafId = window.requestAnimationFrame(() => {
      if (!isNearBottom(el)) opts.setHasNewBelow(true);
    });
    return (): void => window.cancelAnimationFrame(rafId);
  }
  return undefined;
}

function runThreadUpdate(opts: {
  el: HTMLElement;
  snap: ThreadSnap;
  pinnedRef: RefObject<boolean>;
  threadKey: string;
  messages: readonly ThreadMotionEntry[];
  pendingCount: number;
  statusText?: string;
  scrollToBottomOnOpen: boolean;
  setHasNewBelow: (v: boolean) => void;
}): (() => void) | undefined {
  const { el, snap, pinnedRef, threadKey, messages, pendingCount } = opts;
  const workingEl = el.querySelector<HTMLElement>("[data-working-row]");
  const updateSnap = (): void => {
    snap.threadKey = threadKey;
    snap.msgIds = new Set(messages.map((m) => stableItemKey(m.id)));
    snap.pendingCount = pendingCount;
    snap.workingHeight = workingEl
      ? workingEl.getBoundingClientRect().height
      : null;
  };
  if (snap.threadKey !== threadKey) {
    updateSnap();
    pinnedRef.current = opts.scrollToBottomOnOpen;
    const apply = (): void => {
      el.scrollTop = opts.scrollToBottomOnOpen ? el.scrollHeight : 0;
    };
    apply();
    const rafId = window.requestAnimationFrame(() => {
      apply();
      opts.setHasNewBelow(false);
    });
    return (): void => window.cancelAnimationFrame(rafId);
  }
  const added = messages.filter((m) => !snap.msgIds.has(stableItemKey(m.id)));
  const pendingGrew = pendingCount > snap.pendingCount;
  const workingAppeared = Boolean(workingEl) && snap.workingHeight === null;
  const heightAnim = animateThreadDelta({
    container: el,
    added,
    workingEl,
    prevWorkingH: snap.workingHeight,
  });
  updateSnap();
  return applyThreadScroll({
    el,
    pinnedRef,
    reviewerSent: pendingGrew || added.some((m) => m.author === "reviewer"),
    agentReplied: added.some((m) => m.author === "agent"),
    contentGrew:
      added.length > 0 ||
      pendingGrew ||
      workingAppeared ||
      Boolean(opts.statusText),
    smooth: added.length > 0 || workingAppeared,
    heightAnim,
    setHasNewBelow: opts.setHasNewBelow,
  });
}

export function useThreadLiveMotion(
  opts: UseThreadMotionOptions,
): ThreadMotionResult {
  const {
    scrollRef,
    threadKey,
    messages,
    pendingCount,
    statusText,
    visible = true,
    scrollToBottomOnOpen = true,
  } = opts;
  const pinnedRef = useRef(scrollToBottomOnOpen);
  const snapRef = useRef<ThreadSnap>({
    threadKey: null,
    msgIds: new Set(),
    pendingCount,
    workingHeight: null,
  });
  const [hasNewBelow, setHasNewBelow] = useState(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    let prevH = el.clientHeight;
    const onScroll = (): void => {
      const near = isNearBottom(el);
      pinnedRef.current = near;
      if (near) setHasNewBelow(false);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            const nextH = el.clientHeight;
            if (nextH < prevH && pinnedRef.current) {
              el.scrollTop = el.scrollHeight;
            }
            prevH = nextH;
          });
    ro?.observe(el);
    return (): void => {
      el.removeEventListener("scroll", onScroll);
      ro?.disconnect();
    };
  }, [scrollRef]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !threadKey || !visible) return undefined;
    return runThreadUpdate({
      el,
      snap: snapRef.current,
      pinnedRef,
      threadKey,
      messages,
      pendingCount,
      statusText,
      scrollToBottomOnOpen,
      setHasNewBelow,
    });
  }, [
    scrollRef,
    threadKey,
    messages,
    pendingCount,
    statusText,
    visible,
    scrollToBottomOnOpen,
  ]);

  const jumpToLatest = useCallback((): void => {
    const el = scrollRef.current;
    if (!el) return;
    pinnedRef.current = true;
    setHasNewBelow(false);
    scrollToBottomNow(el, true);
  }, [scrollRef]);

  return { hasNewBelow, jumpToLatest };
}
