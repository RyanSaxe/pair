/**
 * Mobile bottom-sheet detent drag, dismiss threshold, and sheet geometry hook.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { readStorageString, writeStorageString } from "../state/storage.ts";
import {
  capturePointer,
  readSafeInsets,
  releasePointer,
  SHORT_VIEWPORT_MAX_PX,
  subscribeVisualViewport,
  type VisualViewportSnapshot,
} from "../viewport.ts";
import type {
  SheetDetent,
  SheetHeaderHandle,
  SurfaceKey,
} from "./surfaceInteraction.ts";

const DETENT_RATIOS: Readonly<Record<SheetDetent, number>> = {
  fit: 0.62,
  expanded: 0.92,
};

interface ActiveSheetDrag {
  pointerId: number;
  header: HTMLElement;
  startX: number;
  startY: number;
  startHeight: number;
  lastY: number;
  lastTime: number;
  velocityY: number;
  moved: boolean;
  captured: boolean;
  fromInput: boolean;
}

interface SheetPointerSample {
  readonly pointerId: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly timeStamp: number;
  readonly target: EventTarget | null;
}

function readStoredDetent(key: SurfaceKey, tall: boolean): SheetDetent {
  if (tall) return "expanded";
  const n = Number.parseFloat(
    readStorageString("local", `pair-overlay:sheet-height:${key}`) ?? "",
  );
  return Number.isFinite(n) && n >= 0.77 && n <= 1 ? "expanded" : "fit";
}

export function shouldCollapseSheet(p: {
  detent: SheetDetent;
  startHeight: number;
  finalHeight: number;
  travel: number;
  velocity: number;
  tall: boolean;
}): boolean {
  if (p.travel <= 0) return false;
  const isBase = p.tall || p.detent === "fit";
  const minDismissTravel = Math.min(72, Math.max(32, p.startHeight * 0.35));
  if (isBase && p.travel >= minDismissTravel) return true;
  if (!isBase && p.travel >= Math.max(minDismissTravel, p.startHeight * 0.5)) {
    return true;
  }
  return p.velocity > 0.6 && p.travel >= (isBase ? 24 : 90);
}

function resolveDragRelease(p: {
  detent: SheetDetent;
  startHeight: number;
  finalHeight: number;
  travel: number;
  velocity: number;
  heights: Readonly<Record<SheetDetent, number>>;
  tall: boolean;
}): SheetDetent | "collapse" {
  if (shouldCollapseSheet(p)) return "collapse";
  if (p.tall) return "expanded";
  if (p.velocity > 0.6 && p.travel >= 24) return "fit";
  if (p.velocity < -0.6 && p.travel <= -24) return "expanded";
  return Math.abs(p.finalHeight - p.heights.expanded) <
    Math.abs(p.finalHeight - p.heights.fit)
    ? "expanded"
    : "fit";
}

function resolveSheetGeometry(
  vp: VisualViewportSnapshot,
  bottomPad: number | undefined,
): { availHeight: number; heights: Readonly<Record<SheetDetent, number>> } {
  const safe = readSafeInsets();
  let effectiveBottom = 0;
  if (!vp.narrow) {
    effectiveBottom = vp.keyboardOpen ? 8 : (bottomPad ?? 10 + safe.bottom);
  }
  const availHeight = Math.max(
    160,
    Math.round(vp.height - Math.max(8, safe.top) - effectiveBottom),
  );
  const fitRatio =
    vp.height <= SHORT_VIEWPORT_MAX_PX || vp.keyboardOpen ? 0.88 : 0.62;
  const fit = Math.min(
    availHeight,
    Math.max(160, Math.round(vp.height * fitRatio)),
  );
  const expanded = Math.min(
    availHeight,
    Math.max(fit, Math.round(vp.height * DETENT_RATIOS.expanded)),
  );
  return { availHeight, heights: { fit, expanded } };
}

function buildSheetStyle(opts: {
  enabled: boolean;
  tall: boolean;
  detent: SheetDetent;
  drag: { height: number; offset: number } | null;
  heights: Readonly<Record<SheetDetent, number>>;
  availHeight: number;
}): CSSProperties | undefined {
  if (!opts.enabled) return undefined;
  const maxCap = `min(${opts.availHeight}px, 100%)`;
  if (opts.drag !== null) {
    const cap = `min(${opts.drag.height}px, ${maxCap})`;
    return {
      height: cap,
      maxHeight: cap,
      translate: `0 ${opts.drag.offset}px`,
    };
  }
  if (opts.tall) return undefined;
  if (opts.detent === "expanded") {
    const cap = `min(${opts.heights.expanded}px, ${maxCap})`;
    return { height: cap, maxHeight: cap };
  }
  return { maxHeight: `min(${opts.heights.fit}px, ${maxCap})` };
}

function isHeaderTextInput(
  target: EventTarget | null,
  header: HTMLElement,
): target is HTMLInputElement {
  return target instanceof HTMLInputElement && header.contains(target);
}

function createActiveSheetDrag(opts: {
  readonly sample: SheetPointerSample;
  readonly header: HTMLElement;
  readonly sheet: HTMLElement;
  readonly fromInput: boolean;
}): ActiveSheetDrag {
  const { sample, header, sheet, fromInput } = opts;
  return {
    pointerId: sample.pointerId,
    header,
    startX: sample.clientX,
    startY: sample.clientY,
    startHeight: sheet.getBoundingClientRect().height,
    lastY: sample.clientY,
    lastTime: sample.timeStamp || performance.now(),
    velocityY: 0,
    moved: false,
    captured: fromInput ? false : capturePointer(header, sample.pointerId),
    fromInput,
  };
}

function tryEngageSheetDrag(
  active: ActiveSheetDrag,
  sample: SheetPointerSample,
): "engaged" | "wait" | "abort" {
  const deltaY = sample.clientY - active.startY;
  const deltaX = sample.clientX - active.startX;
  if (Math.abs(deltaY) < 6) {
    return active.fromInput && Math.abs(deltaX) >= 8 ? "abort" : "wait";
  }
  if (active.fromInput && Math.abs(deltaY) <= Math.abs(deltaX) * 1.2) {
    return "abort";
  }
  active.moved = true;
  if (!active.captured) {
    active.captured = capturePointer(active.header, active.pointerId);
  }
  if (active.fromInput && sample.target instanceof HTMLInputElement) {
    sample.target.blur();
  }
  return "engaged";
}

function computeSheetDragBox(
  active: ActiveSheetDrag,
  deltaY: number,
  geom: {
    readonly tall: boolean;
    readonly availHeight: number;
    readonly fitHeight: number;
  },
): { readonly height: number; readonly offset: number } {
  const maxH = geom.tall
    ? Math.round(geom.availHeight * 0.96)
    : geom.availHeight;
  const baseH = geom.tall
    ? active.startHeight
    : Math.min(active.startHeight, geom.fitHeight);
  const raw = Math.round(active.startHeight - deltaY);
  return {
    height: Math.max(baseH, Math.min(maxH, raw)),
    offset: Math.max(0, baseH - raw),
  };
}

function updateSheetDragVelocity(
  active: ActiveSheetDrag,
  clientY: number,
  timeStamp: number,
): void {
  const now = timeStamp || performance.now();
  const dt = now - active.lastTime;
  if (dt > 0) {
    const inst = (clientY - active.lastY) / dt;
    active.velocityY = dt < 80 ? inst * 0.7 + active.velocityY * 0.3 : inst;
  }
  active.lastY = clientY;
  active.lastTime = now;
}

function attachSheetWindowListeners(handlers: {
  readonly onMove: (sample: SheetPointerSample) => void;
  readonly onUp: (pointerId: number, clientY: number) => void;
  readonly onCancel: (pointerId: number) => void;
}): () => void {
  const onWinMove = (ev: PointerEvent): void => handlers.onMove(ev);
  const onWinUp = (ev: PointerEvent): void =>
    handlers.onUp(ev.pointerId, ev.clientY);
  const onWinCancel = (ev: PointerEvent): void =>
    handlers.onCancel(ev.pointerId);
  window.addEventListener("pointermove", onWinMove);
  window.addEventListener("pointerup", onWinUp);
  window.addEventListener("pointercancel", onWinCancel);
  return (): void => {
    window.removeEventListener("pointermove", onWinMove);
    window.removeEventListener("pointerup", onWinUp);
    window.removeEventListener("pointercancel", onWinCancel);
  };
}

export function useMobileSheetDrag(opts: {
  key: SurfaceKey;
  vp: VisualViewportSnapshot;
  tall: boolean;
  bottomPad?: number;
  onCollapse?: () => void;
  isInteractiveHeaderTarget: (
    target: EventTarget | null,
    header: HTMLElement,
  ) => boolean;
}) {
  const { key, vp, tall, bottomPad, onCollapse, isInteractiveHeaderTarget } =
    opts;
  const enabled = vp.surfaceMode === "sheet";
  const [detent, setDetent] = useState<SheetDetent>(() =>
    readStoredDetent(key, tall),
  );
  const [drag, setDrag] = useState<{ height: number; offset: number } | null>(
    null,
  );
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<ActiveSheetDrag | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);

  const detachWindowListeners = useCallback((): void => {
    cleanupRef.current?.();
    cleanupRef.current = null;
  }, []);

  const resetSheetDrag = useCallback((): void => {
    detachWindowListeners();
    const active = dragRef.current;
    dragRef.current = null;
    if (active?.captured) releasePointer(active.header, active.pointerId);
    setDrag(null);
    setDragging(false);
  }, [detachWindowListeners]);

  useEffect(() => {
    const unsub = subscribeVisualViewport((next) => {
      if (next.surfaceMode !== "sheet") resetSheetDrag();
    });
    window.addEventListener("blur", resetSheetDrag);
    return (): void => {
      unsub();
      window.removeEventListener("blur", resetSheetDrag);
      cleanupRef.current?.();
      cleanupRef.current = null;
      const active = dragRef.current;
      dragRef.current = null;
      if (active?.captured) releasePointer(active.header, active.pointerId);
      if (suppressTimerRef.current !== null) {
        window.clearTimeout(suppressTimerRef.current);
        suppressTimerRef.current = null;
      }
    };
  }, [resetSheetDrag]);

  const { availHeight, heights } = resolveSheetGeometry(vp, bottomPad);
  const commitDetent = (next: SheetDetent): void => {
    setDetent(next);
    if (!tall) {
      writeStorageString(
        "local",
        `pair-overlay:sheet-height:${key}`,
        String(DETENT_RATIOS[next]),
      );
    }
  };

  const scheduleSuppressClick = (): void => {
    suppressClickRef.current = true;
    if (suppressTimerRef.current !== null) {
      window.clearTimeout(suppressTimerRef.current);
    }
    suppressTimerRef.current = window.setTimeout(() => {
      suppressTimerRef.current = null;
      suppressClickRef.current = false;
    }, 400);
  };

  const applyPointerMove = (sample: SheetPointerSample): void => {
    const active = dragRef.current;
    if (!active || active.pointerId !== sample.pointerId) return;
    if (!active.moved) {
      const verdict = tryEngageSheetDrag(active, sample);
      if (verdict === "abort") resetSheetDrag();
      if (verdict !== "engaged") return;
    }
    updateSheetDragVelocity(active, sample.clientY, sample.timeStamp);
    setDrag(
      computeSheetDragBox(active, sample.clientY - active.startY, {
        tall,
        availHeight,
        fitHeight: heights.fit,
      }),
    );
    setDragging(true);
  };

  const applyPointerUp = (pointerId: number, clientY: number): void => {
    const active = dragRef.current;
    if (!active || active.pointerId !== pointerId) return;
    detachWindowListeners();
    dragRef.current = null;
    if (active.captured) releasePointer(active.header, pointerId);
    setDragging(false);
    if (!active.moved) return;
    scheduleSuppressClick();
    const travel = clientY - active.startY;
    const outcome = resolveDragRelease({
      detent,
      startHeight: active.startHeight,
      finalHeight: active.startHeight - travel,
      travel,
      velocity: active.velocityY,
      heights,
      tall,
    });
    if (outcome === "collapse") {
      onCollapse?.();
      return;
    }
    setDrag(null);
    commitDetent(outcome);
  };

  const applyPointerCancel = (pointerId?: number): void => {
    const active = dragRef.current;
    if (
      !active ||
      (pointerId !== undefined && active.pointerId !== pointerId)
    ) {
      return;
    }
    resetSheetDrag();
  };

  const handle: SheetHeaderHandle = {
    enabled,
    dragging,
    detent,
    onPointerDown: (event) => {
      if (!enabled || event.button !== 0 || !event.isPrimary) return;
      const fromInput = isHeaderTextInput(event.target, event.currentTarget);
      if (
        !fromInput &&
        isInteractiveHeaderTarget(event.target, event.currentTarget)
      ) {
        return;
      }
      const header = event.currentTarget;
      const sheet = header.closest("dialog") ?? header.parentElement;
      if (!(sheet instanceof HTMLElement)) return;
      resetSheetDrag();
      dragRef.current = createActiveSheetDrag({
        sample: event,
        header,
        sheet,
        fromInput,
      });
      cleanupRef.current = attachSheetWindowListeners({
        onMove: applyPointerMove,
        onUp: applyPointerUp,
        onCancel: applyPointerCancel,
      });
    },
    onPointerMove: (event) => applyPointerMove(event),
    onPointerUp: (event) => applyPointerUp(event.pointerId, event.clientY),
    onPointerCancel: (event) => applyPointerCancel(event?.pointerId),
    onClick: (event) => {
      if (
        !enabled ||
        tall ||
        isInteractiveHeaderTarget(event.target, event.currentTarget)
      ) {
        return;
      }
      if (suppressClickRef.current) {
        suppressClickRef.current = false;
        return;
      }
      commitDetent(detent === "expanded" ? "fit" : "expanded");
    },
  };

  return {
    dragging,
    hasExplicitHeight: (!tall && detent === "expanded") || drag !== null,
    style: buildSheetStyle({
      enabled,
      tall,
      detent,
      drag,
      heights,
      availHeight,
    }),
    handle,
  };
}
