import type {
  Anchor,
  Note,
  NoteOutcome,
  Submission,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  clipRectToAncestors,
  hasArea,
  nodeToElement,
  toPlainRect,
  unionDomRects,
} from "../anchorPrimitives.ts";
import {
  isAnchorVisibleInDom,
  isRangeInsideMath,
  multiCellTableRects,
  resolveAnchorGeometry,
  resolveAnchorRect,
  resolveTextAnchor,
  resolveUnclippedAnchorGeometry,
} from "../anchors.ts";
import {
  edgeOfSlot,
  orientationOfSlot,
  type DockSlot,
} from "../dock/dockGeometry.ts";
import { splitCodeViewRanges } from "../highlights.ts";
import { prefersReducedMotion } from "../hooks/surfaceMotion.ts";
import {
  collectTopStickyBars,
  findVerticalScrollContainer,
  OVERLAY_HOST_ID,
  stickyBottomForElement,
  computeItemNumbers,
  subscribeHostMutations,
} from "../lib/dom.ts";
import {
  anchorMatchesRoute,
  buildArtifactRouteUrl,
  resolveAnchorRoute,
} from "../route.ts";
import { readLayoutViewportSize, readVisualViewport } from "../viewport.ts";
import { toRecord } from "../lib/decode.ts";
import type { BoxRect } from "../targeting/domTarget.ts";
import type { OverlayTransport } from "../transport.ts";
import { ackThreadRead, latestMessageKey } from "../state/seenStore.ts";
import { resolveAliasedId, stableItemKey } from "../state/threadStore.ts";
import type { ActiveSelection, PopoverDraft } from "./surfaceMachine.ts";

function syncTopLayerScrollVars(): void {
  const host = document.getElementById(OVERLAY_HOST_ID);
  if (host?.hasAttribute("popover")) {
    host.style.setProperty("--pair-scroll-x", `${-window.scrollX}px`);
    host.style.setProperty("--pair-scroll-y", `${-window.scrollY}px`);
  }
}

/** The box that scrolls `el`, measured the same way for page and container. */
function readScrollSurface(el: Element | null, rect: DOMRect) {
  const container = findVerticalScrollContainer(el?.parentElement ?? null);
  if (container) {
    const cRect = container.getBoundingClientRect();
    return {
      container,
      relTop: rect.top - cRect.top,
      viewH: cRect.height,
      scrollTop: container.scrollTop,
      maxScroll: Math.max(0, container.scrollHeight - container.clientHeight),
      safeTop: 16,
      scrollTo: (top: number, behavior: ScrollBehavior) =>
        container.scrollTo({ top, behavior }),
    };
  }
  const vh = readLayoutViewportSize().height;
  const stickyBottom = stickyBottomForElement(collectTopStickyBars(), el);
  return {
    container: null,
    relTop: rect.top,
    viewH: vh,
    scrollTop: window.scrollY,
    maxScroll: Math.max(0, document.documentElement.scrollHeight - vh),
    safeTop: Math.max(16, stickyBottom + 16),
    scrollTo: (top: number, behavior: ScrollBehavior) =>
      window.scrollTo({ top, behavior }),
  };
}

function scrollAnchorGeometry(anchor: Anchor): boolean {
  const geom =
    resolveAnchorGeometry(anchor) ?? resolveUnclippedAnchorGeometry(anchor);
  if (!geom) return false;
  const s = readScrollSurface(geom.el, geom.rect);
  const bottomClipped =
    geom.rect.height < s.viewH * 0.6 &&
    s.relTop + geom.rect.height > s.viewH - 64;
  if (s.relTop < s.safeTop || s.relTop > s.viewH - 120 || bottomClipped) {
    const desiredTop = Math.max(s.safeTop, Math.round(s.viewH * 0.32));
    s.scrollTo(Math.max(0, s.scrollTop + s.relTop - desiredTop), "instant");
    syncTopLayerScrollVars();
  }
  return true;
}

export function scrollAnchorToCenter(anchor: Anchor): {
  moved: boolean;
  container: HTMLElement | null;
} {
  const geom = resolveUnclippedAnchorGeometry(anchor);
  if (!geom) return { moved: false, container: null };
  const s = readScrollSurface(geom.el, geom.rect);
  const safeTop = s.container ? 24 : Math.max(24, s.safeTop + 4);
  const desiredTop = Math.max(
    safeTop,
    Math.round((s.viewH - Math.min(geom.rect.height, s.viewH * 0.44)) / 2),
  );
  const targetTop = Math.max(
    0,
    Math.min(s.maxScroll, Math.round(s.scrollTop + s.relTop - desiredTop)),
  );
  const moved = Math.abs(targetTop - s.scrollTop) >= 8;
  if (moved) {
    s.scrollTo(targetTop, prefersReducedMotion() ? "instant" : "smooth");
    syncTopLayerScrollVars();
  }
  return { moved, container: s.container };
}

