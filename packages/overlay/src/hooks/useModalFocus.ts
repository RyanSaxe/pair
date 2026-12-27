/**
 * Modal dialog accessibility hook: saves previously focused element (across
 * Shadow DOM), moves initial focus inside the modal, traps Tab focus, locks
 * background scroll (preserving interactive button touch-taps for iOS keyboard
 * Send), and restores focus on close.
 */
import { useEffect, useRef, type RefObject } from "react";
import { OVERLAY_HOST_ID } from "../lib/dom.ts";
import { readClassicScrollbarWidth } from "../viewport.ts";

export interface ModalFocusOptions {
  autoFocus?: boolean;
  focusContainer?: boolean;
  restoreSelector?: string;
  lockScroll?: boolean;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
const SCROLLABLE_OVERFLOW = new Set(["auto", "scroll", "overlay"]);
const TOUCH_TAP_SLOP_PX = 8;

let rootOverflowLockCount = 0;
let savedRootOverflow = "";
let savedHostScrollX = 0;
let savedHostScrollY = 0;
let hostScrollGuard: (() => void) | null = null;

function activeOverlayElement(container: HTMLElement): HTMLElement | null {
  const root = container.getRootNode();
  if (root instanceof ShadowRoot && root.activeElement instanceof HTMLElement) {
    return root.activeElement;
  }
  return document.activeElement instanceof HTMLElement
    ? document.activeElement
    : null;
}

function listFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
    (el): el is HTMLElement =>
      el instanceof HTMLElement &&
      el.offsetParent !== null &&
      !el.hasAttribute("hidden"),
  );
}

function canScrollWithinBounds(opts: {
  readonly pos: number;
  readonly maxOffset: number;
  readonly delta: number;
  readonly reversed: boolean;
}): boolean {
  const { pos, maxOffset, delta, reversed } = opts;
  if (delta === 0) return true;
  if (reversed) {
    return delta < 0 ? -pos < maxOffset - 1 : pos < -1;
  }
  return delta < 0 ? pos > 0 : pos < maxOffset - 1;
}

function canElementScrollAxis(
  el: HTMLElement,
  axis: "x" | "y",
  delta: number,
): boolean {
  const scrollSize = axis === "y" ? el.scrollHeight : el.scrollWidth;
  const clientSize = axis === "y" ? el.clientHeight : el.clientWidth;
  if (scrollSize <= clientSize + 1) return false;
  const cs = window.getComputedStyle(el);
  if (!SCROLLABLE_OVERFLOW.has(axis === "y" ? cs.overflowY : cs.overflowX)) {
    return false;
  }
  return canScrollWithinBounds({
    pos: axis === "y" ? el.scrollTop : el.scrollLeft,
    maxOffset: scrollSize - clientSize,
    delta,
    reversed:
      axis === "y"
        ? cs.flexDirection === "column-reverse"
        : cs.flexDirection === "row-reverse",
  });
}

function canConsumeScrollInContainer(
  path: readonly EventTarget[],
  container: HTMLElement,
  delta: { readonly dx: number; readonly dy: number },
): boolean {
  if (!path.includes(container)) return false;
  for (const node of path) {
    if (
      node instanceof HTMLElement &&
      ((delta.dy !== 0 && canElementScrollAxis(node, "y", delta.dy)) ||
        (delta.dx !== 0 && canElementScrollAxis(node, "x", delta.dx)))
    ) {
      return true;
    }
    if (node === container) break;
  }
  return false;
}

