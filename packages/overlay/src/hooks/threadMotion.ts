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
}

interface ThreadSnap {
  threadKey: string | null;
  msgIds: Set<string>;
  pendingCount: number;
  workingVisible: boolean;
  turns: Map<string, TurnSnap>;
}

function readTurnSnaps(container: HTMLElement): Map<string, TurnSnap> {
  const out = new Map<string, TurnSnap>();
  for (const el of container.querySelectorAll<HTMLElement>("[data-turn-key]")) {
    const key = el.getAttribute("data-turn-key");
    const state = el.getAttribute("data-turn-state") ?? "reply";
    if (key) out.set(key, { state });
  }
  return out;
}

/** Compositor-only reveal: never animates layout height against ResizeObserver. */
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

function isPendingTurnState(state: string): boolean {
  return state === "working" || state === "loading";
}

function isTailTurnElement(el: HTMLElement): boolean {
  for (let next = el.nextElementSibling; next; next = next.nextElementSibling) {
    if (
      next.hasAttribute("data-msg-id") ||
      next.hasAttribute("data-turn-key") ||
      next.hasAttribute("data-working-row")
    ) {
      return false;
    }
  }
  return true;
}

interface KeyedTurnDelta {
  readonly tailEls: readonly HTMLElement[];
  readonly morphedTurnKeys: ReadonlySet<string>;
  readonly tailRevealed: boolean;
  readonly historicalHydrated: boolean;
}

function classifyTurnTransition(
  prev: TurnSnap | undefined,
  nextState: string,
): "revealed" | "pending" | null {
  if (prev && isPendingTurnState(prev.state) && nextState === "reply") {
    return "revealed";
  }
  if (!prev && isPendingTurnState(nextState)) return "pending";
  return null;
}

