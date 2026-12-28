/**
 * External synchronization for the floating Dock and Top-Edge Console clearance vars:
 * measurement, frame seam, clearance variables, fold timing, morphing, and drag.
 */
import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
} from "react";
import {
  clampFreeDockCoord,
  dockEdgeMargin,
  estimateDockSize,
  findNearestFrameSeamEdge,
  resolveDockAnchorOffsets,
  resolveDockClearancePx,
  resolveDockTargetCoord,
  resolveNearestDockSlot,
  type DockCoord,
  type DockEdgeFlush,
  type DockPlacement,
  type DockSize,
  type DockSlot,
  type FrameSeamEdge,
  type FrameSeamSnapshot,
  type FrameSeamSnapTarget,
  type SafeInsets,
} from "../dock/dockGeometry.ts";
import {
  applyDockTranslate,
  hasOverlappingHostPopup,
  subscribeFrameSeam,
  writeAnchoredTranslate,
  type DockState,
  type DockStore,
} from "../dock/dockMachine.ts";
import { subscribeHostMutations } from "../lib/dom.ts";
import {
  commitFrameSeamEdge,
  setBarPlacementSlot,
  subscribeOverlayPrefs,
  type LayoutBucket,
} from "../state/overlayPrefs.ts";
import { readVisualViewport } from "../viewport.ts";
import { afterFirstPaint, useBoxMorph } from "./surfaceMotion.ts";
import {
  activeElementInRoot,
  capturePointer,
  createFrameTask,
  observeResizeFrame,
  releasePointer,
  useHandlerRef,
} from "./useDomPrimitives.ts";

const FOLD_CLICK_GUARD_MS = 220;
const POST_FOLD_TIP_SUPPRESS_MS = 240;
const CLEARANCE_SIDES = ["right", "left", "top", "bottom"] as const;

interface DockRuntimeContext {
  readonly dockRef: RefObject<HTMLDivElement | null>;
  readonly dockStore: DockStore;
  readonly state: DockState;
  readonly frameSelector?: string;
  readonly viewport: DockSize;
  readonly compact: boolean;
  readonly bucket: LayoutBucket;
  readonly allowVertical: boolean;
  readonly effectiveSlot: DockSlot;
  readonly placement: DockPlacement;
  readonly seamSnapshot: FrameSeamSnapshot | null;
  readonly seamTarget: FrameSeamSnapTarget | null;
  readonly attachedSeamEdge: FrameSeamEdge | null;
  readonly safe: SafeInsets;
  readonly size: DockSize;
  readonly coord: DockCoord;
  readonly edgeFlush: DockEdgeFlush;
  readonly morphKey: string;
  readonly hidden: boolean;
  readonly shieldActive: boolean;
  readonly toggleFoldRef?: RefObject<(() => void) | null>;
  readonly onGuardPageClick?: (ms: number) => void;
}

interface DropTarget {
  readonly previewSlot: DockSlot | null;
  readonly previewSeamEdge: FrameSeamEdge | null;
}

interface ActiveDrag {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly origX: number;
  readonly origY: number;
  readonly size: DockSize;
  readonly safe: SafeInsets;
  moved: boolean;
  captured: boolean;
  drop: DropTarget;
}

const NO_DROP: DropTarget = { previewSlot: null, previewSeamEdge: null };

const swallow = (event: Pick<Event, "preventDefault" | "stopPropagation">) => {
  event.preventDefault();
  event.stopPropagation();
};

function setOrRemoveProperty(
  el: HTMLElement,
  name: string,
  value: string | null | undefined,
): void {
  if (value) el.style.setProperty(name, value);
  else el.style.removeProperty(name);
}

function clampDraggingDockIntoViewport(
  el: HTMLDivElement,
  ctx: DockRuntimeContext,
): void {
  const liveW = Math.round(el.offsetWidth);
  if (
    liveW <= 0 ||
    liveW + dockEdgeMargin(ctx.viewport.w) * 2 > ctx.viewport.w
  ) {
    return;
  }
  const rect = el.getBoundingClientRect();
  if (rect.left >= 0 && rect.right <= ctx.viewport.w) return;
  writeAnchoredTranslate(
    el,
    clampFreeDockCoord(
      { x: Math.round((ctx.viewport.w - liveW) / 2), y: Math.round(rect.top) },
      { w: liveW, h: Math.round(el.offsetHeight) || ctx.size.h },
      { safe: ctx.safe, viewport: ctx.viewport, flushX: false },
    ),
  );
}

