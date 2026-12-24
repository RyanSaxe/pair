/**
 * Single-rAF coalesced Pin, Highlight & Page-Comment Engine.
 *
 * Replaces `markLayout.ts`, `pageComments.ts`, `useViewportTick.ts`,
 * `useStickyPinSync.ts`, and highlight scheduling from
 * `useSelectionAndHighlights.ts` with one pure geometry module + external store.
 */
import type {
  Anchor,
  Note,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  invalidateAnchorTextCache,
  resolveAnchorGeometry,
  resolveUnclippedAnchorGeometry,
} from "../anchors.ts";
import {
  ensureHighlightStyles,
  hitTestPaintedRange,
  paintHighlights,
  type PaintedRange,
} from "../highlights.ts";
import { prefersReducedMotion } from "../hooks/surfaceMotion.ts";
import {
  collectTopStickyBars,
  findStickyOrFixedAncestor,
  OVERLAY_HOST_ID,
  stickyBottomForElement,
  type StickyBar,
} from "../lib/dom.ts";
import { anchorMatchesRoute } from "../route.ts";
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

export interface ComputedMarksLayout {
  readonly docMarks: MarkCluster[];
  readonly fixedMarks: MarkCluster[];
}

export const CORNER_TRIGGER_SIZE_PX = 24;
const CORNER_OFFSET_RIGHT_PX = 26;
const CORNER_OFFSET_TOP_PX = 12;
const CORNER_VIEWPORT_PAD_PX = 6;
const CORNER_DEOVERLAP_STEP_PX = 26;
const SCROLLABLE_VALUES = new Set(["auto", "scroll", "overlay"]);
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
const VARIANT_PRIORITY: Record<MarkItem["variant"], number> = {
  ask: 3,
  note: 2,
  draft: 1,
  done: 0,
};

const matchesRoute = (
  anchor: Anchor,
  currentRoute?: string,
  artifactId?: string,
): boolean =>
  currentRoute === undefined ||
  anchorMatchesRoute(anchor, currentRoute, artifactId);

const resolveNoteVariant = (note: Note): "note" | "done" | "draft" => {
  if (note.draft) return "draft";
  return note.submittedIn ? "done" : "note";
};

function isElementScrollContainer(el: Element): boolean {
  const cs = window.getComputedStyle(el);
  return (
    (SCROLLABLE_VALUES.has(cs.overflowY) &&
      el.scrollHeight > el.clientHeight + 1) ||
    (SCROLLABLE_VALUES.has(cs.overflowX) && el.scrollWidth > el.clientWidth + 1)
  );
}

function isBodyScrollContainer(): boolean {
  if (
    typeof document === "undefined" ||
    !document.body ||
    document.scrollingElement === document.body ||
    !isElementScrollContainer(document.body)
  ) {
    return false;
  }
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
  for (
    let anc = container.parentElement;
    anc && anc !== document.body && anc !== document.documentElement;
    anc = anc.parentElement
  ) {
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
  const stickyTop = stickyBottomForElement(stickyBars, container);
  if (stickyTop > 0) top = Math.max(top, stickyTop);
  return {
    left,
    top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

function hasVisibleBoxChrome(cs: CSSStyleDeclaration): boolean {
  const bg = cs.backgroundColor;
  if (
    bg &&
    bg !== "transparent" &&
    bg !== "rgba(0, 0, 0, 0)" &&
    !/^rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(bg)
  ) {
    return true;
  }
  return (
    Number.parseFloat(cs.borderTopWidth) >= 1 ||
    Number.parseFloat(cs.borderRightWidth) >= 1 ||
    Number.parseFloat(cs.borderBottomWidth) >= 1 ||
    Number.parseFloat(cs.borderLeftWidth) >= 1
  );
}

const sideOutset = (raw: string, threshold: number, target: number): number => {
  const pad = Number.parseFloat(raw) || 0;
  return pad < threshold ? Math.max(0, target - pad) : 0;
};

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
  const addL = sideOutset(cs.paddingLeft, 6, 7);
  const addR = sideOutset(cs.paddingRight, 6, 7);
  const addT = sideOutset(cs.paddingTop, 4, 5);
  const addB = sideOutset(cs.paddingBottom, 4, 5);
  if (addL + addR + addT + addB === 0) return rect;
  const maxRight =
    typeof viewWidth === "number" && viewWidth > 0
      ? Math.max(2, viewWidth - 2)
      : rect.right + addR;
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
  let cssBarBottom = 0;
  if (typeof document !== "undefined" && typeof window !== "undefined") {
    const host = document.getElementById(OVERLAY_HOST_ID);
    const parsed = host
      ? Number.parseFloat(
          window.getComputedStyle(host).getPropertyValue("--pair-bar-b"),
        )
      : Number.NaN;
    if (Number.isFinite(parsed) && parsed > 0) cssBarBottom = parsed;
  }
  return {
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    viewWidth: vp.width,
    viewHeight: vp.height,
    safeBottom: Math.max(safeBottom ?? 0, cssBarBottom),
    stickyBars: collectTopStickyBars(),
  };
}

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
      label: describeMarkAnchor(note.anchor),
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
    items.push({
      itemType: "thread",
      id: thread.id,
      anchor: thread.anchor,
      variant: "ask",
      isUnread: Boolean(opts.unreadThreadIds?.has(thread.id)) || thread.unread,
      label: describeMarkAnchor(thread.anchor),
    });
  }
  return items;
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
    return a.targetEl && b.targetEl
      ? a.targetEl === b.targetEl
      : a.item.anchor.selector === b.item.anchor.selector;
  }
  return sameRegionTarget(a, b);
}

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

