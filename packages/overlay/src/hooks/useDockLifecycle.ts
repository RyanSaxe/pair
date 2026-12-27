/**
 * External synchronization for the floating Dock and its overflow menu:
 * measurement, frame seam, clearance variables, fold timing, and morphing.
 */
import {
  type MouseEvent as ReactMouseEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  clampFreeDockCoord,
  estimateDockSize,
  resolveDockAnchorOffsets,
  resolveDockClearancePx,
  resolveDockTargetCoord,
} from "../dock/dockGeometry.ts";
import { dockEdgeMargin } from "../dock/dockSlots.ts";
import { subscribeHostMutations } from "../lib/dom.ts";
import { subscribeOverlayPrefs } from "../state/overlayPrefs.ts";
import { readVisualViewport, subscribeVisualViewport } from "../viewport.ts";
import {
  applyDockTranslate,
  hasOverlappingHostPopup,
  subscribeFrameSeam,
  writeAnchoredTranslate,
  type DockRuntimeContext,
  useDockDrag,
} from "./useDockDrag.ts";
import { useBoxMorph, afterFirstPaint } from "./surfaceMotion.ts";
import {
  createFrameTask,
  useDismissOnOutsideOrEscape,
} from "./useDomPrimitives.ts";
import { useHandlerRef } from "./useSurfaceLifecycle.ts";

const FOLD_CLICK_GUARD_MS = 220;
const POST_FOLD_TIP_SUPPRESS_MS = 240;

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
  const edge = dockEdgeMargin(ctx.viewport.w);
  if (liveW <= 0 || liveW + edge * 2 > ctx.viewport.w) return;
  const rect = el.getBoundingClientRect();
  if (rect.left >= 0 && rect.right <= ctx.viewport.w) return;
  const clamped = clampFreeDockCoord(
    {
      x: Math.round((ctx.viewport.w - liveW) / 2),
      y: Math.round(rect.top),
    },
    { w: liveW, h: Math.round(el.offsetHeight) || ctx.size.h },
    { safe: ctx.safe, viewport: ctx.viewport, flushX: false },
  );
  writeAnchoredTranslate(el, clamped);
}

/** Places the dock box and lends it the page frame's colors when attached. */
function useDockPlacementSync(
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
  const { x, y } = coord;
  const dragging = ctx.state.drag.active;
  const frameBg = placement.seamEdge ? seamSnapshot?.surfaceBg : null;
  const frameBorder = placement.seamEdge ? seamSnapshot?.surfaceBorder : null;
  useLayoutEffect(() => {
    const el = dockRef.current;
    if (!el) return;
    if (dragging) {
      clampDraggingDockIntoViewport(el, ctx);
    } else if (el.dataset.morphing !== "true") {
      writeAnchoredTranslate(el, { x, y, rightOffset, bottomOffset });
    }
    setOrRemoveProperty(el, "--ov-frame-bg", frameBg);
    setOrRemoveProperty(el, "--ov-frame-border", frameBorder);
  }, [
    dockRef,
    x,
    y,
    rightOffset,
    bottomOffset,
    dragging,
    frameBg,
    frameBorder,
    ctx,
  ]);
}

const CLEARANCE_SIDES = ["right", "left", "top", "bottom"] as const;

/** Publishes how much of each page edge the dock covers. */
function useDockClearanceVars(
  ctx: DockRuntimeContext,
  frameSeamAttached: boolean,
): void {
  const { rightPx, leftPx, topPx, bottomPx } = resolveDockClearancePx({
    orientation: ctx.placement.orientation,
    coord: ctx.coord,
    size: ctx.size,
    expandedBarHeight:
      ctx.state.settledSizes.bar?.h ??
      estimateDockSize("horizontal", false, ctx.compact).h,
    viewport: ctx.viewport,
    frameSeamAttached,
  });
  useLayoutEffect(() => {
    const px = { right: rightPx, left: leftPx, top: topPx, bottom: bottomPx };
    for (const side of CLEARANCE_SIDES) {
      document.documentElement.style.setProperty(
        `--pair-dock-${side}`,
        `${px[side]}px`,
      );
    }
  }, [rightPx, leftPx, topPx, bottomPx]);
  useEffect(
    () => (): void => {
      for (const side of CLEARANCE_SIDES) {
        document.documentElement.style.removeProperty(`--pair-dock-${side}`);
      }
    },
    [],
  );
}