function acquireRootOverflowLock(): () => void {
  const docEl = document.documentElement;
  if (rootOverflowLockCount === 0) {
    savedHostScrollX = window.scrollX;
    savedHostScrollY = window.scrollY;
    if (readClassicScrollbarWidth(docEl) <= 1) {
      savedRootOverflow = docEl.style.overflow;
      docEl.style.overflow = "hidden";
    }
    const onHostScroll = (): void => {
      if (
        window.scrollY !== savedHostScrollY ||
        window.scrollX !== savedHostScrollX
      ) {
        window.scrollTo(savedHostScrollX, savedHostScrollY);
      }
    };
    window.addEventListener("scroll", onHostScroll, { passive: true });
    hostScrollGuard = (): void =>
      window.removeEventListener("scroll", onHostScroll);
  }
  rootOverflowLockCount += 1;
  let released = false;
  return (): void => {
    if (released) return;
    released = true;
    rootOverflowLockCount = Math.max(0, rootOverflowLockCount - 1);
    if (rootOverflowLockCount === 0) {
      if (readClassicScrollbarWidth(docEl) <= 1) {
        docEl.style.overflow = savedRootOverflow;
      }
      hostScrollGuard?.();
      hostScrollGuard = null;
    }
  };
}

function hasScrollableAncestorInContainer(
  path: readonly EventTarget[],
  container: HTMLElement,
): boolean {
  for (const node of path) {
    if (
      node instanceof HTMLElement &&
      (canElementScrollAxis(node, "y", 0) || canElementScrollAxis(node, "x", 0))
    ) {
      return true;
    }
    if (node === container) break;
  }
  return false;
}

function isInteractiveTouchControl(
  path: readonly EventTarget[],
  container: HTMLElement,
): boolean {
  for (const node of path) {
    if (node === container) break;
    if (
      node instanceof Element &&
      node.matches(
        'button, a, [role="button"], input, textarea, select, label, [contenteditable=""], [contenteditable="true"]',
      )
    ) {
      return true;
    }
  }
  return false;
}

function attachModalScrollLock(container: HTMLElement): () => void {
  const releaseRootOverflow = acquireRootOverflowLock();
  let touchStart: {
    x: number;
    y: number;
    lastX: number;
    lastY: number;
    insideContainer: boolean;
    inScrollable: boolean;
    interactiveControl: boolean;
  } | null = null;

  const onWheel = (event: WheelEvent): void => {
    if (
      !canConsumeScrollInContainer(event.composedPath(), container, {
        dx: event.deltaX,
        dy: event.deltaY,
      })
    ) {
      event.preventDefault();
    }
  };
  const onTouchStart = (event: TouchEvent): void => {
    const first = event.touches[0];
    if (event.touches.length !== 1 || !first) {
      touchStart = null;
      return;
    }
    const path = event.composedPath();
    const insideContainer = path.includes(container);
    touchStart = {
      x: first.clientX,
      y: first.clientY,
      lastX: first.clientX,
      lastY: first.clientY,
      insideContainer,
      inScrollable:
        insideContainer && hasScrollableAncestorInContainer(path, container),
      interactiveControl:
        insideContainer && isInteractiveTouchControl(path, container),
    };
  };
  const onTouchEnd = (): void => {
    touchStart = null;
  };
  const onTouchMove = (event: TouchEvent): void => {
    if (event.touches.length !== 1) return;
    const first = event.touches[0];
    if (!first || !touchStart) {
      event.preventDefault();
      return;
    }
    const dx = first.clientX - touchStart.lastX;
    const dy = first.clientY - touchStart.lastY;
    touchStart.lastX = first.clientX;
    touchStart.lastY = first.clientY;
    const dist = Math.hypot(
      first.clientX - touchStart.x,
      first.clientY - touchStart.y,
    );
    if (touchStart.interactiveControl && dist < TOUCH_TAP_SLOP_PX) return;
    if (!touchStart.insideContainer || !touchStart.inScrollable) {
      event.preventDefault();
      return;
    }
    const vertical = Math.abs(dy) >= Math.abs(dx);
    const consumed = canConsumeScrollInContainer(
      event.composedPath(),
      container,
      vertical ? { dx: 0, dy: -dy } : { dx: -dx, dy: 0 },
    );
    if (!consumed) event.preventDefault();
  };

  window.addEventListener("wheel", onWheel, { passive: false, capture: true });
  window.addEventListener("touchstart", onTouchStart, {
    passive: true,
    capture: true,
  });
  window.addEventListener("touchend", onTouchEnd, {
    passive: true,
    capture: true,
  });
  window.addEventListener("touchcancel", onTouchEnd, {
    passive: true,
    capture: true,
  });
  window.addEventListener("touchmove", onTouchMove, {
    passive: false,
    capture: true,
  });
  return (): void => {
    window.removeEventListener("wheel", onWheel, true);
    window.removeEventListener("touchstart", onTouchStart, true);
    window.removeEventListener("touchend", onTouchEnd, true);
    window.removeEventListener("touchcancel", onTouchEnd, true);
    window.removeEventListener("touchmove", onTouchMove, true);
    releaseRootOverflow();
  };
}

