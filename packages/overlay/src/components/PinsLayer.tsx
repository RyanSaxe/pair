/**
 * Renders numbered draggable pins for element and block-relative region
 * annotations (filtered to the current route, hidden behind sticky headers,
 * and pinned in a fixed layer when anchored inside sticky/fixed headers),
 * persisting user-dragged pinOffset values cleanly, plus per-line .target-box
 * outlines for active multi-line text targets.
 */
import type { PointerEvent, ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import type {
  Anchor,
  Note,
  PinOffset,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { getDeferredPinOffset } from "../actions.ts";
import { resolveAnchorGeometry } from "../anchors.ts";
import { OVERLAY_HOST_ID } from "../chromeIgnore.ts";
import { syncActiveElementTarget } from "../highlights.ts";
import { useStickyPinSync } from "../hooks/useStickyPinSync.ts";
import { useViewportTick } from "../hooks/useViewportTick.ts";
import { computeItemNumbers } from "../itemNumbers.ts";
import { resolveAnchorLineRects } from "../popoverLayout.ts";
import { anchorMatchesRoute } from "../route.ts";
import {
  collectTopStickyBars,
  findStickyOrFixedAncestor,
  stickyBottomForElement,
  type StickyBar,
} from "../sticky.ts";

export interface PinItem {
  itemType: "note" | "thread";
  id: string;
  number: number;
  anchor: Anchor;
  variant: "note" | "ask" | "done" | "draft";
}

export interface PinsLayerProps {
  notes: Note[];
  threads: Thread[];
  activeId: string | null;
  currentRoute?: string;
  artifactId?: string;
  safeBottom?: number;
  keyForId?: (id: string) => string;
  hidden: boolean;
  onSelect: (itemType: "note" | "thread", id: string) => void;
  onMovePin: (
    itemType: "note" | "thread",
    id: string,
    offset: PinOffset,
  ) => void;
}

interface ActiveTarget {
  id: string;
  mode: "note" | "ask";
  anchor: Exclude<Anchor, { kind: "page" }>;
}

function matchesRoute(
  anchor: Anchor,
  currentRoute?: string,
  artifactId?: string,
): boolean {
  return (
    currentRoute === undefined ||
    anchorMatchesRoute(anchor, currentRoute, artifactId)
  );
}

function findActiveTarget(
  notes: Note[],
  threads: Thread[],
  opts: { activeId: string | null; currentRoute?: string; artifactId?: string },
): ActiveTarget | null {
  if (!opts.activeId) return null;
  const note = notes.find((item) => item.id === opts.activeId);
  if (
    note &&
    note.anchor.kind !== "page" &&
    matchesRoute(note.anchor, opts.currentRoute, opts.artifactId)
  ) {
    return { id: note.id, mode: "note", anchor: note.anchor };
  }
  const thread = threads.find((item) => item.id === opts.activeId);
  if (
    thread &&
    thread.anchor.kind !== "page" &&
    matchesRoute(thread.anchor, opts.currentRoute, opts.artifactId)
  ) {
    return { id: thread.id, mode: "ask", anchor: thread.anchor };
  }
  return null;
}

function isPinnableAnchor(
  anchor: Anchor,
  currentRoute?: string,
  artifactId?: string,
): boolean {
  if (anchor.kind === "text" || anchor.kind === "page") return false;
  return matchesRoute(anchor, currentRoute, artifactId);
}

function noteVariant(note: Note): PinItem["variant"] {
  if (note.draft) return "draft";
  return note.submittedIn ? "done" : "note";
}

function collectPinItems(
  notes: Note[],
  threads: Thread[],
  opts: { currentRoute?: string; artifactId?: string },
): PinItem[] {
  const numbers = computeItemNumbers(notes, threads);
  const items: PinItem[] = [];
  for (const note of notes) {
    if (!isPinnableAnchor(note.anchor, opts.currentRoute, opts.artifactId)) {
      continue;
    }
    items.push({
      itemType: "note",
      id: note.id,
      number: numbers.get(note.id) ?? 1,
      anchor: note.anchor,
      variant: noteVariant(note),
    });
  }
  for (const thread of threads) {
    if (thread.resolved) continue;
    if (!isPinnableAnchor(thread.anchor, opts.currentRoute, opts.artifactId)) {
      continue;
    }
    items.push({
      itemType: "thread",
      id: thread.id,
      number: numbers.get(thread.id) ?? 1,
      anchor: thread.anchor,
      variant: "ask",
    });
  }
  return items;
}

function pinOffsetOf(item: PinItem): PinOffset {
  const deferred = getDeferredPinOffset(item.id);
  if (deferred) return deferred;
  if (item.anchor.kind === "text" || item.anchor.kind === "page") {
    return { dx: 0, dy: 0 };
  }
  return item.anchor.pinOffset ?? { dx: 0, dy: 0 };
}

interface PinViewport {
  scrollX: number;
  scrollY: number;
  docWidth: number;
  viewWidth: number;
  viewHeight: number;
  safeBottom: number;
  stickyBars: StickyBar[];
}

const MOBILE_CODE_PIN_BREAKPOINT_PX = 640;
const PIN_COLLISION_THRESHOLD_PX = 10;
const PIN_COLLISION_STEP_PX = 24;

function readSafeBottomInset(propSafeBottom?: number): number {
  let cssBarBottom = 0;
  if (typeof document !== "undefined" && typeof window !== "undefined") {
    const host = document.getElementById(OVERLAY_HOST_ID);
    if (host) {
      const raw = window
        .getComputedStyle(host)
        .getPropertyValue("--pair-bar-b");
      const parsed = Number.parseFloat(raw);
      if (Number.isFinite(parsed) && parsed > 0) cssBarBottom = parsed;
    }
  }
  return Math.max(propSafeBottom ?? 0, cssBarBottom);
}

function readPinViewport(checkSticky = true, safeBottom?: number): PinViewport {
  return {
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    docWidth: Math.max(window.innerWidth, document.documentElement.scrollWidth),
    viewWidth: window.innerWidth,
    viewHeight: window.innerHeight,
    safeBottom: checkSticky ? readSafeBottomInset(safeBottom) : 0,
    stickyBars: checkSticky ? collectTopStickyBars() : [],
  };
}

function isCodeLineAnchor(anchor: Anchor, el: Element | null): boolean {
  return (
    (anchor.kind === "element" && anchor.selector.includes("data-code-line")) ||
    Boolean(el?.matches("[data-code-line], .pk-code-line"))
  );
}

function isGutterClipped(rect: DOMRect): boolean {
  return rect.width < 24 || rect.height < 8;
}

export function computeCodeLineAnchor(
  rect: Pick<DOMRect, "left" | "right" | "width" | "height">,
  rawRect: Pick<DOMRect, "left">,
  viewWidth = typeof window === "undefined" ? 1280 : window.innerWidth,
): {
  x: number;
  yOffset: number;
} {
  const yOffset = Math.min(10, Math.max(8, Math.round(rect.height / 2)));
  if (viewWidth <= MOBILE_CODE_PIN_BREAKPOINT_PX) {
    const rightEdge = Math.min(rect.right, viewWidth) - 14;
    return { x: Math.max(14, rightEdge), yOffset };
  }
  const leftEdge = Math.max(rect.left, rawRect.left);
  const desired = leftEdge + 15;
  return {
    x: rect.width >= 28 ? Math.min(rect.right - 13, desired) : desired,
    yOffset,
  };
}

export interface PinBase {
  left: number;
  top: number;
  fixed: boolean;
}

function isHiddenBehindSticky(
  el: Element | null,
  rect: DOMRect,
  viewport: PinViewport,
): boolean {
  if (viewport.stickyBars.length === 0) return false;
  const stickyBottom = stickyBottomForElement(viewport.stickyBars, el);
  return stickyBottom > 0 && rect.top < stickyBottom;
}

function isHiddenBehindBottomBar(
  anchorViewportY: number,
  viewport: PinViewport,
): boolean {
  if (viewport.safeBottom <= 0) return false;
  return anchorViewportY > viewport.viewHeight - viewport.safeBottom;
}

function isHiddenBehindEdgeBar(
  target: { el: Element | null; rect: DOMRect; anchorViewportY: number },
  viewport: PinViewport,
): boolean {
  return (
    isHiddenBehindSticky(target.el, target.rect, viewport) ||
    isHiddenBehindBottomBar(target.anchorViewportY, viewport)
  );
}

function computePinBase(
  item: PinItem,
  isDragging: boolean,
  viewport: PinViewport,
): PinBase | null {
  const geom = resolveAnchorGeometry(item.anchor);
  if (!geom) return null;
  const { el, rect, rawRect } = geom;
  const isCodeLine = isCodeLineAnchor(item.anchor, el);
  if (isCodeLine && !isDragging && isGutterClipped(rect)) {
    return null;
  }
  const anchor = isCodeLine
    ? computeCodeLineAnchor(rect, rawRect, viewport.viewWidth)
    : { x: rect.left + rect.width - 8, yOffset: 8 };
  const anchorViewportY = rect.top + anchor.yOffset;
  const inSticky = findStickyOrFixedAncestor(el) !== null;
  if (
    !inSticky &&
    !isDragging &&
    isHiddenBehindEdgeBar({ el, rect, anchorViewportY }, viewport)
  ) {
    return null;
  }
  return inSticky
    ? { left: anchor.x, top: anchorViewportY, fixed: true }
    : {
        left: anchor.x + viewport.scrollX,
        top: anchorViewportY + viewport.scrollY,
        fixed: false,
      };
}

function clampPinCoords(
  base: PinBase,
  offset: PinOffset,
  viewport: PinViewport,
): PinBase {
  const limitW = base.fixed ? viewport.viewWidth : viewport.docWidth;
  const maxLeft = Math.max(14, limitW - 14);
  return {
    left: Math.min(maxLeft, Math.max(14, base.left + offset.dx)),
    top: Math.max(14, base.top + offset.dy),
    fixed: base.fixed,
  };
}

function clampPinOffset(
  item: PinItem,
  offset: PinOffset,
  viewport: PinViewport,
): PinOffset {
  const base = computePinBase(item, true, viewport);
  if (!base) return offset;
  const clamped = clampPinCoords(base, offset, viewport);
  return { dx: clamped.left - base.left, dy: clamped.top - base.top };
}

function computePinCoords(
  item: PinItem,
  dragging: { id: string; dx: number; dy: number } | null,
  viewport: PinViewport,
): PinBase | null {
  const isDragging = dragging?.id === item.id;
  const base = computePinBase(item, isDragging, viewport);
  if (!base) return null;
  const offset = isDragging ? dragging : pinOffsetOf(item);
  return clampPinCoords(base, offset, viewport);
}

function ActiveTargetBoxes(props: {
  target: ActiveTarget | null;
  scrollX: number;
  scrollY: number;
}): ReactElement | null {
  const elAnchor =
    props.target && props.target.anchor.kind === "element"
      ? props.target.anchor
      : null;
  const elMode = props.target?.mode ?? null;
  useEffect(
    () => syncActiveElementTarget(elAnchor, elMode),
    [elAnchor, elMode],
  );
  if (!props.target || props.target.anchor.kind === "element") return null;
  const lineRects = resolveAnchorLineRects(props.target.anchor);
  if (lineRects.length === 0) return null;
  const anchorKind = props.target.anchor.kind;
  const outset = 0;
  return (
    <>
      {lineRects.map((rect) => (
        <div
          key={`${props.target?.id}:${Math.round(rect.left)}:${Math.round(rect.top)}:${Math.round(rect.width)}:${Math.round(rect.height)}`}
          className="target-box"
          data-kind={anchorKind}
          data-mode={props.target?.mode}
          style={{
            left: `${rect.left + props.scrollX - outset}px`,
            top: `${rect.top + props.scrollY - outset}px`,
            width: `${rect.width + outset * 2}px`,
            height: `${rect.height + outset * 2}px`,
          }}
        />
      ))}
    </>
  );
}

interface PositionedPin {
  item: PinItem;
  pos: PinBase;
}

function PinButtonList(props: {
  entries: readonly PositionedPin[];
  activeId: string | null;
  draggingId: string | null;
  keyForId?: (id: string) => string;
  onPointerDown: (e: PointerEvent<HTMLButtonElement>, item: PinItem) => void;
}): ReactElement {
  return (
    <>
      {props.entries.map(({ item, pos }) => {
        const cls = [
          "pin",
          item.variant === "note" ? "" : item.variant,
          props.activeId === item.id ? "active" : "",
          props.draggingId === item.id ? "dragging" : "",
        ]
          .filter(Boolean)
          .join(" ");
        return (
          <button
            key={props.keyForId ? props.keyForId(item.id) : item.id}
            type="button"
            className={cls}
            aria-label={`Pin ${item.number}`}
            style={{
              left: `${pos.left}px`,
              top: `${pos.top}px`,
              pointerEvents: "auto",
            }}
            onPointerDown={(e) => props.onPointerDown(e, item)}
          >
            {item.number}
          </button>
        );
      })}
    </>
  );
}

function hasPinCollision(
  candidate: { left: number; top: number },
  placed: readonly { left: number; top: number }[],
): boolean {
  return placed.some(
    (other) =>
      Math.hypot(other.left - candidate.left, other.top - candidate.top) <
      PIN_COLLISION_THRESHOLD_PX,
  );
}

export function resolveNonOverlappingPinPosition(
  pos: PinBase,
  placed: readonly { left: number; top: number }[],
  viewport: Pick<PinViewport, "viewWidth" | "docWidth">,
): PinBase {
  if (!hasPinCollision(pos, placed)) return pos;
  const limitW = pos.fixed ? viewport.viewWidth : viewport.docWidth;
  const maxLeft = Math.max(14, limitW - 14);
  let left = pos.left;
  let top = pos.top;
  for (let attempt = 0; attempt < 24; attempt += 1) {
    if (left - PIN_COLLISION_STEP_PX >= 14) {
      left -= PIN_COLLISION_STEP_PX;
    } else {
      left = Math.min(maxLeft, Math.max(14, pos.left));
      top += PIN_COLLISION_STEP_PX;
    }
    if (!hasPinCollision({ left, top }, placed)) {
      return { left, top, fixed: pos.fixed };
    }
  }
  return { left, top, fixed: pos.fixed };
}

function partitionPositionedPins(
  items: readonly PinItem[],
  dragging: { id: string; dx: number; dy: number } | null,
  viewport: PinViewport,
): { docPins: PositionedPin[]; fixedPins: PositionedPin[] } {
  const docPins: PositionedPin[] = [];
  const fixedPins: PositionedPin[] = [];
  const placedDoc: Array<{ left: number; top: number }> = [];
  const placedFixed: Array<{ left: number; top: number }> = [];
  for (const item of items) {
    const rawPos = computePinCoords(item, dragging, viewport);
    if (!rawPos) continue;
    const isDragging = dragging?.id === item.id;
    const placed = rawPos.fixed ? placedFixed : placedDoc;
    const pos = isDragging
      ? rawPos
      : resolveNonOverlappingPinPosition(rawPos, placed, viewport);
    placed.push({ left: pos.left, top: pos.top });
    if (pos.fixed) fixedPins.push({ item, pos });
    else docPins.push({ item, pos });
  }
  return { docPins, fixedPins };
}

export function PinsLayer(props: PinsLayerProps): ReactElement | null {
  const items = collectPinItems(props.notes, props.threads, {
    currentRoute: props.currentRoute,
    artifactId: props.artifactId,
  });
  const activeTarget = findActiveTarget(props.notes, props.threads, {
    activeId: props.activeId,
    currentRoute: props.currentRoute,
    artifactId: props.artifactId,
  });
  useViewportTick(
    !props.hidden && (items.length > 0 || activeTarget !== null),
    {
      trackPageScroll: false,
    },
  );
  useStickyPinSync({
    enabled: !props.hidden && items.length > 0,
    notes: props.notes,
    threads: props.threads,
    safeBottom: props.safeBottom,
  });
  const [dragging, setDragging] = useState<{
    id: string;
    dx: number;
    dy: number;
  } | null>(null);
  const dragRef = useRef<{
    item: PinItem;
    pointerId: number;
    startPageX: number;
    startPageY: number;
    orig: PinOffset;
    lastDx: number;
    lastDy: number;
    moved: boolean;
  } | null>(null);

  if (props.hidden || (items.length === 0 && !activeTarget)) return null;

  const onPointerDown = (
    event: PointerEvent<HTMLButtonElement>,
    item: PinItem,
  ): void => {
    if (event.button !== 0) return;
    event.stopPropagation();
    const orig = pinOffsetOf(item);
    const drag = {
      item,
      pointerId: event.pointerId,
      startPageX: event.pageX,
      startPageY: event.pageY,
      orig,
      lastDx: orig.dx,
      lastDy: orig.dy,
      moved: false,
    };
    dragRef.current = drag;

    const cleanup = (): void => {
      window.removeEventListener("pointermove", handleMove, true);
      window.removeEventListener("pointerup", handleUp, true);
      window.removeEventListener("pointercancel", handleCancel, true);
    };
    const handleMove = (ev: globalThis.PointerEvent): void => {
      if (dragRef.current !== drag || ev.pointerId !== drag.pointerId) return;
      const dx = ev.pageX - drag.startPageX;
      const dy = ev.pageY - drag.startPageY;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      const clamped = clampPinOffset(
        drag.item,
        { dx: drag.orig.dx + dx, dy: drag.orig.dy + dy },
        readPinViewport(false),
      );
      drag.lastDx = clamped.dx;
      drag.lastDy = clamped.dy;
      setDragging({ id: drag.item.id, dx: drag.lastDx, dy: drag.lastDy });
    };
    const handleUp = (ev: globalThis.PointerEvent): void => {
      if (dragRef.current !== drag || ev.pointerId !== drag.pointerId) return;
      dragRef.current = null;
      cleanup();
      ev.stopPropagation();
      setDragging(null);
      if (drag.moved) {
        props.onMovePin(drag.item.itemType, drag.item.id, {
          dx: drag.lastDx,
          dy: drag.lastDy,
        });
      } else {
        props.onSelect(drag.item.itemType, drag.item.id);
      }
    };
    const handleCancel = (): void => {
      if (dragRef.current !== drag) return;
      dragRef.current = null;
      cleanup();
      setDragging(null);
    };
    window.addEventListener("pointermove", handleMove, true);
    window.addEventListener("pointerup", handleUp, true);
    window.addEventListener("pointercancel", handleCancel, true);
  };

  const viewport = readPinViewport(true, props.safeBottom);
  const { docPins, fixedPins } = partitionPositionedPins(
    items,
    dragging,
    viewport,
  );
  const draggingId = dragging?.id ?? null;

  return (
    <>
      <div className="pins-layer">
        <ActiveTargetBoxes
          target={activeTarget}
          scrollX={viewport.scrollX}
          scrollY={viewport.scrollY}
        />
        <PinButtonList
          entries={docPins}
          activeId={props.activeId}
          draggingId={draggingId}
          keyForId={props.keyForId}
          onPointerDown={onPointerDown}
        />
      </div>
      {fixedPins.length > 0 && (
        <div className="pins-fixed-layer">
          <PinButtonList
            entries={fixedPins}
            activeId={props.activeId}
            draggingId={draggingId}
            keyForId={props.keyForId}
            onPointerDown={onPointerDown}
          />
        </div>
      )}
    </>
  );
}
