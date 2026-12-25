/**
 * Attaches the pointer pipelines (selection, comments, and the pick/capture
 * shield) and exposes what the pointer store currently shows.
 */
import type { PointerEvent as ReactPointerEvent } from "react";
import { useEffect, useEffectEvent, useRef } from "react";
import { ensureWindowGuard } from "../lib/dom.ts";
import {
  rectFromTarget,
  resolveTargetUnderPoint,
  type BoxRect,
  type SelectionDraft,
} from "../targeting/domTarget.ts";
import {
  usePointerPhase,
  type PointerPoint,
} from "../targeting/pointerMachine.ts";
import { attachCommentListeners } from "./pointer/commentListeners.ts";
import {
  distanceBetween,
  isHoverCapable,
  isRegionDrag,
  pickElement,
  pickRegion,
  pointOf,
  type PointerContext,
  type PointerLifecycleOptions,
} from "./pointer/pointerContext.ts";
import { attachSelectionListeners } from "./pointer/selectionListeners.ts";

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

  useEffect(() => {
    const guard = ensureWindowGuard(hostElement.id);
    guard.shieldActive = shieldActive;
    if (shieldActive || !canHover) store.dispatch({ type: "hover_clear" });
    return (): void => {
      guard.shieldActive = false;
    };
  }, [hostElement.id, shieldActive, canHover, store]);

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
