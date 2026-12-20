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
import {
  resolveAnchorGeometry,
  resolveUnclippedAnchorGeometry,
} from "../anchors.ts";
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
  readonly targetEl: Element | null;
}

export interface MarkCluster {
  readonly key: string;
  readonly primary: PositionedMark;
  readonly items: readonly MarkItem[];
  readonly variant: MarkItem["variant"];
  readonly isUnread: boolean;
  readonly box: PositionedBox;
  readonly corner: PositionedCorner;
  readonly compact: boolean;
  readonly scrollContainer: Element | null;
}

export interface ClipRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

function isScrollableOverflow(value: string): boolean {
  return value === "auto" || value === "scroll" || value === "overlay";
}

function isClippingOverflow(value: string): boolean {
  return (
    value === "hidden" ||
    value === "clip" ||
    value === "auto" ||
    value === "scroll" ||
    value === "overlay"
  );
}

function isElementScrollContainer(el: Element): boolean {
  const cs = window.getComputedStyle(el);
  const canScrollY =
    isScrollableOverflow(cs.overflowY) && el.scrollHeight > el.clientHeight + 1;
  const canScrollX =
    isScrollableOverflow(cs.overflowX) && el.scrollWidth > el.clientWidth + 1;
  return canScrollY || canScrollX;
}

function isBodyScrollContainer(): boolean {
  if (typeof document === "undefined" || !document.body) return false;
  if (document.scrollingElement === document.body) return false;
  if (!isElementScrollContainer(document.body)) return false;
  const htmlCs = window.getComputedStyle(document.documentElement);
  return htmlCs.overflowY !== "visible" || htmlCs.overflowX !== "visible";
}

export function findScrollContainer(
  el: Element | null,
  anchorKind?: Anchor["kind"],
): Element | null {
  if (!el) return null;
  let cur: Element | null =
    anchorKind === "region" || anchorKind === "text" ? el : el.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    if (isElementScrollContainer(cur)) return cur;
    cur = cur.parentElement;
  }
  return isBodyScrollContainer() ? document.body : null;
}

