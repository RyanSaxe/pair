/**
 * Measures one mark: its anchor's visible box, its corner trigger, and the
 * scroller or sticky chrome that clips it.
 */
import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import {
  resolveAnchorGeometry,
  resolveUnclippedAnchorGeometry,
} from "../anchors.ts";
import {
  collectTopStickyBars,
  findScrollContainer,
  findStickyOrFixedAncestor,
  hasVisibleBoxChrome,
  OVERLAY_HOST_ID,
  pageAncestors,
  stickyBottomForElement,
  type StickyBar,
} from "../lib/dom.ts";
import { readLayoutViewportSize } from "../viewport.ts";

export interface MarkItem {
  readonly itemType: "note" | "thread";
  readonly id: string;
  readonly anchor: Exclude<Anchor, { kind: "page" }>;
  readonly variant: "note" | "ask" | "done" | "draft";
  readonly isUnread: boolean;
  readonly label: string;
}

export interface MarkViewport {
  readonly scrollX: number;
  readonly scrollY: number;
  readonly viewWidth: number;
  readonly viewHeight: number;
  readonly safeBottom: number;
  readonly stickyBars: StickyBar[];
}

interface PositionedCorner {
  readonly left: number;
  readonly top: number;
}

/** Fields a mark hands on to the cluster it leads. */
export interface MarkPosition {
  readonly box: ClipRect & { readonly fixed: boolean };
  readonly corner: PositionedCorner;
  readonly compact: boolean;
  readonly scrollContainer: Element | null;
}

export interface PositionedMark extends MarkPosition {
  readonly item: MarkItem;
  readonly targetEl: Element | null;
}

interface ClipRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export const CORNER_TRIGGER_SIZE_PX = 24;
const CORNER_OFFSET_RIGHT_PX = 26;
const CORNER_OFFSET_TOP_PX = 12;
export const CORNER_VIEWPORT_PAD_PX = 6;
const CLIPPING_VALUES = new Set([
  "hidden",
  "clip",
  "auto",
  "scroll",
  "overlay",
]);
const FLUSH_ELEMENT_TAGS = new Set([
  "BODY",
  "BUTTON",
  "CANVAS",
  "HR",
  "HTML",
  "IFRAME",
  "IMG",
  "INPUT",
  "MAIN",
  "SELECT",
  "SVG",
  "TEXTAREA",
  "VIDEO",
]);

