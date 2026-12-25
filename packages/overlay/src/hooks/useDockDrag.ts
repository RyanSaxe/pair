/** Pointer drag of the dock: threshold, live preview target, drop or cancel. */
import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  RefObject,
} from "react";
import { useEffect, useEffectEvent, useRef } from "react";
import {
  clampFreeDockCoord,
  findNearestFrameSeamEdge,
  resolveNearestDockSlot,
  type DockSize,
  type DockSlot,
  type FrameSeamEdge,
  type SafeInsets,
} from "../dock/dockGeometry.ts";
import { commitFrameSeamEdge } from "../dock/dockMachine.ts";
import { setBarPlacementSlot } from "../state/overlayPrefs.ts";
import { capturePointer, releasePointer } from "./pointer/pointerCapture.ts";
import { readVisualViewport } from "../viewport.ts";
import { writeAnchoredTranslate, type DockRuntimeContext } from "./dockDom.ts";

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
  const offset = clampFreeDockCoord(
    { x: drag.origX + dx, y: drag.origY + dy },
    drag.size,
    { safe: drag.safe, flushX: true },
  );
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
    const el = ctx.dockRef.current;
    if (drag?.captured) releasePointer(el, drag.pointerId);
    ctx.dockStore.dispatch({ type: "drag_end" });
    if (!drag?.moved) return;
    suppressClickUntilRef.current =
      performance.now() + POST_DRAG_CLICK_GUARD_MS;
    const { previewSeamEdge, previewSlot } = drag.drop;
    if (commit && previewSeamEdge) {
      opts.captureMorph();
      commitFrameSeamEdge(previewSeamEdge);
    } else if (commit && previewSlot) {
      setBarPlacementSlot({
        bucket: ctx.bucket,
        target: "dock",
        slot: previewSlot,
      });
    } else if (el) {
      writeAnchoredTranslate(el, { x: drag.origX, y: drag.origY });
    }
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
