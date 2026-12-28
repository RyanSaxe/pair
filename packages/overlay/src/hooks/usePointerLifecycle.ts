import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useEffectEvent,
  useRef,
} from "react";
import { ensureWindowGuard } from "../lib/dom.ts";
import {
  attachSelectionListeners,
  capturePressOrigin,
  didScrollSince,
  distanceBetween,
  hasActiveTextSelection,
  isAriaWidgetOrPopup,
  isExcludedHostTarget,
  isHoverCapable,
  isInteractiveCustomControl,
  isMeaningfulMutation,
  isNativeInteractive,
  isRegionDrag,
  pickClickTarget,
  pickElement,
  pickHoverBlock,
  pickRegion,
  pointOf,
  rectFromTarget,
  resolveTargetUnderPoint,
  type BoxRect,
  type PointerContext,
  type PointerLifecycleOptions,
  type PointerPoint,
  type PressOrigin,
  type SelectionDraft,
  usePointerPhase,
} from "../targeting/domTarget.ts";
import { createSingleTimer } from "./useDomPrimitives.ts";

const HOVER_DWELL_MS = 95;
const SHIFT_DRAG_THRESHOLD_PX = 8;
const WEBKIT_CLICK_FALLBACK_MS = 45;
const TAP_SLOP_PX = 6;
const ALT_SUPPRESS_MS = 350;
const CAPTURE_DRAG_THRESHOLD_PX = 6;
const PICK_SLOP_PX = 16;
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

interface TapSession extends PressOrigin {
  readonly hadSelection: boolean;
  readonly startTarget: Element;
  reacted: boolean;
  activeEvent: string | null;
  microtaskOpen: boolean;
}

const isStaticInteractive = (hit: Element): boolean =>
  isNativeInteractive(hit) ||
  isAriaWidgetOrPopup(hit) ||
  isInteractiveCustomControl(hit, pickClickTarget(hit));

function createTapTracker(
  ctx: PointerContext,
  hover: { readonly clear: () => void; readonly dropDetached: () => void },
) {
  const { readOptions, hostElement, reacted } = ctx;
  const fallbackTimer = createSingleTimer();
  let session: TapSession | null = null;

  const markReacted = (tap: TapSession): void => {
    tap.reacted = true;
    reacted.add(tap.startTarget);
    const block = pickClickTarget(tap.startTarget);
    if (block) reacted.add(block);
  };
  const hasMeaningful = (records: readonly MutationRecord[]): boolean =>
    records.some((rec) => isMeaningfulMutation(rec, hostElement));

  const observer = new MutationObserver((records) => {
    hover.dropDetached();
    if (!session || (session.activeEvent === null && !session.microtaskOpen)) {
      return;
    }
    if (hasMeaningful(records)) markReacted(session);
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeOldValue: true,
    characterData: true,
    characterDataOldValue: true,
  });

  const isBlocked = (
    tap: TapSession,
    pt: PointerPoint,
    detail: number,
  ): boolean => {
    const opts = readOptions();
    return (
      !opts.commentEnabled ||
      opts.pickMode ||
      opts.captureMode ||
      tap.hadSelection ||
      detail >= 2 ||
      didScrollSince(tap) ||
      hasActiveTextSelection() ||
      opts.hitTestHighlight(pt.x, pt.y) !== null
    );
  };

  const finalize = (tap: TapSession, event: MouseEvent): void => {
    if (session === tap) session = null;
    fallbackTimer.clear();
    const pt = pointOf(event);
    const { detail } = event;
    window.setTimeout(() => {
      const pageReacted =
        tap.reacted ||
        hasMeaningful(observer.takeRecords()) ||
        tap.activeEvent !== null;
      tap.microtaskOpen = false;
      if (pageReacted) {
        hover.clear();
        markReacted(tap);
        return;
      }
      if (isBlocked(tap, pt, detail)) return;
      const opts = readOptions();
      const target = tap.startTarget.isConnected
        ? pickClickTarget(tap.startTarget)
        : null;
      if (
        !target ||
        isExcludedHostTarget(target, hostElement, opts.ignoreSelectors) ||
        isInteractiveCustomControl(tap.startTarget, target)
      ) {
        return;
      }
      hover.clear();
      pickElement(target, opts);
    }, 0);
  };

  const onRelease = (tap: TapSession, event: PointerEvent): void => {
    if (
      distanceBetween(pointOf(event), tap) >= TAP_SLOP_PX ||
      didScrollSince(tap)
    ) {
      session = null;
      return;
    }
    fallbackTimer.start(() => {
      if (session === tap) finalize(tap, event);
    }, WEBKIT_CLICK_FALLBACK_MS);
  };

  return {
    isActive: (): boolean => session !== null,
    cancel: (): void => {
      session = null;
    },
    markScrolled: (): void => {
      if (session) session.scrolled = true;
    },
    markCaptured: (): void => {
      if (session) session.reacted = true;
    },
    begin: (event: PointerEvent): void => {
      observer.takeRecords();
      const hit =
        event.target instanceof Element
          ? event.target
          : document.elementFromPoint(event.clientX, event.clientY);
      const usable =
        hit &&
        !isExcludedHostTarget(
          hit,
          hostElement,
          readOptions().ignoreSelectors,
        ) &&
        !isStaticInteractive(hit);
      session = usable
        ? {
            ...capturePressOrigin(event),
            hadSelection: hasActiveTextSelection(),
            startTarget: hit,
            reacted: false,
            activeEvent: "pointerdown",
            microtaskOpen: false,
          }
        : null;
    },
    enterEvent: (event: Event): void => {
      if (!session) return;
      observer.takeRecords();
      if (session.activeEvent !== null) markReacted(session);
      session.activeEvent = event.type;
    },
    leaveEvent: (event: Event): void => {
      const tap = session;
      if (!tap) return;
      if (tap.activeEvent === event.type) tap.activeEvent = null;
      if (event.defaultPrevented || hasMeaningful(observer.takeRecords())) {
        tap.reacted = true;
      }
      tap.microtaskOpen = true;
      void Promise.resolve().then(() => {
        if (hasMeaningful(observer.takeRecords())) markReacted(tap);
        tap.microtaskOpen = false;
      });
      if (event.type === "click" && event instanceof MouseEvent) {
        finalize(tap, event);
      } else if (event.type === "pointerup" && event instanceof PointerEvent) {
        onRelease(tap, event);
      }
    },
    dispose: (): void => {
      observer.disconnect();
      fallbackTimer.clear();
    },
  };
}

