import {
  isExcludedHostTarget,
  pickHoverBlock,
  rectFromTarget,
  resolveTargetUnderPoint,
  type BoxRect,
  type SelectionDraft,
  type PointerPoint,
  usePointerPhase,
} from "../targeting/domTarget.ts";
import { createSingleTimer } from "./useDomPrimitives.ts";
import {
  isHoverCapable,
  isRegionDrag,
  pickElement,
  pickRegion,
  pointOf,
  type PointerContext,
  distanceBetween,
  type PointerLifecycleOptions,
  createTapTracker,
  attachSelectionListeners,
} from "./pointerTapSelection.ts";
import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useEffectEvent,
  useRef,
} from "react";
import { ensureWindowGuard } from "../lib/dom.ts";

const HOVER_DWELL_MS = 95;
const SHIFT_DRAG_THRESHOLD_PX = 8;
/** How long the rest of an Alt pick's own click sequence stays swallowed. */
const ALT_SUPPRESS_MS = 350;
const ALT_SUPPRESSED_EVENTS = new Set([
  "click",
  "pointerup",
  "mouseup",
  "mousedown",
]);
const WATCHED_TAP_EVENTS = [
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "click",
] as const;

function createHoverOutline(ctx: PointerContext) {
  const { readOptions, store, hostElement, reacted } = ctx;
  const dwellTimer = createSingleTimer();
  let pending: Element | null = null;

  const clear = (): void => {
    dwellTimer.clear();
    pending = null;
    store.dispatch({ type: "hover_clear" });
  };
  const resolveTarget = (pt: PointerPoint, altKey: boolean): Element | null => {
    const { ignoreSelectors } = readOptions();
    if (altKey) {
      return resolveTargetUnderPoint(pt, hostElement, ignoreSelectors);
    }
    const hit = document.elementFromPoint(pt.x, pt.y);
    return hit && !isExcludedHostTarget(hit, hostElement, ignoreSelectors)
      ? pickHoverBlock(hit, reacted)
      : null;
  };
  return {
    clear,
    dropDetached: (): void => {
      if (pending && !pending.isConnected) clear();
    },
    evaluate: (pt: PointerPoint, altKey: boolean): void => {
      const target = resolveTarget(pt, altKey);
      if (target && target === pending) return;
      clear();
      pending = target;
      if (!target) return;
      dwellTimer.start(() => {
        const rect = target.isConnected ? rectFromTarget(target) : null;
        if (rect) store.dispatch({ type: "hover_set", rect });
      }, HOVER_DWELL_MS);
    },
  };
}