function clusterPositionedMarks(
  marks: readonly PositionedMark[],
): MarkCluster[] {
  const buckets: Array<{ primary: PositionedMark; entries: PositionedMark[] }> =
    [];
  for (const mark of marks) {
    const existing = buckets.find((b) => sameMarkTarget(b.primary, mark));
    if (existing) existing.entries.push(mark);
    else buckets.push({ primary: mark, entries: [mark] });
  }
  return buckets.map(({ primary, entries }) => {
    const items = entries.map((e) => e.item);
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

function isHiddenMark(
  geom: {
    el: Element | null;
    rect: DOMRect;
    fixed: boolean;
    scrollContainer: Element | null;
  },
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
): {
  el: Element | null;
  rect: DOMRect;
  fixed: boolean;
  scrollContainer: Element | null;
} | null {
  if (item.anchor.kind === "text") return null;
  const rawGeom = resolveUnclippedAnchorGeometry(item.anchor);
  if (!rawGeom) return null;
  const fixed = findStickyOrFixedAncestor(rawGeom.el) !== null;
  const scrollContainer = fixed
    ? null
    : findScrollContainer(rawGeom.el, item.anchor.kind);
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
    box: { ...clamped, fixed, scrollContainer },
    corner: computeCornerPosition(rect, { fixed, scrollContainer, viewport }),
    compact: rect.height < 44 || rect.width < 120,
    scrollContainer,
    targetEl: geom.el,
  };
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
  const docClusters = clusterPositionedMarks(docMarks);
  const byContainer = new Map<Element | null, MarkCluster[]>();
  for (const cluster of docClusters) {
    const list = byContainer.get(cluster.scrollContainer) ?? [];
    list.push(cluster);
    byContainer.set(cluster.scrollContainer, list);
  }
  const deoverlappedDoc: MarkCluster[] = [];
  for (const group of byContainer.values()) {
    deoverlappedDoc.push(...deoverlapClusterGroup(group, viewport));
  }
  return {
    docMarks: deoverlappedDoc,
    fixedMarks: deoverlapClusterGroup(
      clusterPositionedMarks(fixedMarks),
      viewport,
    ),
  };
}

// ── Sticky fingerprint (0 Shadow DOM mutations during scroll on ordinary pages) ──

export function computeStickyFingerprint(
  notes: readonly Note[],
  threads: readonly Thread[],
): string {
  const bars = collectTopStickyBars();
  let maxStickyBottom = 0;
  for (const bar of bars) {
    maxStickyBottom = Math.max(maxStickyBottom, bar.bottom);
  }
  let parts = "";
  let idx = 0;
  for (const item of [...notes, ...threads]) {
    idx += 1;
    if (item.anchor.kind === "text" || item.anchor.kind === "page") continue;
    const geom = resolveUnclippedAnchorGeometry(item.anchor);
    if (!geom) continue;
    if (findStickyOrFixedAncestor(geom.el)) {
      parts += `f${idx}:${Math.round(geom.rect.left)},${Math.round(geom.rect.top)};`;
    } else if (bars.length > 0) {
      const topBar = stickyBottomForElement(bars, geom.el);
      parts += `h${idx}:${topBar > 0 && geom.rect.bottom <= topBar + 4 ? 1 : 0};`;
    }
  }
  return `${bars.length}|${Math.round(maxStickyBottom)}|${parts}`;
}

// ── Single-rAF Coalesced Pin & Highlight Engine Store ──

export interface HighlightSyncInput {
  readonly notes: readonly Note[];
  readonly threads: readonly Thread[];
  readonly activeId: string | null;
  readonly hoveredId: string | null;
  readonly currentRoute?: string;
  readonly artifactId?: string;
}

export interface PinEngine {
  readonly getTick: () => number;
  readonly subscribe: (listener: () => void) => () => void;
  readonly bumpOnce: () => void;
  readonly pulseMotion: (durationMs?: number) => void;
  readonly resetSticky: () => void;
  readonly checkStickyOnScroll: (
    notes: readonly Note[],
    threads: readonly Thread[],
  ) => void;
  readonly syncHighlights: (input: HighlightSyncInput) => void;
  readonly scheduleHighlightRepaint: () => void;
  readonly hitTestHighlight: (
    clientX: number,
    clientY: number,
  ) => PaintedRange | null;
  readonly stop: () => void;
}

export function createPinEngine(): PinEngine {
  let tick = 0;
  let rafId: number | null = null;
  let stickyRafId: number | null = null;
  let repaintTimer: number | null = null;
  let trackUntil = 0;
  let spanStart = 0;
  let lastBodyH = 0;
  let lastStickyFp: string | null = null;
  let painted: PaintedRange[] = [];
  let lastHlInput: HighlightSyncInput | null = null;
  const listeners = new Set<() => void>();

  const emitTick = (): void => {
    tick += 1;
    for (const listener of listeners) listener();
  };

  const step = (now: number): void => {
    rafId = null;
    emitTick();
    const bodyH = document.body?.scrollHeight ?? 0;
    if (lastBodyH > 0 && bodyH !== lastBodyH) {
      trackUntil = Math.max(trackUntil, now + 180);
    }
    lastBodyH = bodyH;
    if (now < trackUntil && now - spanStart < 1500) {
      rafId = window.requestAnimationFrame(step);
    } else {
      trackUntil = 0;
      spanStart = 0;
      lastBodyH = 0;
    }
  };

  const bumpOnce = (): void => {
    if (rafId === null) rafId = window.requestAnimationFrame(step);
  };

  const pulseMotion = (durationMs = 320): void => {
    if (prefersReducedMotion()) {
      bumpOnce();
      return;
    }
    const now = performance.now();
    if (spanStart === 0 || now >= trackUntil) {
      spanStart = now;
      lastBodyH = document.body?.scrollHeight ?? 0;
    }
    trackUntil = Math.max(trackUntil, now + durationMs);
    bumpOnce();
  };

  const repaintHighlightsNow = (): void => {
    if (!lastHlInput) return;
    ensureHighlightStyles();
    painted = paintHighlights(lastHlInput);
  };

  return {
    getTick: () => tick,
    subscribe: (listener) => {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
    bumpOnce,
    pulseMotion,
    resetSticky: () => {
      lastStickyFp = null;
    },
    checkStickyOnScroll: (notes, threads) => {
      if (stickyRafId !== null) return;
      stickyRafId = window.requestAnimationFrame(() => {
        stickyRafId = null;
        const nextFp = computeStickyFingerprint(notes, threads);
        const changed =
          lastStickyFp === null ? nextFp !== "0|0|" : nextFp !== lastStickyFp;
        lastStickyFp = nextFp;
        if (changed) emitTick();
      });
    },
    syncHighlights: (input) => {
      lastHlInput = input;
      invalidateAnchorTextCache();
      repaintHighlightsNow();
    },
    scheduleHighlightRepaint: () => {
      if (
        !lastHlInput ||
        (lastHlInput.notes.length === 0 && lastHlInput.threads.length === 0)
      ) {
        return;
      }
      invalidateAnchorTextCache();
      if (repaintTimer !== null) window.clearTimeout(repaintTimer);
      repaintTimer = window.setTimeout(() => {
        repaintTimer = null;
        repaintHighlightsNow();
      }, 100);
    },
    hitTestHighlight: (clientX, clientY) =>
      hitTestPaintedRange(painted, clientX, clientY),
    stop: () => {
      trackUntil = 0;
      spanStart = 0;
      lastBodyH = 0;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (stickyRafId !== null) {
        window.cancelAnimationFrame(stickyRafId);
        stickyRafId = null;
      }
      if (repaintTimer !== null) {
        window.clearTimeout(repaintTimer);
        repaintTimer = null;
      }
    },
  };
}