function createHoverOutline(ctx: PointerContext) {
  const { readOptions, store, hostElement, reacted } = ctx;
  const dwellTimer = createSingleTimer();
  let pending: Element | null = null;

  const clear = (): void => {
    dwellTimer.clear();
    pending = null;
    store.dispatch({ type: "hover_clear" });
  };
  return {
    clear,
    dropDetached: (): void => {
      if (pending && !pending.isConnected) clear();
    },
    evaluate: (pt: PointerPoint, altKey: boolean): void => {
      const { ignoreSelectors } = readOptions();
      let target: Element | null;
      if (altKey) {
        target = resolveTargetUnderPoint(pt, hostElement, ignoreSelectors);
      } else {
        const hit = document.elementFromPoint(pt.x, pt.y);
        target =
          hit && !isExcludedHostTarget(hit, hostElement, ignoreSelectors)
            ? pickHoverBlock(hit, reacted)
            : null;
      }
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

function swallowAltPick(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
}

function attachCommentListeners(ctx: PointerContext): () => void {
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
    if (event.altKey && opts.commentEnabled) {
      const target = resolveTargetUnderPoint(
        pointOf(event),
        hostElement,
        opts.ignoreSelectors,
      );
      if (target) {
        swallowAltPick(event);
        suppressAltUntil = performance.now() + ALT_SUPPRESS_MS;
        pickElement(target, opts);
        return;
      }
    }
    if (opts.commentEnabled) tap.begin(event);
  };

  const onCaptureEvent = (event: Event): void => {
    if (isFromHost(event)) return;
    if (
      ALT_SUPPRESSED_EVENTS.has(event.type) &&
      performance.now() <= suppressAltUntil
    ) {
      swallowAltPick(event);
      if (event.type === "click") suppressAltUntil = 0;
      return;
    }
    if (event instanceof PointerEvent && event.type === "pointerdown") {
      onPress(event);
    } else tap.enterEvent(event);
  };

  const listeners = new AbortController();
  const { signal } = listeners;
  const capture = { capture: true, signal };
  for (const type of WATCHED_TAP_EVENTS) {
    window.addEventListener(type, onCaptureEvent, capture);
    window.addEventListener(
      type,
      (e) => {
        if (!isFromHost(e)) tap.leaveEvent(e);
      },
      { signal },
    );
  }
  window.addEventListener(
    "gotpointercapture",
    (e) => {
      const implicit =
        e.pointerType === "touch" && !(e.target instanceof HTMLCanvasElement);
      if (!isFromHost(e) && !implicit) tap.markCaptured();
    },
    capture,
  );
  document.addEventListener(
    "pointermove",
    (e) => {
      if (readShiftDrag()) {
        store.dispatch({
          type: "drag_move",
          point: pointOf(e),
          threshold: SHIFT_DRAG_THRESHOLD_PX,
        });
        return;
      }
      const canHover =
        readOptions().commentEnabled &&
        isHoverCapable(e.pointerType) &&
        e.buttons === 0 &&
        !tap.isActive();
      if (!canHover || isFromHost(e)) {
        if (isFromHost(e)) lastPointer = null;
        hover.clear();
      } else {
        lastPointer = pointOf(e);
        hover.evaluate(lastPointer, e.altKey);
      }
    },
    capture,
  );
  document.addEventListener(
    "pointerup",
    (e) => {
      const drag = readShiftDrag();
      if (!drag) return;
      store.dispatch({ type: "drag_end" });
      const end = pointOf(e);
      if (isRegionDrag(drag.origin, end)) {
        pickRegion(drag.origin, end, readOptions());
      }
    },
    capture,
  );
  document.addEventListener(
    "pointercancel",
    () => {
      tap.cancel();
      if (store.getState().kind === "dragging") {
        store.dispatch({ type: "drag_end" });
      }
      hover.clear();
    },
    capture,
  );
  document.addEventListener("pointerleave", hover.clear, { signal });
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && readShiftDrag()) {
      store.dispatch({ type: "drag_end" });
    } else if (e.key === "Alt" && lastPointer) {
      hover.evaluate(lastPointer, e.altKey);
    }
  };
  window.addEventListener("keydown", onKey, capture);
  window.addEventListener("keyup", onKey, capture);
  window.addEventListener("blur", hover.clear, { signal });
  document.addEventListener(
    "scroll",
    (e) => {
      hover.clear();
      if (!isFromHost(e)) tap.markScrolled();
    },
    { ...capture, passive: true },
  );
  return (): void => {
    listeners.abort();
    hover.clear();
    tap.dispose();
  };
}

