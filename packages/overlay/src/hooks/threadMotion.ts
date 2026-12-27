import { useEffectEvent, useLayoutEffect, useRef, type RefObject } from "react";
import {
  cancelElementAnimations,
  MOTION_EASE,
  prefersReducedMotion,
  animateHighlightWash,
  animateOpenHeight,
  MOTION_EXIT_MS,
} from "./surfaceMotion.ts";
import { useThreadScroll } from "./threadScroll.ts";
import { stableItemKey } from "../store/overlayStore.ts";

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
      {
        height: "0px",
        minHeight: "0px",
        paddingTop: "0px",
        paddingBottom: "0px",
        borderBottomWidth: "0px",
        opacity: 0,
      },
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
      animateOpenHeight(el, {
        durationMs: 260,
        translateY: -3,
        collapseBox: true,
      });
      animateHighlightWash(el, 800);
    }
  }
}

export function useSendNotesMotion(
  listRef: RefObject<HTMLDivElement | null>,
  noteIdsKey: string,
): void {
  const prevElRef = useRef<HTMLDivElement | null>(null);
  const prevRef = useRef<PrevSendNoteSnap | null>(null);
  useLayoutEffect(() => {
    const listEl = listRef.current;
    if (!listEl || noteIdsKey.length < 0) {
      prevElRef.current = null;
      prevRef.current = null;
      return;
    }
    for (const ghost of listEl.querySelectorAll("[data-send-note-ghost]")) {
      ghost.remove();
    }
    const prev = prevElRef.current === listEl ? prevRef.current : null;
    const nextSnap = snapshotNoteRows(listEl);
    if (prev && !prefersReducedMotion()) {
      animateSendNoteDiff(listEl, prev, nextSnap);
    }
    prevElRef.current = listEl;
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
  readonly hasOlder?: boolean;
  readonly loadingOlder?: boolean;
  readonly loadFailed?: boolean;
  readonly onLoadOlder?: () => void;
}

interface ThreadMotionResult {
  readonly hasNewBelow: boolean;
  readonly jumpToLatest: () => void;
}

interface ThreadSnap {
  threadKey: string | null;
  msgIds: Set<string>;
  firstMsgId: string | null;
  firstMsgOffsetTop: number | null;
  pendingCount: number;
  workingVisible: boolean;
}

function animateMessageReveal(targetEl: HTMLElement): void {
  if (prefersReducedMotion() || typeof targetEl.animate !== "function") return;
  cancelElementAnimations(targetEl);
  targetEl.animate(
    [
      { opacity: 0, transform: "translateY(6px)" },
      { opacity: 1, transform: "translateY(0)" },
    ],
    { duration: 240, easing: MOTION_EASE },
  );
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

function resolveTailAdded(
  prevIds: ReadonlySet<string>,
  messages: readonly ThreadMotionEntry[],
): ThreadMotionEntry | null {
  const lastMsg = messages.at(-1);
  return lastMsg && !prevIds.has(stableItemKey(lastMsg.id)) ? lastMsg : null;
}

function updateSnap(opts: {
  readonly el: HTMLElement;
  readonly snap: ThreadSnap;
  readonly threadKey: string;
  readonly messages: readonly ThreadMotionEntry[];
  readonly pendingCount: number;
  readonly workingVisible: boolean;
}): void {
  const firstId = opts.messages[0]?.id ?? null;
  const firstEl = firstId ? findMessageElement(opts.el, firstId) : null;
  opts.snap.threadKey = opts.threadKey;
  opts.snap.msgIds = new Set(opts.messages.map((m) => stableItemKey(m.id)));
  opts.snap.firstMsgId = firstId;
  opts.snap.firstMsgOffsetTop = firstEl ? firstEl.offsetTop : null;
  opts.snap.pendingCount = opts.pendingCount;
  opts.snap.workingVisible = opts.workingVisible;
}

function revealArrivalElements(opts: {
  readonly el: HTMLElement;
  readonly tailAdded: ThreadMotionEntry | null;
  readonly pendingDropped: boolean;
  readonly workingAppeared: boolean;
  readonly workingEl: HTMLElement | null;
}): void {
  const { el, tailAdded, pendingDropped, workingAppeared, workingEl } = opts;
  const skipSettledUser = pendingDropped && tailAdded?.author === "reviewer";
  if (tailAdded && !skipSettledUser) {
    const targetEl = findMessageElement(el, tailAdded.id);
    if (targetEl) animateMessageReveal(targetEl);
  }
  if (workingAppeared && workingEl) animateMessageReveal(workingEl);
}

function maybePreservePrepend(opts: {
  readonly el: HTMLElement;
  readonly snap: ThreadSnap;
  readonly messages: readonly ThreadMotionEntry[];
  readonly preservePrepend: (
    prevFirstEl: HTMLElement | null,
    prevOffsetTop: number | null,
  ) => void;
}): void {
  const prevFirstId = opts.snap.firstMsgId;
  const curFirstId = opts.messages[0]?.id ?? null;
  if (!prevFirstId || !curFirstId) return;
  if (stableItemKey(prevFirstId) === stableItemKey(curFirstId)) return;
  opts.preservePrepend(
    findMessageElement(opts.el, prevFirstId),
    opts.snap.firstMsgOffsetTop,
  );
}

function commitThreadStep(opts: {
  readonly el: HTMLElement;
  readonly snap: ThreadSnap;
  readonly threadKey: string;
  readonly messages: readonly ThreadMotionEntry[];
  readonly pendingCount: number;
  readonly scrollToBottom: boolean;
  readonly scroll: {
    readonly notifyArrival: (a: { readonly fromReviewer: boolean }) => void;
    readonly syncIfFollowing: () => void;
    readonly preservePrepend: (
      prevFirstEl: HTMLElement | null,
      prevOffsetTop: number | null,
    ) => void;
    readonly resetForThread: (scrollToBottom: boolean) => void;
  };
}): void {
  const { el, snap, threadKey, messages, pendingCount, scroll } = opts;
  const workingEl = el.querySelector<HTMLElement>("[data-working-row]");
  const workingVisible = workingEl !== null;
  if (snap.threadKey !== threadKey) {
    updateSnap({ el, snap, threadKey, messages, pendingCount, workingVisible });
    scroll.resetForThread(opts.scrollToBottom);
    return;
  }
  maybePreservePrepend({
    el,
    snap,
    messages,
    preservePrepend: scroll.preservePrepend,
  });
  const tailAdded = resolveTailAdded(snap.msgIds, messages);
  const pendingGrew = pendingCount > snap.pendingCount;
  const pendingDropped = pendingCount < snap.pendingCount;
  const workingAppeared = workingVisible && !snap.workingVisible;
  updateSnap({ el, snap, threadKey, messages, pendingCount, workingVisible });
  if (tailAdded || pendingGrew) {
    scroll.notifyArrival({
      fromReviewer: pendingGrew || tailAdded?.author === "reviewer",
    });
  } else if (workingAppeared) {
    scroll.syncIfFollowing();
  }
  revealArrivalElements({
    el,
    tailAdded,
    pendingDropped,
    workingAppeared,
    workingEl,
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
    hasOlder,
    loadingOlder,
    loadFailed,
    onLoadOlder,
  } = opts;
  const openScrollRef = useRef<{ key: string; scrollToBottom: boolean }>({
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

  const scroll = useThreadScroll({
    scrollRef,
    threadKey,
    initialFollow: scrollToBottomOnOpen,
    hasOlder,
    loadingOlder,
    loadFailed,
    onLoadOlder,
  });
  const { notifyArrival, syncIfFollowing, preservePrepend, resetForThread } =
    scroll;

  const msgCount = messages.length;
  const firstMsgId = messages[0]?.id ?? "";
  const lastMsgId = messages.at(-1)?.id ?? "";
  const workingVisible = Boolean(statusText);
  const readCommitInputs = useEffectEvent(() => ({
    messages,
    scrollToBottomOnOpen,
  }));

  const contentVersion = `${msgCount}:${firstMsgId}:${lastMsgId}:${workingVisible ? 1 : 0}`;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !threadKey || !visible || !contentVersion) return;
    const { messages: curMessages, scrollToBottomOnOpen: openAtBottom } =
      readCommitInputs();
    if (openScrollRef.current.key !== threadKey) {
      openScrollRef.current = {
        key: threadKey,
        scrollToBottom: openAtBottom,
      };
    }
    commitThreadStep({
      el,
      snap: snapRef.current,
      threadKey,
      messages: curMessages,
      pendingCount,
      scrollToBottom: openScrollRef.current.scrollToBottom,
      scroll: {
        notifyArrival,
        syncIfFollowing,
        preservePrepend,
        resetForThread,
      },
    });
  }, [
    scrollRef,
    threadKey,
    contentVersion,
    pendingCount,
    visible,
    notifyArrival,
    syncIfFollowing,
    preservePrepend,
    resetForThread,
  ]);

  return { hasNewBelow: scroll.hasNewBelow, jumpToLatest: scroll.jumpToLatest };
}