function useHostPopupOverlap(ctx: DockRuntimeContext): void {
  const { dockRef, dockStore } = ctx;
  const enabled = !ctx.shieldActive && !ctx.state.drag.active;
  useEffect(() => {
    if (!enabled) {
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
  }, [dockRef, dockStore, enabled]);
}

function useBlurWhenShielded({ dockRef, shieldActive }: DockRuntimeContext) {
  useEffect(() => {
    const el = dockRef.current;
    if (!shieldActive || !el) return;
    const root = el.getRootNode();
    const focused =
      root instanceof ShadowRoot ? root.activeElement : document.activeElement;
    if (focused instanceof HTMLElement && el.contains(focused)) focused.blur();
  }, [shieldActive, dockRef]);
}

function useFrameSeamSync(ctx: DockRuntimeContext): void {
  const { dockStore, frameSelector, attachedSeamEdge } = ctx;
  const enabled = ctx.allowVertical && ctx.bucket === "desktop";
  useLayoutEffect(() => {
    if (!frameSelector || !enabled) {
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
  }, [attachedSeamEdge, frameSelector, dockStore, enabled]);
}

function useDockMeasure(ctx: DockRuntimeContext): void {
  const { dockRef, dockStore, compact } = ctx;
  const { orientation } = ctx.placement;
  useLayoutEffect(() => {
    const el = dockRef.current;
    if (!el) return undefined;
    const measure = (): void => {
      const w = Math.round(el.offsetWidth);
      const h = Math.round(el.offsetHeight);
      if (w <= 0 || h <= 0) return;
      dockStore.dispatch({
        type: "dock_measured",
        size: { w, h },
        orientation,
        compact,
      });
    };
    measure();
    const { schedule, cancel } = createFrameTask(measure);
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    window.addEventListener("resize", schedule);
    return (): void => {
      cancel();
      ro.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [compact, dockRef, dockStore, orientation]);
}

export function useDockLifecycle(ctx: DockRuntimeContext) {
  const { dockRef, dockStore, state, placement, coord, size, viewport } = ctx;
  const { compact } = ctx;
  const { orientation } = placement;
  const frameSeamAttached =
    placement.seamEdge !== null && ctx.seamSnapshot !== null;
  const foldGuardUntilRef = useRef(0);

  useFrameSeamSync(ctx);
  useDockMeasure(ctx);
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
    return (): void => {
      window.clearTimeout(tipId);
    };
  }, [dockStore, state.foldSeq]);
  useDockPlacementSync(ctx, frameSeamAttached);
  useDockClearanceVars(ctx, frameSeamAttached);
  useHostPopupOverlap(ctx);
  useBlurWhenShielded(ctx);

  const viewportKey = `${viewport.w}x${viewport.h}`;
  const activeFoldSeq = state.foldSeq;
  const { captureRect } = useBoxMorph(dockRef, {
    morphKey: ctx.morphKey,
    liveRectKey: `${coord.x}:${coord.y}:${size.w}:${size.h}:${viewportKey}`,
    resetKey: viewportKey,
    disabled: state.drag.active || state.still,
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
      event.preventDefault();
      event.stopPropagation();
      captureRect();
      foldGuardUntilRef.current = performance.now() + FOLD_CLICK_GUARD_MS;
      ctx.onGuardPageClick?.(FOLD_CLICK_GUARD_MS);
      dockStore.dispatch({ type: "toggle_folded" });
    },
  };
}

// ── Overflow menu ──

const DEFAULT_MENU_WIDTH_PX = 212;
const ESTIMATED_ITEM_HEIGHT_PX = 38;
const MENU_PADDING_PX = 10;

interface OverflowMenuMeasurement {
  readonly menuW: number;
  readonly menuH: number;
  readonly triggerTop: number | undefined;
  readonly vw: number;
  readonly vh: number;
}

function readMenuSize(
  menu: HTMLElement | null,
  fallbackH: number,
): { readonly w: number; readonly h: number } {
  if (!menu) return { w: DEFAULT_MENU_WIDTH_PX, h: fallbackH };
  const rect = menu.getBoundingClientRect();
  return {
    w: Math.round(menu.offsetWidth || rect.width) || DEFAULT_MENU_WIDTH_PX,
    h: Math.round(menu.offsetHeight || rect.height) || fallbackH,
  };
}

function measureOverflowMenu(
  menu: HTMLElement | null,
  trigger: HTMLElement | null,
  itemCount: number,
): OverflowMenuMeasurement {
  const vp = readVisualViewport();
  const size = readMenuSize(
    menu,
    itemCount * ESTIMATED_ITEM_HEIGHT_PX + MENU_PADDING_PX,
  );
  const triggerRect = trigger?.getBoundingClientRect();
  return {
    menuW: size.w,
    menuH: size.h,
    triggerTop:
      triggerRect && triggerRect.height > 0
        ? Math.round(triggerRect.top)
        : undefined,
    vw: vp.width,
    vh: vp.height,
  };
}

const sameMeasurement = (
  a: OverflowMenuMeasurement,
  b: OverflowMenuMeasurement,
): boolean =>
  a.menuW === b.menuW &&
  a.menuH === b.menuH &&
  a.triggerTop === b.triggerTop &&
  a.vw === b.vw &&
  a.vh === b.vh;

export function useOverflowMenuLifecycle(opts: {
  readonly active: boolean;
  readonly menuRef: RefObject<HTMLDivElement | null>;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly itemCount: number;
  readonly onClose: () => void;
}): OverflowMenuMeasurement {
  const { active, menuRef, triggerRef, itemCount, onClose } = opts;
  const [measured, setMeasured] = useState(() =>
    measureOverflowMenu(null, null, itemCount),
  );
  useLayoutEffect(() => {
    if (!active) return undefined;
    const sync = (): void => {
      const next = measureOverflowMenu(
        menuRef.current,
        triggerRef.current,
        itemCount,
      );
      setMeasured((prev) => (sameMeasurement(prev, next) ? prev : next));
    };
    const rafId = requestAnimationFrame(sync);
    const unsub = subscribeVisualViewport(sync);
    return (): void => {
      cancelAnimationFrame(rafId);
      unsub();
    };
  }, [active, itemCount, menuRef, triggerRef]);
  useDismissOnOutsideOrEscape({
    active,
    container: menuRef,
    trigger: triggerRef,
    onDismiss: (viaKeyboard) => {
      onClose();
      if (viaKeyboard) triggerRef.current?.focus({ preventScroll: true });
    },
  });
  return measured;
}
