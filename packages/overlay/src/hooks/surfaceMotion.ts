import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

/** Unified motion core: WAAPI primitives, presence transitions, height folds, and box morphs. */

export const MOTION_EASE = "cubic-bezier(0.25, 0.46, 0.45, 0.94)";
const FOLD_EXIT_EASE = "cubic-bezier(0.4, 0, 0.2, 1)";
export const MOTION_ENTER_MS = 260;
export const MOTION_EXIT_MS = 260;
export const MOTION_MENU_EXIT_MS = 230;
export const MOTION_FOLD_EXIT_MS = 270;
const DOCK_MORPH_MS = 240;

export const prefersReducedMotion = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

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

export function onAnimDone(anim: Animation, fn: () => void): void {
  anim.addEventListener("finish", fn, { once: true });
  anim.addEventListener("cancel", fn, { once: true });
}

export function readTransformShift(cs: CSSStyleDeclaration): {
  x: number;
  y: number;
} {
  const raw = cs.transform;
  if (!raw || raw === "none" || typeof DOMMatrixReadOnly === "undefined") {
    return { x: 0, y: 0 };
  }
  try {
    const { e: x, f: y } = new DOMMatrixReadOnly(raw);
    return { x, y };
  } catch {
    return { x: 0, y: 0 };
  }
}

const canAnimate = (el: HTMLElement | null): el is HTMLElement =>
  el !== null && !prefersReducedMotion() && typeof el.animate === "function";

export function animateMessageReveal(targetEl: HTMLElement): void {
  if (!canAnimate(targetEl)) return;
  cancelElementAnimations(targetEl);
  targetEl.animate(
    [
      { opacity: 0, transform: "translateY(6px)" },
      { opacity: 1, transform: "translateY(0)" },
    ],
    { duration: 240, easing: MOTION_EASE },
  );
}

