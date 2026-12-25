import {
  useLayoutEffect,
  useRef,
  type RefObject,
  useCallback,
  useEffect,
  useState,
} from "react";
import {
  cancelElementAnimations,
  MOTION_EASE,
  MOTION_ENTER_MS,
  prefersReducedMotion,
  animateHighlightWash,
  animateOpenHeight,
  MOTION_EXIT_MS,
} from "./surfaceMotion.ts";
import { stableItemKey } from "../store/overlayStore.ts";

function animateFlipRow(
  row: HTMLElement,
  prevTop: number | undefined,
  nextTop: number | undefined,
): void {
  if (nextTop === undefined || typeof row.animate !== "function") return;
  if (prevTop === undefined) {
    row.animate(
      [
        { opacity: 0, transform: "translateY(-4px)" },
        { opacity: 1, transform: "translateY(0)" },
      ],
      { duration: 190, easing: MOTION_EASE },
    );
    return;
  }
  const dy = prevTop - nextTop;
  if (Math.abs(dy) > 1) {
    row.animate(
      [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }],
      { duration: MOTION_ENTER_MS, easing: MOTION_EASE },
    );
  }
}

export function useListFlip(
  containerRef: RefObject<HTMLElement | null>,
  epochKey: string,
  orderSignature: string,
): void {
  const prevEpochRef = useRef<string | null>(null);
  const prevPositionsRef = useRef<Map<string, number>>(new Map());
  useLayoutEffect(() => {
    const box = containerRef.current;
    if (!box || orderSignature.length < 0) return;
    const rows = Array.from(
      box.querySelectorAll<HTMLElement>("[data-flip-key]"),
    );
    const sameEpoch = prevEpochRef.current === epochKey;
    const prevMap = prevPositionsRef.current;
    const nextMap = new Map<string, number>();
    for (const row of rows) {
      const key = row.getAttribute("data-flip-key");
      if (!key) continue;
      cancelElementAnimations(row);
      nextMap.set(key, row.getBoundingClientRect().top);
    }
    if (sameEpoch && prevMap.size > 0 && !prefersReducedMotion()) {
      for (const row of rows) {
        const key = row.getAttribute("data-flip-key");
        if (key) animateFlipRow(row, prevMap.get(key), nextMap.get(key));
      }
    }
    prevEpochRef.current = epochKey;
    prevPositionsRef.current = nextMap;
  }, [containerRef, epochKey, orderSignature]);
}

interface SendNoteRowSnap {
  readonly clone: HTMLElement;
  readonly height: number;
  readonly index: number;
}

interface PrevSendNoteSnap {
  readonly ids: Set<string>;
  readonly rows: Map<string, SendNoteRowSnap>;
}

function collapseDeletedNoteGhost(
  listEl: HTMLElement,
  info: SendNoteRowSnap,
): void {
  const { clone, height, index } = info;
  if (height <= 0 || typeof clone.animate !== "function") return;
  clone.removeAttribute("data-send-note-id");
  clone.setAttribute("data-send-note-ghost", "1");
  clone.setAttribute("aria-hidden", "true");
  clone.style.pointerEvents = "none";
  clone.style.overflow = "hidden";
  const rows = listEl.querySelectorAll<HTMLElement>("[data-send-note-id]");
  const before = rows[index] ?? null;
  if (before?.parentNode) before.parentNode.insertBefore(clone, before);
  else listEl.appendChild(clone);
  const anim = clone.animate(
    [
      { height: `${height}px`, opacity: 1 },
      { height: "0px", paddingTop: "0px", paddingBottom: "0px", opacity: 0 },
    ],
    { duration: MOTION_EXIT_MS, easing: MOTION_EASE },
  );
  const cleanup = (): void => {
    if (clone.parentNode) clone.remove();
  };
  anim.addEventListener("finish", cleanup, { once: true });
  anim.addEventListener("cancel", cleanup, { once: true });
}

function snapshotNoteRows(listEl: HTMLElement): PrevSendNoteSnap {
  const ids = new Set<string>();
  const rows = new Map<string, SendNoteRowSnap>();
  Array.from(
    listEl.querySelectorAll<HTMLElement>("[data-send-note-id]"),
  ).forEach((el, index) => {
    const id = el.getAttribute("data-send-note-id");
    if (!id) return;
    ids.add(id);
    const clone = el.cloneNode(true);
    if (clone instanceof HTMLElement) {
      rows.set(id, { clone, height: el.getBoundingClientRect().height, index });
    }
  });
  return { ids, rows };
}

function animateSendNoteDiff(
  listEl: HTMLElement,
  prev: PrevSendNoteSnap,
  nextSnap: PrevSendNoteSnap,
): void {
  for (const [id, info] of prev.rows.entries()) {
    if (!nextSnap.ids.has(id)) collapseDeletedNoteGhost(listEl, info);
  }
  for (const el of listEl.querySelectorAll<HTMLElement>(
    "[data-send-note-id]",
  )) {
    const id = el.getAttribute("data-send-note-id");
    if (id && !prev.ids.has(id)) {
      animateOpenHeight(el, { durationMs: 200, translateY: -3 });
      animateHighlightWash(el, 800);
    }
  }
}

