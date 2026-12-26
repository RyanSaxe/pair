import type { Anchor } from "@ryansaxe/pair-protocol/overlay-types";
import type { PaintedRange } from "../highlights.ts";
import { findVerticalScrollContainer, isIgnoredElement } from "../lib/dom.ts";
import {
  buildElementAnchor,
  buildRegionAnchor,
  computeDragBox,
  type BoxRect,
  hasActiveTextSelection,
  isAriaWidgetOrPopup,
  isExcludedHostTarget,
  isInteractiveCustomControl,
  isMeaningfulMutation,
  isNativeInteractive,
  pickClickTarget,
  readCurrentSelection,
  type PointerPoint,
  type PointerStore,
} from "../targeting/domTarget.ts";
import { createSingleTimer } from "./useDomPrimitives.ts";
import { isCoarsePointer } from "../viewport.ts";

/** Pointer capture that tolerates a pointer the browser already released. */

export function capturePointer(el: Element | null, pointerId: number): boolean {
  if (!el) return false;
  try {
    el.setPointerCapture(pointerId);
    return true;
  } catch {
    return false;
  }
}

export function releasePointer(el: Element | null, pointerId: number): void {
  if (!el) return;
  try {
    if (el.hasPointerCapture(pointerId)) {
      el.releasePointerCapture(pointerId);
    }
  } catch {
    // Capture may already have been released by the browser
  }
}

/** Shorter drags are treated as a slipped click, not a region. */
const MIN_REGION_DRAG_PX = 10;
const SCROLL_SLOP_PX = 4;

export interface PointerLifecycleOptions {
  readonly store: PointerStore;
  readonly hostElement: HTMLElement;
  readonly ignoreSelectors?: readonly string[];
  readonly commentEnabled: boolean;
  readonly pickMode: boolean;
  readonly captureMode: boolean;
  readonly allowShiftCapture: boolean;
  readonly selectionDisabled: boolean;
  readonly dismissOutsideEnabled: boolean;
  readonly guardClickUntilRef: { readonly current: number };
  readonly hitTestHighlight: (
    clientX: number,
    clientY: number,
  ) => PaintedRange | null;
  readonly onHitHighlight: (kind: "note" | "thread", id: string) => void;
  readonly onDismissOutside: () => void;
  readonly onSelectionCaptured: () => void;
  readonly onPickElement: (
    anchor: Anchor,
    rect: BoxRect,
    meta: { readonly captureCrop: boolean },
  ) => void;
  readonly onPickRegion: (info: {
    readonly anchor: Anchor;
    readonly rect: BoxRect;
    readonly mermaidSource?: string;
  }) => void;
  readonly onExitPick: () => void;
  readonly onExitCapture: () => void;
}

export interface PointerContext {
  readonly readOptions: () => PointerLifecycleOptions;
  readonly store: PointerStore;
  readonly hostElement: HTMLElement;
  /** Elements the page itself reacted to, which then keep their own clicks. */
  readonly reacted: WeakSet<Element>;
}

export const pointOf = (event: {
  readonly clientX: number;
  readonly clientY: number;
}): PointerPoint => ({ x: event.clientX, y: event.clientY });

export const distanceBetween = (a: PointerPoint, b: PointerPoint): number =>
  Math.hypot(a.x - b.x, a.y - b.y);

export const isHoverCapable = (pointerType: string): boolean =>
  pointerType !== "touch" && !window.matchMedia("(hover: none)").matches;

/** Where a press started, to tell a tap from the start of a scroll. */
interface PressOrigin extends PointerPoint {
  readonly scrollY: number;
  readonly scrollContainer: HTMLElement | null;
  readonly containerScrollTop: number;
  scrolled: boolean;
}

function capturePressOrigin(event: PointerEvent): PressOrigin {
  const el = event.target instanceof Element ? event.target : null;
  const scrollContainer = findVerticalScrollContainer(el);
  return {
    ...pointOf(event),
    scrollY: window.scrollY,
    scrollContainer,
    containerScrollTop: scrollContainer?.scrollTop ?? 0,
    scrolled: false,
  };
}