export function fadeOutNavProgress(
  el: HTMLElement,
  opts: {
    readonly fromTransform: string;
    readonly durationMs: number;
    readonly onFinish: () => void;
  },
): (() => void) | null {
  if (typeof el.animate !== "function") return null;
  const match = /(?:matrix|scaleX)\(\s*([0-9.eE+-]+)/.exec(opts.fromTransform);
  const parsed = match?.[1] ? Number.parseFloat(match[1]) || 0.15 : 0.15;
  const startScale = Math.max(0.08, Math.min(1, parsed));
  const anim = el.animate(
    [
      { transform: `scaleX(${startScale})`, opacity: 1 },
      { transform: `scaleX(${Math.min(1, startScale + 0.14)})`, opacity: 0 },
    ],
    { duration: opts.durationMs, easing: "ease-out", fill: "forwards" },
  );
  anim.addEventListener("finish", opts.onFinish, { once: true });
  return () => anim.cancel();
}

function runHeightFold(
  el: HTMLElement,
  opts: {
    readonly open: boolean;
    readonly wasOpened: boolean;
    readonly ms: number;
  },
): (() => void) | undefined {
  const applyStatic = (visible: boolean): void => {
    el.style.height = visible ? "" : "0px";
    el.style.opacity = visible ? "" : "0";
  };
  if (!canAnimate(el) || (!opts.open && !opts.wasOpened)) {
    applyStatic(opts.open);
    return undefined;
  }
  const fromH = el.getBoundingClientRect().height;
  const fromOp =
    Number.parseFloat(window.getComputedStyle(el).opacity) ||
    (opts.open ? 0 : 1);
  cancelElementAnimations(el);
  if (!opts.open) {
    const anim = el.animate(
      [
        { height: `${fromH}px`, opacity: fromOp },
        { height: "0px", opacity: 0 },
      ],
      { duration: opts.ms, easing: FOLD_EXIT_EASE, fill: "forwards" },
    );
    return () => anim.cancel();
  }
  el.style.height = "auto";
  el.style.opacity = "1";
  const targetH = el.getBoundingClientRect().height;
  if (Math.abs(targetH - fromH) <= 1) {
    applyStatic(true);
    return undefined;
  }
  const anim = el.animate(
    [
      { height: `${fromH}px`, opacity: fromOp },
      { height: `${targetH}px`, opacity: 1 },
    ],
    { duration: opts.ms, easing: MOTION_EASE },
  );
  anim.addEventListener("finish", () => applyStatic(true), { once: true });
  return () => anim.cancel();
}

export function useHeightFold(
  ref: RefObject<HTMLElement | null>,
  opts: {
    readonly mounted: boolean;
    readonly open: boolean;
    readonly ms?: number;
  },
): void {
  const { mounted, open, ms = MOTION_FOLD_EXIT_MS } = opts;
  const wasOpenedRef = useRef(false);
  useLayoutEffect(() => {
    if (!mounted) {
      wasOpenedRef.current = false;
      return undefined;
    }
    const el = ref.current;
    if (!el) return undefined;
    const wasOpened = wasOpenedRef.current;
    if (open) wasOpenedRef.current = true;
    return runHeightFold(el, { open, wasOpened, ms });
  }, [mounted, open, ms, ref]);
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
  const timer = window.setTimeout(onDone, 750);
  return (): void => {
    lead.removeEventListener("transitionend", onEnd);
    window.clearTimeout(timer);
  };
}

function startPresenceExit(
  els: readonly HTMLElement[],
  lead: HTMLElement,
  opts: { readonly defer: boolean; readonly onExited: () => void },
): () => void {
  const finishExit = (): (() => void) => {
    setPhaseOpen(els, false);
    return waitPresenceExit(lead, opts.onExited);
  };
  if (!opts.defer) return finishExit();
  let cancelWait: (() => void) | null = null;
  const cancelPaint = afterFirstPaint(() => {
    cancelWait = finishExit();
  });
  return (): void => {
    cancelPaint();
    cancelWait?.();
  };
}

function enterPresence(
  els: readonly HTMLElement[],
  lead: HTMLElement,
  opts: {
    readonly wasOpened: boolean;
    readonly skipInitial: boolean;
    readonly openedRef: RefObject<HTMLElement | null>;
  },
): (() => void) | undefined {
  const open = (): void => {
    opts.openedRef.current = lead;
    setPhaseOpen(els, true);
  };
  if (!opts.wasOpened && !opts.skipInitial && !prefersReducedMotion()) {
    return afterFirstPaint(open);
  }
  open();
  return undefined;
}

function shouldSkipInitialEnter(opts: {
  readonly prevLead: HTMLElement | null;
  readonly lead: HTMLElement;
  readonly initialOpen: boolean | undefined;
  readonly initialConsumed: boolean;
}): boolean {
  return (
    (opts.prevLead !== null && opts.prevLead !== opts.lead) ||
    (opts.initialOpen === true && !opts.initialConsumed)
  );
}

export function usePresencePhase(options: {
  readonly targets: readonly RefObject<HTMLElement | null>[];
  readonly present: boolean;
  readonly closing: boolean;
  readonly initialOpen?: boolean;
  readonly retargetKey?: string | boolean;
  readonly deferExitToFirstPaint?: boolean;
  readonly onBeforePhase?: () => void;
  readonly onExited: () => void;
}): void {
  const openedRef = useRef<HTMLElement | null>(null);
  const initialConsumedRef = useRef(false);
  const { present, closing, initialOpen, retargetKey } = options;
  const readOptions = useEffectEvent(() => options);

  useLayoutEffect(() => {
    const cur = readOptions();
    const els = cur.targets.flatMap((r) => (r.current ? [r.current] : []));
    const lead = els[0];
    if (!present || !lead) {
      openedRef.current = null;
      if (initialOpen) initialConsumedRef.current = true;
      if (closing) cur.onExited();
      return undefined;
    }
    cur.onBeforePhase?.();
    const prevLead = openedRef.current;
    const wasOpened = prevLead === lead && retargetKey !== "__never__";
    const skipInitial = shouldSkipInitialEnter({
      prevLead,
      lead,
      initialOpen,
      initialConsumed: initialConsumedRef.current,
    });
    initialConsumedRef.current = true;
    if (!closing) {
      return enterPresence(els, lead, { wasOpened, skipInitial, openedRef });
    }
    if (!wasOpened || prefersReducedMotion()) {
      setPhaseOpen(els, false);
      cur.onExited();
      return undefined;
    }
    return startPresenceExit(els, lead, {
      defer: cur.deferExitToFirstPaint === true,
      onExited: () => readOptions().onExited(),
    });
  }, [present, closing, initialOpen, retargetKey]);
}

type FoldPresencePhase = "hidden" | "entering" | "open" | "exiting";

function nextFoldPhase(
  prev: FoldPresencePhase,
  present: boolean,
  reduced: boolean,
): FoldPresencePhase {
  if (present) {
    if (prev === "hidden") return reduced ? "open" : "entering";
    return prev === "exiting" ? "open" : prev;
  }
  if (prev === "entering" || prev === "open") {
    return reduced ? "hidden" : "exiting";
  }
  return prev;
}

export function useFoldPresence<T>(
  value: T | null,
  exitMs = MOTION_FOLD_EXIT_MS,
  options?: {
    readonly animateOnMount?: boolean;
    readonly onExited?: () => void;
  },
): {
  readonly mounted: boolean;
  readonly open: boolean;
  readonly value: T | null;
} {
  const notifyExited = useEffectEvent(() => options?.onExited?.());
  const [box] = useState(() => {
    let retained: T | null = value;
    return (next: T | null, keep: boolean): T | null => {
      if (next !== null) {
        retained = next;
        return next;
      }
      if (!keep) retained = null;
      return retained;
    };
  });
  const [phase, setPhase] = useState<FoldPresencePhase>(() => {
    if (value === null) return "hidden";
    return options?.animateOnMount && !prefersReducedMotion()
      ? "entering"
      : "open";
  });
  const currentPhase = nextFoldPhase(
    phase,
    value !== null,
    prefersReducedMotion(),
  );
  if (currentPhase !== phase) setPhase(currentPhase);

  const prevPhaseRef = useRef(currentPhase);
  useEffect(() => {
    const prevPhase = prevPhaseRef.current;
    prevPhaseRef.current = currentPhase;
    if (currentPhase === "hidden" && prevPhase !== "hidden") {
      notifyExited();
      return undefined;
    }
    if (currentPhase === "entering") {
      return afterFirstPaint(() =>
        setPhase((prev) => (prev === "entering" ? "open" : prev)),
      );
    }
    if (currentPhase === "exiting") {
      const timer = window.setTimeout(() => setPhase("hidden"), exitMs);
      return (): void => window.clearTimeout(timer);
    }
    return undefined;
  }, [currentPhase, exitMs]);

  const activeValue = box(value, currentPhase !== "hidden");
  const mounted = currentPhase !== "hidden" && activeValue !== null;
  return {
    mounted,
    open: value !== null && currentPhase === "open",
    value: mounted ? activeValue : null,
  };
}

type BorderRadii = readonly [string, string, string, string];
type MorphAxis = "both" | "width";

interface MorphRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly w: number;
  readonly h: number;
  readonly innerW: number;
  readonly radii: BorderRadii;
}

