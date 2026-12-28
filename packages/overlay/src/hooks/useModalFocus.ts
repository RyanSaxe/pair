/**
 * Modal dialog accessibility hook, scroll lock, focus-in-view, overflow menu
 * measurement, and Top-Edge Console presence/lifecycle.
 */
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type {
  ConsoleShortcutKind,
  ConsoleStore,
  ConsoleViewModel,
} from "../console/consoleMachine.ts";
import type { StatusPillModel } from "../console/statusModel.ts";
import type { StatusSlot } from "../dock/dockGeometry.ts";
import { OVERLAY_HOST_ID } from "../lib/dom.ts";
import type { PastRevisionConsoleInfo } from "../store/presentation.ts";
import {
  isCoarsePointer,
  readClassicScrollbarWidth,
  readVisualViewport,
  subscribeVisualViewport,
} from "../viewport.ts";
import { useBoxMorph, usePresencePhase } from "./surfaceMotion.ts";
import {
  activeElementInRoot,
  useDismissOnOutsideOrEscape,
} from "./useDomPrimitives.ts";

export interface ModalFocusOptions {
  autoFocus?: boolean;
  focusContainer?: boolean;
  restoreSelector?: string;
  lockScroll?: boolean;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
const INTERACTIVE_TOUCH_SELECTOR =
  'button, a, [role="button"], input, textarea, select, label, [contenteditable=""], [contenteditable="true"]';
const SCROLLABLE_OVERFLOW = new Set(["auto", "scroll", "overlay"]);
const TOUCH_TAP_SLOP_PX = 8;

let rootOverflowLockCount = 0;
let savedOverflow: [string, string] = ["", ""];
let savedHostScroll: [number, number] = [0, 0];
let hostScrollGuard: (() => void) | null = null;

function listFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
    (el): el is HTMLElement =>
      el instanceof HTMLElement &&
      el.offsetParent !== null &&
      !el.hasAttribute("hidden"),
  );
}

function canScrollOffset(
  pos: number,
  maxOffset: number,
  opts: { readonly delta: number; readonly reversed: boolean },
): boolean {
  if (opts.delta === 0) return true;
  if (opts.reversed) return opts.delta < 0 ? -pos < maxOffset - 1 : pos < -1;
  return opts.delta < 0 ? pos > 0 : pos < maxOffset - 1;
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
  return canScrollOffset(
    axis === "y" ? el.scrollTop : el.scrollLeft,
    scrollSize - clientSize,
    {
      delta,
      reversed:
        axis === "y"
          ? cs.flexDirection === "column-reverse"
          : cs.flexDirection === "row-reverse",
    },
  );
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

function matchesPathBefore(
  path: readonly EventTarget[],
  container: HTMLElement,
  pred: (node: EventTarget) => boolean,
): boolean {
  for (const node of path) {
    if (node === container) return false;
    if (pred(node)) return true;
  }
  return false;
}

const restoreHostScroll = (): void => {
  const [x, y] = savedHostScroll;
  if (window.scrollX !== x || window.scrollY !== y) window.scrollTo(x, y);
};

function applyRootOverflow(lock: boolean): void {
  const { documentElement: docEl, body } = document;
  if (readClassicScrollbarWidth(docEl) > 1) return;
  if (lock) {
    savedOverflow = [docEl.style.overflow, body?.style.overflow ?? ""];
  }
  docEl.style.overflow = lock ? "hidden" : savedOverflow[0];
  if (body) body.style.overflow = lock ? "hidden" : savedOverflow[1];
}

export function acquireRootOverflowLock(): () => void {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return () => undefined;
  }
  if (rootOverflowLockCount === 0) {
    savedHostScroll = [window.scrollX, window.scrollY];
    applyRootOverflow(true);
    if (!isCoarsePointer()) {
      window.addEventListener("scroll", restoreHostScroll, { passive: true });
      hostScrollGuard = () =>
        window.removeEventListener("scroll", restoreHostScroll);
    }
  }
  rootOverflowLockCount += 1;
  let released = false;
  return (): void => {
    if (released) return;
    released = true;
    rootOverflowLockCount = Math.max(0, rootOverflowLockCount - 1);
    if (rootOverflowLockCount > 0) return;
    applyRootOverflow(false);
    hostScrollGuard?.();
    hostScrollGuard = null;
    restoreHostScroll();
  };
}

