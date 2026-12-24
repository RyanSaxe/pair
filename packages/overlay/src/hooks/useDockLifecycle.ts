/**
 * External browser/DOM synchronization hooks for the floating Dock, its
 * overflow menu, and dock-anchored desktop panels. All `useEffect` /
 * `useLayoutEffect` subscriptions live here so `dock/*.tsx` remains pure UI.
 */
import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  RefObject,
} from "react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { computeDesktopDockPanelStyle } from "../dock/dockAnchor.ts";
import {
  clampFreeDockCoord,
  edgeOfSlot,
  estimateDockSize,
  findNearestFrameSeamEdge,
  readSafeInsets,
  resolveDockAnchorOffsets,
  resolveDockClearancePx,
  resolveDockTargetCoord,
  resolveNearestDockSlot,
  type DockCoord,
  type DockEdgeFlush,
  type DockPlacement,
  type DockSize,
  type DockSlot,
  type DockTranslateOptions,
  type FrameSeamEdge,
  type FrameSeamSnapshot,
  type FrameSeamSnapTarget,
  type SafeInsets,
} from "../dock/dockGeometry.ts";
import {
  commitFrameSeamEdge,
  type DockState,
  type DockStore,
} from "../dock/dockMachine.ts";
import { isVisibleHostPopup } from "../overlayShortcuts.ts";
import {
  setBarPlacementSlot,
  subscribeOverlayPrefs,
  type LayoutBucket,
} from "../state/overlayPrefs.ts";
import {
  capturePointer,
  readLayoutViewportSize,
  readVisualViewport,
  releasePointer,
  subscribeVisualViewport,
} from "../viewport.ts";
import {
  useSurfaceInteraction,
  type SurfaceKey,
} from "./surfaceInteraction.ts";
import { useBoxMorph } from "./surfaceMotion.ts";

const FOLD_CLICK_GUARD_MS = 220;
const FOLD_ANIM_MS = 210;
const POST_FOLD_TIP_SUPPRESS_MS = 240;
const MOUSE_DRAG_THRESHOLD_PX = 6;
const TOUCH_DRAG_THRESHOLD_PX = 16;
const OVERLAP_POPUP_SELECTOR =
  '[role="listbox"], [role="menu"], [data-radix-popper-content-wrapper]';

export interface DockRuntimeContext {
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
  readonly onGuardPageClick?: (ms: number) => void;
}

// ── DOM translate & frame measurement ──

function writeAnchoredTranslate(
  el: HTMLDivElement,
  pos: {
    readonly x: number;
    readonly y: number;
    readonly rightOffset?: number;
    readonly bottomOffset?: number;
  },
): void {
  const { rightOffset, bottomOffset } = pos;
  el.style.left = rightOffset === undefined ? "0px" : "auto";
  el.style.right = rightOffset === undefined ? "auto" : `${rightOffset}px`;
  el.style.top = bottomOffset === undefined ? "0px" : "auto";
  el.style.bottom = bottomOffset === undefined ? "auto" : `${bottomOffset}px`;
  el.style.translate = `${rightOffset === undefined ? pos.x : 0}px ${bottomOffset === undefined ? pos.y : 0}px`;
}

function applyDockTranslate(
  el: HTMLDivElement,
  opts: DockTranslateOptions,
): void {
  const { rightOffset, bottomOffset } = resolveDockAnchorOffsets(opts);
  writeAnchoredTranslate(el, {
    x: opts.coord.x,
    y: opts.coord.y,
    rightOffset,
    bottomOffset,
  });
}

const readVisibleColor = (val: string | null | undefined): string | null =>
  !val || val === "transparent" || val === "rgba(0, 0, 0, 0)" ? null : val;

