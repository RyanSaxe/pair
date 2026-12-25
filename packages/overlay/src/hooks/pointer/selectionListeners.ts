/** Text-selection capture, highlight taps, and outside-press dismissal. */
import { isIgnoredElement } from "../../lib/dom.ts";
import {
  hasActiveTextSelection,
  readCurrentSelection,
} from "../../targeting/domTarget.ts";
import type { PointerPoint } from "../../targeting/pointerMachine.ts";
import { isCoarsePointer } from "../../viewport.ts";
import { createSingleTimer } from "../scheduling.ts";
import {
  capturePressOrigin,
  didScrollSince,
  distanceBetween,
  pointOf,
  type PointerContext,
  type PointerLifecycleOptions,
  type PressOrigin,
} from "./pointerContext.ts";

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