function isRestorablePrevFocus(
  el: HTMLElement | null,
  container: HTMLElement,
): el is HTMLElement {
  return Boolean(
    el &&
    el.isConnected &&
    el !== document.body &&
    el !== document.documentElement &&
    el.id !== OVERLAY_HOST_ID &&
    !container.contains(el),
  );
}

function hasOtherOpenSurface(rootNode: Node, container: HTMLElement): boolean {
  const root = rootNode instanceof ShadowRoot ? rootNode : document;
  for (const el of root.querySelectorAll(
    '.ov-surface:not([data-closing="true"])',
  )) {
    if (el !== container) return true;
  }
  return false;
}

function restoreModalFocus(opts: {
  readonly prevFocus: HTMLElement | null;
  readonly rootNode: Node;
  readonly container: HTMLElement;
  readonly restoreSelector: string | undefined;
}): void {
  const { prevFocus, rootNode, container, restoreSelector } = opts;
  if (hasOtherOpenSurface(rootNode, container)) return;
  if (prevFocus && prevFocus.isConnected) {
    prevFocus.focus({ preventScroll: true });
    return;
  }
  if (!restoreSelector) return;
  requestAnimationFrame(() => {
    if (hasOtherOpenSurface(rootNode, container)) return;
    const root = rootNode instanceof ShadowRoot ? rootNode : document;
    const fallback = root.querySelector(restoreSelector);
    if (fallback instanceof HTMLElement && fallback.isConnected) {
      fallback.focus({ preventScroll: true });
    }
  });
}

function focusModalInitial(
  container: HTMLElement,
  focusContainer: boolean,
): void {
  const currentActive = activeOverlayElement(container);
  if (currentActive && container.contains(currentActive)) return;
  const target = focusContainer
    ? container
    : (listFocusable(container)[0] ?? container);
  target.focus({ preventScroll: true });
}

export function useModalFocus(
  containerRef: RefObject<HTMLElement | null>,
  options: ModalFocusOptions = {},
): RefObject<number> {
  const {
    autoFocus = true,
    focusContainer = false,
    restoreSelector,
    lockScroll = true,
  } = options;
  const openedAtRef = useRef<number>(0);

  useEffect(() => {
    const enabled = autoFocus || Boolean(restoreSelector) || lockScroll;
    const container = enabled ? containerRef.current : null;
    if (!container) return undefined;
    openedAtRef.current = performance.now();
    const rootNode = container.getRootNode();
    const rawPrev = activeOverlayElement(container);
    const prevFocus = isRestorablePrevFocus(rawPrev, container)
      ? rawPrev
      : null;

    if (autoFocus) focusModalInitial(container, focusContainer);

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Tab") return;
      const items = listFocusable(container);
      const first = items[0];
      const last = items.at(-1);
      if (!first || !last) return;
      const active = activeOverlayElement(container);
      if (event.shiftKey && (active === first || active === container)) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    };

    const detachScrollLock = lockScroll
      ? attachModalScrollLock(container)
      : undefined;
    container.addEventListener("keydown", onKeyDown);
    return (): void => {
      detachScrollLock?.();
      container.removeEventListener("keydown", onKeyDown);
      restoreModalFocus({ prevFocus, rootNode, container, restoreSelector });
    };
  }, [containerRef, autoFocus, focusContainer, restoreSelector, lockScroll]);

  return openedAtRef;
}