function measureFrameElement(el: HTMLElement | null): FrameSeamSnapshot | null {
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const vp = readLayoutViewportSize();
  const cs = window.getComputedStyle(el);
  const sides = [
    [cs.borderRightWidth, cs.borderRightColor],
    [cs.borderLeftWidth, cs.borderLeftColor],
    [cs.borderTopWidth, cs.borderTopColor],
    [cs.borderBottomWidth, cs.borderBottomColor],
  ] as const;
  let surfaceBorder: string | null = null;
  for (const [w, c] of sides) {
    const visible = parseFloat(w) > 0 ? readVisibleColor(c) : null;
    if (visible) {
      surfaceBorder = visible;
      break;
    }
  }
  const left = Math.round(rect.left);
  const right = Math.round(rect.right);
  const top = Math.round(rect.top);
  const bottom = Math.round(rect.bottom);
  return {
    left,
    right,
    top,
    bottom,
    width: Math.round(rect.width),
    height: Math.round(rect.height),
    leftSpace: Math.max(0, left),
    rightSpace: Math.max(0, Math.round(vp.width - right)),
    topSpace: Math.max(0, top),
    bottomSpace: Math.max(0, Math.round(vp.height - bottom)),
    surfaceBg: readVisibleColor(cs.backgroundColor),
    surfaceBorder,
  };
}

function queryFrameElement(selector: string): HTMLElement | null {
  try {
    const el = document.querySelector(selector);
    return el instanceof HTMLElement ? el : null;
  } catch {
    return null;
  }
}

function subscribeFrameSeam(
  frameSelector: string,
  onSnapshot: (snap: FrameSeamSnapshot | null) => void,
): () => void {
  let observedEl: HTMLElement | null = null;
  let rafId: number | null = null;
  const schedule = (): void => {
    if (rafId !== null) return;
    rafId = window.requestAnimationFrame(() => {
      rafId = null;
      const el = queryFrameElement(frameSelector);
      if (el !== observedEl && resizeObserver) {
        if (observedEl) resizeObserver.unobserve(observedEl);
        observedEl = el;
        if (observedEl) resizeObserver.observe(observedEl);
      }
      onSnapshot(measureFrameElement(el));
    });
  };
  const resizeObserver =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
  const rootObserver =
    typeof MutationObserver === "undefined"
      ? null
      : new MutationObserver(schedule);
  rootObserver?.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [
      "style",
      "data-page-full",
      "data-edge-drag",
      "data-theme",
      "class",
    ],
  });
  const bodyObserver =
    typeof MutationObserver === "undefined" || !document.body
      ? null
      : new MutationObserver(schedule);
  if (document.body) bodyObserver?.observe(document.body, { childList: true });
  schedule();
  window.addEventListener("resize", schedule, { passive: true });
  return (): void => {
    if (rafId !== null) window.cancelAnimationFrame(rafId);
    resizeObserver?.disconnect();
    rootObserver?.disconnect();
    bodyObserver?.disconnect();
    window.removeEventListener("resize", schedule);
  };
}

// ── Host popup overlap detection ──

function rectsIntersect(a: DOMRect, b: DOMRect): boolean {
  return (
    b.width > 0 &&
    b.height > 0 &&
    a.left < b.right &&
    a.right > b.left &&
    a.top < b.bottom &&
    a.bottom > b.top
  );
}

function hasOverlappingHostPopup(dockEl: HTMLElement | null): boolean {
  if (!dockEl || typeof document === "undefined") return false;
  const a = dockEl.getBoundingClientRect();
  if (a.width <= 0 || a.height <= 0) return false;
  const root = dockEl.getRootNode();
  const hostEl =
    root instanceof ShadowRoot && root.host instanceof HTMLElement
      ? root.host
      : undefined;
  for (const popup of Array.from(
    document.querySelectorAll(OVERLAP_POPUP_SELECTOR),
  )) {
    if (
      isVisibleHostPopup(popup, hostEl) &&
      rectsIntersect(a, popup.getBoundingClientRect())
    ) {
      return true;
    }
  }
  return false;
}

// ── Pointer drag controller ──