function attachModalScrollLock(container: HTMLElement): () => void {
  const releaseRootOverflow = acquireRootOverflowLock();
  const abort = new AbortController();
  const { signal } = abort;
  let touch: {
    x: number;
    y: number;
    lastX: number;
    lastY: number;
    inside: boolean;
    scrollable: boolean;
    interactive: boolean;
  } | null = null;

  const onTouchStart = (event: TouchEvent): void => {
    const first = event.touches[0];
    if (event.touches.length !== 1 || !first) {
      touch = null;
      return;
    }
    const path = event.composedPath();
    const inside = path.includes(container);
    touch = {
      x: first.clientX,
      y: first.clientY,
      lastX: first.clientX,
      lastY: first.clientY,
      inside,
      scrollable:
        inside &&
        matchesPathBefore(
          path,
          container,
          (n) =>
            n instanceof HTMLElement &&
            (canElementScrollAxis(n, "y", 0) ||
              canElementScrollAxis(n, "x", 0)),
        ),
      interactive:
        inside &&
        matchesPathBefore(
          path,
          container,
          (n) => n instanceof Element && n.matches(INTERACTIVE_TOUCH_SELECTOR),
        ),
    };
  };
  const onTouchMove = (event: TouchEvent): void => {
    if (event.touches.length !== 1) return;
    const first = event.touches[0];
    if (!first || !touch) {
      event.preventDefault();
      return;
    }
    const dx = first.clientX - touch.lastX;
    const dy = first.clientY - touch.lastY;
    touch.lastX = first.clientX;
    touch.lastY = first.clientY;
    if (
      touch.interactive &&
      Math.hypot(first.clientX - touch.x, first.clientY - touch.y) <
        TOUCH_TAP_SLOP_PX
    ) {
      return;
    }
    if (!touch.inside || !touch.scrollable) {
      event.preventDefault();
      return;
    }
    const vertical = Math.abs(dy) >= Math.abs(dx);
    if (
      !canConsumeScrollInContainer(
        event.composedPath(),
        container,
        vertical ? { dx: 0, dy: -dy } : { dx: -dx, dy: 0 },
      )
    ) {
      event.preventDefault();
    }
  };

  const cap = { capture: true, signal };
  window.addEventListener(
    "wheel",
    (e) => {
      if (
        !canConsumeScrollInContainer(e.composedPath(), container, {
          dx: e.deltaX,
          dy: e.deltaY,
        })
      ) {
        e.preventDefault();
      }
    },
    { ...cap, passive: false },
  );
  window.addEventListener("touchstart", onTouchStart, {
    ...cap,
    passive: true,
  });
  window.addEventListener(
    "touchend",
    () => {
      touch = null;
    },
    { ...cap, passive: true },
  );
  window.addEventListener(
    "touchcancel",
    () => {
      touch = null;
    },
    { ...cap, passive: true },
  );
  window.addEventListener("touchmove", onTouchMove, { ...cap, passive: false });
  return (): void => {
    abort.abort();
    releaseRootOverflow();
  };
}

const isRestorablePrevFocus = (
  el: HTMLElement | null,
  container: HTMLElement,
): el is HTMLElement =>
  Boolean(
    el &&
    el.isConnected &&
    el !== document.body &&
    el !== document.documentElement &&
    el.id !== OVERLAY_HOST_ID &&
    !container.contains(el),
  );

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
  if (prevFocus?.isConnected) {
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
  const active = activeElementInRoot(container);
  if (active && container.contains(active)) return;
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
    const container =
      autoFocus || Boolean(restoreSelector) || lockScroll
        ? containerRef.current
        : null;
    if (!container) return undefined;
    openedAtRef.current = performance.now();
    const rootNode = container.getRootNode();
    const rawPrev = activeElementInRoot(container);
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
      const active = activeElementInRoot(container);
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

export function useBlurOnClose(
  closing: boolean,
  dialogRef: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    const container = closing ? dialogRef.current : null;
    if (!container) return;
    const active = activeElementInRoot(container);
    if (active && container.contains(active)) active.blur();
  }, [closing, dialogRef]);
}