function didScrollSince(origin: PressOrigin): boolean {
  const containerTop = origin.scrollContainer?.scrollTop ?? 0;
  return (
    origin.scrolled ||
    Math.abs(window.scrollY - origin.scrollY) >= SCROLL_SLOP_PX ||
    Math.abs(containerTop - origin.containerScrollTop) >= SCROLL_SLOP_PX
  );
}

export function pickElement(
  target: Element,
  opts: PointerLifecycleOptions,
): void {
  const { anchor, rect, captureCrop } = buildElementAnchor(target);
  opts.onPickElement(anchor, rect, { captureCrop });
}

export function pickRegion(
  origin: PointerPoint,
  end: PointerPoint,
  opts: PointerLifecycleOptions,
): void {
  const rect = computeDragBox(origin, end);
  const { anchor, mermaidSource } = buildRegionAnchor(
    rect,
    opts.hostElement,
    opts.ignoreSelectors,
  );
  opts.onPickRegion({ anchor, rect, mermaidSource });
}

export const isRegionDrag = (origin: PointerPoint, end: PointerPoint) =>
  distanceBetween(origin, end) >= MIN_REGION_DRAG_PX;

/** WebKit can skip the click after a tap, so the release settles it instead. */
const WEBKIT_CLICK_FALLBACK_MS = 45;
const TAP_SLOP_PX = 6;

interface TapSession extends PressOrigin {
  readonly hadSelection: boolean;
  readonly startTarget: Element;
  reacted: boolean;
  /** The event page handlers are running for right now, if any. */
  activeEvent: string | null;
  /** Whether that event's microtasks may still be mutating the page. */
  microtaskOpen: boolean;
}

const isStaticInteractive = (hit: Element): boolean =>
  isNativeInteractive(hit) ||
  isAriaWidgetOrPopup(hit) ||
  isInteractiveCustomControl(hit, pickClickTarget(hit));