export function scrollAnchorIfOffscreen(anchor: Anchor): void {
  if (scrollAnchorGeometry(anchor)) return;
  if (anchor.kind === "page" || typeof anchor.scrollY !== "number") return;
  const docEl = document.scrollingElement;
  const pairScroll =
    docEl && docEl.scrollHeight > docEl.clientHeight + 1
      ? null
      : document.querySelector(".pair-scroll");
  const targetTop = Math.max(0, anchor.scrollY);
  if (
    pairScroll instanceof HTMLElement &&
    pairScroll.scrollHeight > pairScroll.clientHeight + 1
  ) {
    pairScroll.scrollTo({ top: targetTop, behavior: "instant" });
  } else {
    window.scrollTo({ top: targetTop, behavior: "instant" });
  }
  syncTopLayerScrollVars();
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      if (scrollAnchorGeometry(anchor)) {
        window.dispatchEvent(new Event("resize"));
      }
    });
  });
}

function findHiddenTab(
  anchor: Anchor,
): { tabId: string; selector: string } | null {
  if (anchor.kind === "page") return null;
  const selector =
    anchor.kind === "region" ? anchor.hostSelector : anchor.selector;
  let el: Element | null = null;
  try {
    el = document.querySelector(selector);
  } catch {
    return null;
  }
  const tabId = el
    ?.closest("[data-pair-tab-id]")
    ?.getAttribute("data-pair-tab-id");
  return tabId ? { tabId, selector } : null;
}

function revealHiddenTab(anchor: Anchor): boolean {
  const detail = findHiddenTab(anchor);
  if (!detail) return false;
  window.dispatchEvent(new CustomEvent("pair:reveal-anchor", { detail }));
  return true;
}

function isPageHydrating(): boolean {
  if (document.querySelector(".pair-loading-card")) return true;
  const tsxRoot = document.getElementById("__pair_tsx_root__");
  return tsxRoot !== null && tsxRoot.childElementCount === 0;
}

/**
 * Runs `onReady` once the anchor renders, or once the page has been quiet long
 * enough that it won't. A newer navigation makes the wait stale.
 */
export function waitForAnchorThenRun(
  anchor: Anchor,
  isStale: () => boolean,
  onReady: () => void,
): void {
  let idleTimerId = 0;
  let rafId = 0;
  let revealedTab = false;

  revealHiddenTab(anchor);
  const cleanup = (): void => {
    unsubMutations();
    window.clearTimeout(deadlineId);
    window.clearTimeout(idleTimerId);
    window.cancelAnimationFrame(rafId);
  };
  const finish = (): void => {
    cleanup();
    if (isStale()) return;
    scrollAnchorIfOffscreen(anchor);
    window.dispatchEvent(new Event("resize"));
    onReady();
  };
  const check = (): void => {
    rafId = 0;
    if (isStale()) cleanup();
    else if (resolveAnchorRect(anchor)) finish();
    else revealedTab ||= revealHiddenTab(anchor);
  };
  const resetIdle = (): void => {
    window.clearTimeout(idleTimerId);
    idleTimerId = isPageHydrating() ? 0 : window.setTimeout(finish, 220);
  };
  const unsubMutations = subscribeHostMutations(
    () => {
      resetIdle();
      rafId ||= window.requestAnimationFrame(check);
    },
    { scope: "body", types: ["childList"] },
  );
  const deadlineId = window.setTimeout(finish, 2400);
  resetIdle();
  rafId = window.requestAnimationFrame(check);
}

export type PopoverTarget =
  | { kind: "new"; mode: "note" | "ask"; anchor: Anchor; rect: BoxRect }
  | { kind: "note"; note: Note; number: number }
  | { kind: "thread"; thread: Thread; number: number };

export const OUTCOME_LABEL: Readonly<Record<NoteOutcome["result"], string>> = {
  changed: "Changed",
  answered: "Answered",
  unchanged: "Kept",
};
export const OUTCOME_DOT_CLASS: Readonly<
  Record<NoteOutcome["result"], string>
> = {
  changed: "status-dot is-ok",
  answered: "status-dot is-accent",
  unchanged: "status-dot",
};