function attachCommentListeners(
  ctx: PointerContext,
  swallow: (event: Event) => void,
): () => void {
  const { readOptions, store, hostElement } = ctx;
  const hover = createHoverOutline(ctx);
  const tap = createTapTracker(ctx, hover);
  let lastPointer: PointerPoint | null = null;
  let suppressAltUntil = 0;

  const isFromHost = (event: Event): boolean =>
    event.composedPath().includes(hostElement);
  const readShiftDrag = () => {
    const phase = store.getState();
    return phase.kind === "dragging" && phase.source === "shift" ? phase : null;
  };

  const tryAltPick = (event: PointerEvent): boolean => {
    const opts = readOptions();
    const target =
      event.altKey && opts.commentEnabled
        ? resolveTargetUnderPoint(
            pointOf(event),
            hostElement,
            opts.ignoreSelectors,
          )
        : null;
    if (!target) return false;
    swallow(event);
    suppressAltUntil = performance.now() + ALT_SUPPRESS_MS;
    hover.clear();
    pickElement(target, opts);
    return true;
  };

  const onPress = (event: PointerEvent): void => {
    const opts = readOptions();
    suppressAltUntil = 0;
    hover.clear();
    if (
      event.button !== 0 ||
      performance.now() < opts.guardClickUntilRef.current
    ) {
      tap.cancel();
      return;
    }
    if (opts.allowShiftCapture && event.shiftKey) {
      event.preventDefault();
      store.dispatch({
        type: "drag_start",
        source: "shift",
        origin: pointOf(event),
      });
      return;
    }
    if (!tryAltPick(event) && opts.commentEnabled) tap.begin(event);
  };

  const onCaptureEvent = (event: Event): void => {
    if (isFromHost(event)) return;
    if (
      ALT_SUPPRESSED_EVENTS.has(event.type) &&
      performance.now() <= suppressAltUntil
    ) {
      swallow(event);
      if (event.type === "click") suppressAltUntil = 0;
      return;
    }
    if (event instanceof PointerEvent && event.type === "pointerdown") {
      onPress(event);
    } else {
      tap.enterEvent(event);
    }
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (readShiftDrag()) {
      store.dispatch({
        type: "drag_move",
        point: pointOf(event),
        threshold: SHIFT_DRAG_THRESHOLD_PX,
      });
      return;
    }
    const canHover =
      readOptions().commentEnabled &&
      isHoverCapable(event.pointerType) &&
      event.buttons === 0 &&
      !tap.isActive();
    if (!canHover) {
      hover.clear();
    } else if (isFromHost(event)) {
      lastPointer = null;
      hover.clear();
    } else {
      lastPointer = pointOf(event);
      hover.evaluate(lastPointer, event.altKey);
    }
  };

  const onPointerUp = (event: PointerEvent): void => {
    const drag = readShiftDrag();
    if (!drag) return;
    store.dispatch({ type: "drag_end" });
    const end = pointOf(event);
    if (isRegionDrag(drag.origin, end)) {
      pickRegion(drag.origin, end, readOptions());
    }
  };

  const onKey = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && readShiftDrag()) {
      store.dispatch({ type: "drag_end" });
    } else if (event.key === "Alt" && lastPointer) {
      hover.evaluate(lastPointer, event.altKey);
    }
  };

  const onPointerCancel = (): void => {
    tap.cancel();
    if (store.getState().kind === "dragging") {
      store.dispatch({ type: "drag_end" });
    }
    hover.clear();
  };

  const onPointerCapture = (event: PointerEvent): void => {
    // A touch is captured by its target implicitly, so only a canvas means it.
    const implicit =
      event.pointerType === "touch" &&
      !(event.target instanceof HTMLCanvasElement);
    if (!isFromHost(event) && !implicit) tap.markCaptured();
  };

  const onScroll = (event: Event): void => {
    hover.clear();
    if (!isFromHost(event)) tap.markScrolled();
  };

  const listeners = new AbortController();
  const { signal } = listeners;
  const capture = { capture: true, signal };
  for (const type of WATCHED_TAP_EVENTS) {
    window.addEventListener(type, onCaptureEvent, capture);
    window.addEventListener(
      type,
      (event) => {
        if (!isFromHost(event)) tap.leaveEvent(event);
      },
      { signal },
    );
  }
  window.addEventListener("gotpointercapture", onPointerCapture, capture);
  document.addEventListener("pointermove", onPointerMove, capture);
  document.addEventListener("pointerup", onPointerUp, capture);
  document.addEventListener("pointercancel", onPointerCancel, capture);
  document.addEventListener("pointerleave", hover.clear, { signal });
  window.addEventListener("keydown", onKey, capture);
  window.addEventListener("keyup", onKey, capture);
  window.addEventListener("blur", hover.clear, { signal });
  document.addEventListener("scroll", onScroll, { ...capture, passive: true });
  return (): void => {
    listeners.abort();
    hover.clear();
    tap.dispose();
  };
}

const CAPTURE_DRAG_THRESHOLD_PX = 6;
const PICK_SLOP_PX = 16;

type ShieldEvent = ReactPointerEvent<HTMLDivElement>;

export interface ShieldPointerHandlers {
  readonly onPointerDown: (event: ShieldEvent) => void;
  readonly onPointerMove: (event: ShieldEvent) => void;
  readonly onPointerUp: (event: ShieldEvent) => void;
  readonly onPointerCancel: () => void;
}