function resolveDropTarget(
  ctx: DockRuntimeContext,
  event: PointerEvent,
): DropTarget {
  const vp = readVisualViewport();
  const pointer = {
    pointerX: event.clientX,
    pointerY: event.clientY,
    viewport: { w: vp.width, h: vp.height },
  };
  const previewSeamEdge =
    ctx.allowVertical && ctx.seamTarget
      ? findNearestFrameSeamEdge({ ...pointer, ...ctx.seamTarget })
      : null;
  return previewSeamEdge
    ? { previewSeamEdge, previewSlot: null }
    : {
        previewSeamEdge: null,
        previewSlot: resolveNearestDockSlot({
          ...pointer,
          allowVertical: ctx.allowVertical,
        }),
      };
}

function computeDragOffset(
  drag: ActiveDrag,
  el: HTMLDivElement | null,
  delta: { readonly dx: number; readonly dy: number },
): DockCoord {
  const liveSize = el
    ? {
        w: Math.round(el.offsetWidth) || drag.size.w,
        h: Math.round(el.offsetHeight) || drag.size.h,
      }
    : drag.size;
  const vp = readVisualViewport();
  return clampFreeDockCoord(
    {
      x: drag.origX + Math.round((drag.size.w - liveSize.w) / 2) + delta.dx,
      y: drag.origY + delta.dy,
    },
    liveSize,
    {
      safe: drag.safe,
      viewport: { w: vp.width, h: vp.height },
      flushX: liveSize.w + dockEdgeMargin(vp.width) * 2 > vp.width,
    },
  );
}

function stepActiveDrag(
  drag: ActiveDrag,
  event: PointerEvent,
  ctx: DockRuntimeContext,
): void {
  const el = ctx.dockRef.current;
  const dx = event.clientX - drag.startX;
  const dy = event.clientY - drag.startY;
  const firstMove = !drag.moved;
  if (firstMove) {
    if (Math.hypot(dx, dy) < (event.pointerType === "mouse" ? 6 : 16)) return;
    drag.moved = true;
    drag.captured = capturePointer(el, event.pointerId);
  }
  const offset = computeDragOffset(drag, el, { dx, dy });
  if (el) writeAnchoredTranslate(el, offset);
  const drop = resolveDropTarget(ctx, event);
  if (
    firstMove ||
    drag.drop.previewSlot !== drop.previewSlot ||
    drag.drop.previewSeamEdge !== drop.previewSeamEdge
  ) {
    drag.drop = drop;
    ctx.dockStore.dispatch({ type: "drag_move", offset, ...drop });
  }
}

function applyDragOutcome(
  commit: boolean,
  drag: ActiveDrag,
  ctx: DockRuntimeContext,
): void {
  const { previewSeamEdge, previewSlot } = drag.drop;
  if (commit && previewSeamEdge) commitFrameSeamEdge(previewSeamEdge);
  else if (commit && previewSlot) {
    setBarPlacementSlot({
      bucket: ctx.bucket,
      target: "dock",
      slot: previewSlot,
    });
  } else if (ctx.dockRef.current && !ctx.state.drag.active) {
    writeAnchoredTranslate(ctx.dockRef.current, {
      x: drag.origX,
      y: drag.origY,
    });
  }
}

