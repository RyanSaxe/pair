/**
 * External DOM/browser lifecycle hooks for the Top-Edge Console: exit-presence
 * retention, FLIP box morphing, direct shortcut binding, outside-click/Escape
 * dismissal, `--pair-status-*` clearance var sync, tracked shelf slots, and
 * run-ping confirmation timers.
 */
import {
  useCallback,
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
import type { PastRevisionConsoleInfo } from "../store/presentation.ts";
import { HttpTransportError } from "../transport.ts";
import {
  cancelElementAnimations,
  MOTION_EASE,
  MOTION_FOLD_EXIT_MS,
  prefersReducedMotion,
  useBoxMorph,
  usePresencePhase,
} from "./surfaceMotion.ts";
import {
  createFrameTask,
  useSingleTimer,
  useDismissOnOutsideOrEscape,
} from "./useDomPrimitives.ts";

const PING_CONFIRM_MS = 2500;
const PING_ERROR_MS = 4500;
const FOLD_EXIT_EASE = "cubic-bezier(0.4, 0, 0.2, 1)";

function clearFoldInlineStyle(el: HTMLElement): void {
  el.style.height = "";
  el.style.opacity = "";
}

function runHeightFoldAnimation(
  el: HTMLElement,
  opts: {
    readonly open: boolean;
    readonly wasOpened: boolean;
    readonly ms: number;
  },
): (() => void) | undefined {
  const { open, wasOpened, ms } = opts;
  if (prefersReducedMotion() || typeof el.animate !== "function") {
    el.style.height = open ? "" : "0px";
    el.style.opacity = open ? "" : "0";
    return undefined;
  }
  const fromH = el.getBoundingClientRect().height;
  const fromOp =
    Number.parseFloat(window.getComputedStyle(el).opacity) || (open ? 0 : 1);
  cancelElementAnimations(el);
  if (!open) {
    if (!wasOpened) {
      el.style.height = "0px";
      el.style.opacity = "0";
      return undefined;
    }
    const anim = el.animate(
      [
        { height: `${fromH}px`, opacity: fromOp },
        { height: "0px", opacity: 0 },
      ],
      { duration: ms, easing: FOLD_EXIT_EASE, fill: "forwards" },
    );
    return () => anim.cancel();
  }
  el.style.height = "auto";
  el.style.opacity = "1";
  const targetH = el.getBoundingClientRect().height;
  if (Math.abs(targetH - fromH) <= 1) {
    clearFoldInlineStyle(el);
    return undefined;
  }
  const anim = el.animate(
    [
      { height: `${fromH}px`, opacity: fromOp },
      { height: `${targetH}px`, opacity: 1 },
    ],
    { duration: ms, easing: MOTION_EASE },
  );
  anim.addEventListener("finish", () => clearFoldInlineStyle(el), {
    once: true,
  });
  return () => anim.cancel();
}

/** Smooth WAAPI height fold that avoids WebKit's 0fr->1fr quadratic gap bug. */
export function useHeightFold(
  ref: RefObject<HTMLElement | null>,
  opts: {
    readonly mounted: boolean;
    readonly open: boolean;
    readonly ms?: number;
  },
): void {
  const { mounted, open, ms = MOTION_FOLD_EXIT_MS } = opts;
  const wasOpenedRef = useRef(false);
  useLayoutEffect(() => {
    if (!mounted) {
      wasOpenedRef.current = false;
      return undefined;
    }
    const el = ref.current;
    if (!el) return undefined;
    const wasOpened = wasOpenedRef.current;
    if (open) wasOpenedRef.current = true;
    return runHeightFoldAnimation(el, { open, wasOpened, ms });
  }, [mounted, open, ms, ref]);
}

/** Delays a warning reveal briefly on mount/switch so pre-refresh snapshots never flash. */
export function useRevealAfterDelay(
  key: string | number | null,
  delayMs: number,
): boolean {
  const [readyKey, setReadyKey] = useState<string | number | null>(null);
  useEffect(() => {
    if (key === null) return undefined;
    const timer = window.setTimeout(() => setReadyKey(key), delayMs);
    return (): void => window.clearTimeout(timer);
  }, [key, delayMs]);
  return key !== null && readyKey === key;
}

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
  prev: ShownConsoleSnapshot,
  next: {
    readonly status: StatusPillModel | null;
    readonly past: PastRevisionConsoleInfo | null;
    readonly hasContent: boolean;
    readonly visible: boolean;
  },
): ShownConsoleSnapshot {
  if (next.hasContent) {
    const nextExited = next.visible ? false : prev.exitedWhileHidden;
    if (
      prev.status !== next.status ||
      prev.past !== next.past ||
      prev.exitedWhileHidden !== nextExited
    ) {
      return {
        status: next.status,
        past: next.past,
        exitedWhileHidden: nextExited,
      };
    }
    return prev;
  }
  if (prev.exitedWhileHidden && (prev.status !== null || prev.past !== null)) {
    return EMPTY_SHOWN;
  }
  return prev;
}

