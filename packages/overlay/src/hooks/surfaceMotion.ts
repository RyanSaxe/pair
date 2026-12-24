/**
 * Consolidated surface motion, presence, FLIP, and measurement hooks for
 * overlay chrome and panels: presence phases, fold transitions, closing
 * surface layers, WAAPI primitives, box morphing, live thread motion, element
 * sizing, textarea autosizing, and rich-reply iframe sizing.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { stableItemKey } from "../store/overlayStore.ts";

export const MOTION_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
export const MOTION_ENTER_MS = 200;
export const MOTION_EXIT_MS = 180;

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function afterFirstPaint(run: () => void): () => void {
  let second = 0;
  const first = requestAnimationFrame(() => {
    second = requestAnimationFrame(run);
  });
  return (): void => {
    cancelAnimationFrame(first);
    cancelAnimationFrame(second);
  };
}

// ── Presence phases & Fold presence ──

const EXIT_PROPERTIES = new Set(["transform", "opacity"]);

export interface PresencePhaseOptions {
  readonly targets: readonly RefObject<HTMLElement | null>[];
  readonly present: boolean;
  readonly closing: boolean;
  readonly onBeforePhase?: () => void;
  readonly onExited: () => void;
}

export function usePresencePhase(options: PresencePhaseOptions): void {
  const optionsRef = useRef(options);
  const openedRef = useRef<HTMLElement | null>(null);
  const { present, closing } = options;

  useLayoutEffect(() => {
    optionsRef.current = options;
  });

  useLayoutEffect(() => {
    const cur = optionsRef.current;
    const els = cur.targets.flatMap((r) => (r.current ? [r.current] : []));
    const lead = els[0];
    if (!present || !lead) {
      openedRef.current = null;
      if (closing) cur.onExited();
      return undefined;
    }
    cur.onBeforePhase?.();
    const wasOpened = openedRef.current === lead;
    const setOpen = (open: boolean): void => {
      for (const el of els) {
        if (open) el.dataset.phase = "open";
        else delete el.dataset.phase;
      }
    };
    if (!closing) {
      const open = (): void => {
        openedRef.current = lead;
        setOpen(true);
      };
      if (!wasOpened) return afterFirstPaint(open);
      open();
      return undefined;
    }
    setOpen(false);
    if (!wasOpened || prefersReducedMotion()) {
      cur.onExited();
      return undefined;
    }
    const done = (): void => optionsRef.current.onExited();
    const onEnd = (ev: TransitionEvent): void => {
      if (ev.target === lead && EXIT_PROPERTIES.has(ev.propertyName)) done();
    };
    lead.addEventListener("transitionend", onEnd);
    const timer = window.setTimeout(done, 600);
    return (): void => {
      lead.removeEventListener("transitionend", onEnd);
      window.clearTimeout(timer);
    };
  }, [present, closing]);
}

export type FoldPresencePhase = "hidden" | "entering" | "open" | "exiting";
export interface FoldPresenceResult<T> {
  readonly mounted: boolean;
  readonly open: boolean;
  readonly value: T | null;
}
export interface FoldPresenceOptions {
  readonly animateOnMount?: boolean;
  readonly onExited?: () => void;
}

function nextFoldPhase(
  prev: FoldPresencePhase,
  present: boolean,
  reduced: boolean,
): FoldPresencePhase {
  if (present) {
    if (prev === "hidden" || prev === "exiting") {
      return reduced ? "open" : "entering";
    }
    return prev;
  }
  if (prev === "entering" || prev === "open") {
    return reduced ? "hidden" : "exiting";
  }
  return prev;
}

function syncFoldState<T>(
  state: { phase: FoldPresencePhase; exitValue: T | null },
  value: T | null,
): { phase: FoldPresencePhase; exitValue: T | null } {
  const nextPhase = nextFoldPhase(
    state.phase,
    value !== null,
    prefersReducedMotion(),
  );
  let nextExit = state.exitValue;
  if (value !== null) nextExit = value;
  else if (nextPhase === "hidden") nextExit = null;
  return nextPhase !== state.phase || nextExit !== state.exitValue
    ? { phase: nextPhase, exitValue: nextExit }
    : state;
}

export function useFoldPresence<T>(
  value: T | null,
  exitMs = 190,
  options?: FoldPresenceOptions,
): FoldPresenceResult<T> {
  const animateOnMount = options?.animateOnMount === true;
  const onExitedRef = useRef(options?.onExited);
  useEffect(() => {
    onExitedRef.current = options?.onExited;
  });

  const [state, setState] = useState<{
    phase: FoldPresencePhase;
    exitValue: T | null;
  }>(() =>
    value === null
      ? { phase: "hidden", exitValue: null }
      : {
          phase:
            animateOnMount && !prefersReducedMotion() ? "entering" : "open",
          exitValue: value,
        },
  );

  const current = syncFoldState(state, value);
  if (current !== state) setState(current);

  const prevPhaseRef = useRef<FoldPresencePhase>(current.phase);
  useEffect(() => {
    const prevPhase = prevPhaseRef.current;
    prevPhaseRef.current = current.phase;
    if (current.phase === "hidden" && prevPhase !== "hidden") {
      onExitedRef.current?.();
      return undefined;
    }
    if (current.phase === "entering") {
      return afterFirstPaint(() => {
        setState((prev) =>
          prev.phase === "entering" ? { ...prev, phase: "open" } : prev,
        );
      });
    }
    if (current.phase === "exiting") {
      const timer = window.setTimeout(
        () => setState({ phase: "hidden", exitValue: null }),
        exitMs,
      );
      return (): void => window.clearTimeout(timer);
    }
    return undefined;
  }, [current.phase, exitMs]);

  const activeValue = value ?? current.exitValue;
  const mounted = current.phase !== "hidden" && activeValue !== null;
  return {
    mounted,
    open: value !== null && current.phase === "open",
    value: mounted ? activeValue : null,
  };
}

// ── WAAPI primitives & list FLIP ──

export function cancelElementAnimations(el: Element | null | undefined): void {
  if (!el || typeof el.getAnimations !== "function") return;
  for (const anim of el.getAnimations()) anim.cancel();
}

export interface OpenHeightOptions {
  readonly fromHeight?: number;
  readonly durationMs?: number;
  readonly translateY?: number;
  readonly fromOpacity?: number;
}

export function animateOpenHeight(
  el: HTMLElement,
  opts: OpenHeightOptions = {},
): Animation | null {
  if (prefersReducedMotion() || typeof el.animate !== "function") return null;
  cancelElementAnimations(el);
  const fullH = el.getBoundingClientRect().height;
  if (fullH <= 0) return null;
  const fromH = Math.max(0, Math.min(fullH, opts.fromHeight ?? 0));
  const dy = opts.translateY ?? -4;
  const prevOverflow = el.style.overflow;
  el.style.overflow = "hidden";
  const anim = el.animate(
    [
      {
        height: `${fromH}px`,
        opacity: opts.fromOpacity ?? 0,
        transform: dy === 0 ? "none" : `translateY(${dy}px)`,
      },
      { height: `${fullH}px`, opacity: 1, transform: "translateY(0)" },
    ],
    { duration: opts.durationMs ?? MOTION_ENTER_MS, easing: MOTION_EASE },
  );
  const restore = (): void => {
    el.style.overflow = prevOverflow;
  };
  anim.addEventListener("finish", restore, { once: true });
  anim.addEventListener("cancel", restore, { once: true });
  return anim;
}

export function animateHighlightWash(el: HTMLElement, durationMs = 800): void {
  if (prefersReducedMotion() || typeof el.animate !== "function") return;
  const baseBg = window.getComputedStyle(el).backgroundColor;
  el.animate(
    [
      { backgroundColor: "var(--accent-soft)" },
      { backgroundColor: "var(--accent-soft)", offset: 0.28 },
      { backgroundColor: baseBg },
    ],
    { duration: durationMs, easing: "ease-out" },
  );
}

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

// ── Box morph (Dock & Top-Edge Console FLIP) ──

const DOCK_EASE = "170ms cubic-bezier(0.2, 0.9, 0.3, 1)";
const DOCK_TRANSITION = [
  "width",
  "height",
  "margin-left",
  "margin-right",
  "margin-top",
  "margin-bottom",
  "border-radius",
]
  .map((p) => `${p} ${DOCK_EASE}`)
  .concat("box-shadow 170ms ease")
  .join(", ");
const DOCK_MORPH_PROPS = new Set([
  "width",
  "height",
  "margin-left",
  "margin-right",
  "margin-top",
]);

interface MorphRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  w: number;
  h: number;
  anchorAxis: string;
}

export interface BoxMorphOptions<T extends HTMLElement> {
  readonly morphKey: string;
  readonly resetKey?: string;
  readonly liveRectKey?: string;
  readonly observeResize?: boolean;
  readonly disabled?: boolean;
  readonly requireOpenPhase?: boolean;
  readonly positionFlip?: boolean;
  readonly onMorphEnd?: () => void;
  readonly resolveTargetPosition?: (
    el: T,
    naturalSize: { readonly w: number; readonly h: number },
  ) => void;
}

function readAnchorAxis(el: HTMLElement): string {
  const isR = el.style.right !== "" && el.style.right !== "auto";
  const isB = el.style.bottom !== "" && el.style.bottom !== "auto";
  return `${isR ? "r" : "l"}:${isB ? "b" : "t"}`;
}

function readMorphRect(el: HTMLElement): MorphRect | null {
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return {
    left: r.left,
    right: r.right,
    top: r.top,
    bottom: r.bottom,
    w: r.width,
    h: r.height,
    anchorAxis: readAnchorAxis(el),
  };
}

const MORPH_STYLE_PROPS = [
  "width",
  "height",
  "max-width",
  "margin-left",
  "margin-right",
  "margin-top",
  "margin-bottom",
  "overflow",
  "transition",
] as const;

function clearMorphStyles(el: HTMLElement): void {
  for (const prop of MORPH_STYLE_PROPS) el.style.removeProperty(prop);
  delete el.dataset.morphing;
}

function applyMorphStart(
  el: HTMLElement,
  opts: { prev: MorphRect; next: MorphRect; positionFlip: boolean },
): void {
  const { prev, next, positionFlip } = opts;
  el.dataset.morphing = "true";
  el.style.transition = "none";
  if (positionFlip) {
    const isR = el.style.right !== "" && el.style.right !== "auto";
    const isB = el.style.bottom !== "" && el.style.bottom !== "auto";
    const dx = Math.round(
      isR ? next.right - prev.right : prev.left - next.left,
    );
    const dy = Math.round(
      isB ? prev.bottom - next.bottom : prev.top - next.top,
    );
    el.style.overflow = "hidden";
    el.style.width = `${Math.round(prev.w)}px`;
    el.style.height = `${Math.round(prev.h)}px`;
    if (isR) el.style.marginRight = `${dx}px`;
    else el.style.marginLeft = `${dx}px`;
    if (isB) el.style.marginBottom = `${-dy}px`;
    else el.style.marginTop = `${dy}px`;
  } else {
    el.style.maxWidth = "none";
    el.style.width = `${prev.w}px`;
    el.style.height = `${prev.h}px`;
  }
  el.getBoundingClientRect();
  el.style.transition = positionFlip ? DOCK_TRANSITION : "";
  el.style.width = `${next.w}px`;
  el.style.height = `${next.h}px`;
  if (positionFlip) {
    el.style.marginLeft = "0px";
    el.style.marginRight = "0px";
    el.style.marginTop = "0px";
    el.style.marginBottom = "0px";
  }
}

function startBoxMorph(
  el: HTMLElement,
  opts: {
    prev: MorphRect;
    next: MorphRect;
    positionFlip: boolean;
    onMorphEnd?: () => void;
  },
): () => void {
  const { prev, next, positionFlip, onMorphEnd } = opts;
  const pending = new Set<string>();
  if (!positionFlip) {
    if (Math.abs(prev.w - next.w) > 1) pending.add("width");
    if (Math.abs(prev.h - next.h) > 1) pending.add("height");
  }
  applyMorphStart(el, { prev, next, positionFlip });
  let finished = false;
  let timerId: number | null = null;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    el.removeEventListener("transitionend", onEnd);
    if (timerId !== null) window.clearTimeout(timerId);
    clearMorphStyles(el);
    onMorphEnd?.();
  };
  const onEnd = (ev: TransitionEvent): void => {
    if (ev.target !== el) return;
    if (positionFlip) {
      if (DOCK_MORPH_PROPS.has(ev.propertyName)) finish();
      return;
    }
    pending.delete(ev.propertyName);
    if (pending.size === 0) finish();
  };
  el.addEventListener("transitionend", onEnd);
  timerId = window.setTimeout(finish, positionFlip ? 200 : 360);
  return finish;
}

function measureMorphTarget<T extends HTMLElement>(
  el: T,
  resolveTarget?: BoxMorphOptions<T>["resolveTargetPosition"],
): MorphRect | null {
  clearMorphStyles(el);
  if (!resolveTarget) return readMorphRect(el);
  const nat = el.getBoundingClientRect();
  const w = Math.round(nat.width);
  const h = Math.round(nat.height);
  if (w <= 0 || h <= 0) return null;
  resolveTarget(el, { w, h });
  const t = el.getBoundingClientRect();
  return {
    left: t.left,
    right: t.right,
    top: t.top,
    bottom: t.bottom,
    w,
    h,
    anchorAxis: readAnchorAxis(el),
  };
}

function isMorphSignificant(
  prev: MorphRect,
  next: MorphRect,
  positionFlip: boolean,
): boolean {
  if (Math.abs(prev.w - next.w) > 1 || Math.abs(prev.h - next.h) > 1) {
    return true;
  }
  if (!positionFlip) return false;
  return (
    Math.abs(prev.left - next.left) > 1 || Math.abs(prev.top - next.top) > 1
  );
}

function canRunMorph(opts: {
  el: HTMLElement;
  prev: MorphRect | null;
  next: MorphRect | null;
  positionFlip: boolean;
  requireOpenPhase: boolean;
}): { prev: MorphRect; next: MorphRect } | null {
  const { el, prev, next, positionFlip, requireOpenPhase } = opts;
  if (!prev || !next || prefersReducedMotion()) return null;
  if (requireOpenPhase && el.dataset.phase !== "open") return null;
  if (positionFlip && prev.anchorAxis !== next.anchorAxis) return null;
  return isMorphSignificant(prev, next, positionFlip) ? { prev, next } : null;
}

export function useBoxMorph<T extends HTMLElement>(
  ref: RefObject<T | null>,
  opts: BoxMorphOptions<T>,
): { captureRect: () => void } {
  const {
    morphKey,
    resetKey = "",
    liveRectKey,
    observeResize = false,
    disabled = false,
    requireOpenPhase = false,
    positionFlip = false,
    onMorphEnd,
    resolveTargetPosition,
  } = opts;
  const prevRectRef = useRef<MorphRect | null>(null);
  const prevResetRef = useRef(resetKey);
  const cleanupRef = useRef<(() => void) | null>(null);
  const cbRef = useRef({ resolveTargetPosition, onMorphEnd });
  useLayoutEffect(() => {
    cbRef.current = { resolveTargetPosition, onMorphEnd };
  });

  const captureRect = useCallback((): void => {
    const el = ref.current;
    if (!el) return;
    const rect = readMorphRect(el);
    if (rect) prevRectRef.current = rect;
  }, [ref]);

  useEffect(() => {
    const el = ref.current;
    if (
      !observeResize ||
      disabled ||
      !el ||
      typeof ResizeObserver === "undefined"
    ) {
      return undefined;
    }
    const ro = new ResizeObserver(() => {
      if (el.dataset.morphing === "true") return;
      const rect = readMorphRect(el);
      if (rect) prevRectRef.current = rect;
    });
    ro.observe(el);
    return (): void => ro.disconnect();
  }, [disabled, observeResize, ref]);

  const resetPending = useCallback((): void => {
    cleanupRef.current?.();
    cleanupRef.current = null;
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    const didReset = prevResetRef.current !== resetKey;
    prevResetRef.current = resetKey;
    if (!didReset && el?.dataset.morphing === "true") captureRect();
    resetPending();
    if (!morphKey || !el || disabled) {
      prevRectRef.current = null;
      return undefined;
    }
    const next = measureMorphTarget(el, cbRef.current.resolveTargetPosition);
    const prev = didReset ? null : prevRectRef.current;
    prevRectRef.current = next;
    const pair = canRunMorph({
      el,
      prev,
      next,
      positionFlip,
      requireOpenPhase,
    });
    if (!pair) {
      cbRef.current.onMorphEnd?.();
      return undefined;
    }
    const finish = startBoxMorph(el, {
      ...pair,
      positionFlip,
      onMorphEnd: () => cbRef.current.onMorphEnd?.(),
    });
    cleanupRef.current = finish;
    return finish;
  }, [
    captureRect,
    disabled,
    morphKey,
    positionFlip,
    ref,
    requireOpenPhase,
    resetKey,
    resetPending,
  ]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (liveRectKey && el && !disabled && el.dataset.morphing !== "true") {
      captureRect();
    }
  }, [captureRect, disabled, liveRectKey, ref]);

  return { captureRect };
}

// ── Live thread conversation motion & smart scroll ──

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

export function useBlurOnClose(
  closing: boolean,
  dialogRef: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    if (!closing) return;
    const container = dialogRef.current;
    if (!container) return;
    const root = container.getRootNode();
    const active =
      root instanceof ShadowRoot ? root.activeElement : document.activeElement;
    if (active instanceof HTMLElement && container.contains(active)) {
      active.blur();
    }
  }, [closing, dialogRef]);
}
