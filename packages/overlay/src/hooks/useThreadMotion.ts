/**
 * Shared Motion 3 (Option A) hook for live thread conversations in both
 * `WorkbenchPane` and `ThreadMessages`:
 *
 * - Morphs the `Agent · Working…` row smoothly into a newly arrived agent
 *   reply (`prevWorkingHeight -> fullH`, 210ms ease-out).
 * - Animates new messages and appearing working rows cleanly without jumps.
 * - Uses smart scroll: pins to bottom when the reader is already near the
 *   bottom or just sent a message, and keeps scrolled-up readers undisturbed
 *   while exposing `hasNewBelow` + `jumpToLatest()` for a "New reply ↓" pill.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { stableItemKey } from "../actions.ts";
import {
  MOTION_EASE,
  animateOpenHeight,
  cancelElementAnimations,
  prefersReducedMotion,
} from "./useMotionPrimitives.ts";

const PIN_BOTTOM_THRESHOLD_PX = 48;

export interface ThreadMotionEntry {
  readonly id: string;
  readonly author: "reviewer" | "agent";
}

export interface UseThreadMotionOptions {
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly threadKey: string;
  readonly messages: readonly ThreadMotionEntry[];
  readonly pendingCount: number;
  readonly statusText?: string;
  readonly visible?: boolean;
  readonly scrollToBottomOnOpen?: boolean;
}

export interface ThreadMotionResult {
  readonly hasNewBelow: boolean;
  readonly jumpToLatest: () => void;
}

interface ThreadMotionSnapshot {
  threadKey: string | null;
  msgIds: Set<string>;
  pendingCount: number;
  workingHeight: number | null;
}

function isNearBottom(el: HTMLElement): boolean {
  return (
    el.scrollHeight - el.clientHeight - el.scrollTop <= PIN_BOTTOM_THRESHOLD_PX
  );
}

function scrollToBottomNow(el: HTMLElement, smooth: boolean): void {
  if (smooth && !prefersReducedMotion() && typeof el.scrollTo === "function") {
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  } else {
    el.scrollTop = el.scrollHeight;
  }
}

function findMessageEl(
  container: HTMLElement,
  messageId: string,
): HTMLElement | null {
  for (const el of container.querySelectorAll<HTMLElement>("[data-msg-id]")) {
    if (el.getAttribute("data-msg-id") === messageId) return el;
  }
  return null;
}

function animateNewMessage(
  el: HTMLElement,
  morphFromWorkingH: number | null,
): void {
  if (prefersReducedMotion() || typeof el.animate !== "function") return;
  if (morphFromWorkingH !== null && morphFromWorkingH > 0) {
    animateOpenHeight(el, {
      fromHeight: morphFromWorkingH,
      fromOpacity: 0.72,
      translateY: 3,
      durationMs: 210,
    });
    return;
  }
  cancelElementAnimations(el);
  el.animate(
    [
      { opacity: 0, transform: "translateY(6px)" },
      { opacity: 1, transform: "translateY(0)" },
    ],
    { duration: 190, easing: MOTION_EASE },
  );
}

function resolveMorphHeight(
  lastAdded: ThreadMotionEntry,
  workingEl: HTMLElement | null,
  prevWorkingH: number | null,
): number | null {
  if (lastAdded.author !== "agent" || workingEl !== null) return null;
  return prevWorkingH;
}

function animateThreadDelta(opts: {
  readonly container: HTMLElement;
  readonly added: readonly ThreadMotionEntry[];
  readonly workingEl: HTMLElement | null;
  readonly prevWorkingH: number | null;
}): void {
  const { container, added, workingEl, prevWorkingH } = opts;
  const lastAdded = added.at(-1);
  if (lastAdded) {
    const targetEl = findMessageEl(container, stableItemKey(lastAdded.id));
    if (targetEl) {
      animateNewMessage(
        targetEl,
        resolveMorphHeight(lastAdded, workingEl, prevWorkingH),
      );
    }
    return;
  }
  if (workingEl && prevWorkingH === null) {
    animateOpenHeight(workingEl, {
      durationMs: 190,
      translateY: 4,
      fromOpacity: 0,
    });
  }
}

function applySmartThreadScroll(opts: {
  readonly el: HTMLElement;
  readonly pinnedBottomRef: RefObject<boolean>;
  readonly reviewerSent: boolean;
  readonly agentReplied: boolean;
  readonly contentGrew: boolean;
  readonly smooth: boolean;
  readonly onNewBelow: () => void;
}): number | null {
  const { el, pinnedBottomRef, reviewerSent, agentReplied, contentGrew } = opts;
  if ((reviewerSent || pinnedBottomRef.current) && contentGrew) {
    pinnedBottomRef.current = true;
    scrollToBottomNow(el, opts.smooth);
    return window.requestAnimationFrame(() => {
      if (pinnedBottomRef.current) el.scrollTop = el.scrollHeight;
    });
  }
  if (agentReplied && !pinnedBottomRef.current) {
    return window.requestAnimationFrame(() => {
      if (!isNearBottom(el)) opts.onNewBelow();
    });
  }
  return null;
}

function syncSnapshot(
  snap: ThreadMotionSnapshot,
  opts: {
    readonly threadKey: string;
    readonly messages: readonly ThreadMotionEntry[];
    readonly pendingCount: number;
    readonly workingEl: HTMLElement | null;
  },
): void {
  snap.threadKey = opts.threadKey;
  snap.msgIds = new Set(opts.messages.map((m) => stableItemKey(m.id)));
  snap.pendingCount = opts.pendingCount;
  snap.workingHeight = opts.workingEl
    ? opts.workingEl.getBoundingClientRect().height
    : null;
}

function scheduleOpenScroll(
  el: HTMLElement,
  scrollToBottom: boolean,
  onClearNewBelow: () => void,
): () => void {
  const apply = (): void => {
    el.scrollTop = scrollToBottom ? el.scrollHeight : 0;
  };
  apply();
  const rafId = window.requestAnimationFrame(() => {
    apply();
    onClearNewBelow();
  });
  return (): void => window.cancelAnimationFrame(rafId);
}

function runThreadUpdateEffect(opts: {
  readonly el: HTMLElement;
  readonly snap: ThreadMotionSnapshot;
  readonly pinnedBottomRef: RefObject<boolean>;
  readonly threadKey: string;
  readonly messages: readonly ThreadMotionEntry[];
  readonly pendingCount: number;
  readonly statusText?: string;
  readonly scrollToBottomOnOpen: boolean;
  readonly onClearNewBelow: () => void;
  readonly onNewBelow: () => void;
}): (() => void) | undefined {
  const { el, snap, pinnedBottomRef, threadKey, messages, pendingCount } = opts;
  const workingEl = el.querySelector<HTMLElement>("[data-working-row]");
  if (snap.threadKey !== threadKey) {
    syncSnapshot(snap, { threadKey, messages, pendingCount, workingEl });
    pinnedBottomRef.current = opts.scrollToBottomOnOpen;
    return scheduleOpenScroll(
      el,
      opts.scrollToBottomOnOpen,
      opts.onClearNewBelow,
    );
  }
  const added = messages.filter((m) => !snap.msgIds.has(stableItemKey(m.id)));
  const pendingGrew = pendingCount > snap.pendingCount;
  const workingAppeared = Boolean(workingEl) && snap.workingHeight === null;
  animateThreadDelta({
    container: el,
    added,
    workingEl,
    prevWorkingH: snap.workingHeight,
  });
  const rafId = applySmartThreadScroll({
    el,
    pinnedBottomRef,
    reviewerSent: pendingGrew || added.some((m) => m.author === "reviewer"),
    agentReplied: added.some((m) => m.author === "agent"),
    contentGrew:
      added.length > 0 ||
      pendingGrew ||
      workingAppeared ||
      Boolean(opts.statusText),
    smooth: added.length > 0 || workingAppeared,
    onNewBelow: opts.onNewBelow,
  });
  syncSnapshot(snap, { threadKey, messages, pendingCount, workingEl });
  return rafId === null
    ? undefined
    : (): void => window.cancelAnimationFrame(rafId);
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
  const pinnedBottomRef = useRef(scrollToBottomOnOpen);
  const snapRef = useRef<ThreadMotionSnapshot>({
    threadKey: null,
    msgIds: new Set(),
    pendingCount,
    workingHeight: null,
  });
  const [hasNewBelow, setHasNewBelow] = useState(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    let prevHeight = el.clientHeight;
    const onScroll = (): void => {
      const near = isNearBottom(el);
      pinnedBottomRef.current = near;
      if (near) setHasNewBelow(false);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => {
        const nextHeight = el.clientHeight;
        if (nextHeight < prevHeight && pinnedBottomRef.current) {
          el.scrollTop = el.scrollHeight;
        }
        prevHeight = nextHeight;
      });
      ro.observe(el);
    }
    return (): void => {
      el.removeEventListener("scroll", onScroll);
      ro?.disconnect();
    };
  }, [scrollRef]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !threadKey || !visible) return undefined;
    return runThreadUpdateEffect({
      el,
      snap: snapRef.current,
      pinnedBottomRef,
      threadKey,
      messages,
      pendingCount,
      statusText,
      scrollToBottomOnOpen,
      onClearNewBelow: () => setHasNewBelow(false),
      onNewBelow: () => setHasNewBelow(true),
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
    pinnedBottomRef.current = true;
    setHasNewBelow(false);
    scrollToBottomNow(el, true);
  }, [scrollRef]);

  return { hasNewBelow, jumpToLatest };
}