export function computeScrollClipRect(
  container: Element,
  stickyBars: readonly StickyBar[],
): ClipRect {
  const cr = container.getBoundingClientRect();
  let left = cr.left + container.clientLeft;
  let top = cr.top + container.clientTop;
  let right = left + container.clientWidth;
  let bottom = top + container.clientHeight;

  let ancestor = container.parentElement;
  while (
    ancestor &&
    ancestor !== document.body &&
    ancestor !== document.documentElement
  ) {
    const cs = window.getComputedStyle(ancestor);
    const clipsX = isClippingOverflow(cs.overflowX);
    const clipsY = isClippingOverflow(cs.overflowY);
    if (clipsX || clipsY) {
      const ar = ancestor.getBoundingClientRect();
      if (clipsX) {
        left = Math.max(left, ar.left + ancestor.clientLeft);
        right = Math.min(
          right,
          ar.left + ancestor.clientLeft + ancestor.clientWidth,
        );
      }
      if (clipsY) {
        top = Math.max(top, ar.top + ancestor.clientTop);
        bottom = Math.min(
          bottom,
          ar.top + ancestor.clientTop + ancestor.clientHeight,
        );
      }
    }
    ancestor = ancestor.parentElement;
  }

  const stickyTop = stickyBottomForElement(stickyBars, container);
  if (stickyTop > 0) {
    top = Math.max(top, stickyTop);
  }

  return {
    left,
    top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

export const CORNER_TRIGGER_SIZE_PX = 24;
const CORNER_OFFSET_RIGHT_PX = 26;
const CORNER_OFFSET_TOP_PX = 12;
const CORNER_VIEWPORT_PAD_PX = 6;
const CORNER_DEOVERLAP_STEP_PX = 26;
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

function toNoteMarkItem(
  note: Note,
  currentRoute?: string,
  artifactId?: string,
): MarkItem | null {
  if (
    note.anchor.kind === "page" ||
    !matchesRoute(note.anchor, currentRoute, artifactId)
  ) {
    return null;
  }
  return {
    itemType: "note",
    id: note.id,
    anchor: note.anchor,
    variant: resolveNoteVariant(note),
    isUnread: false,
    label: describeAnchor(note.anchor),
  };
}

function toThreadMarkItem(
  thread: Thread,
  ctx: {
    readonly unreadThreadIds?: ReadonlySet<string>;
    readonly currentRoute?: string;
    readonly artifactId?: string;
  },
): MarkItem | null {
  if (
    thread.resolved ||
    thread.anchor.kind === "page" ||
    !matchesRoute(thread.anchor, ctx.currentRoute, ctx.artifactId)
  ) {
    return null;
  }
  const isUnread =
    Boolean(ctx.unreadThreadIds?.has(thread.id)) || thread.unread;
  return {
    itemType: "thread",
    id: thread.id,
    anchor: thread.anchor,
    variant: "ask",
    isUnread,
    label: describeAnchor(thread.anchor),
  };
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
    const entry = toNoteMarkItem(note, opts.currentRoute, opts.artifactId);
    if (entry) items.push(entry);
  }
  for (const thread of opts.threads) {
    const entry = toThreadMarkItem(thread, opts);
    if (entry) items.push(entry);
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
  return stickyBottom > 0 && rect.bottom <= stickyBottom + 4;
}

function isTopModalDialog(dlg: Element, host: Element | null): boolean {
  if (host?.contains(dlg)) return false;
  try {
    return dlg.matches(":modal");
  } catch {
    return true;
  }
}

function isVisibleAriaModal(el: Element, host: Element | null): boolean {
  if (host?.contains(el) || !(el instanceof HTMLElement)) return false;
  if (el.hidden || el.getAttribute("aria-hidden") === "true") return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function findActiveHostModal(): Element | null {
  const host = document.getElementById("__pair_overlay_host__");
  let topmost: Element | null = null;
  for (const dlg of document.querySelectorAll("dialog[open]")) {
    if (isTopModalDialog(dlg, host)) topmost = dlg;
  }
  if (topmost) return topmost;
  for (const el of document.querySelectorAll('[aria-modal="true"]')) {
    if (isVisibleAriaModal(el, host)) topmost = el;
  }
  return topmost;
}

function isHiddenByModalOrEdgeBar(
  resolved: ResolvedMarkGeometry,
  activeModal: Element | null,
  viewport: MarkViewport,
): boolean {
  if (activeModal && (!resolved.el || !activeModal.contains(resolved.el))) {
    return true;
  }
  return (
    !resolved.fixed &&
    !resolved.scrollContainer &&
    isHiddenBehindEdgeBar(resolved.el, resolved.rect, viewport)
  );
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
  const pad = Math.max(CORNER_VIEWPORT_PAD_PX, 10);
  const minViewX = pad;
  const maxViewX = Math.max(
    minViewX,
    viewport.viewWidth - CORNER_TRIGGER_SIZE_PX - pad,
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

const VARIANT_PRIORITY: Record<MarkItem["variant"], number> = {
  ask: 3,
  note: 2,
  draft: 1,
  done: 0,
};

function pickClusterVariant(items: readonly MarkItem[]): MarkItem["variant"] {
  let best: MarkItem["variant"] = "done";
  for (const item of items) {
    if (item.isUnread) return "ask";
    if (VARIANT_PRIORITY[item.variant] > VARIANT_PRIORITY[best]) {
      best = item.variant;
    }
  }
  return best;
}

function sameRegionBox(a: PositionedMark, b: PositionedMark): boolean {
  if (a.item.anchor.kind !== "region" || b.item.anchor.kind !== "region") {
    return false;
  }
  if (a.targetEl !== b.targetEl) return false;
  const ra = a.item.anchor.relBox;
  const rb = b.item.anchor.relBox;
  return (
    Math.abs(ra.x - rb.x) < 0.02 &&
    Math.abs(ra.y - rb.y) < 0.02 &&
    Math.abs(ra.w - rb.w) < 0.02 &&
    Math.abs(ra.h - rb.h) < 0.02
  );
}

function sameMarkTarget(a: PositionedMark, b: PositionedMark): boolean {
  if (a.scrollContainer !== b.scrollContainer || a.box.fixed !== b.box.fixed) {
    return false;
  }
  if (a.item.anchor.kind === "element" && b.item.anchor.kind === "element") {
    if (a.targetEl && b.targetEl) return a.targetEl === b.targetEl;
    return a.item.anchor.selector === b.item.anchor.selector;
  }
  return sameRegionBox(a, b);
}

interface MarkBucket {
  readonly primary: PositionedMark;
  readonly entries: PositionedMark[];
}

function clusterPositionedMarks(
  marks: readonly PositionedMark[],
): MarkCluster[] {
  const buckets: MarkBucket[] = [];
  for (const mark of marks) {
    const existing = buckets.find((b) => sameMarkTarget(b.primary, mark));
    if (existing) existing.entries.push(mark);
    else buckets.push({ primary: mark, entries: [mark] });
  }
  return buckets.map(({ primary, entries }) => {
    const items = entries.map((entry) => entry.item);
    return {
      key: primary.item.id,
      primary,
      items,
      variant: pickClusterVariant(items),
      isUnread: items.some((i) => i.isUnread),
      box: primary.box,
      corner: primary.corner,
      compact: primary.compact,
      scrollContainer: primary.scrollContainer,
    };
  });
}

function deoverlapClusterGroup(
  clusters: readonly MarkCluster[],
  viewport: MarkViewport,
): MarkCluster[] {
  if (clusters.length <= 1) return [...clusters];
  const placed: MarkCluster[] = [];
  for (const cluster of clusters) {
    let left = cluster.corner.left;
    const top = cluster.corner.top;
    const minLeft = cluster.box.fixed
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
      left === cluster.corner.left
        ? cluster
        : { ...cluster, corner: { left, top } },
    );
  }
  return placed;
}

function deoverlapByContainer(
  clusters: readonly MarkCluster[],
  viewport: MarkViewport,
): MarkCluster[] {
  if (clusters.length <= 1) return [...clusters];
  const groups = new Map<Element | null, MarkCluster[]>();
  for (const cluster of clusters) {
    const list = groups.get(cluster.scrollContainer);
    if (list) list.push(cluster);
    else groups.set(cluster.scrollContainer, [cluster]);
  }
  const result: MarkCluster[] = [];
  for (const group of groups.values()) {
    result.push(...deoverlapClusterGroup(group, viewport));
  }
  return result;
}

function clampDocBoxToPageBounds(
  raw: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  },
  viewport: MarkViewport,
): { left: number; top: number; width: number; height: number } {
  // Keep document-layer frames inside the live viewport/document width with a
  // 2px margin for borders so Shadow DOM frames never inflate scrollWidth or
  // trigger mobile Chromium viewport auto-zoom-out.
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
  const right = Math.max(left, Math.min(raw.left + raw.width, maxDocX));
  const bottom = Math.max(top, Math.min(raw.top + raw.height, maxDocY));
  return {
    left,
    top,
    width: right - left,
    height: bottom - top,
  };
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
  const raw = {
    left: ctx.fixed ? rect.left : rect.left + ctx.viewport.scrollX,
    top: ctx.fixed ? rect.top : rect.top + ctx.viewport.scrollY,
    width: rect.width,
    height: rect.height,
  };
  const clamped =
    ctx.fixed || ctx.scrollContainer !== null
      ? raw
      : clampDocBoxToPageBounds(raw, ctx.viewport);
  const box: PositionedBox = {
    ...clamped,
    fixed: ctx.fixed,
    scrollContainer: ctx.scrollContainer,
  };
  return {
    item,
    box,
    corner: computeCornerPosition(rect, ctx),
    compact: rect.height < 44 || rect.width < 120,
    scrollContainer: ctx.scrollContainer,
    targetEl: geom.el,
  };
}

export interface ComputedMarksLayout {
  readonly docMarks: MarkCluster[];
  readonly fixedMarks: MarkCluster[];
}

interface ResolvedMarkGeometry {
  readonly el: Element | null;
  readonly rect: DOMRect;
  readonly fixed: boolean;
  readonly scrollContainer: Element | null;
}

function resolvePositionedGeometry(
  anchor: Exclude<Anchor, { kind: "page" }>,
): ResolvedMarkGeometry | null {
  const rawGeom = resolveUnclippedAnchorGeometry(anchor);
  if (!rawGeom) return null;
  const fixed = findStickyOrFixedAncestor(rawGeom.el) !== null;
  const scrollContainer = fixed
    ? null
    : findScrollContainer(rawGeom.el, anchor.kind);
  const geom = scrollContainer ? rawGeom : resolveAnchorGeometry(anchor);
  if (!geom) return null;
  return { el: geom.el, rect: geom.rect, fixed, scrollContainer };
}

export function computeMarksLayout(
  items: readonly MarkItem[],
  viewport: MarkViewport,
): ComputedMarksLayout {
  const docMarks: PositionedMark[] = [];
  const fixedMarks: PositionedMark[] = [];
  const activeModal = findActiveHostModal();

  for (const item of items) {
    if (item.anchor.kind === "text") continue;
    const resolved = resolvePositionedGeometry(item.anchor);
    if (!resolved) continue;
    if (isHiddenByModalOrEdgeBar(resolved, activeModal, viewport)) {
      continue;
    }
    const mark = buildPositionedMark(item, resolved, {
      fixed: resolved.fixed,
      scrollContainer: resolved.scrollContainer,
      viewport,
    });
    if (mark) (resolved.fixed ? fixedMarks : docMarks).push(mark);
  }

  return {
    docMarks: deoverlapByContainer(clusterPositionedMarks(docMarks), viewport),
    fixedMarks: deoverlapClusterGroup(
      clusterPositionedMarks(fixedMarks),
      viewport,
    ),
  };
}

export function resolvePulseBoxes(
  item: MarkItem | undefined,
  viewport: Pick<MarkViewport, "scrollX" | "scrollY">,
): PositionedBox[] {
  if (!item) return [];
  if (item.anchor.kind === "text") {
    const geom = resolveUnclippedAnchorGeometry(item.anchor);
    const scrollContainer = findScrollContainer(geom?.el ?? null, "text");
    return resolveAnchorLineRects(item.anchor).map((r) => ({
      left: r.left + viewport.scrollX,
      top: r.top + viewport.scrollY,
      width: r.width,
      height: r.height,
      fixed: false,
      scrollContainer,
    }));
  }
  const resolved = resolvePositionedGeometry(item.anchor);
  if (!resolved) return [];
  const viewWidth =
    typeof window === "undefined" ? undefined : window.innerWidth;
  const rect = resolveMarkRect(item, resolved, viewWidth);
  return [
    {
      left: resolved.fixed ? rect.left : rect.left + viewport.scrollX,
      top: resolved.fixed ? rect.top : rect.top + viewport.scrollY,
      width: rect.width,
      height: rect.height,
      fixed: resolved.fixed,
      scrollContainer: resolved.scrollContainer,
    },
  ];
}
