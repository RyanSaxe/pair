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

function setPhaseOpen(els: readonly HTMLElement[], open: boolean): void {
  for (const el of els) {
    if (open) el.dataset.phase = "open";
    else delete el.dataset.phase;
  }
}

function waitPresenceExit(lead: HTMLElement, onDone: () => void): () => void {
  const onEnd = (ev: TransitionEvent): void => {
    if (ev.target === lead && EXIT_PROPERTIES.has(ev.propertyName)) onDone();
  };
  lead.addEventListener("transitionend", onEnd);
  const timer = window.setTimeout(onDone, 600);
  return (): void => {
    lead.removeEventListener("transitionend", onEnd);
    window.clearTimeout(timer);
  };
}

function openPresenceTargets(opts: {
  readonly els: readonly HTMLElement[];
  readonly lead: HTMLElement;
  readonly wasOpened: boolean;
  readonly skipInitial: boolean;
  readonly openedRef: RefObject<HTMLElement | null>;
}): (() => void) | undefined {
  const open = (): void => {
    opts.openedRef.current = opts.lead;
    setPhaseOpen(opts.els, true);
  };
  if (!opts.wasOpened && !opts.skipInitial) return afterFirstPaint(open);
  open();
  return undefined;
}

export function usePresencePhase(options: {
  readonly targets: readonly RefObject<HTMLElement | null>[];
  readonly present: boolean;
  readonly closing: boolean;
  readonly initialOpen?: boolean;
  readonly onBeforePhase?: () => void;
  readonly onExited: () => void;
}): void {
  const optionsRef = useRef(options);
  const openedRef = useRef<HTMLElement | null>(null);
  const initialConsumedRef = useRef(false);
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
    const skipInitial = cur.initialOpen === true && !initialConsumedRef.current;
    initialConsumedRef.current = true;
    if (!closing) {
      return openPresenceTargets({
        els,
        lead,
        wasOpened,
        skipInitial,
        openedRef,
      });
    }
    setPhaseOpen(els, false);
    if (!wasOpened || prefersReducedMotion()) {
      cur.onExited();
      return undefined;
    }
    return waitPresenceExit(lead, () => optionsRef.current.onExited());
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

const DOCK_MORPH_EASE = "cubic-bezier(0.2, 0.9, 0.3, 1)";
const DOCK_MORPH_MS = 180;
const BOX_MORPH_MS = 200;

type BorderRadii = readonly [string, string, string, string];
type MorphAxis = "both" | "width";

interface MorphRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly w: number;
  readonly h: number;
  readonly radii: BorderRadii;
}

export interface BoxMorphOptions<T extends HTMLElement> {
  readonly morphKey: string;
  readonly resetKey?: string;
  readonly liveRectKey?: string;
  readonly axis?: MorphAxis;
  readonly disabled?: boolean;
  readonly requireOpenPhase?: boolean;
  readonly positionFlip?: boolean;
  readonly onMorphEnd?: () => void;
  readonly resolveTargetPosition?: (
    el: T,
    naturalSize: { readonly w: number; readonly h: number },
  ) => void;
}

function readBorderRadii(cs: CSSStyleDeclaration): BorderRadii {
  return [
    cs.borderTopLeftRadius || "0px",
    cs.borderTopRightRadius || "0px",
    cs.borderBottomRightRadius || "0px",
    cs.borderBottomLeftRadius || "0px",
  ];
}

function readTransformShift(cs: CSSStyleDeclaration): { x: number; y: number } {
  const raw = cs.transform;
  if (!raw || raw === "none" || typeof DOMMatrixReadOnly === "undefined") {
    return { x: 0, y: 0 };
  }
  try {
    const m = new DOMMatrixReadOnly(raw);
    return { x: m.e, y: m.f };
  } catch {
    return { x: 0, y: 0 };
  }
}

function readMorphRect(el: HTMLElement): MorphRect | null {
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  if (w <= 0 || h <= 0) return null;
  const r = el.getBoundingClientRect();
  const cs = window.getComputedStyle(el);
  const shift = readTransformShift(cs);
  const left = r.left + r.width / 2 - shift.x - w / 2;
  const top = r.top + r.height / 2 - shift.y - h / 2;
  return {
    left,
    right: left + w,
    top,
    bottom: top + h,
    w,
    h,
    radii: readBorderRadii(cs),
  };
}