export function createTapTracker(
  ctx: PointerContext,
  hover: { readonly clear: () => void; readonly dropDetached: () => void },
) {
  const { readOptions, hostElement, reacted } = ctx;
  const fallbackTimer = createSingleTimer();
  let session: TapSession | null = null;

  const markReacted = (tap: TapSession): void => {
    tap.reacted = true;
    reacted.add(tap.startTarget);
    const block = pickClickTarget(tap.startTarget);
    if (block) reacted.add(block);
  };
  const hasMeaningful = (records: readonly MutationRecord[]): boolean =>
    records.some((rec) => isMeaningfulMutation(rec, hostElement));

  const observer = new MutationObserver((records) => {
    hover.dropDetached();
    if (!session || (session.activeEvent === null && !session.microtaskOpen)) {
      return;
    }
    if (hasMeaningful(records)) markReacted(session);
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeOldValue: true,
    characterData: true,
    characterDataOldValue: true,
  });

  const isBlocked = (
    tap: TapSession,
    pt: PointerPoint,
    detail: number,
  ): boolean => {
    const opts = readOptions();
    return (
      !opts.commentEnabled ||
      opts.pickMode ||
      opts.captureMode ||
      tap.hadSelection ||
      detail >= 2 ||
      didScrollSince(tap) ||
      hasActiveTextSelection() ||
      opts.hitTestHighlight(pt.x, pt.y) !== null
    );
  };

  const openComment = (tap: TapSession): void => {
    const opts = readOptions();
    const target = tap.startTarget.isConnected
      ? pickClickTarget(tap.startTarget)
      : null;
    if (
      !target ||
      isExcludedHostTarget(target, hostElement, opts.ignoreSelectors) ||
      isInteractiveCustomControl(tap.startTarget, target)
    ) {
      return;
    }
    hover.clear();
    pickElement(target, opts);
  };

  const finalize = (tap: TapSession, event: MouseEvent): void => {
    if (session === tap) session = null;
    fallbackTimer.clear();
    const pt = pointOf(event);
    const { detail } = event;
    window.setTimeout(() => {
      const pageReacted =
        tap.reacted ||
        hasMeaningful(observer.takeRecords()) ||
        tap.activeEvent !== null;
      tap.microtaskOpen = false;
      if (pageReacted) {
        hover.clear();
        markReacted(tap);
      } else if (!isBlocked(tap, pt, detail)) {
        openComment(tap);
      }
    }, 0);
  };

  const onRelease = (tap: TapSession, event: PointerEvent): void => {
    if (
      distanceBetween(pointOf(event), tap) >= TAP_SLOP_PX ||
      didScrollSince(tap)
    ) {
      session = null;
      return;
    }
    fallbackTimer.start(() => {
      if (session === tap) finalize(tap, event);
    }, WEBKIT_CLICK_FALLBACK_MS);
  };

  return {
    isActive: (): boolean => session !== null,
    cancel: (): void => {
      session = null;
    },
    markScrolled: (): void => {
      if (session) session.scrolled = true;
    },
    markCaptured: (): void => {
      if (session) session.reacted = true;
    },
    begin: (event: PointerEvent): void => {
      observer.takeRecords();
      const hit =
        event.target instanceof Element
          ? event.target
          : document.elementFromPoint(event.clientX, event.clientY);
      const { ignoreSelectors } = readOptions();
      const usable =
        hit &&
        !isExcludedHostTarget(hit, hostElement, ignoreSelectors) &&
        !isStaticInteractive(hit);
      session = usable
        ? {
            ...capturePressOrigin(event),
            hadSelection: hasActiveTextSelection(),
            startTarget: hit,
            reacted: false,
            activeEvent: "pointerdown",
            microtaskOpen: false,
          }
        : null;
    },
    /** Capture phase: page handlers for `event` run after this. */
    enterEvent: (event: Event): void => {
      if (!session) return;
      observer.takeRecords();
      // The previous event never bubbled back here, so the page stopped it.
      if (session.activeEvent !== null) markReacted(session);
      session.activeEvent = event.type;
    },
    /** Bubble phase: page handlers for `event` have all run. */
    leaveEvent: (event: Event): void => {
      const tap = session;
      if (!tap) return;
      if (tap.activeEvent === event.type) tap.activeEvent = null;
      if (event.defaultPrevented || hasMeaningful(observer.takeRecords())) {
        tap.reacted = true;
      }
      tap.microtaskOpen = true;
      void Promise.resolve().then(() => {
        if (hasMeaningful(observer.takeRecords())) markReacted(tap);
        tap.microtaskOpen = false;
      });
      if (event.type === "click" && event instanceof MouseEvent) {
        finalize(tap, event);
        return;
      }
      if (event.type === "pointerup" && event instanceof PointerEvent) {
        onRelease(tap, event);
      }
    },
    dispose: (): void => {
      observer.disconnect();
      fallbackTimer.clear();
    },
  };
}

const SELECTION_SETTLE_MS = 60;
/** Pressing overlay chrome collapses the selection its buttons still need. */
const HOST_PRESS_GRACE_MS = 180;
const DISMISS_SLOP_PX = 8;
const KNOWN_POINTER_TYPES = new Set(["mouse", "touch", "pen"]);

interface PressState extends PressOrigin {
  readonly pointerType: string;
  readonly wasDismissEnabled: boolean;
}

const isShielded = (opts: PointerLifecycleOptions): boolean =>
  opts.pickMode || opts.captureMode;

const isIdleForPresses = (opts: PointerLifecycleOptions): boolean =>
  opts.selectionDisabled && !opts.dismissOutsideEnabled;

const isStationaryPress = (
  start: PressState | null,
  point: PointerPoint,
): boolean =>
  start !== null &&
  start.wasDismissEnabled &&
  KNOWN_POINTER_TYPES.has(start.pointerType) &&
  distanceBetween(point, start) < DISMISS_SLOP_PX &&
  !didScrollSince(start);