export function popoverTargetIdentity(target: PopoverTarget): string {
  if (target.kind === "note") return `note:${stableItemKey(target.note.id)}`;
  if (target.kind === "thread") {
    return `thread:${stableItemKey(target.thread.id)}`;
  }
  const { anchor } = target;
  if (anchor.kind === "text") {
    return `new:text:${anchor.selector}:${anchor.quote}:${anchor.occurrence}`;
  }
  if (anchor.kind === "page") return `new:page:${anchor.route ?? "/"}`;
  if (anchor.kind === "element") return `new:el:${anchor.selector}`;
  return `new:reg:${anchor.hostSelector}:${anchor.relBox.x}:${anchor.relBox.y}`;
}

export function extractCreatedId(
  value: unknown,
  key?: "thread" | "message",
): string | null {
  const rec = toRecord(value);
  const target = rec && key ? toRecord(rec[key]) : rec;
  return target && typeof target.id === "string" ? target.id : null;
}

function findItemById<T extends { id: string }>(
  items: readonly T[],
  id: string,
): T | undefined {
  const direct = items.find((item) => item.id === id);
  if (direct) return direct;
  const resolvedId = resolveAliasedId(id);
  return resolvedId === id
    ? undefined
    : items.find((item) => item.id === resolvedId);
}

export function resolvePopoverTarget(
  active: ActiveSelection | null,
  notes: Note[],
  threads: Thread[],
): PopoverTarget | null {
  if (!active || active.kind === "new") return active;
  const numbers = computeItemNumbers(notes, threads);
  if (active.kind === "note") {
    const note = findItemById(notes, active.noteId);
    return note
      ? { kind: "note", note, number: numbers.get(note.id) ?? 1 }
      : null;
  }
  const thread = findItemById(threads, active.threadId);
  return thread
    ? { kind: "thread", thread, number: numbers.get(thread.id) ?? 1 }
    : null;
}

