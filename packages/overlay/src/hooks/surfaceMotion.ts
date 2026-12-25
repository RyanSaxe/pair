import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  useCallback,
} from "react";

/** Shared motion timing, reduced-motion check, and one-shot WAAPI animations. */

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

export function afterFirstPaint(run: () => void): () => void {
  let second = 0;
  const first = requestAnimationFrame(() => {
    second = requestAnimationFrame(run);
  });
  return (): void => {
    cancelAnimationFrame(first);
    cancelAnimationFrame(second);
  };
}

export function cancelElementAnimations(el: Element | null | undefined): void {
  if (!el || typeof el.getAnimations !== "function") return;
  for (const anim of el.getAnimations()) anim.cancel();
}

interface OpenHeightOptions {
  readonly fromHeight?: number;
  readonly durationMs?: number;
  readonly translateY?: number;
  readonly fromOpacity?: number;
  /** Also grows padding and min-height, which would floor the height at 0. */
  readonly collapseBox?: boolean;
}

export function animateOpenHeight(
  el: HTMLElement,
  opts: OpenHeightOptions = {},
): Animation | null {
  if (prefersReducedMotion() || typeof el.animate !== "function") return null;
  cancelElementAnimations(el);
  const fullH = el.getBoundingClientRect().height;
  if (fullH <= 0) return null;
  const {
    fromHeight = 0,
    fromOpacity = 0,
    translateY = -4,
    durationMs = MOTION_ENTER_MS,
  } = opts;
  const fromH = Math.max(0, Math.min(fullH, fromHeight));
  const prevOverflow = el.style.overflow;
  el.style.overflow = "hidden";
  const anim = el.animate(
    [
      {
        height: `${fromH}px`,
        ...(opts.collapseBox
          ? { minHeight: "0px", paddingTop: "0px", paddingBottom: "0px" }
          : {}),
        opacity: fromOpacity,
        transform: `translateY(${translateY}px)`,
      },
      { height: `${fullH}px`, opacity: 1, transform: "translateY(0)" },
    ],
    { duration: durationMs, easing: MOTION_EASE },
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

const EXIT_PROPERTIES = new Set(["transform", "opacity"]);

export function usePresencePhase(options: {
  readonly targets: readonly RefObject<HTMLElement | null>[];
  readonly present: boolean;
  readonly closing: boolean;
  readonly onBeforePhase?: () => void;
  readonly onExited: () => void;
}): void {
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

type FoldPresencePhase = "hidden" | "entering" | "open" | "exiting";
interface FoldPresenceResult<T> {
  readonly mounted: boolean;
  readonly open: boolean;
  readonly value: T | null;
}
interface FoldPresenceOptions {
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
  const notifyExited = useEffectEvent(() => options?.onExited?.());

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
      notifyExited();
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

interface BoxMorphOptions<T extends HTMLElement> {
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
  "max-height",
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
    el.style.maxWidth = "none";
    el.style.maxHeight = "none";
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
