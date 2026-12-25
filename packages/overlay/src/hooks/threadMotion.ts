import { useLayoutEffect, useRef, type RefObject } from "react";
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
        durationMs: 200,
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
  readonly trackRef?: RefObject<HTMLElement | null>;
  readonly threadKey: string;
  readonly messages: readonly ThreadMotionEntry[];
  readonly pendingCount: number;
  readonly statusText?: string;
  readonly readyVersion?: number;
  readonly visible?: boolean;
  readonly scrollToBottomOnOpen?: boolean;
}

interface ThreadMotionResult {
  readonly hasNewBelow: boolean;
  readonly jumpToLatest: () => void;
}

interface TurnSnap {
  readonly state: string;
  readonly height: number;
}

interface ThreadSnap {
  threadKey: string | null;
  msgIds: Set<string>;
  pendingCount: number;
  workingHeight: number | null;
  turns: Map<string, TurnSnap>;
}

function readTurnSnaps(container: HTMLElement): Map<string, TurnSnap> {
  const out = new Map<string, TurnSnap>();
  for (const el of container.querySelectorAll<HTMLElement>("[data-turn-key]")) {
    const key = el.getAttribute("data-turn-key");
    const state = el.getAttribute("data-turn-state") ?? "reply";
    if (!key) continue;
    out.set(key, { state, height: el.getBoundingClientRect().height });
  }
  return out;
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

function isPendingTurnState(state: string): boolean {
  return state === "working" || state === "loading";
}

function animateSingleTurn(
  el: HTMLElement,
  prev: TurnSnap | undefined,
  nextState: string,
): { readonly matched: boolean; readonly anim: Animation | null } {
  if (prev && isPendingTurnState(prev.state) && nextState === "reply") {
    const fromH = prev.height > 0 ? prev.height : null;
    return { matched: true, anim: animateMessageArrival(el, fromH) };
  }
  if (!prev && isPendingTurnState(nextState)) {
    return {
      matched: true,
      anim: animateOpenHeight(el, {
        durationMs: 190,
        translateY: 4,
        fromOpacity: 0,
      }),
    };
  }
  return { matched: false, anim: null };
}

function animateKeyedTurns(
  container: HTMLElement,
  prevTurns: ReadonlyMap<string, TurnSnap>,
): { readonly anim: Animation | null; readonly morphedTurnKeys: Set<string> } {
  let heightAnim: Animation | null = null;
  const morphedTurnKeys = new Set<string>();
  for (const el of container.querySelectorAll<HTMLElement>("[data-turn-key]")) {
    const key = el.getAttribute("data-turn-key");
    if (!key) continue;
    const nextState = el.getAttribute("data-turn-state") ?? "reply";
    const step = animateSingleTurn(el, prevTurns.get(key), nextState);
    if (!step.matched) continue;
    morphedTurnKeys.add(key);
    heightAnim = step.anim ?? heightAnim;
  }
  return { anim: heightAnim, morphedTurnKeys };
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

function animateAddedMessage(opts: {
  readonly container: HTMLElement;
  readonly lastAdded: ThreadMotionEntry | undefined;
  readonly workingEl: HTMLElement | null;
  readonly prevWorkingH: number | null;
  readonly morphedTurnKeys: ReadonlySet<string>;
}): Animation | null {
  const { container, lastAdded, workingEl, prevWorkingH, morphedTurnKeys } =
    opts;
  if (!lastAdded) return null;
  const targetEl = findMessageElement(container, lastAdded.id);
  if (!targetEl) return null;
  const turnKey = targetEl.getAttribute("data-turn-key") ?? "";
  const turnState = targetEl.getAttribute("data-turn-state") ?? "reply";
  if (morphedTurnKeys.has(turnKey) || isPendingTurnState(turnState)) {
    return null;
  }
  const morphH =
    lastAdded.author === "agent" && workingEl === null ? prevWorkingH : null;
  return animateMessageArrival(targetEl, morphH);
}

function animateThreadDelta(opts: {
  readonly container: HTMLElement;
  readonly added: readonly ThreadMotionEntry[];
  readonly workingEl: HTMLElement | null;
  readonly prevWorkingH: number | null;
  readonly prevTurns: ReadonlyMap<string, TurnSnap>;
}): { readonly anim: Animation | null; readonly revealedReply: boolean } {
  const { container, added, workingEl, prevWorkingH, prevTurns } = opts;
  const keyed = animateKeyedTurns(container, prevTurns);
  const addedAnim = animateAddedMessage({
    container,
    lastAdded: added.at(-1),
    workingEl,
    prevWorkingH,
    morphedTurnKeys: keyed.morphedTurnKeys,
  });
  let heightAnim = addedAnim ?? keyed.anim;
  if (
    workingEl &&
    !workingEl.hasAttribute("data-turn-key") &&
    prevWorkingH === null
  ) {
    heightAnim =
      animateOpenHeight(workingEl, {
        durationMs: 190,
        translateY: 4,
        fromOpacity: 0,
      }) ?? heightAnim;
  }
  return { anim: heightAnim, revealedReply: keyed.morphedTurnKeys.size > 0 };
}

function updateThreadSnap(opts: {
  readonly snap: ThreadSnap;
  readonly threadKey: string;
  readonly messages: readonly ThreadMotionEntry[];
  readonly pendingCount: number;
  readonly container: HTMLElement;
  readonly workingEl: HTMLElement | null;
}): void {
  const { snap, threadKey, messages, pendingCount, container, workingEl } =
    opts;
  snap.threadKey = threadKey;
  snap.msgIds = new Set(messages.map((m) => stableItemKey(m.id)));
  snap.pendingCount = pendingCount;
  snap.workingHeight = workingEl
    ? workingEl.getBoundingClientRect().height
    : null;
  snap.turns = readTurnSnaps(container);
}

function commitThreadMotionStep(opts: {
  readonly el: HTMLElement;
  readonly snap: ThreadSnap;
  readonly threadKey: string;
  readonly messages: readonly ThreadMotionEntry[];
  readonly pendingCount: number;
  readonly scrollToBottom: boolean;
  readonly scroll: ReturnType<typeof useThreadScroll>;
}): (() => void) | undefined {
  const { el, snap, threadKey, messages, pendingCount, scroll } = opts;
  const workingEl = el.querySelector<HTMLElement>("[data-working-row]");
  const snapInput = {
    snap,
    threadKey,
    messages,
    pendingCount,
    container: el,
    workingEl,
  };
  if (snap.threadKey !== threadKey) {
    updateThreadSnap(snapInput);
    scroll.resetForThread(opts.scrollToBottom);
    return undefined;
  }
  const added = messages.filter((m) => !snap.msgIds.has(stableItemKey(m.id)));
  const pendingGrew = pendingCount > snap.pendingCount;
  const workingAppeared = Boolean(workingEl) && snap.workingHeight === null;
  const delta = animateThreadDelta({
    container: el,
    added,
    workingEl,
    prevWorkingH: snap.workingHeight,
    prevTurns: snap.turns,
  });
  updateThreadSnap(snapInput);
  const fromReviewer =
    pendingGrew || added.some((m) => m.author === "reviewer");
  const arrived =
    added.length > 0 || pendingGrew || workingAppeared || delta.revealedReply;
  if (arrived) scroll.notifyArrival({ fromReviewer });
  const { anim } = delta;
  if (!anim) return undefined;
  const onDone = (): void => scroll.syncIfFollowing();
  anim.addEventListener("finish", onDone, { once: true });
  return (): void => anim.removeEventListener("finish", onDone);
}

export function useThreadLiveMotion(
  opts: UseThreadMotionOptions,
): ThreadMotionResult {
  const {
    scrollRef,
    trackRef,
    threadKey,
    messages,
    pendingCount,
    statusText,
    readyVersion = 0,
    visible = true,
    scrollToBottomOnOpen = true,
  } = opts;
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
    turns: new Map(),
  });

  const scroll = useThreadScroll({
    scrollRef,
    trackRef,
    threadKey,
    initialFollow: scrollToBottomOnOpen,
  });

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

  const contentVersion = `${msgCount}:${lastMsgId}:${workingVisible ? 1 : 0}:${readyVersion}`;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !threadKey || !visible || !contentVersion) return undefined;
    return commitThreadMotionStep({
      el,
      snap: snapRef.current,
      threadKey,
      messages: messagesRef.current,
      pendingCount,
      scrollToBottom: openScrollRef.current.scrollToBottom,
      scroll,
    });
  }, [scrollRef, threadKey, contentVersion, pendingCount, visible, scroll]);

  return { hasNewBelow: scroll.hasNewBelow, jumpToLatest: scroll.jumpToLatest };
}
