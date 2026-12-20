/**
 * Pure geometry and layout helpers for direct in-place comment marks:
 * element/region frames with uniform top-right corner speech-bubble triggers
 * (clamped inside the viewport with local de-overlap) and focus pulse boxes.
 */
import type {
  Anchor,
  Note,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { resolveAnchorGeometry } from "../anchors.ts";
import { OVERLAY_HOST_ID } from "../chromeIgnore.ts";
import { resolveAnchorLineRects } from "../popoverLayout.ts";
import { anchorMatchesRoute } from "../route.ts";
import {
  collectTopStickyBars,
  findStickyOrFixedAncestor,
  stickyBottomForElement,
  type StickyBar,
} from "../sticky.ts";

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

export interface PositionedBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly fixed: boolean;
  readonly scrollContainer?: Element | null;
}

export interface PositionedCorner {
  readonly left: number;
  readonly top: number;
}

export interface PositionedMark {
  readonly item: MarkItem;
  readonly box: PositionedBox;
  readonly corner: PositionedCorner;
  readonly compact: boolean;
  readonly scrollContainer: Element | null;
}

function isScrollableOverflow(value: string): boolean {
  return value === "auto" || value === "scroll" || value === "overlay";
}

export function findScrollContainer(el: Element | null): Element | null {
  let cur = el?.parentElement ?? null;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const cs = window.getComputedStyle(cur);
    if (
      isScrollableOverflow(cs.overflowY) ||
      isScrollableOverflow(cs.overflowX)
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

export const CORNER_TRIGGER_SIZE_PX = 20;
const CORNER_OFFSET_RIGHT_PX = 24;
const CORNER_OFFSET_TOP_PX = 12;
const CORNER_VIEWPORT_PAD_PX = 6;
const CORNER_DEOVERLAP_STEP_PX = 24;
const ELEMENT_OUTSET_X_PX = 7;
const ELEMENT_OUTSET_Y_PX = 5;
const ELEMENT_OUTSET_VIEWPORT_PAD_PX = 2;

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

function hasVisibleBoxChrome(cs: CSSStyleDeclaration): boolean {
  const bg = cs.backgroundColor;
  const hasBg =
    Boolean(bg) &&
    bg !== "transparent" &&
    bg !== "rgba(0, 0, 0, 0)" &&
    !/^rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(bg);
  if (hasBg) return true;
  return (
    Number.parseFloat(cs.borderTopWidth) >= 1 ||
    Number.parseFloat(cs.borderRightWidth) >= 1 ||
    Number.parseFloat(cs.borderBottomWidth) >= 1 ||
    Number.parseFloat(cs.borderLeftWidth) >= 1
  );
}

function sideOutset(rawPad: string, threshold: number, target: number): number {
  const pad = Number.parseFloat(rawPad) || 0;
  return pad < threshold ? Math.max(0, target - pad) : 0;
}

function expandTightElementRect(
  el: Element | null,
  rect: DOMRect,
  viewWidth?: number,
): DOMRect {
  if (
    !el ||
    typeof window === "undefined" ||
    FLUSH_ELEMENT_TAGS.has(el.tagName)
  ) {
    return rect;
  }
  const cs = window.getComputedStyle(el);
  if (hasVisibleBoxChrome(cs)) return rect;
  const addL = sideOutset(cs.paddingLeft, 6, ELEMENT_OUTSET_X_PX);
  const addR = sideOutset(cs.paddingRight, 6, ELEMENT_OUTSET_X_PX);
  const addT = sideOutset(cs.paddingTop, 4, ELEMENT_OUTSET_Y_PX);
  const addB = sideOutset(cs.paddingBottom, 4, ELEMENT_OUTSET_Y_PX);
  if (addL + addR + addT + addB === 0) return rect;
  const minLeft = ELEMENT_OUTSET_VIEWPORT_PAD_PX;
  const maxRight =
    typeof viewWidth === "number" && viewWidth > 0
      ? Math.max(minLeft, viewWidth - ELEMENT_OUTSET_VIEWPORT_PAD_PX)
      : rect.right + addR;
  const left = Math.max(minLeft, rect.left - addL);
  const right = Math.min(maxRight, rect.right + addR);
  return new DOMRect(
    left,
    rect.top - addT,
    Math.max(0, right - left),
    Math.max(0, rect.bottom + addB - (rect.top - addT)),
  );
}

function resolveMarkRect(
  item: MarkItem,
  geom: { readonly el: Element | null; readonly rect: DOMRect },
  viewWidth?: number,
): DOMRect {
  if (item.anchor.kind !== "element") return geom.rect;
  return expandTightElementRect(geom.el, geom.rect, viewWidth);
}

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

export function readMarkViewport(safeBottom?: number): MarkViewport {
  return {
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    viewWidth: window.innerWidth,
    viewHeight: window.innerHeight,
    safeBottom: readSafeBottomInset(safeBottom),
    stickyBars: collectTopStickyBars(),
  };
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

function resolveNoteVariant(note: Note): MarkItem["variant"] {
  if (note.draft) return "draft";
  return note.submittedIn ? "done" : "note";
}

function describeAnchor(anchor: Exclude<Anchor, { kind: "page" }>): string {
  if (anchor.kind === "text") return `Comment on “${anchor.quote.trim()}”`;
  if (anchor.kind === "element") {
    return `Comment on ${anchor.label || "element"}`;
  }
  return `Comment on ${anchor.label || "region"}`;
}

export function collectMarkItems(opts: {
  readonly notes: readonly Note[];
  readonly threads: readonly Thread[];
  readonly unreadThreadIds?: ReadonlySet<string>;
  readonly currentRoute?: string;
  readonly artifactId?: string;
}): MarkItem[] {
  const items: MarkItem[] = [];
  for (const note of opts.notes) {
    if (
      note.anchor.kind === "page" ||
      !matchesRoute(note.anchor, opts.currentRoute, opts.artifactId)
    ) {
      continue;
    }
    items.push({
      itemType: "note",
      id: note.id,
      anchor: note.anchor,
      variant: resolveNoteVariant(note),
      isUnread: false,
      label: describeAnchor(note.anchor),
    });
  }
  for (const thread of opts.threads) {
    if (
      thread.resolved ||
      thread.anchor.kind === "page" ||
      !matchesRoute(thread.anchor, opts.currentRoute, opts.artifactId)
    ) {
      continue;
    }
    const isUnread =
      Boolean(opts.unreadThreadIds?.has(thread.id)) || thread.unread;
    items.push({
      itemType: "thread",
      id: thread.id,
      anchor: thread.anchor,
      variant: "ask",
      isUnread,
      label: describeAnchor(thread.anchor),
    });
  }
  return items;
}

function isHiddenBehindEdgeBar(
  el: Element | null,
  rect: DOMRect,
  viewport: MarkViewport,
): boolean {
  const stickyBottom =
    viewport.stickyBars.length > 0
      ? stickyBottomForElement(viewport.stickyBars, el)
      : 0;
  if (stickyBottom > 0 && rect.bottom <= stickyBottom + 4) return true;
  if (
    viewport.safeBottom > 0 &&
    rect.top >= viewport.viewHeight - viewport.safeBottom
  ) {
    return true;
  }
  return false;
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
  const minViewX = CORNER_VIEWPORT_PAD_PX;
  const maxViewX = Math.max(
    minViewX,
    viewport.viewWidth - CORNER_TRIGGER_SIZE_PX - CORNER_VIEWPORT_PAD_PX,
  );
  const clampedViewX = Math.round(
    Math.max(minViewX, Math.min(maxViewX, rect.right - CORNER_OFFSET_RIGHT_PX)),
  );
  if (fixed) {
    const minViewY = CORNER_VIEWPORT_PAD_PX;
    const maxViewY = Math.max(
      minViewY,
      viewport.viewHeight -
        viewport.safeBottom -
        CORNER_TRIGGER_SIZE_PX -
        CORNER_VIEWPORT_PAD_PX,
    );
    const clampedViewY = Math.round(
      Math.max(minViewY, Math.min(maxViewY, rect.top - CORNER_OFFSET_TOP_PX)),
    );
    return { left: clampedViewX, top: clampedViewY };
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

function deoverlapMarkCorners(
  marks: PositionedMark[],
  viewport: MarkViewport,
): PositionedMark[] {
  if (marks.length <= 1) return marks;
  const placed: PositionedMark[] = [];
  for (const mark of marks) {
    let left = mark.corner.left;
    const top = mark.corner.top;
    const minLeft = mark.box.fixed
      ? CORNER_VIEWPORT_PAD_PX
      : viewport.scrollX + CORNER_VIEWPORT_PAD_PX;
    for (let guard = 0; guard < 8; guard += 1) {
      const collides = placed.some(
        (other) =>
          Math.abs(other.corner.left - left) < CORNER_TRIGGER_SIZE_PX &&
          Math.abs(other.corner.top - top) < CORNER_TRIGGER_SIZE_PX,
      );
      if (!collides) break;
      const nextLeft = Math.max(minLeft, left - CORNER_DEOVERLAP_STEP_PX);
      if (nextLeft === left) break;
      left = nextLeft;
    }
    placed.push(
      left === mark.corner.left ? mark : { ...mark, corner: { left, top } },
    );
  }
  return placed;
}

function buildPositionedMark(
  item: MarkItem,
  geom: { readonly el: Element | null; readonly rect: DOMRect },
  ctx: {
    readonly fixed: boolean;
    readonly scrollContainer: Element | null;
    readonly viewport: MarkViewport;
  },
): PositionedMark | null {
  if (item.anchor.kind === "text") return null;
  const rect = resolveMarkRect(item, geom, ctx.viewport.viewWidth);
  const box: PositionedBox = {
    left: ctx.fixed ? rect.left : rect.left + ctx.viewport.scrollX,
    top: ctx.fixed ? rect.top : rect.top + ctx.viewport.scrollY,
    width: rect.width,
    height: rect.height,
    fixed: ctx.fixed,
    scrollContainer: ctx.scrollContainer,
  };
  return {
    item,
    box,
    corner: computeCornerPosition(rect, ctx),
    compact: rect.height < 44 || rect.width < 120,
    scrollContainer: ctx.scrollContainer,
  };
}

export interface ComputedMarksLayout {
  readonly docMarks: PositionedMark[];
  readonly fixedMarks: PositionedMark[];
}

export function computeMarksLayout(
  items: readonly MarkItem[],
  viewport: MarkViewport,
): ComputedMarksLayout {
  const docMarks: PositionedMark[] = [];
  const fixedMarks: PositionedMark[] = [];

  for (const item of items) {
    if (item.anchor.kind === "text") continue;
    const geom = resolveAnchorGeometry(item.anchor);
    if (!geom) continue;
    const { el, rect } = geom;
    const fixed = findStickyOrFixedAncestor(el) !== null;
    if (!fixed && isHiddenBehindEdgeBar(el, rect, viewport)) continue;
    const scrollContainer = fixed ? null : findScrollContainer(el);

    const mark = buildPositionedMark(item, geom, {
      fixed,
      scrollContainer,
      viewport,
    });
    if (mark) (fixed ? fixedMarks : docMarks).push(mark);
  }

  return {
    docMarks: deoverlapMarkCorners(docMarks, viewport),
    fixedMarks: deoverlapMarkCorners(fixedMarks, viewport),
  };
}

export function resolvePulseBoxes(
  item: MarkItem | undefined,
  viewport: Pick<MarkViewport, "scrollX" | "scrollY">,
): PositionedBox[] {
  if (!item) return [];
  if (item.anchor.kind === "text") {
    const geom = resolveAnchorGeometry(item.anchor);
    const scrollContainer = findScrollContainer(geom?.el ?? null);
    const lines = resolveAnchorLineRects(item.anchor);
    return lines.map((r) => ({
      left: r.left + viewport.scrollX,
      top: r.top + viewport.scrollY,
      width: r.width,
      height: r.height,
      fixed: false,
      scrollContainer,
    }));
  }
  const geom = resolveAnchorGeometry(item.anchor);
  if (!geom) return [];
  const fixed = findStickyOrFixedAncestor(geom.el) !== null;
  const scrollContainer = fixed ? null : findScrollContainer(geom.el);
  const viewWidth =
    typeof window === "undefined" ? undefined : window.innerWidth;
  const rect = resolveMarkRect(item, geom, viewWidth);
  return [
    {
      left: fixed ? rect.left : rect.left + viewport.scrollX,
      top: fixed ? rect.top : rect.top + viewport.scrollY,
      width: rect.width,
      height: rect.height,
      fixed,
      scrollContainer,
    },
  ];
}