export function useShownConsole(opts: {
  readonly status: StatusPillModel | null;
  readonly pastRevision: PastRevisionConsoleInfo | null;
  readonly hidden: boolean;
  readonly consoleRef: RefObject<HTMLOutputElement | null>;
}) {
  const { status, pastRevision, hidden, consoleRef } = opts;
  const hasContent = status !== null || pastRevision !== null;
  const visible = hasContent && !hidden;
  const [openedOnMount] = useState(() => visible);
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
    if (!hasContent) {
      setShown(EMPTY_SHOWN);
      return;
    }
    setShown((prev) =>
      prev.exitedWhileHidden ? prev : { ...prev, exitedWhileHidden: true },
    );
  });

  usePresencePhase({
    targets: [consoleRef],
    present: synced.status !== null || synced.past !== null,
    closing: !visible,
    initialOpen: openedOnMount,
    onExited,
  });
  return { shownStatus: synced.status, shownPast: synced.past, visible };
}

function measureDrawerHeight(el: HTMLElement): number {
  const shells = new Set<HTMLElement>();
  for (const drawer of el.querySelectorAll(".tec-drawer")) {
    const fold = drawer.closest(".tec-fold-shelf");
    const target = fold instanceof HTMLElement ? fold : drawer;
    if (target instanceof HTMLElement) shells.add(target);
  }
  let total = 0;
  for (const shell of shells) total += Math.round(shell.offsetHeight);
  return total;
}

function readElementHeight(el: Element | null): number {
  return el instanceof HTMLElement ? Math.round(el.offsetHeight) : 0;
}

function measureLiveStatusHeight(
  el: HTMLElement | null,
  tucked: boolean,
): number {
  if (!el) return 0;
  if (tucked) return readElementHeight(el.querySelector(".tec-tuck-btn"));
  const steady = Math.round(el.offsetHeight) - measureDrawerHeight(el);
  return steady > 0 ? steady : readElementHeight(el.querySelector(".tec-row"));
}

function resolveSteadyStatusHeight(opts: {
  readonly el: HTMLElement | null;
  readonly tucked: boolean;
  readonly narrow: boolean;
  readonly coarse: boolean;
}): number {
  const { el, tucked, narrow, coarse } = opts;
  const measured = measureLiveStatusHeight(el, tucked);
  if (measured > 0) return measured;
  if (tucked) {
    if (narrow) return 22;
    return coarse ? 28 : 26;
  }
  return narrow || coarse ? 44 : 38;
}

function writeStatusClearance(edge: "top" | "bottom", height: number): void {
  const root = document.documentElement;
  const top = edge === "top" ? `${height}px` : "0px";
  const bottom = edge === "bottom" ? `${height}px` : "0px";
  if (root.style.getPropertyValue("--pair-status-top") !== top) {
    root.style.setProperty("--pair-status-top", top);
  }
  if (root.style.getPropertyValue("--pair-status-bottom") !== bottom) {
    root.style.setProperty("--pair-status-bottom", bottom);
  }
}

export function useSyncStatusClearanceVars(opts: {
  readonly consoleRef: RefObject<HTMLElement | null>;
  readonly active: boolean;
  readonly edge: "top" | "bottom";
  readonly tucked: boolean;
  readonly narrow: boolean;
  readonly coarse: boolean;
}): void {
  const { consoleRef, active, edge, tucked, narrow, coarse } = opts;
  useLayoutEffect(() => {
    const sync = (): void => {
      const h = active
        ? resolveSteadyStatusHeight({
            el: consoleRef.current,
            tucked,
            narrow,
            coarse,
          })
        : 0;
      writeStatusClearance(edge, h);
    };
    sync();
    const el = consoleRef.current;
    if (!active || !el || typeof ResizeObserver === "undefined") {
      return undefined;
    }
    const { schedule, cancel } = createFrameTask(sync);
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    return (): void => {
      ro.disconnect();
      cancel();
    };
  }, [consoleRef, active, edge, tucked, narrow, coarse]);

  useEffect(
    () => (): void => {
      document.documentElement.style.removeProperty("--pair-status-top");
      document.documentElement.style.removeProperty("--pair-status-bottom");
    },
    [],
  );
}

function runConsoleShortcut(
  kind: ConsoleShortcutKind,
  ctx: {
    readonly model: ConsoleViewModel;
    readonly store: ConsoleStore;
    readonly captureRect: () => void;
  },
): void {
  const { attentionKey, hasDrawer, tucked, canRetract } = ctx.model;
  const morphTo = (action: Parameters<ConsoleStore["dispatch"]>[0]): void => {
    ctx.captureRect();
    ctx.store.dispatch(action);
  };
  if (kind === "toggle_tuck") {
    if (tucked) morphTo({ type: "expand", attentionKey });
    else if (canRetract) morphTo({ type: "tuck", attentionKey });
    return;
  }
  if (tucked) morphTo({ type: "untuck_and_open", attentionKey, hasDrawer });
  else if (hasDrawer) morphTo({ type: "toggle_drawer", hasDrawer: true });
}