function collectKeyedTurnDelta(
  container: HTMLElement,
  prevTurns: ReadonlyMap<string, TurnSnap>,
): KeyedTurnDelta {
  const tailEls: HTMLElement[] = [];
  const morphedTurnKeys = new Set<string>();
  let tailRevealed = false;
  let historicalHydrated = false;
  for (const el of container.querySelectorAll<HTMLElement>("[data-turn-key]")) {
    const key = el.getAttribute("data-turn-key");
    if (!key) continue;
    const nextState = el.getAttribute("data-turn-state") ?? "reply";
    const kind = classifyTurnTransition(prevTurns.get(key), nextState);
    if (!kind) continue;
    morphedTurnKeys.add(key);
    if (isTailTurnElement(el)) {
      tailEls.push(el);
      if (kind === "revealed") tailRevealed = true;
    } else if (kind === "revealed") {
      historicalHydrated = true;
    }
  }
  return { tailEls, morphedTurnKeys, tailRevealed, historicalHydrated };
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

function resolveAddedRevealTarget(opts: {
  readonly container: HTMLElement;
  readonly lastAdded: ThreadMotionEntry | undefined;
  readonly pendingDropped: boolean;
  readonly morphedTurnKeys: ReadonlySet<string>;
}): HTMLElement | null {
  const { container, lastAdded, pendingDropped, morphedTurnKeys } = opts;
  if (!lastAdded) return null;
  if (pendingDropped && lastAdded.author === "reviewer") return null;
  const targetEl = findMessageElement(container, lastAdded.id);
  if (!targetEl) return null;
  const turnKey = targetEl.getAttribute("data-turn-key") ?? "";
  const turnState = targetEl.getAttribute("data-turn-state") ?? "reply";
  if (morphedTurnKeys.has(turnKey) || isPendingTurnState(turnState)) {
    return null;
  }
  return isTailTurnElement(targetEl) ? targetEl : null;
}

function updateThreadSnap(opts: {
  readonly snap: ThreadSnap;
  readonly threadKey: string;
  readonly messages: readonly ThreadMotionEntry[];
  readonly pendingCount: number;
  readonly container: HTMLElement;
  readonly workingVisible: boolean;
}): void {
  const { snap, threadKey, messages, pendingCount, container, workingVisible } =
    opts;
  snap.threadKey = threadKey;
  snap.msgIds = new Set(messages.map((m) => stableItemKey(m.id)));
  snap.pendingCount = pendingCount;
  snap.workingVisible = workingVisible;
  snap.turns = readTurnSnaps(container);
}

interface ThreadScrollActions {
  readonly notifyArrival: (opts: { readonly fromReviewer: boolean }) => void;
  readonly syncIfFollowing: () => void;
  readonly resetForThread: (scrollToBottom: boolean) => void;
}

function collectRevealTargets(opts: {
  readonly el: HTMLElement;
  readonly added: readonly ThreadMotionEntry[];
  readonly workingEl: HTMLElement | null;
  readonly workingAppeared: boolean;
  readonly pendingDropped: boolean;
  readonly keyed: KeyedTurnDelta;
}): readonly HTMLElement[] {
  const targets = [...opts.keyed.tailEls];
  const addedEl = resolveAddedRevealTarget({
    container: opts.el,
    lastAdded: opts.added.at(-1),
    pendingDropped: opts.pendingDropped,
    morphedTurnKeys: opts.keyed.morphedTurnKeys,
  });
  if (addedEl) targets.push(addedEl);
  if (
    opts.workingAppeared &&
    opts.workingEl &&
    !opts.workingEl.hasAttribute("data-turn-key")
  ) {
    targets.push(opts.workingEl);
  }
  return targets;
}

function resolveTailAdded(
  prevIds: ReadonlySet<string>,
  messages: readonly ThreadMotionEntry[],
): readonly ThreadMotionEntry[] {
  const lastMsg = messages.at(-1);
  return lastMsg && !prevIds.has(stableItemKey(lastMsg.id)) ? [lastMsg] : [];
}

function syncScrollAfterDelta(opts: {
  readonly scroll: ThreadScrollActions;
  readonly tailAdded: readonly ThreadMotionEntry[];
  readonly pendingGrew: boolean;
  readonly workingAppeared: boolean;
  readonly keyed: KeyedTurnDelta;
}): void {
  const { scroll, tailAdded, pendingGrew, workingAppeared, keyed } = opts;
  if (tailAdded.length > 0 || pendingGrew || keyed.tailRevealed) {
    scroll.notifyArrival({
      fromReviewer: pendingGrew || tailAdded[0]?.author === "reviewer",
    });
  } else if (workingAppeared || keyed.historicalHydrated) {
    scroll.syncIfFollowing();
  }
}

function commitThreadMotionStep(opts: {
  readonly el: HTMLElement;
  readonly snap: ThreadSnap;
  readonly threadKey: string;
  readonly messages: readonly ThreadMotionEntry[];
  readonly pendingCount: number;
  readonly scrollToBottom: boolean;
  readonly scroll: ThreadScrollActions;
}): void {
  const { el, snap, threadKey, messages, pendingCount, scroll } = opts;
  const workingEl = el.querySelector<HTMLElement>("[data-working-row]");
  const workingVisible = workingEl !== null;
  const snapInput = {
    snap,
    threadKey,
    messages,
    pendingCount,
    container: el,
    workingVisible,
  };
  if (snap.threadKey !== threadKey) {
    updateThreadSnap(snapInput);
    scroll.resetForThread(opts.scrollToBottom);
    return;
  }
  const tailAdded = resolveTailAdded(snap.msgIds, messages);
  const pendingGrew = pendingCount > snap.pendingCount;
  const workingAppeared = workingVisible && !snap.workingVisible;
  const keyed = collectKeyedTurnDelta(el, snap.turns);
  const targets = collectRevealTargets({
    el,
    added: tailAdded,
    workingEl,
    workingAppeared,
    pendingDropped: pendingCount < snap.pendingCount,
    keyed,
  });
  updateThreadSnap(snapInput);
  syncScrollAfterDelta({
    scroll,
    tailAdded,
    pendingGrew,
    workingAppeared,
    keyed,
  });
  for (const targetEl of targets) animateMessageReveal(targetEl);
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
    workingVisible: false,
    turns: new Map(),
  });

  const scroll = useThreadScroll({
    scrollRef,
    trackRef,
    threadKey,
    initialFollow: scrollToBottomOnOpen,
  });
  const { notifyArrival, syncIfFollowing, resetForThread } = scroll;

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
    if (!el || !threadKey || !visible || !contentVersion) return;
    commitThreadMotionStep({
      el,
      snap: snapRef.current,
      threadKey,
      messages: messagesRef.current,
      pendingCount,
      scrollToBottom: openScrollRef.current.scrollToBottom,
      scroll: { notifyArrival, syncIfFollowing, resetForThread },
    });
  }, [
    scrollRef,
    threadKey,
    contentVersion,
    pendingCount,
    visible,
    notifyArrival,
    syncIfFollowing,
    resetForThread,
  ]);

  return { hasNewBelow: scroll.hasNewBelow, jumpToLatest: scroll.jumpToLatest };
}
