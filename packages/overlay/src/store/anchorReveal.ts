import type {
  Anchor,
  Note,
  NoteOutcome,
  Submission,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  resolveAnchorGeometry,
  resolveUnclippedAnchorGeometry,
  resolveAnchorRect,
} from "../anchors.ts";
import { prefersReducedMotion } from "../hooks/surfaceMotion.ts";
import {
  collectTopStickyBars,
  findVerticalScrollContainer,
  OVERLAY_HOST_ID,
  stickyBottomForElement,
  computeItemNumbers,
  subscribeHostMutations,
} from "../lib/dom.ts";
import { readLayoutViewportSize } from "../viewport.ts";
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