export function useSendNotesMotion(
  listRef: RefObject<HTMLDivElement | null>,
  noteIdsKey: string,
): void {
  const prevRef = useRef<PrevSendNoteSnap | null>(null);
  useLayoutEffect(() => {
    const listEl = listRef.current;
    if (!listEl || noteIdsKey.length < 0) return;
    for (const ghost of listEl.querySelectorAll("[data-send-note-ghost]")) {
      ghost.remove();
    }
    const prev = prevRef.current;
    const nextSnap = snapshotNoteRows(listEl);
    if (prev && !prefersReducedMotion()) {
      animateSendNoteDiff(listEl, prev, nextSnap);
    }
    prevRef.current = nextSnap;
  }, [listRef, noteIdsKey]);
}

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
  const threshold = Math.min(
    24,
    Math.max(12, Math.floor(el.clientHeight * 0.2)),
  );
  return el.scrollHeight - el.clientHeight - el.scrollTop <= threshold;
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
  if (agentReplied && !pinnedRef.current && !isNearBottom(el)) {
    opts.setHasNewBelow(true);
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
    contentGrew: added.length > 0 || pendingGrew || workingAppeared,
    smooth: added.length > 0 || workingAppeared,
    heightAnim,
    setHasNewBelow: opts.setHasNewBelow,
  });
}

function observeThreadBox(
  el: HTMLElement,
  pinnedRef: RefObject<boolean>,
  setHasNewBelow: (v: boolean) => void,
): () => void {
  let prevH = el.clientHeight;
  let prevScrollH = el.scrollHeight;
  let prevScrollTop = el.scrollTop;
  const onScroll = (): void => {
    const near = isNearBottom(el);
    const grew = el.scrollHeight > prevScrollH;
    const scrolledUp = el.scrollTop < prevScrollTop - 1;
    if (near) {
      pinnedRef.current = true;
      setHasNewBelow(false);
    } else if (scrolledUp || !grew) {
      pinnedRef.current = false;
    }
    prevScrollTop = el.scrollTop;
  };
  const anchorOnGrow = (): void => {
    const nextScrollH = el.scrollHeight;
    if (nextScrollH > prevScrollH && pinnedRef.current) {
      el.scrollTop = nextScrollH;
      prevScrollTop = el.scrollTop;
    }
    prevScrollH = nextScrollH;
  };
  const onMediaLoad = (ev: Event): void => {
    const tag = ev.target instanceof Element ? ev.target.tagName : "";
    if (tag === "IMG" || tag === "IFRAME") anchorOnGrow();
  };
  el.addEventListener("scroll", onScroll, { passive: true });
  el.addEventListener("load", onMediaLoad, true);
  const observedChildren = new Set<Element>();
  const ro =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => {
          const nextH = el.clientHeight;
          const nextScrollH = el.scrollHeight;
          if (pinnedRef.current) {
            if (nextScrollH > prevScrollH) el.scrollTop = nextScrollH;
            else if (nextH < prevH) el.scrollTop += prevH - nextH;
            prevScrollTop = el.scrollTop;
          }
          prevH = nextH;
          prevScrollH = nextScrollH;
        });
  const syncObservedChildren = (): void => {
    if (!ro) return;
    const current = new Set<Element>(Array.from(el.children));
    for (const child of observedChildren) {
      if (!current.has(child)) {
        ro.unobserve(child);
        observedChildren.delete(child);
      }
    }
    for (const child of current) {
      if (!observedChildren.has(child)) {
        ro.observe(child);
        observedChildren.add(child);
      }
    }
  };
  ro?.observe(el);
  syncObservedChildren();
  const mo =
    typeof MutationObserver === "undefined" || !ro
      ? null
      : new MutationObserver(syncObservedChildren);
  mo?.observe(el, { childList: true });
  return (): void => {
    el.removeEventListener("scroll", onScroll);
    el.removeEventListener("load", onMediaLoad, true);
    ro?.disconnect();
    mo?.disconnect();
  };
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
  const openScrollRef = useRef<{ key: string; scrollToBottom: boolean }>({
    key: threadKey,
    scrollToBottom: scrollToBottomOnOpen,
  });
  const messagesRef = useRef(messages);
  const snapRef = useRef<ThreadSnap>({
    threadKey: null,
    msgIds: new Set(),
    pendingCount,
    workingHeight: null,
  });
  const [hasNewBelow, setHasNewBelow] = useState(false);

  const msgCount = messages.length;
  const lastMsgId = messages.at(-1)?.id ?? "";
  const workingVisible = Boolean(statusText);

  useLayoutEffect(() => {
    messagesRef.current = messages;
    if (openScrollRef.current.key !== threadKey) {
      openScrollRef.current = {
        key: threadKey,
        scrollToBottom: scrollToBottomOnOpen,
      };
    }
  }, [messages, threadKey, scrollToBottomOnOpen]);

  useEffect(() => {
    const el = scrollRef.current;
    return el ? observeThreadBox(el, pinnedRef, setHasNewBelow) : undefined;
  }, [scrollRef]);

  const contentVersion = `${msgCount}:${lastMsgId}:${workingVisible ? 1 : 0}`;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !threadKey || !visible || !contentVersion) return undefined;
    return runThreadUpdate({
      el,
      snap: snapRef.current,
      pinnedRef,
      threadKey,
      messages: messagesRef.current,
      pendingCount,
      scrollToBottomOnOpen: openScrollRef.current.scrollToBottom,
      setHasNewBelow,
    });
  }, [scrollRef, threadKey, contentVersion, pendingCount, visible]);

  const jumpToLatest = useCallback((): void => {
    const el = scrollRef.current;
    if (!el) return;
    pinnedRef.current = true;
    setHasNewBelow(false);
    scrollToBottomNow(el, true);
  }, [scrollRef]);

  return { hasNewBelow, jumpToLatest };
}