interface BoxMorphOptions<T extends HTMLElement> {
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

const readBorderRadii = (cs: CSSStyleDeclaration): BorderRadii => [
  cs.borderTopLeftRadius || "0px",
  cs.borderTopRightRadius || "0px",
  cs.borderBottomRightRadius || "0px",
  cs.borderBottomLeftRadius || "0px",
];

function readMorphRect(
  el: HTMLElement,
  axis: MorphAxis = "both",
): MorphRect | null {
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || (axis === "both" && r.height <= 0)) return null;
  const cs = window.getComputedStyle(el);
  const shift = readTransformShift(cs);
  const left = r.left - shift.x;
  const top = r.top - shift.y;
  const borderX =
    (Number.parseFloat(cs.borderLeftWidth) || 0) +
    (Number.parseFloat(cs.borderRightWidth) || 0);
  return {
    left,
    right: left + r.width,
    top,
    bottom: top + r.height,
    w: r.width,
    h: r.height,
    innerW: Math.max(0, r.width - borderX),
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
  const frameOf = (rect: MorphRect): Keyframe => ({
    width: `${rect.w}px`,
    ...(axis === "both" ? { height: `${rect.h}px` } : {}),
    borderTopLeftRadius: rect.radii[0],
    borderTopRightRadius: rect.radii[1],
    borderBottomRightRadius: rect.radii[2],
    borderBottomLeftRadius: rect.radii[3],
  });
  const [from, to] = [frameOf(prev), frameOf(next)];
  if (positionFlip) {
    const isR = el.style.right !== "" && el.style.right !== "auto";
    const isB = el.style.bottom !== "" && el.style.bottom !== "auto";
    from[isR ? "marginRight" : "marginLeft"] =
      `${isR ? next.right - prev.right : prev.left - next.left}px`;
    to[isR ? "marginRight" : "marginLeft"] = "0px";
    from[isB ? "marginBottom" : "marginTop"] =
      `${isB ? next.bottom - prev.bottom : prev.top - next.top}px`;
    to[isB ? "marginBottom" : "marginTop"] = "0px";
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
    readonly onSettled: () => void;
  },
): () => void {
  const { axis, next, positionFlip, onMorphEnd, onSettled } = opts;
  if (typeof el.animate !== "function") {
    onSettled();
    onMorphEnd?.();
    return () => {};
  }
  const prevStyles = {
    maxWidth: el.style.maxWidth,
    maxHeight: el.style.maxHeight,
    overflow: el.style.overflow,
  };
  const clipHeight = positionFlip || axis === "both";
  el.dataset.morphing = "true";
  el.style.maxWidth = "none";
  if (next.innerW > 0) {
    el.style.setProperty("--morph-inner-w", `${next.innerW}px`);
  }
  if (clipHeight) {
    el.style.maxHeight = "none";
    el.style.overflow = "hidden";
  }
  const anim = el.animate(buildMorphKeyframes(el, opts), {
    duration: positionFlip ? DOCK_MORPH_MS : MOTION_ENTER_MS,
    easing: MOTION_EASE,
  });
  let settled = false;
  const restore = (): void => {
    el.style.maxWidth = prevStyles.maxWidth;
    el.style.removeProperty("--morph-inner-w");
    if (clipHeight) {
      el.style.maxHeight = prevStyles.maxHeight;
      el.style.overflow = prevStyles.overflow;
    }
    delete el.dataset.morphing;
  };
  anim.addEventListener(
    "finish",
    () => {
      if (settled) return;
      settled = true;
      restore();
      onSettled();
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
  opts: {
    readonly axis: MorphAxis;
    readonly suppressTransitions: boolean;
    readonly resolveTarget?: BoxMorphOptions<T>["resolveTargetPosition"];
  },
): MorphRect | null {
  const prevTransition = opts.suppressTransitions ? el.style.transition : "";
  if (opts.suppressTransitions) el.style.transition = "none";
  let rect: MorphRect | null = null;
  if (opts.resolveTarget) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && (opts.axis !== "both" || r.height > 0)) {
      opts.resolveTarget(el, {
        w: Math.round(r.width),
        h: Math.round(r.height),
      });
      rect = readMorphRect(el, opts.axis);
    }
  } else {
    rect = readMorphRect(el, opts.axis);
  }
  if (opts.suppressTransitions) el.style.transition = prevTransition;
  return rect;
}

const isMorphSignificant = (
  prev: MorphRect,
  next: MorphRect,
  opts: { readonly axis: MorphAxis; readonly positionFlip: boolean },
): boolean =>
  Math.abs(prev.w - next.w) > 1 ||
  (opts.axis === "both" && Math.abs(prev.h - next.h) > 1) ||
  (opts.positionFlip &&
    (Math.abs(prev.left - next.left) > 1 || Math.abs(prev.top - next.top) > 1));

function runMorphStep<T extends HTMLElement>(opts: {
  readonly el: T;
  readonly prev: MorphRect | null;
  readonly axis: MorphAxis;
  readonly positionFlip: boolean;
  readonly requireOpenPhase: boolean;
  readonly resolveTarget?: BoxMorphOptions<T>["resolveTargetPosition"];
  readonly onMorphEnd?: () => void;
  readonly activeAnimRef: RefObject<(() => void) | null>;
}): MorphRect | null {
  const { el, prev, axis, positionFlip, requireOpenPhase } = opts;
  const openReady = !requireOpenPhase || el.dataset.phase === "open";
  const next = measureMorphTarget(el, {
    axis,
    suppressTransitions: prev !== null && openReady,
    resolveTarget: opts.resolveTarget,
  });
  if (
    !prev ||
    !next ||
    !openReady ||
    prefersReducedMotion() ||
    !isMorphSignificant(prev, next, { axis, positionFlip })
  ) {
    opts.onMorphEnd?.();
    return next;
  }
  let cancel: (() => void) | null = null;
  cancel = startBoxMorph(el, {
    prev,
    next,
    axis,
    positionFlip,
    onMorphEnd: opts.onMorphEnd,
    onSettled: () => {
      if (opts.activeAnimRef.current === cancel) {
        opts.activeAnimRef.current = null;
      }
    },
  });
  opts.activeAnimRef.current = cancel;
  return next;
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
  const activeAnimRef = useRef<(() => void) | null>(null);
  const readCallbacks = useEffectEvent(() => ({
    resolveTargetPosition,
    onMorphEnd,
  }));

  const captureRect = useCallback((): void => {
    const rect = ref.current ? readMorphRect(ref.current, axis) : null;
    if (rect) prevRectRef.current = rect;
  }, [axis, ref]);
  const cancelActive = useCallback((): void => {
    const active = activeAnimRef.current;
    activeAnimRef.current = null;
    active?.();
  }, []);

  useEffect(() => cancelActive, [cancelActive]);

  useLayoutEffect(() => {
    const el = ref.current;
    const didReset = prevResetRef.current !== resetKey;
    prevResetRef.current = resetKey;
    if (!didReset && el && activeAnimRef.current !== null) captureRect();
    cancelActive();
    if (!morphKey || !el || disabled) {
      prevRectRef.current = null;
      return;
    }
    const { resolveTargetPosition: resolveTarget, onMorphEnd: onEnd } =
      readCallbacks();
    prevRectRef.current = runMorphStep({
      el,
      prev: didReset ? null : prevRectRef.current,
      axis,
      positionFlip,
      requireOpenPhase,
      resolveTarget,
      onMorphEnd: onEnd,
      activeAnimRef,
    });
  }, [
    axis,
    cancelActive,
    captureRect,
    disabled,
    morphKey,
    positionFlip,
    ref,
    requireOpenPhase,
    resetKey,
  ]);

  useLayoutEffect(() => {
    if (
      liveRectKey &&
      ref.current &&
      !disabled &&
      activeAnimRef.current === null
    ) {
      captureRect();
    }
  }, [captureRect, disabled, liveRectKey, ref]);

  return { captureRect };
}