/** Keeps the focused form field inside a scrollable modal body above the footer when the keyboard shrinks visualViewport. */
function scrollFocusedIntoContainer(
  container: HTMLElement,
  active: HTMLElement,
): void {
  const cr = container.getBoundingClientRect();
  const ar = active.getBoundingClientRect();
  const topRect = (
    active.closest<HTMLElement>("[data-hm-field-row]") ?? active
  ).getBoundingClientRect();
  const pad = 10;
  if (topRect.top < cr.top + pad) {
    container.scrollTop -= cr.top + pad - topRect.top;
  } else if (ar.bottom > cr.bottom - pad) {
    const maxDown = Math.max(0, topRect.top - (cr.top + pad));
    container.scrollTop += Math.min(ar.bottom - (cr.bottom - pad), maxDown);
  }
}

export function useKeepFocusedFieldInView(
  containerRef: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;
    let rafId = 0;
    const schedule = (): void => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const active = activeElementInRoot(el);
        if (
          active &&
          el.contains(active) &&
          (active.tagName === "INPUT" || active.tagName === "TEXTAREA")
        ) {
          scrollFocusedIntoContainer(el, active);
        }
      });
    };
    const unsub = subscribeVisualViewport((snap) => {
      if (snap.keyboardOpen || snap.short) schedule();
    });
    el.addEventListener("focusin", schedule);
    return (): void => {
      cancelAnimationFrame(rafId);
      unsub();
      el.removeEventListener("focusin", schedule);
    };
  }, [containerRef]);
}

// ── Top-Edge Console presence & overflow menu lifecycle ──

interface ShownConsoleSnapshot {
  readonly status: StatusPillModel | null;
  readonly past: PastRevisionConsoleInfo | null;
  readonly exitedWhileHidden: boolean;
}
const EMPTY_SHOWN: ShownConsoleSnapshot = {
  status: null,
  past: null,
  exitedWhileHidden: false,
};

function syncShownSnapshot(
  shown: ShownConsoleSnapshot,
  next: {
    readonly status: StatusPillModel | null;
    readonly past: PastRevisionConsoleInfo | null;
    readonly hasContent: boolean;
    readonly visible: boolean;
  },
): ShownConsoleSnapshot {
  if (next.hasContent) {
    const exitedWhileHidden = next.visible ? false : shown.exitedWhileHidden;
    if (
      shown.status !== next.status ||
      shown.past !== next.past ||
      shown.exitedWhileHidden !== exitedWhileHidden
    ) {
      return { status: next.status, past: next.past, exitedWhileHidden };
    }
    return shown;
  }
  return shown.exitedWhileHidden &&
    (shown.status !== null || shown.past !== null)
    ? EMPTY_SHOWN
    : shown;
}

export function useShownConsole(opts: {
  readonly status: StatusPillModel | null;
  readonly pastRevision: PastRevisionConsoleInfo | null;
  readonly hidden: boolean;
  readonly hydrated: boolean;
  readonly consoleRef: RefObject<HTMLOutputElement | null>;
}) {
  const { status, pastRevision, hidden, hydrated, consoleRef } = opts;
  const hasContent = status !== null || pastRevision !== null;
  const visible = hasContent && !hidden;
  const [shown, setShown] = useState<ShownConsoleSnapshot>(() =>
    hasContent
      ? { status, past: pastRevision, exitedWhileHidden: hidden }
      : EMPTY_SHOWN,
  );
  const synced = syncShownSnapshot(shown, {
    status,
    past: pastRevision,
    hasContent,
    visible,
  });
  if (synced !== shown) setShown(synced);

  const onExited = useEffectEvent((): void => {
    setShown((prev) => {
      if (!hasContent) return EMPTY_SHOWN;
      return prev.exitedWhileHidden
        ? prev
        : { ...prev, exitedWhileHidden: true };
    });
  });

  usePresencePhase({
    targets: [consoleRef],
    present: synced.status !== null || synced.past !== null,
    closing: !visible,
    initialOpen: hydrated,
    onExited,
  });
  return { shownStatus: synced.status, shownPast: synced.past, visible };
}

function readMenuBox(
  menu: HTMLElement | null,
  fallbackH: number,
): { w: number; h: number } {
  if (!menu) return { w: 212, h: fallbackH };
  const r = menu.getBoundingClientRect();
  return {
    w: Math.round(menu.offsetWidth || r.width) || 212,
    h: Math.round(menu.offsetHeight || r.height) || fallbackH,
  };
}