function useDockDrag(
  ctx: DockRuntimeContext,
  opts: {
    readonly foldGuardUntilRef: RefObject<number>;
    readonly captureMorph: () => void;
  },
) {
  const dragRef = useRef<ActiveDrag | null>(null);
  const suppressClickUntilRef = useRef(0);
  const readCtx = useEffectEvent(() => ctx);

  const finishDrag = useEffectEvent((commit: boolean): void => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag?.captured) releasePointer(ctx.dockRef.current, drag.pointerId);
    if (drag?.moved) opts.captureMorph();
    ctx.dockStore.dispatch({ type: "drag_end" });
    if (!drag?.moved) return;
    suppressClickUntilRef.current = performance.now() + 400;
    applyDragOutcome(commit, drag, ctx);
  });

  useEffect(() => {
    const listeners = new AbortController();
    const { signal } = listeners;
    const cancel = (event: Event): void => {
      const drag = dragRef.current;
      if (
        drag &&
        !(event instanceof PointerEvent && event.pointerId !== drag.pointerId)
      ) {
        finishDrag(false);
      }
    };
    window.addEventListener(
      "pointermove",
      (event) => {
        const drag = dragRef.current;
        if (drag?.pointerId !== event.pointerId) return;
        if (event.buttons === 0 && event.pointerType === "mouse") {
          finishDrag(false);
        } else stepActiveDrag(drag, event, readCtx());
      },
      { passive: true, signal },
    );
    window.addEventListener(
      "pointerup",
      (event) => {
        if (dragRef.current?.pointerId === event.pointerId) finishDrag(true);
      },
      { signal },
    );
    window.addEventListener("pointercancel", cancel, { signal });
    window.addEventListener("blur", cancel, { signal });
    window.addEventListener(
      "dragstart",
      (event) => {
        if (dragRef.current) swallow(event);
      },
      { capture: true, signal },
    );
    return (): void => listeners.abort();
  }, []);

  const isFoldGuarded = (target: EventTarget | null): boolean =>
    performance.now() < opts.foldGuardUntilRef.current &&
    !(target instanceof Element && target.closest(".pill.grip") !== null);

  return {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>): void => {
      if (isFoldGuarded(event.target)) {
        swallow(event);
        return;
      }
      if (event.button !== 0 || !event.isPrimary || dragRef.current) return;
      suppressClickUntilRef.current = 0;
      const rect = ctx.dockRef.current?.getBoundingClientRect();
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        origX: rect ? Math.round(rect.left) : ctx.coord.x,
        origY: rect ? Math.round(rect.top) : ctx.coord.y,
        size: rect
          ? { w: Math.round(rect.width), h: Math.round(rect.height) }
          : ctx.size,
        safe: ctx.safe,
        moved: false,
        captured: false,
        drop: NO_DROP,
      };
    },
    onClickCapture: (event: ReactMouseEvent<HTMLDivElement>): void => {
      if (isFoldGuarded(event.target)) {
        swallow(event);
        return;
      }
      if (performance.now() >= suppressClickUntilRef.current) return;
      suppressClickUntilRef.current = 0;
      swallow(event);
    },
  };
}

function useDockPlacementAndVars(
  ctx: DockRuntimeContext,
  frameSeamAttached: boolean,
): void {
  const { dockRef, placement, coord, seamSnapshot } = ctx;
  const { rightOffset, bottomOffset } = resolveDockAnchorOffsets({
    coord,
    orientation: placement.orientation,
    slot: placement.slot,
    edgeFlush: ctx.edgeFlush,
    frameSeamAttached,
    size: ctx.size,
    safe: ctx.safe,
    viewport: ctx.viewport,
  });
  const dragging = ctx.state.drag.active;
  const frameBg = placement.seamEdge ? seamSnapshot?.surfaceBg : null;
  const frameBorder = placement.seamEdge ? seamSnapshot?.surfaceBorder : null;
  useLayoutEffect(() => {
    const el = dockRef.current;
    if (!el) return;
    if (dragging) clampDraggingDockIntoViewport(el, ctx);
    else if (el.dataset.morphing !== "true") {
      writeAnchoredTranslate(el, {
        x: coord.x,
        y: coord.y,
        rightOffset,
        bottomOffset,
      });
    }
    setOrRemoveProperty(el, "--ov-frame-bg", frameBg);
    setOrRemoveProperty(el, "--ov-frame-border", frameBorder);
  }, [
    dockRef,
    coord.x,
    coord.y,
    rightOffset,
    bottomOffset,
    dragging,
    frameBg,
    frameBorder,
    ctx,
  ]);

  const clearance = resolveDockClearancePx({
    orientation: placement.orientation,
    coord,
    size: ctx.size,
    expandedBarHeight:
      ctx.state.settledSizes.bar?.h ??
      estimateDockSize("horizontal", false, ctx.compact).h,
    viewport: ctx.viewport,
    frameSeamAttached,
  });
  useLayoutEffect(() => {
    const px = {
      right: clearance.rightPx,
      left: clearance.leftPx,
      top: clearance.topPx,
      bottom: clearance.bottomPx,
    };
    for (const side of CLEARANCE_SIDES) {
      document.documentElement.style.setProperty(
        `--pair-dock-${side}`,
        `${px[side]}px`,
      );
    }
  }, [
    clearance.rightPx,
    clearance.leftPx,
    clearance.topPx,
    clearance.bottomPx,
  ]);
  useEffect(
    () => (): void => {
      for (const side of CLEARANCE_SIDES) {
        document.documentElement.style.removeProperty(`--pair-dock-${side}`);
      }
    },
    [],
  );
}

