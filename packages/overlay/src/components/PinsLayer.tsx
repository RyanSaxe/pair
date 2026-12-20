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

const TOP_RIGHT_CONTROL_SELECTOR = [
  "button",
  "a[href]",
  '[role="button"]',
  ".pk-code-meta",
  ".pk-code-actions",
  ".pk-code-bar",
].join(", ");

const CODE_CARD_SELECTOR = ".pk-code, [data-code-file], pre";

function rectOverlapsZone(
  r: DOMRect,
  zone: { left: number; right: number; top: number; bottom: number },
): boolean {
  return (
    r.width > 0 &&
    r.height > 0 &&
    r.right >= zone.left &&
    r.left <= zone.right &&
    r.bottom >= zone.top &&
    r.top <= zone.bottom
  );
}

function collectTopRightControlRects(el: Element, rect: DOMRect): DOMRect[] {
  const isCodeCard = el.matches(CODE_CARD_SELECTOR);
  const scope = el.closest(".pk-code, [data-code-file]") ?? el;
  const zone = {
    left: isCodeCard ? rect.left + rect.width * 0.35 : rect.right - 44,
    right: rect.right + 16,
    top: rect.top - 12,
    bottom: rect.top + (isCodeCard ? 48 : 36),
  };
  const rects: DOMRect[] = [];
  for (const ctrl of Array.from(
    scope.querySelectorAll(TOP_RIGHT_CONTROL_SELECTOR),
  )) {
    const cr = ctrl.getBoundingClientRect();
    if (rectOverlapsZone(cr, zone)) rects.push(cr);
  }
  return rects;
}

function resolveLeftHeaderEdge(el: Element): number | null {
  const scope = el.closest(".pk-code, [data-code-file]") ?? el;
  const fileEl = scope.querySelector(".pk-code-file");
  if (!fileEl) return null;
  const r = fileEl.getBoundingClientRect();
  return r.width > 0 ? r.right : null;
}

export function computeClearPinAnchor(
  el: Element | null,
  rect: DOMRect,
): { x: number; yOffset: number } {
  const fallback = { x: rect.left + rect.width - 8, yOffset: 8 };
  if (!el) return fallback;
  const controls = collectTopRightControlRects(el, rect);
  if (controls.length === 0) {
    if (el.matches(".pk-code, [data-code-file]")) {
      return { x: rect.left + 14, yOffset: 8 };
    }
    return fallback;
  }
  const minLeft = Math.min(...controls.map((r) => r.left));
  const maxBottom = Math.max(...controls.map((r) => r.bottom));
  const candidateX = minLeft - 16;
  const fileRight = resolveLeftHeaderEdge(el);
  const clearOfLeft =
    candidateX >= rect.left + 16 &&
    (fileRight === null || candidateX >= fileRight + 14);
  if (clearOfLeft) {
    const midY = Math.round((maxBottom - rect.top) / 2);
    return { x: candidateX, yOffset: Math.min(20, Math.max(8, midY)) };
  }
  const belowHeaderY = Math.round(maxBottom - rect.top + 12);
  if (belowHeaderY <= rect.height - 10) {
    return { x: rect.left + 14, yOffset: belowHeaderY };
  }
  return { x: rect.left + 14, yOffset: 8 };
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
    : computeClearPinAnchor(el, rect);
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

function readHostDrawerOpenFromDom(): boolean {
  return (
    typeof document !== "undefined" &&
    document.documentElement.dataset.pairHostDrawerOpen === "true"
  );
}

export function useHostDrawerOpen(): boolean {
  const [open, setOpen] = useState(readHostDrawerOpenFromDom);
  useEffect(() => {
    const onDrawer = (event: Event): void => {
      const detail: unknown =
        event instanceof CustomEvent ? event.detail : null;
      const next: unknown =
        typeof detail === "object" && detail !== null
          ? Reflect.get(detail, "open")
          : undefined;
      setOpen(typeof next === "boolean" ? next : readHostDrawerOpenFromDom());
    };
    window.addEventListener("pair:host-drawer", onDrawer);
    const observer =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(() => setOpen(readHostDrawerOpenFromDom()));
    observer?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-pair-host-drawer-open"],
    });
    return (): void => {
      window.removeEventListener("pair:host-drawer", onDrawer);
      observer?.disconnect();
    };
  }, []);
  return open;
}

function swallowTrailingPinClick(): void {
  const clear = (): void => {
    window.clearTimeout(timerId);
    window.removeEventListener("click", onClick, true);
    window.removeEventListener("pointerdown", onNextPointerDown, true);
  };
  const onClick = (ev: MouseEvent): void => {
    clear();
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation();
  };
  const onNextPointerDown = (): void => {
    clear();
  };
  const timerId = window.setTimeout(clear, 400);
  window.addEventListener("click", onClick, true);
  window.addEventListener("pointerdown", onNextPointerDown, true);
}

export function PinsLayer(props: PinsLayerProps): ReactElement | null {
  const hostDrawerOpen = useHostDrawerOpen();
  const items = collectPinItems(props.notes, props.threads, {
    currentRoute: props.currentRoute,
    artifactId: props.artifactId,
  });
  const activeTarget = findActiveTarget(props.notes, props.threads, {
    activeId: props.activeId,
    currentRoute: props.currentRoute,
    artifactId: props.artifactId,
  });
  const visible = !props.hidden && !hostDrawerOpen;
  const hasContent = items.length > 0 || activeTarget !== null;
  useViewportTick(visible && hasContent, { trackPageScroll: false });
  useStickyPinSync({
    enabled: visible && items.length > 0,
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

  if (!visible || !hasContent) return null;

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
        swallowTrailingPinClick();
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