interface ActiveDrag {
  pointerId: number;
  startX: number;
  startY: number;
  origX: number;
  origY: number;
  size: DockSize;
  safe: SafeInsets;
  moved: boolean;
  captured: boolean;
  previewSlot: DockSlot | null;
  previewSeamEdge: FrameSeamEdge | null;
}

const isGripEventTarget = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest(".pill.grip") !== null;

function resolveDropTarget(
  ctx: DockRuntimeContext,
  event: PointerEvent,
): {
  readonly previewSeamEdge: FrameSeamEdge | null;
  readonly previewSlot: DockSlot | null;
} {
  const vp = readVisualViewport();
  const seam = ctx.seamTarget;
  const nearSeamEdge =
    ctx.allowVertical && seam
      ? findNearestFrameSeamEdge({
          pointerX: event.clientX,
          pointerY: event.clientY,
          snapshot: seam.snapshot,
          availableEdges: seam.availableEdges,
          viewport: { w: vp.width, h: vp.height },
          railWidth: seam.railWidth,
          barHeight: seam.barHeight,
        })
      : null;
  if (nearSeamEdge) return { previewSeamEdge: nearSeamEdge, previewSlot: null };
  return {
    previewSeamEdge: null,
    previewSlot: resolveNearestDockSlot({
      pointerX: event.clientX,
      pointerY: event.clientY,
      viewport: { w: vp.width, h: vp.height },
      allowVertical: ctx.allowVertical,
    }),
  };
}

function stepActiveDrag(
  drag: ActiveDrag,
  event: PointerEvent,
  ctx: DockRuntimeContext,
): void {
  const dx = event.clientX - drag.startX;
  const dy = event.clientY - drag.startY;
  const threshold =
    event.pointerType === "mouse"
      ? MOUSE_DRAG_THRESHOLD_PX
      : TOUCH_DRAG_THRESHOLD_PX;
  const firstMove = !drag.moved;
  if (firstMove) {
    if (Math.hypot(dx, dy) < threshold) return;
    drag.moved = true;
    drag.captured = capturePointer(ctx.dockRef.current, event.pointerId);
  }
  const next = clampFreeDockCoord(
    { x: drag.origX + dx, y: drag.origY + dy },
    drag.size,
    { safe: drag.safe, flushX: true },
  );
  const el = ctx.dockRef.current;
  if (el) writeAnchoredTranslate(el, next);
  const { previewSlot, previewSeamEdge } = resolveDropTarget(ctx, event);
  if (
    firstMove ||
    drag.previewSlot !== previewSlot ||
    drag.previewSeamEdge !== previewSeamEdge
  ) {
    drag.previewSlot = previewSlot;
    drag.previewSeamEdge = previewSeamEdge;
    ctx.dockStore.dispatch({
      type: "drag_move",
      offset: next,
      previewSlot,
      previewSeamEdge,
    });
  }
}