const DISMISS_CLICK_GUARD_MS = 400;

/** Cancels Pair's in-flight page tap without interrupting host page clicks. */
function cancelOverlayPageTap(): void {
  if (typeof document === "undefined") return;
  document.dispatchEvent(new Event("pointercancel"));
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
    if (visible) runConsoleShortcut(kind, { model, store, captureRect });
  });

  useEffect(() => {
    if (drawerOpen && !heldHasDrawer) {
      store.dispatch({ type: "close_drawer" });
    }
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
        onGuardPageClick?.(DISMISS_CLICK_GUARD_MS);
        cancelOverlayPageTap();
      }
      captureRect();
      store.dispatch({ type: "collapse" });
    },
  });

  return { captureRect };
}

export interface TrackedSlot {
  readonly key: string;
  readonly animateOnMount: boolean;
}

function collectExitingPrefix(
  opts: {
    readonly prev: readonly TrackedSlot[];
    readonly startIdx: number;
    readonly activeSet: ReadonlySet<string>;
  },
  out: TrackedSlot[],
): number {
  let idx = opts.startIdx;
  while (idx < opts.prev.length) {
    const slot = opts.prev[idx];
    if (!slot || opts.activeSet.has(slot.key)) break;
    out.push(slot);
    idx += 1;
  }
  return idx;
}

function mergeTrackedSlots(
  prev: readonly TrackedSlot[],
  keys: readonly string[],
): readonly TrackedSlot[] | null {
  const prevByKey = new Map(prev.map((slot) => [slot.key, slot]));
  const activeSet = new Set(keys);
  const next: TrackedSlot[] = [];
  let prevIdx = 0;
  for (const key of keys) {
    prevIdx = collectExitingPrefix(
      { prev, startIdx: prevIdx, activeSet },
      next,
    );
    next.push(prevByKey.get(key) ?? { key, animateOnMount: true });
    if (prev[prevIdx]?.key === key) prevIdx += 1;
  }
  for (let i = prevIdx; i < prev.length; i += 1) {
    const tail = prev[i];
    if (tail && !activeSet.has(tail.key)) next.push(tail);
  }
  const same =
    next.length === prev.length &&
    next.every((slot, i) => slot.key === prev[i]?.key);
  return same ? null : next;
}

export function useTrackedSlots<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): {
  readonly slots: readonly TrackedSlot[];
  readonly activeByKey: ReadonlyMap<string, T>;
  readonly prune: (key: string) => void;
} {
  const [slots, setSlots] = useState<readonly TrackedSlot[]>(() =>
    items.map((item) => ({ key: keyOf(item), animateOnMount: false })),
  );
  const merged = mergeTrackedSlots(slots, items.map(keyOf));
  if (merged !== null) setSlots(merged);
  const activeByKey = new Map(items.map((item) => [keyOf(item), item]));
  const prune = useCallback((key: string): void => {
    setSlots((prev) => prev.filter((slot) => slot.key !== key));
  }, []);
  return { slots: merged ?? slots, activeByKey, prune };
}

function resolvePingErrorMessage(err: unknown): string {
  if (err instanceof HttpTransportError && err.serverError) {
    return `Could not ping agent: ${err.serverError}`;
  }
  if (err instanceof Error) {
    const trimmed = err.message.trim();
    if (trimmed.length > 0 && !trimmed.startsWith("Ping run failed (")) {
      return trimmed;
    }
  }
  return "Could not ping agent.";
}

export function usePingRun(
  runId: string,
  onPingRun: ((runId: string) => Promise<void> | void) | undefined,
): {
  readonly phase: "idle" | "sending" | "pinged" | "error";
  readonly errorMessage: string | null;
  readonly trigger: (event: { stopPropagation: () => void }) => void;
} {
  const [phase, setPhase] = useState<"idle" | "sending" | "pinged" | "error">(
    "idle",
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const timer = useSingleTimer();
  const trigger = (event: { stopPropagation: () => void }): void => {
    event.stopPropagation();
    if (!onPingRun || phase === "sending") return;
    timer.clear();
    setPhase("sending");
    setErrorMessage(null);
    void Promise.resolve(onPingRun(runId)).then(
      () => {
        setPhase("pinged");
        timer.start(() => setPhase("idle"), PING_CONFIRM_MS);
      },
      (err: unknown) => {
        setPhase("error");
        setErrorMessage(resolvePingErrorMessage(err));
        timer.start(() => {
          setPhase("idle");
          setErrorMessage(null);
        }, PING_ERROR_MS);
      },
    );
  };
  return { phase, errorMessage, trigger };
}