export function attachSelectionListeners(ctx: PointerContext): () => void {
  const { readOptions, store, hostElement } = ctx;
  const selectionTimer = createSingleTimer();
  const upTimer = createSingleTimer();
  let hostPressedAt = 0;
  let press: PressState | null = null;

  const isIgnored = (target: EventTarget | null): boolean =>
    target instanceof Node &&
    isIgnoredElement(target, readOptions().ignoreSelectors);

  const clearSelection = (): void => {
    selectionTimer.clear();
    store.dispatch({ type: "selection_clear" });
  };

  const syncSelection = (): boolean => {
    const opts = readOptions();
    const draft =
      opts.selectionDisabled || isShielded(opts)
        ? null
        : readCurrentSelection(
            hostElement,
            isCoarsePointer(),
            opts.ignoreSelectors,
          );
    if (!draft) {
      store.dispatch({ type: "selection_clear" });
      return false;
    }
    store.dispatch({ type: "selection_set", draft });
    opts.onSelectionCaptured();
    return true;
  };

  const onSelectionChange = (): void => {
    const shielded = isShielded(readOptions());
    if (!shielded && hasActiveTextSelection()) {
      selectionTimer.start(syncSelection, SELECTION_SETTLE_MS);
      return;
    }
    if (!shielded && performance.now() - hostPressedAt < HOST_PRESS_GRACE_MS) {
      selectionTimer.start(() => {
        if (!hasActiveTextSelection()) clearSelection();
      }, HOST_PRESS_GRACE_MS);
      return;
    }
    clearSelection();
  };

  const onPointerDown = (event: PointerEvent): void => {
    const opts = readOptions();
    if (isIdleForPresses(opts)) return;
    press = null;
    if (event.composedPath().includes(hostElement)) {
      hostPressedAt = performance.now();
      return;
    }
    if (!opts.dismissOutsideEnabled && isIgnored(event.target)) return;
    press = {
      ...capturePressOrigin(event),
      pointerType: event.pointerType,
      wasDismissEnabled: opts.dismissOutsideEnabled,
    };
  };

  const settlePress = (
    start: PressState | null,
    point: PointerPoint,
    ignored: boolean,
  ): void => {
    const opts = readOptions();
    if (!opts.selectionDisabled && !ignored) {
      if (syncSelection()) return;
      const hit = isShielded(opts)
        ? null
        : opts.hitTestHighlight(point.x, point.y);
      if (hit) {
        opts.onHitHighlight(hit.itemType, hit.itemId);
        return;
      }
    }
    if (opts.dismissOutsideEnabled && isStationaryPress(start, point)) {
      opts.onDismissOutside();
    }
  };

  const onPointerUp = (event: PointerEvent): void => {
    const opts = readOptions();
    if (isIdleForPresses(opts)) return;
    if (event.composedPath().includes(hostElement)) return;
    const ignored = isIgnored(event.target);
    if (!opts.dismissOutsideEnabled && ignored) return;
    const start = press;
    press = null;
    if (start?.pointerType === "touch" && didScrollSince(start)) {
      if (!hasActiveTextSelection()) clearSelection();
      return;
    }
    upTimer.start(() => settlePress(start, pointOf(event), ignored), 0);
  };

  const onScroll = (event: Event): void => {
    if (event.composedPath().includes(hostElement)) return;
    if (press) press.scrolled = true;
    if (
      isCoarsePointer() &&
      (!hasActiveTextSelection() || press?.pointerType === "touch")
    ) {
      clearSelection();
    }
  };

  const listeners = new AbortController();
  const { signal } = listeners;
  const capture = { capture: true, signal };
  document.addEventListener("selectionchange", onSelectionChange, { signal });
  document.addEventListener("pointerdown", onPointerDown, capture);
  document.addEventListener("pointerup", onPointerUp, capture);
  document.addEventListener(
    "pointercancel",
    () => {
      press = null;
    },
    capture,
  );
  document.addEventListener("scroll", onScroll, { ...capture, passive: true });
  window.addEventListener(
    "resize",
    () => {
      if (store.getState().kind === "selecting" && !isCoarsePointer()) {
        syncSelection();
      }
    },
    { passive: true, signal },
  );
  return (): void => {
    listeners.abort();
    upTimer.clear();
    selectionTimer.clear();
  };
}