function useDockPointerDrag(
  ctx: DockRuntimeContext,
  refs: {
    readonly guardUntilRef: RefObject<number>;
    readonly captureMorphRef: RefObject<() => void>;
  },
) {
  const dragRef = useRef<ActiveDrag | null>(null);
  const suppressClickUntilRef = useRef(0);
  const latestCtxRef = useRef(ctx);
  useEffect(() => {
    latestCtxRef.current = ctx;
  });

  const finishDrag = useCallback(
    (commit: boolean): void => {
      const drag = dragRef.current;
      dragRef.current = null;
      const cur = latestCtxRef.current;
      const el = cur.dockRef.current;
      if (drag?.captured) releasePointer(el, drag.pointerId);
      cur.dockStore.dispatch({ type: "drag_end" });
      if (!drag?.moved) return;
      suppressClickUntilRef.current = performance.now() + 400;
      if (commit && drag.previewSeamEdge) {
        refs.captureMorphRef.current();
        commitFrameSeamEdge(drag.previewSeamEdge);
        return;
      }
      if (commit && drag.previewSlot) {
        setBarPlacementSlot({
          bucket: cur.bucket,
          target: "dock",
          slot: drag.previewSlot,
        });
        return;
      }
      if (el) writeAnchoredTranslate(el, { x: drag.origX, y: drag.origY });
    },
    [refs.captureMorphRef],
  );

  useEffect(() => {
    const onMove = (event: PointerEvent): void => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      if (event.buttons === 0 && event.pointerType === "mouse") {
        finishDrag(false);
        return;
      }
      stepActiveDrag(drag, event, latestCtxRef.current);
    };
    const onUp = (event: PointerEvent): void => {
      if (dragRef.current?.pointerId === event.pointerId) finishDrag(true);
    };
    const onCancel = (event?: Event): void => {
      const drag = dragRef.current;
      if (!drag) return;
      if (event instanceof PointerEvent && event.pointerId !== drag.pointerId) {
        return;
      }
      finishDrag(false);
    };
    const onDragStart = (event: DragEvent): void => {
      if (!dragRef.current) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("dragstart", onDragStart, true);
    window.addEventListener("blur", onCancel);
    return (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("dragstart", onDragStart, true);
      window.removeEventListener("blur", onCancel);
    };
  }, [finishDrag]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      if (
        performance.now() < refs.guardUntilRef.current &&
        !isGripEventTarget(event.target)
      ) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.button !== 0 || !event.isPrimary || dragRef.current) return;
      suppressClickUntilRef.current = 0;
      const cur = latestCtxRef.current;
      const rect = cur.dockRef.current?.getBoundingClientRect();
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        origX: rect ? Math.round(rect.left) : cur.coord.x,
        origY: rect ? Math.round(rect.top) : cur.coord.y,
        size: rect
          ? { w: Math.round(rect.width), h: Math.round(rect.height) }
          : cur.size,
        safe: cur.safe,
        moved: false,
        captured: false,
        previewSlot: null,
        previewSeamEdge: null,
      };
    },
    [refs.guardUntilRef],
  );

  const onClickCapture = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>): void => {
      if (
        !isGripEventTarget(event.target) &&
        performance.now() < refs.guardUntilRef.current
      ) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (performance.now() >= suppressClickUntilRef.current) return;
      suppressClickUntilRef.current = 0;
      event.preventDefault();
      event.stopPropagation();
    },
    [refs.guardUntilRef],
  );

  return { onPointerDown, onClickCapture };
}

// ── DOM CSS, clearance vars, and host popup sync ──