export function computeScrollClipRect(
  container: Element,
  stickyBars: readonly StickyBar[],
): ClipRect {
  const cr = container.getBoundingClientRect();
  let left = cr.left + container.clientLeft;
  let top = cr.top + container.clientTop;
  let right = left + container.clientWidth;
  let bottom = top + container.clientHeight;
  for (const anc of pageAncestors(container.parentElement)) {
    const cs = window.getComputedStyle(anc);
    const clipsX = CLIPPING_VALUES.has(cs.overflowX);
    const clipsY = CLIPPING_VALUES.has(cs.overflowY);
    if (!clipsX && !clipsY) continue;
    const ar = anc.getBoundingClientRect();
    if (clipsX) {
      left = Math.max(left, ar.left + anc.clientLeft);
      right = Math.min(right, ar.left + anc.clientLeft + anc.clientWidth);
    }
    if (clipsY) {
      top = Math.max(top, ar.top + anc.clientTop);
      bottom = Math.min(bottom, ar.top + anc.clientTop + anc.clientHeight);
    }
  }
  top = Math.max(top, stickyBottomForElement(stickyBars, container));
  return {
    left,
    top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

const sideOutset = (raw: string, threshold: number, target: number): number => {
  const pad = Number.parseFloat(raw) || 0;
  return pad < threshold ? Math.max(0, target - pad) : 0;
};

function expandTightElementRect(
  el: Element | null,
  rect: DOMRect,
  viewWidth: number,
): DOMRect {
  if (!el || FLUSH_ELEMENT_TAGS.has(el.tagName)) return rect;
  const cs = window.getComputedStyle(el);
  if (hasVisibleBoxChrome(cs)) return rect;
  const addL = sideOutset(cs.paddingLeft, 6, 7);
  const addR = sideOutset(cs.paddingRight, 6, 7);
  const addT = sideOutset(cs.paddingTop, 4, 5);
  const addB = sideOutset(cs.paddingBottom, 4, 5);
  if (addL + addR + addT + addB === 0) return rect;
  const maxRight = Math.max(2, viewWidth - 2);
  const left = Math.max(2, rect.left - addL);
  const right = Math.min(maxRight, rect.right + addR);
  return new DOMRect(
    left,
    rect.top - addT,
    Math.max(0, right - left),
    Math.max(0, rect.bottom + addB - (rect.top - addT)),
  );
}

export function readMarkViewport(safeBottom?: number): MarkViewport {
  const vp = readLayoutViewportSize();
  const host = document.getElementById(OVERLAY_HOST_ID);
  const barBottom = host
    ? Number.parseFloat(
        window.getComputedStyle(host).getPropertyValue("--pair-bar-b"),
      )
    : 0;
  return {
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    viewWidth: vp.width,
    viewHeight: vp.height,
    safeBottom: Math.max(safeBottom ?? 0, barBottom || 0),
    stickyBars: collectTopStickyBars(),
  };
}

function isVisibleAriaModal(el: Element, host: Element | null): boolean {
  if (
    host?.contains(el) ||
    !(el instanceof HTMLElement) ||
    el.hidden ||
    el.getAttribute("aria-hidden") === "true"
  ) {
    return false;
  }
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

export function findActiveHostModal(): Element | null {
  const host = document.getElementById(OVERLAY_HOST_ID);
  let topmost: Element | null = null;
  for (const dlg of document.querySelectorAll("dialog[open]")) {
    if (host?.contains(dlg)) continue;
    try {
      if (dlg.matches(":modal")) topmost = dlg;
    } catch {
      topmost = dlg;
    }
  }
  if (topmost) return topmost;
  for (const el of document.querySelectorAll('[aria-modal="true"]')) {
    if (isVisibleAriaModal(el, host)) topmost = el;
  }
  return topmost;
}

function computeCornerPosition(
  rect: DOMRect,
  ctx: {
    readonly fixed: boolean;
    readonly scrollContainer: Element | null;
    readonly viewport: MarkViewport;
  },
): PositionedCorner {
  const { fixed, scrollContainer, viewport } = ctx;
  const maxViewX = Math.max(
    10,
    viewport.viewWidth - CORNER_TRIGGER_SIZE_PX - 10,
  );
  const clampedViewX = Math.round(
    Math.max(10, Math.min(maxViewX, rect.right - CORNER_OFFSET_RIGHT_PX)),
  );
  if (fixed) {
    const maxViewY = Math.max(
      CORNER_VIEWPORT_PAD_PX,
      viewport.viewHeight -
        viewport.safeBottom -
        CORNER_TRIGGER_SIZE_PX -
        CORNER_VIEWPORT_PAD_PX,
    );
    return {
      left: clampedViewX,
      top: Math.round(
        Math.max(
          CORNER_VIEWPORT_PAD_PX,
          Math.min(maxViewY, rect.top - CORNER_OFFSET_TOP_PX),
        ),
      ),
    };
  }
  const contentTop = scrollContainer
    ? rect.top -
      scrollContainer.getBoundingClientRect().top +
      scrollContainer.scrollTop
    : rect.top + viewport.scrollY;
  const topOffset =
    contentTop < CORNER_OFFSET_TOP_PX + CORNER_VIEWPORT_PAD_PX
      ? CORNER_VIEWPORT_PAD_PX
      : -CORNER_OFFSET_TOP_PX;
  return {
    left: clampedViewX + viewport.scrollX,
    top: Math.round(rect.top + viewport.scrollY + topOffset),
  };
}

function clampDocBox(raw: ClipRect, viewport: MarkViewport): ClipRect {
  const maxDocX = Math.max(
    0,
    Math.max(viewport.viewWidth, document.documentElement?.clientWidth ?? 0) -
      2,
  );
  const maxDocY = Math.max(
    viewport.viewHeight,
    document.body?.scrollHeight ?? 0,
    document.documentElement?.scrollHeight ?? 0,
  );
  const left = Math.max(0, Math.min(raw.left, maxDocX));
  const top = Math.max(0, Math.min(raw.top, maxDocY));
  return {
    left,
    top,
    width: Math.max(0, Math.min(raw.left + raw.width, maxDocX) - left),
    height: Math.max(0, Math.min(raw.top + raw.height, maxDocY) - top),
  };
}

interface MarkGeometry {
  readonly el: Element | null;
  readonly rect: DOMRect;
  readonly fixed: boolean;
  readonly scrollContainer: Element | null;
}

function isHiddenMark(
  geom: MarkGeometry,
  activeModal: Element | null,
  viewport: MarkViewport,
): boolean {
  if (activeModal && (!geom.el || !activeModal.contains(geom.el))) return true;
  if (geom.fixed || geom.scrollContainer || viewport.stickyBars.length === 0) {
    return false;
  }
  const stickyBottom = stickyBottomForElement(viewport.stickyBars, geom.el);
  return stickyBottom > 0 && geom.rect.bottom <= stickyBottom + 4;
}

function resolveVisibleMarkGeom(
  item: MarkItem,
  activeModal: Element | null,
  viewport: MarkViewport,
): MarkGeometry | null {
  if (item.anchor.kind === "text") return null;
  const rawGeom = resolveUnclippedAnchorGeometry(item.anchor);
  if (!rawGeom) return null;
  const fixed = findStickyOrFixedAncestor(rawGeom.el) !== null;
  const scrollContainer = fixed
    ? null
    : findScrollContainer(
        item.anchor.kind === "region"
          ? rawGeom.el
          : (rawGeom.el?.parentElement ?? null),
      );
  const geom = scrollContainer ? rawGeom : resolveAnchorGeometry(item.anchor);
  if (!geom) return null;
  const resolved = { el: geom.el, rect: geom.rect, fixed, scrollContainer };
  return isHiddenMark(resolved, activeModal, viewport) ? null : resolved;
}

export function buildMarkForItem(
  item: MarkItem,
  activeModal: Element | null,
  viewport: MarkViewport,
): PositionedMark | null {
  const geom = resolveVisibleMarkGeom(item, activeModal, viewport);
  if (!geom) return null;
  const { fixed, scrollContainer } = geom;
  const rect =
    item.anchor.kind === "element"
      ? expandTightElementRect(geom.el, geom.rect, viewport.viewWidth)
      : geom.rect;
  const raw: ClipRect = {
    left: fixed ? rect.left : rect.left + viewport.scrollX,
    top: fixed ? rect.top : rect.top + viewport.scrollY,
    width: rect.width,
    height: rect.height,
  };
  const clamped =
    fixed || scrollContainer !== null ? raw : clampDocBox(raw, viewport);
  return {
    item,
    box: { ...clamped, fixed },
    corner: computeCornerPosition(rect, { fixed, scrollContainer, viewport }),
    compact: rect.height < 44 || rect.width < 120,
    scrollContainer,
    targetEl: geom.el,
  };
}