function useDockObservers(ctx: DockRuntimeContext): void {
  const { dockRef, dockStore, frameSelector, attachedSeamEdge, compact } = ctx;
  const { orientation } = ctx.placement;
  const seamEnabled = ctx.allowVertical && ctx.bucket === "desktop";
  const overlapEnabled = !ctx.shieldActive && !ctx.state.drag.active;

  useLayoutEffect(() => {
    if (!frameSelector || !seamEnabled) {
      dockStore.dispatch({
        type: "seam_snapshot",
        snapshot: null,
        attachedEdge: null,
      });
      return undefined;
    }
    return subscribeFrameSeam(frameSelector, (snapshot) =>
      dockStore.dispatch({
        type: "seam_snapshot",
        snapshot,
        attachedEdge: snapshot ? attachedSeamEdge : null,
      }),
    );
  }, [attachedSeamEdge, frameSelector, dockStore, seamEnabled]);

  useLayoutEffect(() => {
    const el = dockRef.current;
    if (!el) return undefined;
    const measure = (): void => {
      const w = Math.round(el.offsetWidth);
      const h = Math.round(el.offsetHeight);
      if (w > 0 && h > 0) {
        dockStore.dispatch({
          type: "dock_measured",
          size: { w, h },
          orientation,
          compact,
        });
      }
    };
    measure();
    const stopResize = observeResizeFrame([el], measure);
    const { schedule, cancel } = createFrameTask(measure);
    window.addEventListener("resize", schedule);
    return (): void => {
      stopResize();
      cancel();
      window.removeEventListener("resize", schedule);
    };
  }, [compact, dockRef, dockStore, orientation]);

  useEffect(() => {
    if (!overlapEnabled) {
      dockStore.dispatch({ type: "set_popup_overlap", overlap: false });
      return undefined;
    }
    const { schedule, cancel } = createFrameTask(() =>
      dockStore.dispatch({
        type: "set_popup_overlap",
        overlap: hasOverlappingHostPopup(dockRef.current),
      }),
    );
    const listeners = new AbortController();
    const passive = { passive: true, signal: listeners.signal };
    const unsubMutations = subscribeHostMutations(schedule, {
      scope: "body",
      types: ["childList", "attributes"],
      attributes: ["style", "data-state", "hidden"],
    });
    schedule();
    window.addEventListener("resize", schedule, passive);
    window.addEventListener("scroll", schedule, { capture: true, ...passive });
    return (): void => {
      cancel();
      unsubMutations();
      listeners.abort();
    };
  }, [dockRef, dockStore, overlapEnabled]);

  useEffect(() => {
    const el = ctx.shieldActive ? dockRef.current : null;
    if (!el) return;
    const focused = activeElementInRoot(el);
    if (focused && el.contains(focused)) focused.blur();
  }, [ctx.shieldActive, dockRef]);
}

export function useDockLifecycle(ctx: DockRuntimeContext) {
  const {
    dockRef,
    dockStore,
    state,
    placement,
    coord,
    size,
    viewport,
    compact,
  } = ctx;
  const { orientation } = placement;
  const frameSeamAttached =
    placement.seamEdge !== null && ctx.seamSnapshot !== null;
  const foldGuardUntilRef = useRef(0);

  useDockObservers(ctx);
  useLayoutEffect(
    () => afterFirstPaint(() => dockStore.dispatch({ type: "mount_settled" })),
    [dockStore],
  );
  useEffect(() => {
    if (state.foldSeq === 0) return undefined;
    const tipId = window.setTimeout(
      () => dockStore.dispatch({ type: "clear_tip_suppress" }),
      POST_FOLD_TIP_SUPPRESS_MS,
    );
    return (): void => window.clearTimeout(tipId);
  }, [dockStore, state.foldSeq]);
  useDockPlacementAndVars(ctx, frameSeamAttached);

  const viewportKey = `${viewport.w}x${viewport.h}`;
  const activeFoldSeq = state.foldSeq;
  const { captureRect } = useBoxMorph(dockRef, {
    morphKey: ctx.morphKey,
    liveRectKey: `${coord.x}:${coord.y}:${size.w}:${size.h}:${viewportKey}`,
    resetKey: viewportKey,
    disabled: state.drag.active || state.still || ctx.hidden,
    positionFlip: true,
    onMorphEnd: () =>
      dockStore.dispatch({
        type: "finish_fold_anim",
        foldSeq: activeFoldSeq,
        orientation,
        compact,
      }),
    resolveTargetPosition: (el, naturalSize) =>
      applyDockTranslate(el, {
        coord: resolveDockTargetCoord({
          seamEdge: placement.seamEdge,
          seamSnapshot: ctx.seamSnapshot,
          effectiveSlot: ctx.effectiveSlot,
          size: naturalSize,
          viewport,
          safe: ctx.safe,
        }),
        orientation,
        slot: placement.slot,
        edgeFlush: ctx.edgeFlush,
        frameSeamAttached,
        size: naturalSize,
        safe: ctx.safe,
        viewport,
      }),
  });
  useEffect(() => subscribeOverlayPrefs(captureRect), [captureRect]);
  const fallbackFoldRef = useRef<(() => void) | null>(null);
  useHandlerRef(ctx.toggleFoldRef ?? fallbackFoldRef, () => {
    captureRect();
    dockStore.dispatch({ type: "toggle_folded" });
  });

  const { onPointerDown, onClickCapture } = useDockDrag(ctx, {
    foldGuardUntilRef,
    captureMorph: captureRect,
  });
  return {
    captureRect,
    onPointerDown,
    onClickCapture,
    handleFoldClick: (event: ReactMouseEvent<HTMLButtonElement>): void => {
      swallow(event);
      captureRect();
      foldGuardUntilRef.current = performance.now() + FOLD_CLICK_GUARD_MS;
      ctx.onGuardPageClick?.(FOLD_CLICK_GUARD_MS);
      dockStore.dispatch({ type: "toggle_folded" });
    },
  };
}