function useDockDomSync(ctx: DockRuntimeContext, seamAttached: boolean): void {
  const { dockRef, dockStore, state, placement, coord, size, safe, edgeFlush } =
    ctx;
  const { rightOffset, bottomOffset } = resolveDockAnchorOffsets({
    coord,
    orientation: placement.orientation,
    slot: placement.slot,
    edgeFlush,
    frameSeamAttached: seamAttached,
    size,
    safe,
    viewport: ctx.viewport,
  });
  const surfaceBg = ctx.seamSnapshot?.surfaceBg ?? null;
  const surfaceBorder = ctx.seamSnapshot?.surfaceBorder ?? null;
  useLayoutEffect(() => {
    const el = dockRef.current;
    if (!el) return;
    if (!state.drag.active && el.dataset.morphing !== "true") {
      writeAnchoredTranslate(el, {
        x: coord.x,
        y: coord.y,
        rightOffset,
        bottomOffset,
      });
    }
    if (placement.seamEdge && surfaceBg) {
      el.style.setProperty("--ov-frame-bg", surfaceBg);
    } else {
      el.style.removeProperty("--ov-frame-bg");
    }
    if (placement.seamEdge && surfaceBorder) {
      el.style.setProperty("--ov-frame-border", surfaceBorder);
    } else {
      el.style.removeProperty("--ov-frame-border");
    }
  }, [
    bottomOffset,
    coord.x,
    coord.y,
    dockRef,
    placement.seamEdge,
    rightOffset,
    state.drag.active,
    surfaceBg,
    surfaceBorder,
  ]);

  const clearance = resolveDockClearancePx({
    orientation: placement.orientation,
    coord,
    size,
    expandedBarHeight:
      state.settledSizes.bar?.h ??
      estimateDockSize("horizontal", false, ctx.compact).h,
    viewport: ctx.viewport,
    frameSeamAttached: seamAttached,
  });
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--pair-dock-right", `${clearance.rightPx}px`);
    root.style.setProperty("--pair-dock-left", `${clearance.leftPx}px`);
    root.style.setProperty("--pair-dock-top", `${clearance.topPx}px`);
    root.style.setProperty("--pair-dock-bottom", `${clearance.bottomPx}px`);
  }, [
    clearance.bottomPx,
    clearance.leftPx,
    clearance.rightPx,
    clearance.topPx,
  ]);

  useEffect(
    () => (): void => {
      const root = document.documentElement;
      root.style.removeProperty("--pair-dock-right");
      root.style.removeProperty("--pair-dock-left");
      root.style.removeProperty("--pair-dock-top");
      root.style.removeProperty("--pair-dock-bottom");
    },
    [],
  );

  const overlapEnabled = !ctx.shieldActive && !state.drag.active;
  useEffect(() => {
    if (!overlapEnabled || typeof document === "undefined" || !document.body) {
      dockStore.dispatch({ type: "set_popup_overlap", overlap: false });
      return undefined;
    }
    let rafId: number | null = null;
    const schedule = (): void => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        dockStore.dispatch({
          type: "set_popup_overlap",
          overlap: hasOverlappingHostPopup(dockRef.current),
        });
      });
    };
    const observer =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(schedule);
    observer?.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "data-state", "hidden"],
    });
    schedule();
    window.addEventListener("resize", schedule, { passive: true });
    window.addEventListener("scroll", schedule, {
      capture: true,
      passive: true,
    });
    return (): void => {
      observer?.disconnect();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
    };
  }, [dockRef, dockStore, overlapEnabled]);

  useEffect(() => {
    if (!ctx.shieldActive) return;
    const el = dockRef.current;
    if (!el) return;
    const root = el.getRootNode();
    const focused =
      root instanceof ShadowRoot ? root.activeElement : document.activeElement;
    if (focused instanceof HTMLElement && el.contains(focused)) focused.blur();
  }, [ctx.shieldActive, dockRef]);
}

// ── Main Dock lifecycle hook ──