function buildMorphKeyframes(
  el: HTMLElement,
  opts: {
    readonly prev: MorphRect;
    readonly next: MorphRect;
    readonly axis: MorphAxis;
    readonly positionFlip: boolean;
  },
): [Keyframe, Keyframe] {
  const { prev, next, axis, positionFlip } = opts;
  const from: Keyframe = {
    width: `${Math.round(prev.w)}px`,
    borderTopLeftRadius: prev.radii[0],
    borderTopRightRadius: prev.radii[1],
    borderBottomRightRadius: prev.radii[2],
    borderBottomLeftRadius: prev.radii[3],
  };
  const to: Keyframe = {
    width: `${Math.round(next.w)}px`,
    borderTopLeftRadius: next.radii[0],
    borderTopRightRadius: next.radii[1],
    borderBottomRightRadius: next.radii[2],
    borderBottomLeftRadius: next.radii[3],
  };
  if (axis === "both") {
    from.height = `${Math.round(prev.h)}px`;
    to.height = `${Math.round(next.h)}px`;
  }
  if (positionFlip) {
    const isR = el.style.right !== "" && el.style.right !== "auto";
    const isB = el.style.bottom !== "" && el.style.bottom !== "auto";
    const dx = Math.round(
      isR ? next.right - prev.right : prev.left - next.left,
    );
    const dy = Math.round(
      isB ? next.bottom - prev.bottom : prev.top - next.top,
    );
    if (isR) {
      from.marginRight = `${dx}px`;
      to.marginRight = "0px";
    } else {
      from.marginLeft = `${dx}px`;
      to.marginLeft = "0px";
    }
    if (isB) {
      from.marginBottom = `${dy}px`;
      to.marginBottom = "0px";
    } else {
      from.marginTop = `${dy}px`;
      to.marginTop = "0px";
    }
  }
  return [from, to];
}

function startBoxMorph(
  el: HTMLElement,
  opts: {
    readonly prev: MorphRect;
    readonly next: MorphRect;
    readonly axis: MorphAxis;
    readonly positionFlip: boolean;
    readonly onMorphEnd?: () => void;
  },
): () => void {
  const { positionFlip, onMorphEnd } = opts;
  if (typeof el.animate !== "function") {
    onMorphEnd?.();
    return () => {};
  }
  const prevMaxW = el.style.maxWidth;
  const prevMaxH = el.style.maxHeight;
  const prevOverflow = el.style.overflow;
  el.dataset.morphing = "true";
  el.style.maxWidth = "none";
  if (positionFlip) {
    el.style.maxHeight = "none";
    el.style.overflow = "hidden";
  }
  const keyframes = buildMorphKeyframes(el, opts);
  const anim = el.animate(keyframes, {
    duration: positionFlip ? DOCK_MORPH_MS : BOX_MORPH_MS,
    easing: positionFlip ? DOCK_MORPH_EASE : MOTION_EASE,
  });
  let settled = false;
  const restore = (): void => {
    el.style.maxWidth = prevMaxW;
    if (positionFlip) {
      el.style.maxHeight = prevMaxH;
      el.style.overflow = prevOverflow;
    }
    delete el.dataset.morphing;
  };
  anim.addEventListener(
    "finish",
    () => {
      if (settled) return;
      settled = true;
      restore();
      onMorphEnd?.();
    },
    { once: true },
  );
  return (): void => {
    if (settled) return;
    settled = true;
    anim.cancel();
    restore();
  };
}

function measureMorphTarget<T extends HTMLElement>(
  el: T,
  resolveTarget?: BoxMorphOptions<T>["resolveTargetPosition"],
): MorphRect | null {
  if (!resolveTarget) return readMorphRect(el);
  const w = Math.round(el.offsetWidth);
  const h = Math.round(el.offsetHeight);
  if (w <= 0 || h <= 0) return null;
  resolveTarget(el, { w, h });
  return readMorphRect(el);
}

function isMorphSignificant(
  prev: MorphRect,
  next: MorphRect,
  opts: { readonly axis: MorphAxis; readonly positionFlip: boolean },
): boolean {
  if (Math.abs(prev.w - next.w) > 1) return true;
  if (opts.axis === "both" && Math.abs(prev.h - next.h) > 1) return true;
  if (!opts.positionFlip) return false;
  return (
    Math.abs(prev.left - next.left) > 1 || Math.abs(prev.top - next.top) > 1
  );
}

function canRunMorph(opts: {
  readonly el: HTMLElement;
  readonly prev: MorphRect | null;
  readonly next: MorphRect | null;
  readonly axis: MorphAxis;
  readonly positionFlip: boolean;
  readonly requireOpenPhase: boolean;
}): { prev: MorphRect; next: MorphRect } | null {
  const { el, prev, next, axis, positionFlip, requireOpenPhase } = opts;
  if (!prev || !next || prefersReducedMotion()) return null;
  if (requireOpenPhase && el.dataset.phase !== "open") return null;
  return isMorphSignificant(prev, next, { axis, positionFlip })
    ? { prev, next }
    : null;
}

export function useBoxMorph<T extends HTMLElement>(
  ref: RefObject<T | null>,
  opts: BoxMorphOptions<T>,
): { captureRect: () => void } {
  const {
    morphKey,
    resetKey = "",
    liveRectKey,
    axis = "both",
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
    const onEndForMorph = cbRef.current.onMorphEnd;
    const pair = canRunMorph({
      el,
      prev,
      next,
      axis,
      positionFlip,
      requireOpenPhase,
    });
    if (!pair) {
      onEndForMorph?.();
      return undefined;
    }
    const cancel = startBoxMorph(el, {
      ...pair,
      axis,
      positionFlip,
      onMorphEnd: onEndForMorph,
    });
    cleanupRef.current = cancel;
    return cancel;
  }, [
    axis,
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
