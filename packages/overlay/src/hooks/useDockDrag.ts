import {
  type RefObject,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useEffectEvent,
  useRef,
} from "react";
import {
  resolveDockAnchorOffsets,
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
  clampFreeDockCoord,
  findNearestFrameSeamEdge,
  resolveNearestDockSlot,
} from "../dock/dockGeometry.ts";
import { dockEdgeMargin } from "../dock/dockSlots.ts";
import {
  type DockState,
  type DockStore,
  commitFrameSeamEdge,
} from "../dock/dockMachine.ts";
import {
  subscribeDocumentAttributes,
  subscribeHostMutations,
} from "../lib/dom.ts";
import { isVisibleHostPopup } from "../overlayShortcuts.ts";
import {
  type LayoutBucket,
  setBarPlacementSlot,
} from "../state/overlayPrefs.ts";
import { readLayoutViewportSize, readVisualViewport } from "../viewport.ts";
import { createFrameTask } from "./useDomPrimitives.ts";
import { capturePointer, releasePointer } from "./pointerTapSelection.ts";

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
  readonly toggleFoldRef?: RefObject<(() => void) | null>;
  readonly onGuardPageClick?: (ms: number) => void;
}

export function writeAnchoredTranslate(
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

export function applyDockTranslate(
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

const readVisibleColor = (val: string): string | null =>
  !val || val === "transparent" || val === "rgba(0, 0, 0, 0)" ? null : val;

const readBorderColor = (cs: CSSStyleDeclaration): string | null =>
  [
    [cs.borderRightWidth, cs.borderRightColor],
    [cs.borderLeftWidth, cs.borderLeftColor],
    [cs.borderTopWidth, cs.borderTopColor],
    [cs.borderBottomWidth, cs.borderBottomColor],
  ]
    .map(([width = "", color = ""]) =>
      parseFloat(width) > 0 ? readVisibleColor(color) : null,
    )
    .find(Boolean) ?? null;

function measureFrameElement(el: HTMLElement | null): FrameSeamSnapshot | null {
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const vp = readLayoutViewportSize();
  const cs = window.getComputedStyle(el);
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
    surfaceBorder: readBorderColor(cs),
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

export function subscribeFrameSeam(
  frameSelector: string,
  onSnapshot: (snap: FrameSeamSnapshot | null) => void,
): () => void {
  let observedEl: HTMLElement | null = null;
  const sync = (): void => {
    const el = queryFrameElement(frameSelector);
    if (el !== observedEl) {
      resizeObserver.disconnect();
      observedEl = el;
      if (el) resizeObserver.observe(el);
    }
    onSnapshot(measureFrameElement(el));
  };
  const { schedule, cancel } = createFrameTask(sync);
  const resizeObserver = new ResizeObserver(schedule);
  const unsubRoot = subscribeDocumentAttributes(
    ["style", "data-page-full", "data-edge-drag", "data-theme", "class"],
    schedule,
  );
  const unsubBody = subscribeHostMutations(schedule, {
    scope: "body",
    types: ["childList"],
    directTargetOnly: true,
  });
  sync();
  window.addEventListener("resize", schedule, { passive: true });
  const darkQuery =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)")
      : null;
  darkQuery?.addEventListener("change", schedule);
  return (): void => {
    cancel();
    resizeObserver.disconnect();
    unsubRoot();
    unsubBody();
    window.removeEventListener("resize", schedule);
    darkQuery?.removeEventListener("change", schedule);
  };
}

const rectsIntersect = (a: DOMRect, b: DOMRect): boolean =>
  a.width > 0 &&
  a.height > 0 &&
  b.width > 0 &&
  b.height > 0 &&
  a.left < b.right &&
  a.right > b.left &&
  a.top < b.bottom &&
  a.bottom > b.top;

export function hasOverlappingHostPopup(dockEl: HTMLElement | null): boolean {
  if (!dockEl) return false;
  const dockRect = dockEl.getBoundingClientRect();
  const root = dockEl.getRootNode();
  const host = root instanceof ShadowRoot ? root.host : null;
  return Array.from(document.querySelectorAll(OVERLAP_POPUP_SELECTOR)).some(
    (popup) =>
      isVisibleHostPopup(
        popup,
        host instanceof HTMLElement ? host : undefined,
      ) && rectsIntersect(dockRect, popup.getBoundingClientRect()),
  );
}

const MOUSE_DRAG_THRESHOLD_PX = 6;
const TOUCH_DRAG_THRESHOLD_PX = 16;
const POST_DRAG_CLICK_GUARD_MS = 400;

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

const isGripEventTarget = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest(".pill.grip") !== null;

const swallow = (event: Pick<Event, "preventDefault" | "stopPropagation">) => {
  event.preventDefault();
  event.stopPropagation();
};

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
  if (previewSeamEdge) return { previewSeamEdge, previewSlot: null };
  return {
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
  const edge = dockEdgeMargin(vp.width);
  const centeredOrigX = drag.origX + Math.round((drag.size.w - liveSize.w) / 2);
  return clampFreeDockCoord(
    { x: centeredOrigX + delta.dx, y: drag.origY + delta.dy },
    liveSize,
    {
      safe: drag.safe,
      viewport: { w: vp.width, h: vp.height },
      flushX: liveSize.w + edge * 2 > vp.width,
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
  const threshold =
    event.pointerType === "mouse"
      ? MOUSE_DRAG_THRESHOLD_PX
      : TOUCH_DRAG_THRESHOLD_PX;
  const firstMove = !drag.moved;
  if (firstMove) {
    if (Math.hypot(dx, dy) < threshold) return;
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
  if (commit && previewSeamEdge) {
    commitFrameSeamEdge(previewSeamEdge);
    return;
  }
  if (commit && previewSlot) {
    setBarPlacementSlot({
      bucket: ctx.bucket,
      target: "dock",
      slot: previewSlot,
    });
    return;
  }
  const el = ctx.dockRef.current;
  if (el && !ctx.state.drag.active) {
    writeAnchoredTranslate(el, { x: drag.origX, y: drag.origY });
  }
}

export function useDockDrag(
  ctx: DockRuntimeContext,
  opts: {
    readonly foldGuardUntilRef: RefObject<number>;
    readonly captureMorph: () => void;
  },
) {
  const { foldGuardUntilRef } = opts;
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
    suppressClickUntilRef.current =
      performance.now() + POST_DRAG_CLICK_GUARD_MS;
    applyDragOutcome(commit, drag, ctx);
  });

  useEffect(() => {
    const listeners = new AbortController();
    const { signal } = listeners;
    const cancel = (event: Event): void => {
      const drag = dragRef.current;
      const isOtherPointer =
        event instanceof PointerEvent && event.pointerId !== drag?.pointerId;
      if (drag && !isOtherPointer) finishDrag(false);
    };
    window.addEventListener(
      "pointermove",
      (event) => {
        const drag = dragRef.current;
        if (drag?.pointerId !== event.pointerId) return;
        const lostMouseUp =
          event.buttons === 0 && event.pointerType === "mouse";
        if (lostMouseUp) finishDrag(false);
        else stepActiveDrag(drag, event, readCtx());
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

  /** A press just after folding lands on moved buttons, so only grip works. */
  const isFoldGuarded = (target: EventTarget | null): boolean =>
    performance.now() < foldGuardUntilRef.current && !isGripEventTarget(target);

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