export function useDockLifecycle(ctx: DockRuntimeContext) {
  const { dockRef, dockStore, state, placement, coord, size, safe, edgeFlush } =
    ctx;
  const seamAttached = placement.seamEdge !== null && ctx.seamSnapshot !== null;
  const foldGuardUntilRef = useRef(0);
  const captureMorphRef = useRef<() => void>(() => undefined);

  useEffect(() => subscribeOverlayPrefs(() => captureMorphRef.current()), []);

  // Frame-seam observer (external DOM events only; zero render-feedback effects)
  const observeSeam =
    Boolean(ctx.frameSelector) && ctx.allowVertical && ctx.bucket === "desktop";
  useEffect(() => {
    if (!ctx.frameSelector || !observeSeam || typeof document === "undefined") {
      dockStore.dispatch({
        type: "seam_snapshot",
        snapshot: null,
        attachedEdge: null,
      });
      return undefined;
    }
    return subscribeFrameSeam(ctx.frameSelector, (snapshot) => {
      dockStore.dispatch({
        type: "seam_snapshot",
        snapshot,
        attachedEdge: snapshot ? ctx.attachedSeamEdge : null,
      });
    });
  }, [ctx.attachedSeamEdge, ctx.frameSelector, dockStore, observeSeam]);

  // Dock ResizeObserver + layout measure
  useLayoutEffect(() => {
    const el = dockRef.current;
    if (!el) return undefined;
    const measure = (): void => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      dockStore.dispatch({
        type: "dock_measured",
        size: { w: Math.round(rect.width), h: Math.round(rect.height) },
        orientation: placement.orientation,
        compact: ctx.compact,
      });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    let rafId: number | null = null;
    const schedule = (): void => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        measure();
      });
    };
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    window.addEventListener("resize", schedule);
    return (): void => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [ctx.compact, dockRef, dockStore, placement.orientation]);

  // Mount settle & fold transition timers
  useLayoutEffect(() => {
    let raf2: number | null = null;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() =>
        dockStore.dispatch({ type: "mount_settled" }),
      );
    });
    return (): void => {
      window.cancelAnimationFrame(raf1);
      if (raf2 !== null) window.cancelAnimationFrame(raf2);
    };
  }, [dockStore]);

  useEffect(() => {
    if (state.foldSeq === 0) return undefined;
    const animId = window.setTimeout(
      () =>
        dockStore.dispatch({
          type: "finish_fold_anim",
          orientation: placement.orientation,
          compact: ctx.compact,
        }),
      FOLD_ANIM_MS,
    );
    const tipId = window.setTimeout(
      () => dockStore.dispatch({ type: "clear_tip_suppress" }),
      POST_FOLD_TIP_SUPPRESS_MS,
    );
    return (): void => {
      window.clearTimeout(animId);
      window.clearTimeout(tipId);
    };
  }, [ctx.compact, dockStore, placement.orientation, state.foldSeq]);

  useDockDomSync(ctx, seamAttached);

  const viewportKey = `${ctx.viewport.w}x${ctx.viewport.h}`;
  const morph = useBoxMorph(dockRef, {
    morphKey: ctx.morphKey,
    liveRectKey: `${coord.x}:${coord.y}:${size.w}:${size.h}:${viewportKey}`,
    resetKey: viewportKey,
    disabled: ctx.hidden || state.drag.active || state.still,
    positionFlip: true,
    onMorphEnd: () =>
      dockStore.dispatch({
        type: "finish_fold_anim",
        orientation: placement.orientation,
        compact: ctx.compact,
      }),
    resolveTargetPosition: (el, naturalSize) => {
      const exactCoord = resolveDockTargetCoord({
        seamEdge: placement.seamEdge,
        seamSnapshot: ctx.seamSnapshot,
        effectiveSlot: ctx.effectiveSlot,
        size: naturalSize,
        viewport: ctx.viewport,
        safe,
      });
      applyDockTranslate(el, {
        coord: exactCoord,
        orientation: placement.orientation,
        slot: placement.slot,
        edgeFlush,
        frameSeamAttached: seamAttached,
        size: naturalSize,
        safe,
        viewport: ctx.viewport,
      });
    },
  });
  useEffect(() => {
    captureMorphRef.current = morph.captureRect;
  }, [morph.captureRect]);

  const dragHandlers = useDockPointerDrag(ctx, {
    guardUntilRef: foldGuardUntilRef,
    captureMorphRef,
  });

  const handleFoldClick = (event: ReactMouseEvent<HTMLButtonElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    morph.captureRect();
    foldGuardUntilRef.current = performance.now() + FOLD_CLICK_GUARD_MS;
    ctx.onGuardPageClick?.(FOLD_CLICK_GUARD_MS);
    dockStore.dispatch({ type: "toggle_folded" });
  };

  return {
    captureRect: morph.captureRect,
    handleFoldClick,
    onPointerDown: dragHandlers.onPointerDown,
    onClickCapture: dragHandlers.onClickCapture,
  };
}

// ── Overflow menu measurement & dismissal lifecycle ──

const DEFAULT_MENU_WIDTH_PX = 212;
const ESTIMATED_ITEM_HEIGHT_PX = 38;
const MENU_PADDING_PX = 10;