type ShieldEvent = ReactPointerEvent<HTMLDivElement>;

export interface ShieldPointerHandlers {
  readonly onPointerDown: (event: ShieldEvent) => void;
  readonly onPointerMove: (event: ShieldEvent) => void;
  readonly onPointerUp: (event: ShieldEvent) => void;
  readonly onPointerCancel: () => void;
}

function useShieldHandlers(
  opts: PointerLifecycleOptions,
): ShieldPointerHandlers {
  const { store, hostElement, ignoreSelectors, captureMode } = opts;
  const startRef = useRef<PointerPoint | null>(null);
  const findTarget = (event: ShieldEvent): Element | null =>
    resolveTargetUnderPoint(pointOf(event), hostElement, ignoreSelectors);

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
        if (startRef.current) {
          store.dispatch({
            type: "drag_move",
            point: pointOf(event),
            threshold: CAPTURE_DRAG_THRESHOLD_PX,
          });
        }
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
      if (captureMode) {
        store.dispatch({ type: "drag_end" });
        if (isRegionDrag(origin, end)) {
          opts.onExitCapture();
          pickRegion(origin, end, opts);
        }
      } else if (distanceBetween(origin, end) < PICK_SLOP_PX) {
        const target = findTarget(event);
        store.dispatch({ type: "hover_clear" });
        opts.onExitPick();
        if (target) pickElement(target, opts);
      }
    },
    onPointerCancel: () => {
      startRef.current = null;
      store.dispatch({ type: "reset" });
    },
  };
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

  useEffect(
    () =>
      attachSelectionListeners({
        readOptions: () => readOptions(),
        store,
        hostElement,
        reacted: reactedRef.current,
      }),
    [hostElement, store],
  );

  useEffect(() => {
    if (!listensForComments) return undefined;
    return attachCommentListeners({
      readOptions: () => readOptions(),
      store,
      hostElement,
      reacted: reactedRef.current,
    });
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