export function hasWideHtmlContent(html?: string, markdown?: string): boolean {
  return Boolean(
    (html && /<(?:table|pre)\b/i.test(html)) ||
    (markdown && /```/.test(markdown)),
  );
}

export function findNoteOutcome(
  noteId: string,
  submissions: readonly Submission[],
): NoteOutcome | null {
  for (const submission of submissions.toReversed()) {
    const match = submission.reply?.notes?.find((n) => n.noteId === noteId);
    if (match) return match;
  }
  return null;
}

export function openFeedbackSelection(
  kind: "note" | "thread",
  id: string,
  ctx: {
    readonly notes: readonly Note[];
    readonly threads: readonly Thread[];
    readonly transport: OverlayTransport;
    readonly skipScroll?: boolean;
  },
): { selection: ActiveSelection; draft: PopoverDraft } | null {
  const list = kind === "note" ? ctx.notes : ctx.threads;
  const item = list.find((entry) => entry.id === id);
  if (item && !ctx.skipScroll) scrollAnchorIfOffscreen(item.anchor);
  if (kind === "note") {
    return item && "text" in item
      ? {
          selection: { kind: "note", noteId: id },
          draft: { text: item.text, attachments: item.attachments },
        }
      : null;
  }
  if (item && "messages" in item) {
    ackThreadRead(ctx.transport, {
      threadId: id,
      messageId: latestMessageKey(item),
      isUnread: item.unread,
    });
  }
  return {
    selection: { kind: "thread", threadId: id },
    draft: { text: "", attachments: [] },
  };
}

export const anchorOfPopoverTarget = (target: PopoverTarget): Anchor => {
  if (target.kind === "new") return target.anchor;
  return target.kind === "note" ? target.note.anchor : target.thread.anchor;
};

const isOffRouteAnchor = (
  anchor: Anchor,
  currentRoute?: string,
  artifactId?: string,
): boolean =>
  currentRoute !== undefined &&
  !anchorMatchesRoute(anchor, currentRoute, artifactId);

function clipSingleBox(containerEl: Element | null, raw: DOMRect): BoxRect[] {
  if (raw.width <= 0 || raw.height <= 0) return [];
  const clipped = clipRectToAncestors(containerEl, raw, true);
  return hasArea(clipped) ? [toPlainRect(clipped)] : [];
}

function mergeSameLineRects(rects: readonly BoxRect[]): BoxRect[] {
  if (rects.length < 2) return [...rects];
  const sorted = rects.toSorted((a, b) =>
    Math.abs(a.top - b.top) <= 4 ? a.left - b.left : a.top - b.top,
  );
  const merged: BoxRect[] = [];
  for (const rect of sorted) {
    const prev = merged.at(-1);
    const prevRight = prev ? prev.left + prev.width : 0;
    const prevBottom = prev ? prev.top + prev.height : 0;
    const rectBottom = rect.top + rect.height;
    if (
      !prev ||
      Math.abs(prev.top - rect.top) > 4 ||
      Math.abs(prevBottom - rectBottom) > 6 ||
      rect.left > prevRight + 4
    ) {
      merged.push(rect);
      continue;
    }
    const left = Math.min(prev.left, rect.left);
    const top = Math.min(prev.top, rect.top);
    merged[merged.length - 1] = {
      left,
      top,
      width: Math.max(prevRight, rect.left + rect.width) - left,
      height: Math.max(prevBottom, rectBottom) - top,
    };
  }
  return merged;
}

function clipRangeLineRects(range: Range): BoxRect[] {
  const containerEl = nodeToElement(range.commonAncestorContainer);
  if (isRangeInsideMath(range)) {
    return clipSingleBox(
      containerEl,
      unionDomRects(Array.from(range.getClientRects())) ??
        range.getBoundingClientRect(),
    );
  }
  const tableBoxes = multiCellTableRects(range);
  if (tableBoxes) return tableBoxes;
  const lines = splitCodeViewRanges(range)
    .flatMap((sub) => Array.from(sub.getClientRects()))
    .filter((r) => r.width > 0 && r.height > 0)
    .map((r) => clipRectToAncestors(containerEl, r, true))
    .filter(hasArea)
    .map(toPlainRect);
  return lines.length > 0
    ? mergeSameLineRects(lines)
    : clipSingleBox(containerEl, range.getBoundingClientRect());
}

export function isTargetAnchorHidden(
  target: PopoverTarget,
  currentRoute?: string,
  artifactId?: string,
): boolean {
  const anchor = anchorOfPopoverTarget(target);
  if (anchor.kind === "page") return false;
  return (
    isOffRouteAnchor(anchor, currentRoute, artifactId) ||
    !isAnchorVisibleInDom(anchor)
  );
}

export function resolveTargetLineRects(
  target: PopoverTarget,
  currentRoute?: string,
  artifactId?: string,
): BoxRect[] {
  const anchor = anchorOfPopoverTarget(target);
  if (
    anchor.kind === "page" ||
    isOffRouteAnchor(anchor, currentRoute, artifactId) ||
    !isAnchorVisibleInDom(anchor)
  ) {
    return [];
  }
  if (anchor.kind === "text") {
    const range = resolveTextAnchor(anchor);
    return range ? clipRangeLineRects(range) : [];
  }
  const rect = resolveAnchorRect(anchor);
  return rect && (rect.width > 0 || rect.height > 0) ? [toPlainRect(rect)] : [];
}

export function popoverMeta(target: PopoverTarget): {
  mode: "note" | "ask";
  anchor: Anchor;
  title: string;
  placeholder: string;
  submitLabel: string;
} {
  if (target.kind === "new") {
    const isAsk = target.mode === "ask";
    return {
      mode: target.mode,
      anchor: target.anchor,
      title: isAsk ? "Ask" : "Note",
      placeholder: isAsk ? "Ask the agent…" : "Write a note…",
      submitLabel: isAsk ? "Ask" : "Add note",
    };
  }
  if (target.kind === "thread") {
    return {
      mode: "ask",
      anchor: target.thread.anchor,
      title: `Thread ${target.number}`,
      placeholder: "Reply…",
      submitLabel: "Reply",
    };
  }
  return {
    mode: "note",
    anchor: target.note.anchor,
    title: target.note.draft
      ? `Draft ${target.number}`
      : `Note ${target.number}`,
    placeholder: "Edit note…",
    submitLabel: "Save",
  };
}

export function readTopConsoleClearance(): number {
  if (typeof document === "undefined") return 12;
  const pxVal = Number.parseFloat(
    document.documentElement.style.getPropertyValue("--pair-status-top"),
  );
  return Number.isFinite(pxVal) && pxVal > 0
    ? Math.max(12, Math.ceil(pxVal) + 8)
    : 12;
}

export function resolvePinOriginVars(opts: {
  readonly target: PopoverTarget;
  readonly locked: {
    readonly side: "above" | "below";
    readonly style: {
      position?: string;
      left?: string | number;
      width?: string | number;
    };
  } | null;
  readonly currentRoute: string;
  readonly artifactId: string;
}): Record<string, string> {
  const { target, locked, currentRoute, artifactId } = opts;
  if (!locked || locked.style.position !== "absolute") return {};
  const originY = locked.side === "above" ? "100%" : "0px";
  const popLeft = Number.parseFloat(String(locked.style.left ?? ""));
  const popW = Number.parseFloat(String(locked.style.width ?? ""));
  const firstRect = resolveTargetLineRects(target, currentRoute, artifactId)[0];
  if (!firstRect || !Number.isFinite(popLeft) || !Number.isFinite(popW)) {
    return { "--pop-origin-x": "50%", "--pop-origin-y": originY };
  }
  const anchorDocX =
    target.kind === "new"
      ? firstRect.left + firstRect.width / 2 + window.scrollX
      : firstRect.left + firstRect.width + window.scrollX;
  const clamped = Math.max(
    16,
    Math.min(Math.max(16, popW - 16), anchorDocX - popLeft),
  );
  return {
    "--pop-origin-x": `${Math.round(clamped)}px`,
    "--pop-origin-y": originY,
  };
}

export function resolveSheetClear(
  dockSlot: DockSlot,
  dockFolded: boolean,
): { readonly topClear: number; readonly bottomClear: number } {
  const side = edgeOfSlot(dockSlot);
  const tight = readVisualViewport().height <= 260;
  const statusTop = tight ? 0 : Math.max(0, readTopConsoleClearance() - 12);
  if (side === "top") {
    return { topClear: tight ? 48 : Math.max(58, statusTop), bottomClear: 0 };
  }
  if (side !== "bottom") return { topClear: statusTop, bottomClear: 0 };
  const normalBottom = dockFolded ? 56 : 64;
  return { topClear: statusTop, bottomClear: tight ? 48 : normalBottom };
}

function decodeOriginSlug(route: string): string {
  const slug = /\/p\/([^/?#]+)$/.exec(route)?.[1];
  if (!slug) return route;
  try {
    return decodeURIComponent(slug);
  } catch {
    return slug;
  }
}

export function buildHiddenOrigin(opts: {
  readonly anchor: Anchor;
  readonly targetKind: PopoverTarget["kind"];
  readonly itemId?: string;
  readonly currentRoute: string;
  readonly artifactId: string;
}): { label: string; href: string } | null {
  const { anchor, targetKind, itemId, currentRoute, artifactId } = opts;
  if (
    anchor.kind === "page" ||
    anchorMatchesRoute(anchor, currentRoute, artifactId)
  ) {
    return null;
  }
  const route = resolveAnchorRoute(anchor, artifactId);
  if (!route) return null;
  const hash = itemId ? `#${targetKind}=${encodeURIComponent(itemId)}` : "";
  return {
    label: anchor.pageId ?? decodeOriginSlug(route),
    href: `${buildArtifactRouteUrl(artifactId, route)}${hash}`,
  };
}

export interface LiveDockMetrics {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly isVertical: boolean;
}

const readTransformTranslation = (
  el: HTMLElement,
): { x: number; y: number } => {
  if (
    typeof getComputedStyle === "undefined" ||
    typeof DOMMatrixReadOnly === "undefined"
  ) {
    return { x: 0, y: 0 };
  }
  const raw = getComputedStyle(el).transform;
  if (!raw || raw === "none") return { x: 0, y: 0 };
  try {
    const m = new DOMMatrixReadOnly(raw);
    if (m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1) {
      return { x: m.e, y: m.f };
    }
  } catch {
    // Non-browser stubs
  }
  return { x: 0, y: 0 };
};

const isLiveDockVertical = (
  dock: HTMLElement,
  rect: DOMRect,
  dockSlot?: DockSlot,
): boolean =>
  dock.classList.contains("rail") ||
  rect.height > rect.width * 1.2 ||
  (dockSlot !== undefined &&
    rect.width <= rect.height * 1.2 &&
    orientationOfSlot(dockSlot) === "vertical");

export function readLiveDockMetrics(
  dockSlot?: DockSlot,
): LiveDockMetrics | null {
  if (typeof document === "undefined") return null;
  const dock = document
    .getElementById(OVERLAY_HOST_ID)
    ?.shadowRoot?.querySelector(".dock");
  if (!(dock instanceof HTMLElement) || dock.dataset.dockHidden === "true") {
    return null;
  }
  const rect = dock.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const shift = readTransformTranslation(dock);
  const left = rect.left - shift.x;
  const top = rect.top - shift.y;
  return {
    left,
    top,
    right: left + rect.width,
    bottom: top + rect.height,
    isVertical: isLiveDockVertical(dock, rect, dockSlot),
  };
}