export interface OverflowMenuMeasurement {
  readonly menuW: number;
  readonly menuH: number;
  readonly triggerTop: number | undefined;
  readonly vw: number;
  readonly vh: number;
}

export function useOverflowMenuLifecycle(opts: {
  readonly menuRef: RefObject<HTMLDivElement | null>;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly itemCount: number;
  readonly onClose: () => void;
}): OverflowMenuMeasurement {
  const { menuRef, triggerRef, itemCount, onClose } = opts;
  const [measured, setMeasured] = useState<OverflowMenuMeasurement>(() => {
    const vp = readVisualViewport();
    return {
      menuW: DEFAULT_MENU_WIDTH_PX,
      menuH: itemCount * ESTIMATED_ITEM_HEIGHT_PX + MENU_PADDING_PX,
      triggerTop: undefined,
      vw: vp.width,
      vh: vp.height,
    };
  });

  useLayoutEffect(() => {
    const sync = (): void => {
      const menuRect = menuRef.current?.getBoundingClientRect();
      const triggerRect = triggerRef.current?.getBoundingClientRect();
      const vp = readVisualViewport();
      const next: OverflowMenuMeasurement = {
        menuW:
          menuRect && menuRect.width > 0
            ? Math.round(menuRect.width)
            : DEFAULT_MENU_WIDTH_PX,
        menuH:
          menuRect && menuRect.height > 0
            ? Math.round(menuRect.height)
            : itemCount * ESTIMATED_ITEM_HEIGHT_PX + MENU_PADDING_PX,
        triggerTop:
          triggerRect && triggerRect.height > 0
            ? Math.round(triggerRect.top)
            : undefined,
        vw: vp.width,
        vh: vp.height,
      };
      setMeasured((prev) =>
        prev.menuW === next.menuW &&
        prev.menuH === next.menuH &&
        prev.triggerTop === next.triggerTop &&
        prev.vw === next.vw &&
        prev.vh === next.vh
          ? prev
          : next,
      );
    };
    sync();
    return subscribeVisualViewport(sync);
  }, [itemCount, menuRef, triggerRef]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      const path = event.composedPath();
      if (menuRef.current && path.includes(menuRef.current)) return;
      if (triggerRef.current && path.includes(triggerRef.current)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      triggerRef.current?.focus({ preventScroll: true });
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return (): void => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [menuRef, onClose, triggerRef]);

  return measured;
}

// ── Dock-anchored desktop panel hook (CommentsDrawer, OutlinePopover) ──

export function useDockAnchoredSurface(opts: {
  readonly surfaceKey: SurfaceKey;
  readonly dialogRef: RefObject<HTMLElement | null>;
  readonly dockSlot: DockSlot;
  readonly dockFolded: boolean;
  readonly defaultWidth: number;
  readonly maxHeightCap?: number;
  readonly openBottomClearPx?: number;
  readonly clampTag: string;
  readonly onClose: () => void;
}) {
  const safe = readSafeInsets();
  let bottomClear = 0;
  if (edgeOfSlot(opts.dockSlot) === "bottom") {
    bottomClear = opts.dockFolded ? 56 : (opts.openBottomClearPx ?? 68);
  }
  const interaction = useSurfaceInteraction({
    key: opts.surfaceKey,
    surfaceRef: opts.dialogRef,
    clampTag: opts.clampTag,
    bottomPad: bottomClear + safe.bottom + 12,
    onCollapse: opts.onClose,
  });
  const { translate, ...floatingStyle } = computeDesktopDockPanelStyle({
    dockSlot: opts.dockSlot,
    dockFolded: opts.dockFolded,
    defaultWidth: opts.defaultWidth,
    maxHeightCap: opts.maxHeightCap,
    size: interaction.size,
  });
  return {
    interaction,
    floatingStyle,
    floatingBaseTranslate:
      typeof translate === "string" ? translate : undefined,
    bottomClear,
  };
}
