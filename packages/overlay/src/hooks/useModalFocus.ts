/**
 * Modal dialog accessibility hook: saves previously focused element (across
 * Shadow DOM), moves initial focus inside the modal if not already focused,
 * wraps Tab focus inside the modal, and restores focus on close.
 */
import { useEffect, useRef, type RefObject } from "react";
import { readClassicScrollbarWidth } from "../viewport.ts";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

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

export interface ModalFocusOptions {
  autoFocus?: boolean;
  focusContainer?: boolean;
  restoreSelector?: string;
  lockScroll?: boolean;
}

const SCROLLABLE_OVERFLOW = new Set(["auto", "scroll", "overlay"]);

function canElementScrollY(el: HTMLElement, deltaY: number): boolean {
  if (el.scrollHeight <= el.clientHeight + 1) return false;
  if (!SCROLLABLE_OVERFLOW.has(window.getComputedStyle(el).overflowY)) {
    return false;
  }
  if (deltaY < 0) return el.scrollTop > 0;
  if (deltaY > 0) return el.scrollTop + el.clientHeight < el.scrollHeight - 1;
  return true;
}

function canElementScrollX(el: HTMLElement, deltaX: number): boolean {
  if (el.scrollWidth <= el.clientWidth + 1) return false;
  if (!SCROLLABLE_OVERFLOW.has(window.getComputedStyle(el).overflowX)) {
    return false;
  }
  if (deltaX < 0) return el.scrollLeft > 0;
  if (deltaX > 0) return el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
  return true;
}

function canConsumeWheelInContainer(
  event: WheelEvent,
  container: HTMLElement,
): boolean {
  const path = event.composedPath();
  if (!path.includes(container)) return false;
  for (const node of path) {
    if (
      node instanceof HTMLElement &&
      ((event.deltaY !== 0 && canElementScrollY(node, event.deltaY)) ||
        (event.deltaX !== 0 && canElementScrollX(node, event.deltaX)))
    ) {
      return true;
    }
    if (node === container) break;
  }
  return false;
}

function canNodeConsumeTouch(
  node: EventTarget,
  delta: { readonly dx: number; readonly dy: number },
  verticalDominant: boolean,
): boolean {
  if (!(node instanceof HTMLElement)) return false;
  return verticalDominant
    ? delta.dy !== 0 && canElementScrollY(node, -delta.dy)
    : delta.dx !== 0 && canElementScrollX(node, -delta.dx);
}

function canConsumeTouchScrollInContainer(
  event: Event,
  container: HTMLElement,
  delta: { readonly dx: number; readonly dy: number },
): boolean {
  const path = event.composedPath();
  if (!path.includes(container)) return false;
  const verticalDominant = Math.abs(delta.dy) >= Math.abs(delta.dx);
  for (const node of path) {
    if (canNodeConsumeTouch(node, delta, verticalDominant)) return true;
    if (node === container) break;
  }
  return false;
}

const TOUCH_TAP_SLOP_PX = 8;

let rootOverflowLockCount = 0;
let savedRootOverflow = "";

function acquireRootOverflowLock(): () => void {
  const docEl = document.documentElement;
  if (rootOverflowLockCount === 0) {
    // Only lock root overflow when the viewport uses overlay scrollbars
    // (mobile Safari/WebKit, macOS), avoiding any horizontal shift from classic
    // desktop scrollbars while preventing iOS's root scroll indicator from
    // painting over an open modal sheet.
    const classicScrollbarWidth = readClassicScrollbarWidth(docEl);
    if (classicScrollbarWidth > 1) return (): void => {};
    savedRootOverflow = docEl.style.overflow;
    docEl.style.overflow = "hidden";
  }
  rootOverflowLockCount += 1;
  let released = false;
  return (): void => {
    if (released) return;
    released = true;
    rootOverflowLockCount = Math.max(0, rootOverflowLockCount - 1);
    if (rootOverflowLockCount === 0) {
      docEl.style.overflow = savedRootOverflow;
    }
  };
}

function isInteractiveTouchControl(
  path: readonly EventTarget[],
  container: HTMLElement,
): boolean {
  for (const node of path) {
    if (node === container) break;
    if (node instanceof Element && node.matches('button, a, [role="button"]')) {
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
    interactiveControl: boolean;
  } | null = null;
  const onWheel = (event: WheelEvent): void => {
    if (!canConsumeWheelInContainer(event, container)) {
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
    if (touchStart.interactiveControl) {
      return;
    }
    if (
      touchStart.insideContainer &&
      Math.hypot(first.clientX - touchStart.x, first.clientY - touchStart.y) <
        TOUCH_TAP_SLOP_PX
    ) {
      return;
    }
    if (!canConsumeTouchScrollInContainer(event, container, { dx, dy })) {
      event.preventDefault();
    }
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
  if (!el || !el.isConnected) return false;
  if (el === document.body || el === document.documentElement) return false;
  if (el.id === "__pair_overlay_host__") return false;
  return !container.contains(el);
}

function restoreModalFocus(
  prevFocus: HTMLElement | null,
  rootNode: Node,
  restoreSelector: string | undefined,
): void {
  if (prevFocus && prevFocus.isConnected) {
    prevFocus.focus({ preventScroll: true });
    return;
  }
  if (!restoreSelector) return;
  requestAnimationFrame(() => {
    const root = rootNode instanceof ShadowRoot ? rootNode : document;
    const fallback = root.querySelector(restoreSelector);
    if (fallback instanceof HTMLElement && fallback.isConnected) {
      fallback.focus({ preventScroll: true });
    }
  });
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
    openedAtRef.current = performance.now();
    const container = containerRef.current;
    if (!container) return undefined;
    const rootNode = container.getRootNode();
    const rawPrev = activeOverlayElement(container);
    const prevFocus = isRestorablePrevFocus(rawPrev, container)
      ? rawPrev
      : null;

    if (autoFocus) {
      const currentActive = activeOverlayElement(container);
      if (!currentActive || !container.contains(currentActive)) {
        const target = focusContainer
          ? container
          : (listFocusable(container)[0] ?? container);
        target.focus({ preventScroll: true });
      }
    }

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
      restoreModalFocus(prevFocus, rootNode, restoreSelector);
    };
  }, [containerRef, autoFocus, focusContainer, restoreSelector, lockScroll]);

  return openedAtRef;
}