function measureOverflowMenu(
  menu: HTMLElement | null,
  trigger: HTMLElement | null,
  itemCount: number,
) {
  const vp = readVisualViewport();
  const size = readMenuBox(menu, itemCount * 38 + 10);
  const tr = trigger?.getBoundingClientRect();
  return {
    menuW: size.w,
    menuH: size.h,
    triggerTop: tr && tr.height > 0 ? Math.round(tr.top) : undefined,
    vw: vp.width,
    vh: vp.height,
  };
}

export function useOverflowMenuLifecycle(opts: {
  readonly active: boolean;
  readonly menuRef: RefObject<HTMLDivElement | null>;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly itemCount: number;
  readonly onClose: () => void;
}) {
  const { active, menuRef, triggerRef, itemCount, onClose } = opts;
  const [measured, setMeasured] = useState(() =>
    measureOverflowMenu(null, null, itemCount),
  );
  useLayoutEffect(() => {
    if (!active) return undefined;
    const sync = (): void => {
      const next = measureOverflowMenu(
        menuRef.current,
        triggerRef.current,
        itemCount,
      );
      setMeasured((prev) =>
        prev.menuW === next.menuW &&
        prev.menuH === next.menuH &&
        prev.triggerTop === next.triggerTop &&
        prev.vw === next.vw &&
        prev.vh === next.vh
          ? prev
          : next,
      );
    };
    const rafId = requestAnimationFrame(sync);
    const unsub = subscribeVisualViewport(sync);
    return (): void => {
      cancelAnimationFrame(rafId);
      unsub();
    };
  }, [active, itemCount, menuRef, triggerRef]);
  useDismissOnOutsideOrEscape({
    active,
    container: menuRef,
    trigger: triggerRef,
    onDismiss: (viaKeyboard) => {
      onClose();
      if (viaKeyboard) triggerRef.current?.focus({ preventScroll: true });
    },
  });
  return measured;
}

export function useConsoleLifecycle(opts: {
  readonly store: ConsoleStore;
  readonly model: ConsoleViewModel;
  readonly heldHasDrawer: boolean;
  readonly drawerOpen: boolean;
  readonly visible: boolean;
  readonly statusSlot: StatusSlot;
  readonly consoleRef: RefObject<HTMLOutputElement | null>;
  readonly onGuardPageClick?: (ms: number) => void;
}): { readonly captureRect: () => void } {
  const {
    store,
    model,
    heldHasDrawer,
    drawerOpen,
    visible,
    statusSlot,
    consoleRef,
    onGuardPageClick,
  } = opts;
  const { captureRect } = useBoxMorph(consoleRef, {
    morphKey: model.morphKey,
    resetKey: statusSlot,
    axis: "both",
    disabled: model.morphKey === "hidden",
    requireOpenPhase: true,
  });

  const onShortcut = useEffectEvent((kind: ConsoleShortcutKind): void => {
    if (!visible) return;
    const { attentionKey, hasDrawer, tucked, canRetract } = model;
    const morphTo = (action: Parameters<ConsoleStore["dispatch"]>[0]): void => {
      captureRect();
      store.dispatch(action);
    };
    if (kind === "toggle_tuck") {
      if (tucked) morphTo({ type: "expand", attentionKey });
      else if (canRetract) morphTo({ type: "tuck", attentionKey });
      return;
    }
    if (tucked) morphTo({ type: "untuck_and_open", attentionKey, hasDrawer });
    else if (hasDrawer) morphTo({ type: "toggle_drawer", hasDrawer: true });
  });

  useEffect(() => {
    if (drawerOpen && !heldHasDrawer) store.dispatch({ type: "close_drawer" });
  }, [drawerOpen, heldHasDrawer, store]);

  useEffect(() => {
    store.bindShortcutHandler((kind) => onShortcut(kind));
    return (): void => store.bindShortcutHandler(null);
  }, [store]);

  useDismissOnOutsideOrEscape({
    active:
      visible &&
      !model.tucked &&
      (model.showDrawer || model.copyFallbackText !== null),
    container: consoleRef,
    onDismiss: (viaKeyboard) => {
      if (!viaKeyboard) {
        onGuardPageClick?.(400);
        if (typeof document !== "undefined") {
          document.dispatchEvent(new Event("pointercancel"));
        }
      }
      captureRect();
      store.dispatch({ type: "collapse" });
    },
  });

  return { captureRect };
}