// ── Top-Edge Console `--pair-status-*` clearance CSS vars ──

const readElHeight = (node: Element | null): number =>
  node instanceof HTMLElement ? Math.round(node.offsetHeight) : 0;

function measureLiveStatusHeight(
  el: HTMLElement | null,
  tucked: boolean,
): number {
  if (!el) return 0;
  if (tucked) return readElHeight(el.querySelector(".tec-tuck-btn"));
  const shells = new Set<HTMLElement>();
  for (const drawer of el.querySelectorAll(".tec-drawer")) {
    const target = drawer.closest(".tec-fold-shelf") ?? drawer;
    if (target instanceof HTMLElement) shells.add(target);
  }
  let drawersH = 0;
  for (const shell of shells) drawersH += Math.round(shell.offsetHeight);
  const steady = Math.round(el.offsetHeight) - drawersH;
  return steady > 0 ? steady : readElHeight(el.querySelector(".tec-row"));
}

function resolveSteadyStatusHeight(opts: {
  readonly el: HTMLElement | null;
  readonly tucked: boolean;
  readonly narrow: boolean;
  readonly coarse: boolean;
}): number {
  const measured = measureLiveStatusHeight(opts.el, opts.tucked);
  if (measured > 0) return measured;
  if (opts.tucked) {
    if (opts.narrow) return 22;
    return opts.coarse ? 28 : 26;
  }
  return opts.narrow || opts.coarse ? 44 : 38;
}

export function useSyncStatusClearanceVars(opts: {
  readonly consoleRef: RefObject<HTMLElement | null>;
  readonly active: boolean;
  readonly edge: "top" | "bottom";
  readonly tucked: boolean;
  readonly narrow: boolean;
  readonly coarse: boolean;
}): void {
  const { consoleRef, active, edge, tucked, narrow, coarse } = opts;
  useLayoutEffect(() => {
    const sync = (): void => {
      const h = active
        ? resolveSteadyStatusHeight({
            el: consoleRef.current,
            tucked,
            narrow,
            coarse,
          })
        : 0;
      const root = document.documentElement;
      const top = edge === "top" ? `${h}px` : "0px";
      const bottom = edge === "bottom" ? `${h}px` : "0px";
      if (root.style.getPropertyValue("--pair-status-top") !== top) {
        root.style.setProperty("--pair-status-top", top);
      }
      if (root.style.getPropertyValue("--pair-status-bottom") !== bottom) {
        root.style.setProperty("--pair-status-bottom", bottom);
      }
    };
    sync();
    const el = active ? consoleRef.current : null;
    return el ? observeResizeFrame([el], sync) : undefined;
  }, [consoleRef, active, edge, tucked, narrow, coarse]);

  useEffect(
    () => (): void => {
      document.documentElement.style.removeProperty("--pair-status-top");
      document.documentElement.style.removeProperty("--pair-status-bottom");
    },
    [],
  );
}