/** The shield covers the page in pick and capture modes and owns all input. */
function useShieldHandlers(
  opts: PointerLifecycleOptions,
): ShieldPointerHandlers {
  const { store, hostElement, ignoreSelectors, captureMode } = opts;
  const startRef = useRef<PointerPoint | null>(null);

  const findTarget = (event: ShieldEvent): Element | null =>
    resolveTargetUnderPoint(pointOf(event), hostElement, ignoreSelectors);
  const finishCapture = (origin: PointerPoint, end: PointerPoint): void => {
    store.dispatch({ type: "drag_end" });
    if (!isRegionDrag(origin, end)) return;
    opts.onExitCapture();
    pickRegion(origin, end, opts);
  };
  const finishPick = (event: ShieldEvent): void => {
    const target = findTarget(event);
    store.dispatch({ type: "hover_clear" });
    opts.onExitPick();
    if (target) pickElement(target, opts);
  };

  return {
    onPointerDown: (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const origin = pointOf(event);
      startRef.current = origin;
      if (captureMode) {
        store.dispatch({ type: "drag_start", source: "capture", origin });
      }
    },
    onPointerMove: (event) => {
      event.stopPropagation();
      if (captureMode) {
        if (!startRef.current) return;
        store.dispatch({
          type: "drag_move",
          point: pointOf(event),
          threshold: CAPTURE_DRAG_THRESHOLD_PX,
        });
        return;
      }
      if (!isHoverCapable(event.pointerType)) return;
      const target = findTarget(event);
      const rect = target ? rectFromTarget(target) : null;
      store.dispatch(
        rect ? { type: "hover_set", rect } : { type: "hover_clear" },
      );
    },
    onPointerUp: (event) => {
      event.preventDefault();
      event.stopPropagation();
      const origin = startRef.current;
      startRef.current = null;
      if (!origin) return;
      const end = pointOf(event);
      if (captureMode) finishCapture(origin, end);
      else if (distanceBetween(origin, end) < PICK_SLOP_PX) finishPick(event);
    },
    onPointerCancel: () => {
      startRef.current = null;
      store.dispatch({ type: "reset" });
    },
  };
}

/** Keeps an Alt pick's own press and click from reaching the page. */
function swallowAltPick(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
}

export function usePointerLifecycle(options: PointerLifecycleOptions): {
  readonly hoverRect: BoxRect | null;
  readonly dragRect: BoxRect | null;
  readonly selection: SelectionDraft | null;
  readonly clearSelection: () => void;
  readonly shieldHandlers: ShieldPointerHandlers;
} {
  const { store, hostElement, commentEnabled, pickMode, captureMode } = options;
  const shieldActive = pickMode || captureMode;
  const canHover = (commentEnabled || pickMode) && !captureMode;
  const listensForComments =
    (commentEnabled && !shieldActive) || options.allowShiftCapture;
  const readOptions = useEffectEvent(() => options);
  const reactedRef = useRef(new WeakSet<Element>());
  const prevPickModeRef = useRef(pickMode);

  useEffect(() => {
    const guard = ensureWindowGuard(hostElement.id);
    guard.shieldActive = shieldActive;
    const exitedPick = prevPickModeRef.current && !pickMode;
    prevPickModeRef.current = pickMode;
    if (shieldActive || !canHover || exitedPick) {
      store.dispatch({ type: "hover_clear" });
    }
    return (): void => {
      guard.shieldActive = false;
    };
  }, [hostElement.id, shieldActive, canHover, pickMode, store]);

  useEffect(() => {
    const ctx: PointerContext = {
      readOptions: () => readOptions(),
      store,
      hostElement,
      reacted: reactedRef.current,
    };
    return attachSelectionListeners(ctx);
  }, [hostElement, store]);

  useEffect(() => {
    if (!listensForComments) return undefined;
    return attachCommentListeners(
      {
        readOptions: () => readOptions(),
        store,
        hostElement,
        reacted: reactedRef.current,
      },
      swallowAltPick,
    );
  }, [listensForComments, hostElement, store]);

  const phase = usePointerPhase(store);
  return {
    hoverRect: canHover && phase.kind === "hover" ? phase.rect : null,
    dragRect: phase.kind === "dragging" ? phase.rect : null,
    selection: phase.kind === "selecting" ? phase.draft : null,
    clearSelection: () => store.dispatch({ type: "selection_clear" }),
    shieldHandlers: useShieldHandlers(options),
  };
}
