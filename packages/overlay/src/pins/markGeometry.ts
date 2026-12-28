import type {
  Anchor,
  Note,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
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
import { readLiveDockMetrics } from "../store/anchorReveal.ts";
import { readLayoutViewportSize } from "../viewport.ts";
import { matchesRoute, noteVariant } from "./pinEngine.ts";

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
  readonly rightDockLeft?: number | null;
  readonly stickyBars: StickyBar[];
}

interface PositionedCorner {
  readonly left: number;
  readonly top: number;
}

/** Fields a mark hands on to the cluster it leads. */
interface MarkPosition {
  readonly box: ClipRect & { readonly fixed: boolean };
  readonly corner: PositionedCorner;
  readonly compact: boolean;
  readonly scrollContainer: Element | null;
}

interface PositionedMark extends MarkPosition {
  readonly item: MarkItem;
  readonly targetEl: Element | null;
}

interface ClipRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

const CORNER_TRIGGER_SIZE_PX = 24;
const CORNER_OFFSET_RIGHT_PX = 26;
const CORNER_OFFSET_TOP_PX = 12;
const CORNER_VIEWPORT_PAD_PX = 6;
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

function readRightVerticalDockLeft(viewWidth: number): number | null {
  const live = readLiveDockMetrics();
  if (!live?.isVertical || live.left <= viewWidth / 2) return null;
  return live.left;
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
    rightDockLeft: readRightVerticalDockLeft(vp.width),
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

function findActiveHostModal(): Element | null {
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
  const baseMaxX = Math.max(
    10,
    viewport.viewWidth - CORNER_TRIGGER_SIZE_PX - 10,
  );
  const dockMaxX =
    typeof viewport.rightDockLeft === "number" &&
    rect.left < viewport.rightDockLeft
      ? Math.max(10, viewport.rightDockLeft - CORNER_TRIGGER_SIZE_PX - 8)
      : baseMaxX;
  const maxViewX = Math.min(baseMaxX, dockMaxX);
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

function buildMarkForItem(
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

export interface MarkCluster extends MarkPosition {
  readonly items: readonly [MarkItem, ...MarkItem[]];
  readonly variant: MarkItem["variant"];
  readonly isUnread: boolean;
}

interface ComputedMarksLayout {
  /** Marks keyed by the element that scrolls them, or null for the window. */
  readonly docMarks: ReadonlyMap<Element | null, readonly MarkCluster[]>;
  readonly fixedMarks: MarkCluster[];
}

const CORNER_DEOVERLAP_STEP_PX = 26;
const VARIANT_PRIORITY: Record<MarkItem["variant"], number> = {
  ask: 3,
  note: 2,
  draft: 1,
  done: 0,
};

function describeMarkAnchor(anchor: Exclude<Anchor, { kind: "page" }>): string {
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
  const toMark = (
    source: Note | Thread,
    mark: Pick<MarkItem, "itemType" | "variant" | "isUnread">,
  ): MarkItem[] => {
    const { id, anchor } = source;
    return anchor.kind === "page" || !matchesRoute(anchor, opts)
      ? []
      : [{ ...mark, id, anchor, label: describeMarkAnchor(anchor) }];
  };
  return [
    ...opts.notes.flatMap((note) =>
      toMark(note, {
        itemType: "note",
        variant: noteVariant(note),
        isUnread: false,
      }),
    ),
    ...opts.threads
      .filter((thread) => !thread.resolved)
      .flatMap((thread) =>
        toMark(thread, {
          itemType: "thread",
          variant: "ask",
          isUnread:
            thread.unread || opts.unreadThreadIds?.has(thread.id) === true,
        }),
      ),
  ];
}

function sameRegionTarget(a: PositionedMark, b: PositionedMark): boolean {
  if (
    a.item.anchor.kind !== "region" ||
    b.item.anchor.kind !== "region" ||
    a.targetEl !== b.targetEl
  ) {
    return false;
  }
  const ra = a.item.anchor.relBox;
  const rb = b.item.anchor.relBox;
  return (["x", "y", "w", "h"] as const).every(
    (key) => Math.abs(ra[key] - rb[key]) < 0.02,
  );
}

function sameMarkTarget(a: PositionedMark, b: PositionedMark): boolean {
  if (a.scrollContainer !== b.scrollContainer || a.box.fixed !== b.box.fixed) {
    return false;
  }
  if (a.item.anchor.kind === "element" && b.item.anchor.kind === "element") {
    return a.targetEl && b.targetEl
      ? a.targetEl === b.targetEl
      : a.item.anchor.selector === b.item.anchor.selector;
  }
  return sameRegionTarget(a, b);
}

function pickClusterVariant(items: readonly MarkItem[]): MarkItem["variant"] {
  if (items.some((item) => item.isUnread)) return "ask";
  return items
    .map((item) => item.variant)
    .reduce((a, b) => (VARIANT_PRIORITY[b] > VARIANT_PRIORITY[a] ? b : a));
}

function clusterPositionedMarks(
  marks: readonly PositionedMark[],
): MarkCluster[] {
  const groups: [PositionedMark, ...PositionedMark[]][] = [];
  for (const mark of marks) {
    const group = groups.find(([lead]) => sameMarkTarget(lead, mark));
    if (group) group.push(mark);
    else groups.push([mark]);
  }
  return groups.map(([lead, ...rest]) => {
    const { box, corner, compact, scrollContainer } = lead;
    const items: MarkCluster["items"] = [lead.item, ...rest.map((m) => m.item)];
    return {
      box,
      corner,
      compact,
      scrollContainer,
      items,
      variant: pickClusterVariant(items),
      isUnread: items.some((item) => item.isUnread),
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
    const { top } = cluster.corner;
    const minLeft = cluster.box.fixed
      ? CORNER_VIEWPORT_PAD_PX
      : viewport.scrollX + CORNER_VIEWPORT_PAD_PX;
    for (let guard = 0; guard < 8; guard += 1) {
      const collides = placed.some(
        (o) =>
          Math.abs(o.corner.left - left) < CORNER_TRIGGER_SIZE_PX &&
          Math.abs(o.corner.top - top) < CORNER_TRIGGER_SIZE_PX,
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

function groupByScroller(
  clusters: readonly MarkCluster[],
): Map<Element | null, MarkCluster[]> {
  const groups = new Map<Element | null, MarkCluster[]>();
  for (const cluster of clusters) {
    const group = groups.get(cluster.scrollContainer);
    if (group) group.push(cluster);
    else groups.set(cluster.scrollContainer, [cluster]);
  }
  return groups;
}

export function computeMarksLayout(
  items: readonly MarkItem[],
  viewport: MarkViewport,
): ComputedMarksLayout {
  const docMarks: PositionedMark[] = [];
  const fixedMarks: PositionedMark[] = [];
  const activeModal = findActiveHostModal();
  for (const item of items) {
    const mark = buildMarkForItem(item, activeModal, viewport);
    if (mark) (mark.box.fixed ? fixedMarks : docMarks).push(mark);
  }
  const byContainer = groupByScroller(clusterPositionedMarks(docMarks));
  return {
    docMarks: new Map(
      [...byContainer].map(([scroller, group]) => [
        scroller,
        deoverlapClusterGroup(group, viewport),
      ]),
    ),
    fixedMarks: deoverlapClusterGroup(
      clusterPositionedMarks(fixedMarks),
      viewport,
    ),
  };
}
